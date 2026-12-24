import type { CSSProperties } from 'react'
import { cn } from '@/lib/utils'

/** AI 思考等待指示：呼吸球（UI Moments 原创动效 · MIT） */
export function BreathOrb({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <span
      className={cn('breath-orb', className)}
      style={{ '--orb-size': `${size}px` } as CSSProperties}
      aria-hidden="true"
    >
      <span className="ring-2" />
      <span className="ring" />
      <span className="core" />
    </span>
  )
}
