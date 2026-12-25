import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type KeyboardEvent } from 'react'
import { Trash2 } from 'lucide-react'
import { AlertDialogAction } from '@/components/ui/alert-dialog'
import { cn } from '@/lib/utils'
import { prefersReducedMotion } from '@/lib/motion'

interface HoldConfirmButtonProps {
  /** 长按完成后执行 */
  onConfirm: () => void
  /** 按钮文案，默认「删除」；实际显示为「按住删除」 */
  children?: string
  className?: string
  disabled?: boolean
  /** 长按时长（毫秒） */
  holdMs?: number
}

/**
 * 破坏性操作的长按确认按钮（UI Moments Hold to Confirm · MIT）。
 * 内部使用 AlertDialogAction：短按只取消进度不关闭弹窗，长按完成后触发 confirm 并关闭弹窗。
 */
export function HoldConfirmButton({
  onConfirm,
  children = '删除',
  className,
  disabled,
  holdMs = 1100,
}: HoldConfirmButtonProps) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const fillRef = useRef<HTMLSpanElement>(null)
  const timerRef = useRef<number | null>(null)
  const animRef = useRef<Animation | null>(null)
  const holdingRef = useRef(false)
  const doneRef = useRef(false)
  const confirmRef = useRef(false)
  const [holding, setHolding] = useState(false)
  const [done, setDone] = useState(false)
  const [fullWidth, setFullWidth] = useState<number | null>(null)

  const motionEnabled = () =>
    typeof window !== 'undefined' && !prefersReducedMotion()

  const cancelAnim = () => {
    animRef.current?.cancel()
    animRef.current = null
  }

  useLayoutEffect(() => {
    if (!done && buttonRef.current && fullWidth === null) {
      setFullWidth(buttonRef.current.offsetWidth)
    }
  }, [done, fullWidth])

  useEffect(() => () => {
    if (timerRef.current) window.clearTimeout(timerRef.current)
    cancelAnim()
  }, [])

  const start = () => {
    if (disabled || doneRef.current || holdingRef.current) return
    holdingRef.current = true
    setHolding(true)
    const fill = fillRef.current
    if (fill) {
      if (motionEnabled() && typeof fill.animate === 'function') {
        cancelAnim()
        animRef.current = fill.animate(
          [{ transform: 'scaleX(0)' }, { transform: 'scaleX(1)' }],
          { duration: holdMs, easing: 'cubic-bezier(.45,0,.6,1)', fill: 'forwards' },
        )
      } else {
        fill.style.transform = 'scaleX(1)'
      }
    }
    timerRef.current = window.setTimeout(finish, holdMs)
  }

  const release = () => {
    if (!holdingRef.current) return
    holdingRef.current = false
    setHolding(false)
    if (timerRef.current) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
    cancelAnim()
    const fill = fillRef.current
    if (fill) {
      if (motionEnabled() && typeof fill.animate === 'function') {
        fill.animate(
          [{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }],
          { duration: 180, easing: 'ease-out', fill: 'forwards' },
        )
      } else {
        fill.style.transform = 'scaleX(0)'
      }
    }
  }

  const finish = () => {
    if (!holdingRef.current) return
    holdingRef.current = false
    timerRef.current = null
    setHolding(false)
    cancelAnim()
    if (fillRef.current) fillRef.current.style.transform = 'scaleX(1)'
    doneRef.current = true
    setDone(true)
    confirmRef.current = true
    buttonRef.current?.click()
  }

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (confirmRef.current) {
      confirmRef.current = false
      onConfirm()
      return
    }
    // 短按不确认，同时阻止 Radix AlertDialogAction 自动关闭弹窗
    e.preventDefault()
    e.stopPropagation()
  }

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return
    try {
      e.currentTarget.setPointerCapture(e.pointerId)
    } catch {
      // ignore
    }
    start()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== ' ' && e.key !== 'Enter') return
    e.preventDefault()
    if (!e.repeat) start()
  }

  const handleKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === ' ' || e.key === 'Enter') release()
  }

  return (
    <AlertDialogAction
      ref={buttonRef}
      type="button"
      className={cn('hold-confirm-btn', className)}
      style={fullWidth !== null ? { width: done ? 42 : fullWidth } : undefined}
      data-holding={holding ? '' : undefined}
      data-done={done ? '' : undefined}
      disabled={disabled}
      aria-label={`按住确认${children}`}
      title={`按住 ${Math.round(holdMs / 1000 * 10) / 10} 秒确认`}
      onClick={handleClick}
      onPointerDown={handlePointerDown}
      onPointerUp={release}
      onPointerCancel={release}
      onLostPointerCapture={release}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onBlur={release}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span ref={fillRef} className="hold-confirm-fill" aria-hidden="true" />
      <span className="hold-confirm-label">
        <Trash2 size={14} aria-hidden="true" />
        按住{children}
      </span>
      <svg className="hold-confirm-check" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M5 12.5l4.5 4.5L19 7.5" />
      </svg>
    </AlertDialogAction>
  )
}
