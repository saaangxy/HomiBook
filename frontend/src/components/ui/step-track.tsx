import type { CSSProperties } from 'react'
import { cn } from '@/lib/utils'

interface StepTrackProps {
  steps: string[]
  /** 当前步骤下标（0 起） */
  current: number
  className?: string
}

/** 步骤进度轨道（UI Moments Step Track · MIT） */
export function StepTrack({ steps, current, className }: StepTrackProps) {
  const total = steps.length
  const index = Math.min(Math.max(current, 0), Math.max(total - 1, 0))
  const inset = total > 0 ? 100 / (total * 2) : 0
  const span = total > 0 ? 100 - 100 / total : 0
  const fill = total > 1 ? span * (index / (total - 1)) : 0

  return (
    <div
      className={cn('um-steps', className)}
      role="progressbar"
      aria-label="步骤进度"
      aria-valuemin={1}
      aria-valuemax={total}
      aria-valuenow={index + 1}
      aria-valuetext={`第 ${index + 1} 步，共 ${total} 步：${steps[index] ?? ''}`}
      style={
        {
          '--um-steps-inset': `${inset}%`,
          '--um-steps-span': `${span}%`,
          '--um-steps-fill': `${fill}%`,
        } as CSSProperties
      }
    >
      <div className="um-steps-track">
        <span className="um-steps-line" aria-hidden="true" />
        {steps.map((label, i) => (
          <div
            key={label}
            className="um-step"
            data-on={i <= index ? '' : undefined}
            data-current={i === index ? '' : undefined}
          >
            <i aria-hidden="true" />
            <span className="um-step-label">{label}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
