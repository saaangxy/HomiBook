import { useEffect, useMemo, useRef, useState } from 'react'
import { PetX } from '@petx/react'
import '@petx/react/styles.css'
import type { PetxPack } from '@/stores/petx-packs'
import { PET_STATE_ANIMATION, parseMotionBinding, pickBoundMotion, type PetState } from '@/lib/pet-animations'

/** 单帧比例：192 × 208 */
const FRAME_RATIO = 208 / 192

/**
 * 循环动作：待机、行走、奔跑/等待这类持续循环动作整段循环。
 * 其余动作（思考 review / 招手 / 跳跃 / 出错 等）只播一轮，停在最后一帧等状态切走，
 * 避免同一状态持续期间反复从头播放看起来像抽搐。
 */
const LOOPING_ACTIONS = new Set(['idle', 'waiting', 'running', 'runningLeft', 'runningRight'])

/** 包内没写动作表时的默认帧数（与 @petx 默认表一致） */
const DEFAULT_FRAMES: Record<string, number> = {
  idle: 6,
  runningRight: 8,
  runningLeft: 8,
  waving: 4,
  jumping: 5,
  failed: 8,
  waiting: 6,
  running: 6,
  review: 6,
}

const DEFAULT_FRAME_INTERVAL = 140

interface PetXPetProps {
  pack: PetxPack
  /** 展示宽度（px），高度按帧比例计算 */
  size: number
  /** 是否继续播放（弹窗遮挡/页面隐藏时暂停） */
  active: boolean
  /** 助手状态 */
  state: PetState
  /** 强制播放某个动作（形象工作室试播）；传入后忽略 state，并持续循环 */
  animation?: string
  frameInterval?: number
  /** V2 精灵图是否跟随鼠标 */
  lookDirection?: boolean
  /** 动作绑定：助手状态 → 精灵图动作行（覆盖默认映射） */
  bindings?: Partial<Record<string, string>>
  /** 自主活动中的行走方向：优先播行走动作 */
  moveDirection?: 'left' | 'right' | null
  /** 每次递增播放一次互动动作（右键 / 长按） */
  interactTick?: number
  /** 校准：帧内裁切边界与位移（百分比），左右 0~100、上下 0~100、偏移 -100~100 */
  calib?: {
    left: number
    right: number
    top: number
    bottom: number
    /** 脚底基线：校准光圈里那条横线，标出角色站立位置 */
    foot?: number
    offsetX: number
    offsetY: number
  }
  /** 显示校准光圈：在裁切后的视口上画可视区域边框与脚底基线（工作室预览用） */
  showGuides?: boolean
  className?: string
  /** 精灵图实际占用区域（宽高），供父组件对齐角标与气泡 */
  onFit?: (box: { width: number; height: number }) => void
}

/**
 * PetX 精灵图桌宠（Codex pet 规格）。
 *
 * 播放完全由这里驱动（给 PetX 传受控的 frame），因为库自带的计时器是无脑循环：
 * 招手 / 跳跃会一直重播，也没法区分「走完一轮就停」的动作。这里的顺序是：
 *   试播指定 > 右键互动（一次性） > 行走 > 事件绑定 > 状态默认，
 * 循环动作整段循环，一次性动作播完停在最后一帧。
 */
export function PetXPet({
  pack,
  size,
  active,
  state,
  animation,
  frameInterval,
  lookDirection = true,
  bindings,
  moveDirection,
  interactTick,
  calib,
  showGuides,
  className,
  onFit,
}: PetXPetProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const [look, setLook] = useState<{ x: number; y: number } | undefined>(undefined)
  /** 顺序播放的游标：每个事件各自推进 */
  const bindingCursor = useRef<Record<string, { index: number }>>({})
  /** 当前状态按绑定取到的动作（null = 该状态没绑动作） */
  const [boundMotion, setBoundMotion] = useState<string | null>(null)
  const [frame, setFrame] = useState(0)
  /** 帧游标 ref：供动画循环读取，避免切换方向时被重置回第 0 帧 */
  const frameRef = useRef(0)
  const prevActionRef = useRef<string | null>(null)

  // 状态变化时解析绑定：顺序播放推进游标、随机播放重新抽；循环播放按固定节奏换下一个
  useEffect(() => {
    const cursor = bindingCursor.current[state] ?? { index: 0 }
    const binding = parseMotionBinding(bindings?.[state])
    const motion = binding ? pickBoundMotion(binding, cursor) : null
    bindingCursor.current[state] = cursor
    setBoundMotion(motion)
    if (binding?.mode !== 'loop') return
    const timer = window.setInterval(() => {
      const next = pickBoundMotion(binding, cursor)
      bindingCursor.current[state] = cursor
      if (next) setBoundMotion(next)
    }, 1700)
    return () => window.clearInterval(timer)
  }, [state, bindings])

  /** 右键互动：取绑定动作播一次（默认跳跃） */
  const interactAction = useMemo(() => {
    if (!active || !interactTick) return null
    const binding = parseMotionBinding(bindings?.interact)
    return (binding ? pickBoundMotion(binding, { index: 0 }) : null) ?? 'jumping'
  }, [interactTick, active, bindings])
  /** 已经播完的那一次互动（tick 相等就表示该回落了） */
  const [expiredTick, setExpiredTick] = useState(0)
  const onceAction = interactAction && (interactTick ?? 0) > expiredTick ? interactAction : null

  useEffect(() => {
    const tick = interactTick ?? 0
    if (!onceAction || !tick) return
    const total = Math.max(1, pack.animations?.[onceAction]?.frames ?? DEFAULT_FRAMES[onceAction] ?? 6)
    const ms = Math.max(40, frameInterval ?? DEFAULT_FRAME_INTERVAL) * total
    const timer = window.setTimeout(() => setExpiredTick(tick), ms)
    return () => window.clearTimeout(timer)
  }, [onceAction, interactTick, pack.animations, frameInterval])

  const walkAction =
    moveDirection === 'left' ? 'runningLeft' : moveDirection === 'right' ? 'runningRight' : null

  /** 本轮要播的动作：试播 > 互动 > 行走 > 绑定 > 状态默认 */
  const action = animation ?? onceAction ?? walkAction ?? boundMotion ?? PET_STATE_ANIMATION[state]

  const spec = pack.animations?.[action]
  const frames = Math.max(1, spec?.frames ?? DEFAULT_FRAMES[action] ?? 6)
  const interval = Math.max(40, frameInterval ?? DEFAULT_FRAME_INTERVAL)
  /** 试播时一直循环，方便在工作室里看动作；其余按动作类型决定 */
  const looping = !!animation || LOOPING_ACTIONS.has(action)

  // 换动作时从头播；仅左右换向（runningLeft ↔ runningRight）时保持当前步态相位，避免腿部动作抽搐
  useEffect(() => {
    const prev = prevActionRef.current
    prevActionRef.current = action
    const turning =
      (prev === 'runningLeft' && action === 'runningRight') ||
      (prev === 'runningRight' && action === 'runningLeft')
    const next = turning ? frameRef.current % frames : 0
    frameRef.current = next
    setFrame(next)
  }, [action, frames])

  // 自己推进帧：一次性动作播到最后一帧就停住，循环动作回到第 0 帧
  useEffect(() => {
    if (!active || frames < 2) return
    let raf = 0
    let last = 0
    const tick = (now: number) => {
      if (!last) last = now
      const elapsed = now - last
      if (elapsed < interval) {
        raf = requestAnimationFrame(tick)
        return
      }
      last += Math.floor(elapsed / interval) * interval
      let next = frameRef.current + 1
      if (next >= frames) {
        if (!looping) return
        next = 0
      }
      frameRef.current = next
      setFrame(next)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [active, frames, interval, looping, action])

  // 校准：按帧内 left~right / top~bottom 裁出可视框；只裁剪，不缩放角色本身
  const calibLeft = Math.min(95, Math.max(0, calib?.left ?? 0))
  const calibRight = Math.min(100, Math.max(calibLeft + 5, calib?.right ?? 100))
  const calibTop = Math.min(95, Math.max(0, calib?.top ?? 0))
  const calibBottomRaw = Math.min(100, Math.max(calibTop + 5, calib?.bottom ?? 100))
  /** 脚底基线：角色脚底在帧内的位置；小于下边界时把脚下空白裁掉，让脚底贴着盒子底部/平台 */
  const footPct = Math.min(100, Math.max(0, calib?.foot ?? 100))
  const calibBottom = Math.min(calibBottomRaw, Math.max(calibTop + 5, footPct))
  /** 可视区域占整帧的比例 */
  const cropW = Math.max(0.05, (calibRight - calibLeft) / 100)
  const cropH = Math.max(0.05, (calibBottom - calibTop) / 100)
  const offsetX = calib?.offsetX ?? 0
  const offsetY = calib?.offsetY ?? 0
  const cropped = cropW < 0.999 || cropH < 0.999 || offsetX !== 0 || offsetY !== 0
  /** 精灵帧原始尺寸：角色始终按这个尺寸渲染，校准只改变裁剪窗口 */
  const frameWidth = size
  const frameHeight = size * FRAME_RATIO
  /** 裁剪后的可视区域尺寸 */
  const boxWidth = Math.max(1, frameWidth * cropW)
  const boxHeight = Math.max(1, frameHeight * cropH)
  /** 帧内百分比 → 裁切后视口内的百分比（校准光圈的脚底基线按裁切后的视口换算） */
  const mapY = (framePct: number) => ((framePct - calibTop) / (calibBottom - calibTop)) * 100

  // 桌宠区域随尺寸/校准变化：把实际占用区域报给父组件（角标/气泡据此定位）
  useEffect(() => {
    onFit?.({ width: boxWidth, height: boxHeight })
  }, [boxWidth, boxHeight, onFit])

  // V2 视线：只在待机时跟随鼠标，走路/互动/试播时保持当前动作不被视线覆盖
  const lookNeeded = lookDirection && pack.spriteVersionNumber === 2 && active && !walkAction && !onceAction && !animation && action === 'idle'
  /** 最近一次鼠标位置：自由活动停下待机时按当前鼠标方向立刻看过去，不必等鼠标再次移动 */
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    if (!active) return
    const onPointer = (event: PointerEvent) => {
      pointerRef.current = { x: event.clientX, y: event.clientY }
    }
    window.addEventListener('pointermove', onPointer, { passive: true })
    return () => window.removeEventListener('pointermove', onPointer)
  }, [active])
  /** 视线原点：裁切后视口中心 */
  const originX = 0.5
  const originY = 0.5
  useEffect(() => {
    if (!lookNeeded) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLook(undefined)
      return
    }
    let raf = 0
    let last = { x: 0, y: 0 }
    const apply = (clientX: number, clientY: number) => {
      const el = wrapRef.current
      if (!el) return
      const rect = el.getBoundingClientRect()
      if (!rect.width || !rect.height) return
      const dx = clientX - (rect.left + rect.width * originX)
      const dy = clientY - (rect.top + rect.height * originY)
      const len = Math.hypot(dx, dy)
      if (len < 24) {
        // 贴近原点：交给死区，保持当前动作
        return
      }
      const next = { x: dx / len, y: dy / len }
      if (Math.abs(next.x - last.x) < 0.02 && Math.abs(next.y - last.y) < 0.02) return
      last = next
      setLook(next)
    }
    const initial = pointerRef.current
    if (initial) {
      raf = requestAnimationFrame(() => {
        raf = 0
        apply(initial.x, initial.y)
      })
    }
    const onMove = (event: PointerEvent) => {
      if (raf) return
      raf = requestAnimationFrame(() => {
        raf = 0
        apply(event.clientX, event.clientY)
      })
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => {
      window.removeEventListener('pointermove', onMove)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [lookNeeded, originX, originY])

  const effectiveLook = lookNeeded ? look : undefined
  // 视线跟随生效时，帧由角落网格决定，交回库自己算
  const controlledFrame = effectiveLook ? undefined : frame

  const petSprite = (width: number) => (
    <PetX
      src={pack.url}
      animation={action}
      animations={pack.animations}
      spriteVersionNumber={pack.spriteVersionNumber}
      frameInterval={interval}
      frame={controlledFrame}
      playing={active}
      size={width}
      lookDirection={effectiveLook}
      lookDeadzone={0.25}
    />
  )

  return (
    <div
      ref={wrapRef}
      className={className}
      style={{ position: 'relative', width: boxWidth, height: boxHeight, overflow: 'hidden' }}
    >
      {!cropped ? (
        petSprite(size)
      ) : (
        <div
          style={{
            position: 'absolute',
            width: frameWidth,
            height: frameHeight,
            lineHeight: 0,
            // 保持原尺寸，只把裁剪窗口左上角对齐到帧内边界，偏移量按帧尺寸换算成像素
            left: (offsetX / 100) * frameWidth - (calibLeft / 100) * frameWidth,
            top: (offsetY / 100) * frameHeight - (calibTop / 100) * frameHeight,
          }}
        >
          {petSprite(size)}
        </div>
      )}

      {/* 校准光圈：可视区域边框 + 脚底基线（只在工作室预览里显示） */}
      {showGuides && (
        <>
          <span className="pointer-events-none absolute inset-0 rounded-sm border border-dashed border-primary" />
          {(() => {
            const footY = mapY(footPct)
            if (footY < 0 || footY > 100) return null
            return (
              <span
                className="pointer-events-none absolute left-0 right-0 border-t border-primary/70"
                style={{ top: `${footY}%` }}
              />
            )
          })()}
        </>
      )}
    </div>
  )
}
