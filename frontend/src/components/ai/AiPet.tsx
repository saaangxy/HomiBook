import { useEffect, useRef, useState } from 'react'
import { Bot } from 'lucide-react'
import { useAiAvatarConfig } from '@/stores/ai-avatar'
import { useAuthStore } from '@/stores/auth'
import { live2dApi } from '@/api/live2d'
import { setPetSnapshot } from '@/stores/pet-snapshot'
import { cn } from '@/lib/utils'
import { builtinAssetUrl, isBuiltinModelId } from '@/lib/live2d-builtin'
import { coreKindForModel, ensureLive2DCore } from '@/lib/live2d-core'

type PixiApp = import('pixi.js').Application
type Live2DModelInstance = import('pixi-live2d-display/cubism4').Live2DModel

type PetState = 'idle' | 'thinking' | 'streaming' | 'confirming'

/** 当前模型是否需要某个版本的 Core，由 live2d-core 统一判断 */

/**
 * 等比缩放到容器内并居中。
 * 只留 10% 边距：部分模型的绘制范围会超出自身画布，边距太小会被裁掉顶部。
 * offsetX / offsetY 让用户可以再手动微调（百分比：正数向右 / 向下）。
 */
function fitModel(
  model: Live2DModelInstance,
  size: number,
  offsetX: number,
  offsetY: number,
  modelScale: number,
  aspect: number,
) {
  const baseW = model.internalModel.width || size
  const baseH = model.internalModel.height || size
  // 0.9 是安全边距；modelScale 只缩放模型，aspect 单独拉伸宽高比
  const baseScale = Math.min(size / baseW, size / baseH) * 0.9 * (modelScale / 100)
  const scaleX = baseScale * (aspect / 100)
  const scaleY = baseScale
  model.anchor.set(0.5, 0.5)
  model.scale.set(scaleX, scaleY)
  model.position.set(
    size / 2 + (size * offsetX) / 100,
    size / 2 + (size * offsetY) / 100,
  )
  // 返回模型实际占用的画布区域，供父组件把角标/气泡贴到角色边缘
  return { width: baseW * scaleX, height: baseH * scaleY }
}

const MOTION_CANDIDATES: Record<PetState, string[]> = {
  idle: ['Idle', 'idle'],
  thinking: ['FlickHead', 'TapHead', 'flick_head', 'tap_head', 'Idle', 'idle'],
  streaming: ['Talk', 'talk', 'Speak', 'speak', 'TapBody', 'tap_body', 'Idle', 'idle'],
  confirming: ['FlickHead', 'TapHead', 'TapBody', 'flick_head', 'tap_head', 'tap_body', 'Idle', 'idle'],
}

/** 右键互动优先使用这些动作 */
const INTERACTION_CANDIDATES = [
  'TapBody', 'tap_body', 'FlickHead', 'flick_head', 'TapHead', 'tap_head', 'Idle', 'idle',
]

function getMotionGroups(model: Live2DModelInstance): string[] {
  const definitions = (
    model.internalModel as unknown as { motionManager?: { definitions?: Record<string, unknown> } }
  ).motionManager?.definitions
  return Object.keys(definitions ?? {})
}

function pickMotionGroup(model: Live2DModelInstance, candidates: string[]): string | null {
  const groups = getMotionGroups(model)
  const hit = candidates.find((name) => groups.includes(name))
  if (hit) return hit
  // 部分模型（如碧蓝航线素材）只有一个匿名动作组（key 为空字符串），
  // 且加载后默认全透明，需要播放一次组内动作才会显形。
  return groups.includes('') ? '' : null
}

function playStateMotion(model: Live2DModelInstance, state: PetState) {
  const group = pickMotionGroup(model, MOTION_CANDIDATES[state])
  if (!group) return
  void model.motion(group).catch(() => {})
}

/** 右键互动：优先常见点击动作；模型没有时退到任意非 idle 动作（含匿名动作组） */
function playInteractionMotion(model: Live2DModelInstance) {
  const groups = getMotionGroups(model)
  const group =
    INTERACTION_CANDIDATES.find((name) => groups.includes(name)) ??
    groups.find((name) => !/idle/i.test(name)) ??
    (groups.includes('') ? '' : null)
  if (group == null) return
  void model.motion(group).catch(() => {})
}

interface AiPetProps {
  size: number
  /** 浮窗打开/页面隐藏时暂停渲染，避免后台空转 */
  active: boolean
  state: PetState
  /** 每次递增播放一次右键互动动作 */
  interactTick?: number
  className?: string
  /** 模型实际占用的画布区域（宽高），用于对齐角标与气泡 */
  onFit?: (box: { width: number; height: number }) => void
}

/**
 * Live2D 桌宠形象。
 * 只在启用且有模型时挂载；pixi 与模型解析全部动态加载，不影响主包体积。
 * 加载中只显示占位光圈（不闪 Bot 图标），彻底失败才回退 Bot。
 */
export function AiPet({ size, active, state, className, onFit, interactTick = 0 }: AiPetProps) {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const avatar = useAiAvatarConfig()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const appRef = useRef<PixiApp | null>(null)
  const modelRef = useRef<Live2DModelInstance | null>(null)
  const sizeRef = useRef(size)
  const offsetRef = useRef(avatar.offsetY)
  const offsetXRef = useRef(avatar.offsetX)
  const modelScaleRef = useRef(avatar.modelScale)
  const aspectRef = useRef(avatar.aspect)
  const onFitRef = useRef(onFit)
  /** 记录挂载时的计数：模型切换后重挂载不会把历史互动再播一次 */
  const initialInteractTickRef = useRef(interactTick)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    sizeRef.current = size
    offsetRef.current = avatar.offsetY
    offsetXRef.current = avatar.offsetX
    modelScaleRef.current = avatar.modelScale
    aspectRef.current = avatar.aspect
    onFitRef.current = onFit
  }, [size, avatar.offsetX, avatar.offsetY, avatar.modelScale, avatar.aspect, onFit])

  // 加载模型：只依赖模型身份，尺寸/偏移变化不重新加载
  useEffect(() => {
    if (!userId || !avatar.enabled || !avatar.modelId || !avatar.entry) return
    const canvas = canvasRef.current
    if (!canvas) return
    const ownerId = userId
    const modelId = avatar.modelId
    const entry = avatar.entry

    let disposed = false
    setFailed(false)
    setReady(false)

    const boot = async () => {
      try {
        const kind = coreKindForModel(avatar.version, entry)
        const coreReady = await ensureLive2DCore(kind)
        if (!coreReady) {
          throw new Error(
            kind === 'cubism2'
              ? '未安装 Cubism 2.1 运行库（live2d.min.js）'
              : '未安装 Cubism 3/4 运行库（live2dcubismcore.min.js）',
          )
        }
        const PIXI = await import('pixi.js')
        // 按模型版本只引入对应入口，这样用户只需安装其中一种 Core
        const lib = kind === 'cubism2'
          ? await import('pixi-live2d-display/cubism2')
          : await import('pixi-live2d-display/cubism4')
        const Live2DModel = lib.Live2DModel as unknown as typeof import('pixi-live2d-display/cubism4').Live2DModel
        if (disposed) return

        Live2DModel.registerTicker(PIXI.Ticker)

        const app = new PIXI.Application({
          view: canvas,
          width: sizeRef.current,
          height: sizeRef.current,
          backgroundAlpha: 0,
          antialias: true,
          resolution: Math.min(window.devicePixelRatio || 1, 2),
          autoDensity: true,
          autoStart: false,
        })
        app.ticker.maxFPS = 30

        const url = isBuiltinModelId(modelId)
          ? builtinAssetUrl(entry)
          : live2dApi.assetUrl(ownerId, modelId, entry)
        const model = await Live2DModel.from(url, { autoUpdate: false, autoInteract: false })
        if (disposed) {
          model.destroy()
          // 保留 canvas 节点：它由 React 持有，删除后再次挂载会拿到脱离文档的节点
          app.destroy(false, { children: true })
          return
        }

        const box = fitModel(
          model,
          sizeRef.current,
          offsetXRef.current,
          offsetRef.current,
          modelScaleRef.current,
          aspectRef.current,
        )
        onFitRef.current?.(box)
        app.stage.addChild(model)
        app.ticker.add(() => model.update(app.ticker.deltaMS))
        app.ticker.start()

        appRef.current = app
        modelRef.current = model
        setReady(true)
      } catch (err) {
        console.warn('[AiPet] 模型加载失败，回退 Bot 图标', err)
        if (!disposed) setFailed(true)
      }
    }

    void boot()

    return () => {
      disposed = true
      try {
        appRef.current?.ticker.stop()
        // 第二个参数只销毁舞台子节点，不移除 canvas
        appRef.current?.destroy(false, { children: true })
      } catch {
        /* ignore */
      }
      appRef.current = null
      modelRef.current = null
    }
  }, [userId, avatar.enabled, avatar.modelId, avatar.entry, avatar.version])

  // 尺寸 / 偏移变化：原地缩放，不重建 canvas，避免拖动滑块时反复加载模型
  useEffect(() => {
    const app = appRef.current
    const model = modelRef.current
    if (!app || !model) return
    app.renderer.resize(size, size)
    const box = fitModel(model, size, avatar.offsetX, avatar.offsetY, avatar.modelScale, avatar.aspect)
    onFitRef.current?.(box)
  }, [size, avatar.offsetX, avatar.offsetY, avatar.modelScale, avatar.aspect, ready])

  // 模型稳定显示后截一张图，供聊天记录里的助手头像复用（每条消息挂 Live2D 代价太高）
  useEffect(() => {
    if (!ready || !userId || !avatar.modelId || !avatar.entry) return
    const app = appRef.current
    if (!app) return
    const timer = window.setTimeout(() => {
      try {
        const extract = (app.renderer as unknown as {
          plugins: { extract: { canvas: (target: unknown) => HTMLCanvasElement } }
        }).plugins.extract
        const source = extract.canvas(app.stage)
        const target = document.createElement('canvas')
        target.width = 128
        target.height = 128
        const ctx = target.getContext('2d')
        if (!ctx) return
        // 模型画布四周常有透明留白：先按非透明像素裁出真实人物范围，
        // 再等比缩放，否则头像里的人物会显得又小又偏。
        const scan = document.createElement('canvas')
        scan.width = source.width
        scan.height = source.height
        const scanCtx = scan.getContext('2d')
        if (!scanCtx) return
        scanCtx.drawImage(source, 0, 0)
        const { width: sw, height: sh } = scan
        const pixels = scanCtx.getImageData(0, 0, sw, sh).data
        let minX = sw
        let minY = sh
        let maxX = -1
        let maxY = -1
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            if (pixels[(y * sw + x) * 4 + 3] > 8) {
              if (x < minX) minX = x
              if (x > maxX) maxX = x
              if (y < minY) minY = y
              if (y > maxY) maxY = y
            }
          }
        }
        if (maxX < minX || maxY < minY) return
        const pad = Math.max(2, Math.round(Math.max(maxX - minX, maxY - minY) * 0.03))
        const cropX = Math.max(0, minX - pad)
        const cropY = Math.max(0, minY - pad)
        const cropW = Math.min(sw - cropX, maxX - minX + 1 + pad * 2)
        const cropH = Math.min(sh - cropY, maxY - minY + 1 + pad * 2)
        const scale = Math.min(target.width / cropW, target.height / cropH) * 1.08
        const w = cropW * scale
        const h = cropH * scale
        ctx.drawImage(
          source,
          cropX,
          cropY,
          cropW,
          cropH,
          (target.width - w) / 2,
          (target.height - h) / 2,
          w,
          h,
        )
        setPetSnapshot(userId, avatar.modelId!, avatar.entry, target.toDataURL('image/png'))
      } catch {
        /* 截图失败时聊天头像保持占位，不影响主流程 */
      }
    }, 1200)
    return () => window.clearTimeout(timer)
  }, [ready, userId, avatar.modelId, avatar.entry])

  // 指针跟随：把视口坐标换算到模型世界坐标，眼睛会看向鼠标
  useEffect(() => {
    if (!ready || !active) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    let raf = 0
    let lastX = Number.NaN
    let lastY = Number.NaN
    const onMove = (event: PointerEvent) => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        const canvas = canvasRef.current
        const model = modelRef.current
        if (!canvas || !model) return
        const rect = canvas.getBoundingClientRect()
        if (!rect.width || !rect.height) return
        const x = ((event.clientX - rect.left) / rect.width) * size
        const y = ((event.clientY - rect.top) / rect.height) * size
        if (Math.abs(x - lastX) < 2 && Math.abs(y - lastY) < 2) return
        lastX = x
        lastY = y
        model.focus(x, y)
      })
    }

    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [ready, active, size])

  // 可见性：浮窗打开或标签页隐藏时停止 ticker
  useEffect(() => {
    const app = appRef.current
    if (!app) return
    const sync = () => {
      const shouldRun = active && document.visibilityState === 'visible'
      if (shouldRun) app.ticker.start()
      else app.ticker.stop()
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [ready, active])

  // 右键互动：每次计数变化播放一次
  useEffect(() => {
    if (!ready || interactTick === initialInteractTickRef.current) return
    const model = modelRef.current
    if (model) playInteractionMotion(model)
  }, [ready, interactTick])

  // 角色动作跟随聊天状态：回复中固定循环同一个说话动作，其他状态按间隔重播
  useEffect(() => {
    const model = modelRef.current
    if (!ready || !model) return

    if (state === 'streaming') {
      const group = pickMotionGroup(model, MOTION_CANDIDATES.streaming)
      if (!group) return
      let cancelled = false
      let timer: number | undefined
      const loop = async () => {
        if (cancelled) return
        const played = await model.motion(group).catch(() => false)
        if (cancelled) return
        // 动作之间留一点呼吸；被其他动作打断时稍后再试，避免直接停住
        timer = window.setTimeout(loop, played ? 350 : 1200)
      }
      void loop()
      return () => {
        cancelled = true
        if (timer) window.clearTimeout(timer)
      }
    }

    const play = () => playStateMotion(model, state)
    if (state === 'idle') {
      // 先播一次：部分模型（透明起步）需要动作触发才会显形
      play()
      const timer = window.setInterval(play, 20000)
      return () => window.clearInterval(timer)
    }
    play()
    const timer = window.setInterval(play, state === 'confirming' ? 6000 : 4500)
    return () => window.clearInterval(timer)
  }, [ready, state])

  const loading = !ready && !failed

  return (
    <div className={cn('pointer-events-none relative h-full w-full select-none', className)}>
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className={cn('absolute inset-0 h-full w-full', failed && 'invisible')}
      />
      {loading && (
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="h-14 w-14 animate-pulse rounded-full bg-primary/15" />
        </div>
      )}
      {failed && (
        <div className="flex h-full w-full items-center justify-center">
          {/* 失败时不铺满整个区域，用小圆回退到默认 Bot 按钮的视觉 */}
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg">
            <Bot size={22} />
          </div>
        </div>
      )}
    </div>
  )
}
