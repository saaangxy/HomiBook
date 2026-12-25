import { useEffect, useRef } from 'react'
import { cn } from '@/lib/utils'
import { isMotionOff } from '@/lib/motion'

export type TideTone = 'ok' | 'warn' | 'primary' | 'danger'

interface TideProgressProps {
  /** 目标百分比，可超过 100（超过时液面停在满格，文字仍显示真实百分比） */
  percent: number
  /** 语义色：ok 绿 / warn 黄 / primary 主题色 / danger 红 */
  tone?: TideTone
  /** 是否在进度条内绘制百分比文字（外部已有百分比时可关闭） */
  showLabel?: boolean
  className?: string
  ariaLabel?: string
}

const TONE_CLASS: Record<TideTone, string> = {
  ok: 'tide-tone-ok',
  warn: 'tide-tone-warn',
  primary: 'tide-tone-primary',
  danger: 'tide-tone-danger',
}

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

function withAlpha(color: string, alpha: number) {
  const match = color.match(/rgba?\(([^)]+)\)/)
  if (!match) return color
  const parts = match[1].split(/[,\s/]+/).filter(Boolean).map(Number)
  if (parts.length < 3 || parts.some(Number.isNaN)) return color
  return `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${alpha})`
}

/**
 * 横向潮汐进度（UI Moments Tide Progress · MIT）。
 * 液面沿水平方向从左向右推进，前沿是前后两层竖向波浪，带弹簧与惯性倾斜；
 * 百分比文字在液面覆盖处自动反色。
 */
export function TideProgress({ percent, tone = 'primary', showLabel = true, className, ariaLabel }: TideProgressProps) {
  const rootRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const colorProbeRef = useRef<HTMLSpanElement>(null)
  const onProbeRef = useRef<HTMLSpanElement>(null)

  const targetRef = useRef(clamp01(percent / 100))
  const displayRef = useRef(percent)
  const levelRef = useRef(0)
  const velocityRef = useRef(0)
  const sloshRef = useRef(0.02)
  const phaseRef = useRef(0)
  const lastTimeRef = useRef(0)

  const colorsRef = useRef({ main: '#888888', soft: 'rgba(136,136,136,0.22)', on: '#ffffff', ink: '#666666' })
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 })

  useEffect(() => {
    const root = rootRef.current
    const canvas = canvasRef.current
    if (!root || !canvas) return
    const context = canvas.getContext('2d')
    if (!context) return

    targetRef.current = clamp01(percent / 100)
    displayRef.current = percent
    sloshRef.current = Math.min(0.1, sloshRef.current + 0.03)

    let frame = 0
    let visible = true
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
    const motionBlocked = () => motionQuery.matches || isMotionOff()

    const readColors = () => {
      const colorProbe = colorProbeRef.current
      const onProbe = onProbeRef.current
      if (!colorProbe || !onProbe) return
      const main = getComputedStyle(colorProbe).color
      const on = getComputedStyle(onProbe).color
      const ink = getComputedStyle(root).color
      colorsRef.current = { main, on, ink, soft: withAlpha(main, 0.22) }
    }

    const draw = () => {
      const { w, h, dpr } = sizeRef.current
      if (!w || !h) return
      const colors = colorsRef.current
      const level = clamp01(levelRef.current)
      const extreme = level <= 0.002 || level >= 0.998
      const slosh = sloshRef.current
      const amplitude = extreme ? 0 : Math.min(h * 0.28, h * 4.5 * slosh)
      const tilt = Math.max(-0.25, Math.min(0.25, velocityRef.current * 0.5))
      const tiltDim = h * 0.9
      const baseX = w * level
      const phase = phaseRef.current

      context.setTransform(dpr, 0, 0, dpr, 0, 0)
      context.clearRect(0, 0, w, h)

      // 文字先画一层未填充态颜色，液面覆盖的部分再用反色重画
      const label = `${Math.round(displayRef.current)}%`
      const baseFont = Math.max(10, Math.round(h * 0.42))
      const fontSize = label.length > 4 ? Math.max(9, baseFont - 1) : baseFont
      const fontFamily = getComputedStyle(document.body).fontFamily || 'sans-serif'
      context.font = `600 ${fontSize}px ${fontFamily}`
      context.textAlign = 'center'
      context.textBaseline = 'middle'
      const labelX = w / 2
      const labelY = h / 2 + 0.5
      if (showLabel) {
        context.fillStyle = colors.ink
        context.fillText(label, labelX, labelY)
      }

      // 竖向波浪前沿：x 随高度 t 起伏
      const surface = (offset: number, amp: number, tiltValue: number) => {
        context.beginPath()
        context.moveTo(0, 0)
        const steps = Math.max(24, Math.ceil(h / 2))
        for (let i = 0; i <= steps; i++) {
          const t = i / steps
          const x =
            baseX +
            Math.sin(t * Math.PI * 2.2 + phase + offset) * amp +
            (t - 0.5) * tiltValue * tiltDim
          context.lineTo(x, t * h)
        }
        context.lineTo(0, h)
        context.closePath()
      }

      // 后浪
      surface(1.6, amplitude * 0.8, -tilt * 0.6)
      context.fillStyle = colors.soft
      context.fill()

      // 前浪
      surface(0, amplitude, tilt)
      context.fillStyle = colors.main
      context.fill()
      if (showLabel) {
        context.save()
        context.clip()
        context.fillStyle = colors.on
        context.fillText(label, labelX, labelY)
        context.restore()
      }
    }

    const resize = () => {
      const rect = canvas.getBoundingClientRect()
      const w = Math.max(1, rect.width)
      const h = Math.max(1, rect.height)
      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr)
        canvas.height = Math.round(h * dpr)
      }
      sizeRef.current = { w, h, dpr }
      draw()
    }

    const snap = () => {
      levelRef.current = targetRef.current
      velocityRef.current = 0
      sloshRef.current = 0.016
    }

    const tick = (now: number) => {
      frame = 0
      const last = lastTimeRef.current || now
      const dt = Math.min(0.034, (now - last) / 1000 || 0.016)
      lastTimeRef.current = now
      const target = targetRef.current
      const acceleration = 46 * (target - levelRef.current) - 10.5 * velocityRef.current
      velocityRef.current += acceleration * dt
      levelRef.current = clamp01(levelRef.current + velocityRef.current * dt)
      sloshRef.current +=
        (0.016 + Math.min(0.09, Math.abs(velocityRef.current) * 0.22) - sloshRef.current) *
        Math.min(1, dt * 3.2)
      phaseRef.current += dt * (2.2 + Math.abs(velocityRef.current) * 6)
      draw()
      if (visible && !document.hidden && !motionBlocked()) {
        frame = requestAnimationFrame(tick)
      }
    }

    const stopLoop = () => {
      if (frame) {
        cancelAnimationFrame(frame)
        frame = 0
      }
    }

    const startLoop = () => {
      if (frame) return
      if (motionBlocked()) {
        snap()
        draw()
        return
      }
      if (!visible || document.hidden) {
        draw()
        return
      }
      lastTimeRef.current = 0
      frame = requestAnimationFrame(tick)
    }

    const onMotionChange = () => {
      stopLoop()
      startLoop()
    }
    const onVisibility = () => {
      if (document.hidden) stopLoop()
      else startLoop()
    }

    readColors()
    resize()

    const resizeObserver = new ResizeObserver(() => resize())
    resizeObserver.observe(root)
    const intersectionObserver = new IntersectionObserver(
      (entries) => {
        visible = entries[0]?.isIntersecting ?? true
        if (visible) startLoop()
        else stopLoop()
      },
      { threshold: 0.01 },
    )
    intersectionObserver.observe(root)

    const mutationObserver = new MutationObserver(() => {
      readColors()
      stopLoop()
      startLoop()
    })
    mutationObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-motion'],
    })

    document.addEventListener('visibilitychange', onVisibility)
    motionQuery.addEventListener('change', onMotionChange)
    document.fonts?.ready.then(() => draw()).catch(() => {})

    startLoop()

    return () => {
      stopLoop()
      resizeObserver.disconnect()
      intersectionObserver.disconnect()
      mutationObserver.disconnect()
      document.removeEventListener('visibilitychange', onVisibility)
      motionQuery.removeEventListener('change', onMotionChange)
    }
  }, [percent, tone, showLabel])

  return (
    <div
      ref={rootRef}
      role="progressbar"
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.min(100, Math.max(0, Math.round(percent)))}
      aria-valuetext={`${Math.round(percent)}%`}
      className={cn('tide-progress', TONE_CLASS[tone], className)}
    >
      <canvas ref={canvasRef} aria-hidden="true" />
      <span ref={colorProbeRef} className="tide-progress-probe tide-progress-color-probe" aria-hidden="true" />
      <span ref={onProbeRef} className="tide-progress-probe tide-progress-on-probe" aria-hidden="true" />
    </div>
  )
}
