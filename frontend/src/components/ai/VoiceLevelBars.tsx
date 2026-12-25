import { useEffect, useRef } from 'react'

// 语音输入音量条动效：多根竖条按输入电平实时跳动（中间高、两侧低），
// 叠加参考 UI Moments「level bars」（MIT）的关键帧 0.25 → 1 → 0.5 → 0.25 与错峰相位。

/** 相邻条形的相位差（黄金比例，让每根条错开起伏） */
const DELAY_STEP = 0.6180339887

/** 参考关键帧：0% 0.25 → 30% 1 → 60% 0.5 → 100% 0.25 */
function keyframePulse(p: number): number {
  if (p < 0.3) return 0.25 + (p / 0.3) * 0.75
  if (p < 0.6) return 1 - ((p - 0.3) / 0.3) * 0.5
  return 0.5 - ((p - 0.6) / 0.4) * 0.25
}

/** 某根条在整体波形中的权重：中心 1，边缘 0.35 */
function barWeight(index: number, count: number): number {
  if (count <= 1) return 1
  const k = Math.abs(index - (count - 1) / 2) / ((count - 1) / 2)
  return 0.35 + 0.65 * Math.cos((k * Math.PI) / 2)
}

export function VoiceLevelBars({
  bars = 27,
  height = 36,
  barWidth = 4,
  gap = 3,
  speed = 1.2,
  color = 'currentColor',
  getLevel,
}: {
  /** 条形数量 */
  bars?: number
  /** 条形最大高度（也是容器高度） */
  height?: number
  barWidth?: number
  gap?: number
  /** 起伏周期（秒） */
  speed?: number
  color?: string
  /** 实时输入电平读取函数（0~1）；未传或返回 0 时只有轻微脉动 */
  getLevel?: () => number
}) {
  const barsRef = useRef<Array<HTMLSpanElement | null>>([])
  const getLevelRef = useRef(getLevel)

  useEffect(() => {
    getLevelRef.current = getLevel
  }, [getLevel])

  // rAF 直接改 DOM transform，不触发 React 重渲染
  useEffect(() => {
    let raf = 0
    let amp = 0
    const start = performance.now()
    const reduced = typeof window !== 'undefined'
      && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const weights = Array.from({ length: bars }, (_, i) => barWeight(i, bars))

    const tick = (now: number) => {
      const raw = Math.max(0, Math.min(1, getLevelRef.current ? getLevelRef.current() : 0))
      // 快起慢落，避免波形抖动过于生硬
      amp += (raw - amp) * (raw > amp ? 0.35 : 0.12)
      const t = reduced ? 0.25 : ((now - start) / 1000 / speed) % 1
      for (let i = 0; i < bars; i++) {
        const el = barsRef.current[i]
        if (!el) continue
        const phase = (t + ((i * DELAY_STEP) % 1)) % 1
        const pulse = reduced ? 0.7 : keyframePulse(phase)
        const weight = weights[i]
        // 静音时也保留中间高两侧低的轮廓；有声音时按输入电平放大，最大 1
        const base = (0.12 + 0.22 * weight) * (0.72 + 0.28 * pulse)
        const scale = base + amp * pulse * weight * 0.6
        el.style.transform = `scaleY(${Math.min(1, Math.max(0.06, scale)).toFixed(3)})`
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [bars, speed])

  return (
    <span
      role="status"
      aria-label="正在输入语音"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        gap,
        height,
        color,
        flexShrink: 0,
      }}
    >
      {Array.from({ length: bars }, (_, i) => (
        <span
          key={i}
          ref={(el) => { barsRef.current[i] = el }}
          style={{
            display: 'block',
            width: barWidth,
            height,
            borderRadius: 100,
            background: 'currentColor',
            opacity: Math.min(1, 0.45 + 0.65 * barWeight(i, bars)),
            transform: 'scaleY(0.18)',
            transformOrigin: 'center',
            willChange: 'transform',
          }}
        />
      ))}
    </span>
  )
}