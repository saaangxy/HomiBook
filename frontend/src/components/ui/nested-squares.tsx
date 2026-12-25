import type { CSSProperties } from 'react'
import { cn } from '@/lib/utils'

/** AI 思考等待指示：回字（Nested Squares，UI Moments 原创加载动效 · MIT） */
export function NestedSquares({
  size = 22,
  color,
  speed = 2.9,
  className,
}: {
  size?: number
  color?: string
  /** 单个方框完成一轮扩张的秒数 */
  speed?: number
  className?: string
}) {
  return (
    <span
      className={cn('nested-squares', className)}
      style={
        {
          '--ns-size': `${size}px`,
          '--ns-period': `${speed}s`,
          ...(color ? { '--ns-color': color } : {}),
        } as CSSProperties
      }
      aria-hidden="true"
    >
      <span className="ns-box ns-box-1" />
      <span className="ns-box ns-box-2" />
      <span className="ns-box ns-box-3" />
    </span>
  )
}
