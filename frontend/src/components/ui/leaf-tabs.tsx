import { useLayoutEffect, useRef, type CSSProperties, type KeyboardEvent } from 'react'
import { cn } from '@/lib/utils'
import { prefersReducedMotion } from '@/lib/motion'

export interface LeafTabOption {
  value: string
  label: string
}

interface LeafTabsProps {
  options: LeafTabOption[]
  value: string
  onChange: (value: string) => void
  ariaLabel?: string
  className?: string
}

/** 翻页标签：选中叶片滑动 + 翻转（UI Moments Leaf Tabs · MIT） */
export function LeafTabs({ options, value, onChange, ariaLabel, className }: LeafTabsProps) {
  const index = Math.max(0, options.findIndex((o) => o.value === value))
  const leafRef = useRef<HTMLSpanElement>(null)
  const prevIndex = useRef(index)
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([])

  useLayoutEffect(() => {
    const leaf = leafRef.current
    if (!leaf) return
    const from = prevIndex.current
    prevIndex.current = index
    if (from === index) return
    if (typeof leaf.animate !== 'function') return
    if (prefersReducedMotion()) return
    const pct = (n: number) => `${n * 100}%`
    const turn = index > from ? -180 : 180
    leaf.animate(
      [
        { transform: `translateX(${pct(from)}) rotateY(0deg)` },
        {
          transform: `translateX(${pct((from + index) / 2)}) translateZ(14px) rotateY(${turn / 2}deg) scaleY(1.08)`,
          offset: 0.5,
        },
        { transform: `translateX(${pct(index)}) rotateY(${turn}deg)` },
      ],
      { duration: 460, easing: 'cubic-bezier(.45,.05,.25,1)' },
    )
  }, [index])

  const select = (next: number, focus = false) => {
    const clamped = (next + options.length) % options.length
    if (clamped !== index) onChange(options[clamped].value)
    if (focus) buttonRefs.current[clamped]?.focus()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    const last = options.length - 1
    let next: number | undefined
    if (e.key === 'ArrowRight') next = index + 1
    else if (e.key === 'ArrowLeft') next = index - 1
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = last
    if (next === undefined) return
    e.preventDefault()
    select(next, true)
  }

  return (
    <div
      className={cn('leaf-tabs', className)}
      role="tablist"
      aria-label={ariaLabel}
      style={{ '--leaf-count': options.length, '--leaf-index': index } as CSSProperties}
    >
      <span ref={leafRef} className="leaf-tab-leaf" aria-hidden="true" />
      {options.map((opt, i) => (
        <button
          key={opt.value}
          ref={(el) => { buttonRefs.current[i] = el }}
          type="button"
          role="tab"
          aria-selected={i === index}
          tabIndex={i === index ? 0 : -1}
          onClick={() => select(i)}
          onKeyDown={handleKeyDown}
        >
          {opt.label}
        </button>
      ))}
    </div>
  )
}
