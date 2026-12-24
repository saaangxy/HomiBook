import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface StrokeCheckboxProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  children?: ReactNode
  className?: string
  ariaLabel?: string
}

/** 划线勾选框：对勾描边 + 弹入（UI Moments Stroke Checklist · MIT） */
export function StrokeCheckbox({ checked, onChange, disabled, children, className, ariaLabel }: StrokeCheckboxProps) {
  return (
    <label className={cn('um-check', className)}>
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        disabled={disabled}
        aria-label={ariaLabel}
      />
      <span className="um-check-box" aria-hidden="true">
        <svg viewBox="0 0 16 16">
          <path d="M3.5 8.5l3 3 6-7" />
        </svg>
      </span>
      {children ? <span className="um-check-text">{children}</span> : null}
    </label>
  )
}
