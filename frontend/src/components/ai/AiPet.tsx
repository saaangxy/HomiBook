import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot } from 'lucide-react'
import { useAiAvatarConfig, type AiAvatarConfig } from '@/stores/ai-avatar'
import { parseMotionBinding, pickBoundMotion } from '@/lib/pet-animations'
import { useAuthStore } from '@/stores/auth'
import { live2dApi } from '@/api/live2d'
import { setPetSnapshot, getPetSnapshot } from '@/stores/pet-snapshot'
import { cn } from '@/lib/utils'
import { prefersReducedMotion } from '@/lib/motion'
import { builtinAssetUrl, isBuiltinModelId } from '@/lib/live2d-builtin'
import { coreKindForModel, ensureLive2DCore } from '@/lib/live2d-core'

type PixiApp = import('pixi.js').Application
type Live2DModelInstance = import('pixi-live2d-display/cubism4').Live2DModel

type PetState =
  | 'idle' | 'thinking' | 'tool' | 'streaming' | 'confirming'
  | 'done' | 'error' | 'greet' | 'interrupted' | 'drag'

/** 绑定解析结果：handled=false 表示未绑定，交给默认候选 */
interface BoundMotion {
  handled: boolean
  motion: string | null
}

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
  tool: ['FlickHead', 'TapHead', 'TapBody', 'flick_head', 'tap_head', 'tap_body', 'Idle', 'idle'],
  streaming: ['Talk', 'talk', 'Speak', 'speak', 'TapBody', 'tap_body', 'Idle', 'idle'],
  confirming: ['FlickHead', 'TapHead', 'TapBody', 'flick_head', 'tap_head', 'tap_body', 'Idle', 'idle'],
  done: ['TapBody', 'tap_body', 'FlickHead', 'flick_head', 'Idle', 'idle'],
  error: ['FlickHead', 'TapHead', 'flick_head', 'tap_head', 'Idle', 'idle'],
  greet: ['TapHead', 'FlickHead', 'tap_head', 'flick_head', 'Idle', 'idle'],
  interrupted: ['TapBody', 'TapHead', 'tap_body', 'tap_head', 'Idle', 'idle'],
  drag: ['TapBody', 'tap_body', 'FlickHead', 'flick_head', 'Idle', 'idle'],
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

/** 某个动作组里有多少个动作文件 */
function getMotionCount(model: Live2DModelInstance, group: string): number {
  const definitions = (
    model.internalModel as unknown as { motionManager?: { definitions?: Record<string, unknown[]> } }
  ).motionManager?.definitions
  const list = definitions?.[group]
  return Array.isArray(list) ? list.length : 0
}

/** 每个模型右键播到第几个互动动作；WeakMap 随模型销毁自动回收 */
const interactionCursor = new WeakMap<Live2DModelInstance, number>()
/** 最近一次真正执行绘制的 WebGL 上下文（库里的着色器缓存是全局的，换上下文就得重建） */
let lastDrawContextUid = -1

/**
 * 播放绑定 id：
 * - `#n`：匿名动作组（`Motions[""]`）里的第 n 个动作（碧蓝航线等模型常见）
 * - 其他：动作组名，引擎在组内随机挑一个
 */
function playMotionId(model: Live2DModelInstance, id: string): Promise<unknown> {
  if (!id) return Promise.resolve(false)
  if (id.startsWith('#')) {
    const index = Number(id.slice(1))
    if (!Number.isInteger(index) || index < 0) return Promise.resolve(false)
    if (getMotionCount(model, '') <= index) return Promise.resolve(false)
    // 优先级 3 = FORCE：能顶掉正在播的动作
    return model.motion('', index, 3).catch(() => false)
  }
  if (!getMotionGroups(model).includes(id)) return Promise.resolve(false)
  // 优先级 3 = FORCE：试播/绑定动作要能顶掉正在播的动作，否则会一直卡在旧动作上
  return model.motion(id, undefined, 3).catch(() => false)
}

function pickMotionGroup(model: Live2DModelInstance, candidates: string[]): string | null {
  const groups = getMotionGroups(model)
  const hit = candidates.find((name) => groups.includes(name))
  if (hit) return hit
  // 部分模型（如碧蓝航线素材）只有一个匿名动作组（key 为空字符串），
  // 且加载后默认全透明，需要播放一次组内动作才会显形。
  return groups.includes('') ? '' : null
}

/** Live2D 内部 motionManager 的事件能力（用于等待动作真正播完） */
interface MotionManagerLike {
  on?: (event: string, listener: () => void) => void
  off?: (event: string, listener: () => void) => void
  removeListener?: (event: string, listener: () => void) => void
}

function getMotionManager(model: Live2DModelInstance): MotionManagerLike | null {
  return (
    (model.internalModel as unknown as { motionManager?: MotionManagerLike }).motionManager ??
    null
  )
}

/** 可取消的等待：状态切换/卸载后尽快结束 */
function waitCancellable(ms: number, cancelled: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    if (cancelled()) {
      resolve()
      return
    }
    let poll = 0
    const timer = window.setTimeout(() => {
      window.clearInterval(poll)
      resolve()
    }, ms)
    poll = window.setInterval(() => {
      if (!cancelled()) return
      window.clearTimeout(timer)
      window.clearInterval(poll)
      resolve()
    }, 80)
  })
}

/**
 * 播放一次动作并等待它真正播完（监听 motionFinish）。
 * 不用固定时间间隔反复重播：长动作会被打断、短动作会不断从头开始，看起来像抽搐。
 * 返回 false 表示没播起来或被取消。
 */
async function playMotionAndWait(
  model: Live2DModelInstance,
  start: () => Promise<boolean>,
  cancelled: () => boolean,
): Promise<boolean> {
  if (cancelled()) return false
  const played = await start().catch(() => false)
  if (!played || cancelled()) return false
  const manager = getMotionManager(model)
  if (!manager || typeof manager.on !== 'function') {
    await waitCancellable(2500, cancelled)
    return !cancelled()
  }
  return new Promise<boolean>((resolve) => {
    let settled = false
    let timer = 0
    let poll = 0
    let finishListener: () => void = () => {}
    const cleanup = () => {
      if (timer) window.clearTimeout(timer)
      if (poll) window.clearInterval(poll)
      if (typeof manager.off === 'function') manager.off('motionFinish', finishListener)
      else manager.removeListener?.('motionFinish', finishListener)
    }
    const done = (result: boolean) => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    finishListener = () => done(true)
    manager.on?.('motionFinish', finishListener)
    // 兜底：少数动作可能带循环标记或模型不触发事件，避免 Promise 永远挂起
    timer = window.setTimeout(() => done(true), 20000)
    poll = window.setInterval(() => {
      if (cancelled()) done(false)
    }, 80)
  })
}

interface StatePlayback {
  start: () => Promise<boolean>
  /** 是否是持续动作（不是待机类动作），只有持续动作才值得循环 */
  loopable: boolean
}

/** 解析当前状态要播的动作：显式绑定优先，否则按默认候选动作组 */
function resolveStatePlayback(
  model: Live2DModelInstance,
  state: PetState,
  bound: BoundMotion,
): StatePlayback | null {
  if (bound.handled) {
    // 用户显式绑定的动作：模型里没有该动作时保持不动，不再偷偷退回默认候选
    const motion = bound.motion ?? ''
    if (!motion) return null
    return {
      start: () => playMotionId(model, motion).then((ok) => !!ok),
      loopable: !/idle/i.test(motion),
    }
  }
  const group = pickMotionGroup(model, MOTION_CANDIDATES[state])
  // pickMotionGroup 命中匿名组时返回 ''（有效值），只有 null 才表示没动作
  if (group == null) return null
  return {
    start: () => model.motion(group, undefined, 3).then((ok) => !!ok).catch(() => false),
    loopable: !/idle/i.test(group),
  }
}

/** 右键互动：优先使用绑定的互动动作；未绑定时用常见点击动作 */
function playInteractionMotion(model: Live2DModelInstance, bound: BoundMotion): Promise<unknown> {
  if (bound.handled) {
    if (!bound.motion) return Promise.resolve(false)
    return playMotionId(model, bound.motion)
  }
  const groups = getMotionGroups(model)
  const group =
    INTERACTION_CANDIDATES.find((name) => groups.includes(name)) ??
    groups.find((name) => !/idle/i.test(name)) ??
    (groups.includes('') ? '' : null)
  if (group == null) return Promise.resolve()

  const count = getMotionCount(model, group)
  if (count === 0) return Promise.resolve()

  // 按顺序播下一个，而不是随机：连续右键能看到不同的动作，也不会卡在同一个上
  const index = ((interactionCursor.get(model) ?? -1) + 1) % count
  interactionCursor.set(model, index)
  // 优先级 3 = FORCE：只有它能顶掉正在播的动作，默认优先级会被引擎拒绝（返回 false）
  return model.motion(group, index, 3).catch(() => false)
}

/** 随机换一个表情；expression() 内部已避开当前表情，加载失败的表情也会跳过 */
function playRandomExpression(model: Live2DModelInstance) {
  void model.expression().catch(() => false)
}

interface AiPetProps {
  size: number
  /** 浮窗打开/页面隐藏时暂停渲染，避免后台空转 */
  active: boolean
  state: PetState
  /** 每次递增播一次右键互动：跳过当前动作播下一个，并随机换一个表情 */
  interactTick?: number
  className?: string
  /** 模型实际占用的画布区域（宽高），用于对齐角标与气泡 */
  onFit?: (box: { width: number; height: number }) => void
  /** 动作绑定：助手状态 → Live2D 动作绑定（JSON：无/指定/顺序/随机） */
  motionBindings?: Partial<Record<string, string>>
  /** 预览用配置覆盖（形象工作室草稿）：不传则读账号已保存配置 */
  config?: AiAvatarConfig
  /** 试播：强制播放某个动作组（形象工作室映射页） */
  motionOverride?: string | null
  /** 试播重播令牌：变化时重新播放 motionOverride（同一个动作也能重播） */
  motionNonce?: number
  /** 暂停渲染（ticker 停掉，试播暂停用） */
  paused?: boolean
  /**
   * 指定把截图存到哪个模型名下：AI 形象列表用它离屏渲染缩略图。
   * 传了它就允许在草稿预览（config）模式下截图。
   */
  snapshotAs?: { modelId: string; entry: string } | null
  /** 递增表示强制重新截图（配置保存后刷新预览图） */
  captureTick?: number
}

/**
 * Live2D 桌宠形象。
 * 只在启用且有模型时挂载；pixi 与模型解析全部动态加载，不影响主包体积。
 * 加载中只显示占位光圈（不闪 Bot 图标），彻底失败才回退 Bot。
 */
export function AiPet({ size, active, state, className, onFit, interactTick = 0, motionBindings, config, motionOverride, motionNonce = 0, paused = false, snapshotAs, captureTick = 0 }: AiPetProps) {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const storedAvatar = useAiAvatarConfig()
  // 形象工作室预览传草稿，换模型/改参数立刻反映；正式桌宠用已保存配置
  const avatar = config ?? storedAvatar
  const preview = !!config
  /** 顺序播放的游标：每个事件各自推进 */
  const bindingCursor = useRef<Record<string, { index: number }>>({})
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
  /** 上次截图时的 captureTick：只有它变化才强制重截 */
  const lastCaptureTickRef = useRef(captureTick)
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)

  /** 解析事件绑定并取本次要播的动作；未绑定返回 handled=false，交给默认候选 */
  const resolveBound = useCallback((event: string): BoundMotion => {
    const binding = parseMotionBinding(motionBindings?.[event])
    if (!binding) return { handled: false, motion: null }
    const cursor = bindingCursor.current[event] ?? { index: 0 }
    const motion = pickBoundMotion(binding, cursor)
    bindingCursor.current[event] = cursor
    return { handled: true, motion }
  }, [motionBindings])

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
    // 预览（config）不要求 enabled：工作室里即使总开关是关的也要能看到效果
    if (!userId || (!preview && !avatar.enabled) || !avatar.modelId || !avatar.entry) return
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
        // 库内部按 glContextID 判断是否重建着色器；两个画布交替绘制时它感知不到，
        // 这里每次绘制前检查全局"最后绘制上下文"，换了就强制重建一次
        const originalRender = model._render.bind(model)
        model._render = ((renderer: Parameters<typeof originalRender>[0]) => {
          if (lastDrawContextUid !== renderer.CONTEXT_UID) {
            lastDrawContextUid = renderer.CONTEXT_UID
            ;(model as unknown as { glContextID: number }).glContextID = -1
          }
          originalRender(renderer)
        }) as typeof model._render
        app.ticker.add(() => model.update(app.ticker.deltaMS))
        // ticker 由下面的可见性 effect 按 ready/active/paused 统一启动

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
  }, [userId, avatar.enabled, avatar.modelId, avatar.entry, avatar.version, preview])

  // 尺寸 / 偏移变化：原地缩放，不重建 canvas，避免拖动滑块时反复加载模型
  useEffect(() => {
    const app = appRef.current
    const model = modelRef.current
    if (!app || !model) return
    app.renderer.resize(size, size)
    const box = fitModel(model, size, avatar.offsetX, avatar.offsetY, avatar.modelScale, avatar.aspect)
    onFitRef.current?.(box)
  }, [size, avatar.offsetX, avatar.offsetY, avatar.modelScale, avatar.aspect, ready])

  // 模型稳定显示后截一张图，供聊天记录里的助手头像 / 形象列表缩略图复用
  useEffect(() => {
    // 工作室预览用的是草稿，不能写进正式头像快照；显式传 snapshotAs 时按指定模型存图
    const modelId = snapshotAs?.modelId ?? (preview ? '' : avatar.modelId ?? '')
    const entry = snapshotAs?.entry ?? (preview ? '' : avatar.entry ?? '')
    if (!ready || !userId || !modelId || !entry) return
    // 只有 captureTick 变化（保存配置）时才强制重截，其余情况有截图就跳过
    const forced = captureTick !== lastCaptureTickRef.current
    lastCaptureTickRef.current = captureTick
    if (!forced && getPetSnapshot(userId, modelId, entry)) return
    const app = appRef.current
    if (!app) return
    // 离屏缩略图不用等太久，桌宠头像留一点动画稳定时间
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
        const dataUrl = target.toDataURL('image/png')
        setPetSnapshot(userId, modelId, entry, dataUrl)
        // 上传的模型：顺带把图回传后端，形象列表 / 下拉下次直接加载这张图
        if (!isBuiltinModelId(modelId)) {
          void live2dApi.savePreview(modelId, entry, dataUrl).catch(() => {})
        }
      } catch {
        /* 截图失败时聊天头像保持占位，不影响主流程 */
      }
    }, snapshotAs?.modelId ? 700 : 1200)
    return () => window.clearTimeout(timer)
  }, [ready, userId, preview, avatar.modelId, avatar.entry, snapshotAs?.modelId, snapshotAs?.entry, captureTick])

  // 指针跟随：把视口坐标换算到模型世界坐标，眼睛会看向鼠标
  useEffect(() => {
    if (!ready || !active) return
    if (prefersReducedMotion()) return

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

  // 可见性：浮窗打开、标签页隐藏或手动暂停时停止 ticker
  useEffect(() => {
    const app = appRef.current
    if (!app) return
    const sync = () => {
      const shouldRun = active && !paused && document.visibilityState === 'visible'
      if (shouldRun) app.ticker.start()
      else app.ticker.stop()
    }
    sync()
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [ready, active, paused])

  // 试播：强制播放指定动作（形象工作室映射页的播放按钮；#n 为匿名组第 n 个）
  useEffect(() => {
    if (!ready || !motionOverride) return
    const model = modelRef.current
    if (!model) return
    void playMotionId(model, motionOverride)
  }, [ready, motionOverride, motionNonce])

  // 右键互动：优先播绑定的互动动作；未绑定时跳过当前动作播下一个，再随机换一个表情
  useEffect(() => {
    if (!ready || interactTick === initialInteractTickRef.current) return
    const model = modelRef.current
    if (!model) return
    // 等动作真正开始后再设表情：动作启动时会把当前表情重置掉
    void playInteractionMotion(model, resolveBound('interact')).then(() => playRandomExpression(model))
  }, [ready, interactTick, resolveBound])

  // 待机时不定时随机换个表情，让桌宠看起来有反应
  useEffect(() => {
    if (!ready || !active || state !== 'idle') return
    let timer: number | undefined
    let cancelled = false
    // 12~24s 随机间隔，避免像节拍器一样规律
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (cancelled) return
        const model = modelRef.current
        if (model) playRandomExpression(model)
        schedule()
      }, 12000 + Math.random() * 12000)
    }
    schedule()
    return () => {
      cancelled = true
      if (timer) window.clearTimeout(timer)
    }
  }, [ready, active, state])

  // 角色动作跟随聊天状态：
  // 进入状态时播放一次动作；持续状态不再按固定间隔强行重播（否则看起来像抽搐）。
  // 只有「回复中」和显式绑定「循环播放」才在动作真正播完后接着播下一轮。
  useEffect(() => {
    const model = modelRef.current
    if (!ready || !model) return

    let cancelled = false
    const isCancelled = () => cancelled
    const binding = parseMotionBinding(motionBindings?.[state])
    const wantLoop = binding?.mode === 'loop' || (state === 'streaming' && binding?.mode !== 'none')

    const run = async (loop: boolean) => {
      if (cancelled) return
      const playback = resolveStatePlayback(model, state, resolveBound(state))
      if (!playback) return
      const canLoop = loop && playback.loopable
      const played = await playMotionAndWait(model, playback.start, isCancelled)
      if (cancelled) return
      if (canLoop) {
        // 动作真正播完后再留一点呼吸；没播起来（被更高优先级动作占用）稍后重试
        await waitCancellable(played ? 300 : 1200, isCancelled)
        if (!cancelled) void run(true)
      } else if (!played) {
        // 一次性动作没播起来时补播一次，避免状态切换瞬间被上一个动作挡住后完全没反应
        await waitCancellable(1200, isCancelled)
        if (!cancelled) void run(false)
      }
    }
    void run(wantLoop)
    return () => {
      cancelled = true
    }
  }, [ready, state, resolveBound, motionBindings])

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
