import type { LucideIcon } from 'lucide-react'
import { useThemeContext } from '@/components/ThemeProvider'

/** 主题功能图标：iconSet 命中时用主题像素图标替换内置 lucide 图标 */
export function ThemeIcon({
  name,
  size = 16,
  className,
  fallback: Fallback,
  strokeWidth,
}: {
  name: string
  size?: number
  className?: string
  fallback: LucideIcon
  strokeWidth?: number
}) {
  const { theme } = useThemeContext()
  const src = theme.slots?.iconSet?.[name]
  if (src) {
    return (
      <img
        src={src}
        alt=""
        width={size}
        height={size}
        className={className}
        style={{ objectFit: 'contain', imageRendering: 'pixelated', display: 'inline-block' }}
      />
    )
  }
  return <Fallback size={size} className={className} strokeWidth={strokeWidth} />
}
