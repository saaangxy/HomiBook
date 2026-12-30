import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useThemeContext, type ThemeRevealOrigin } from '@/components/ThemeProvider'
import type { Theme } from '@/themes'
import { Monitor, Check } from 'lucide-react'
import { cn } from '@/lib/utils'

interface ThemeSelectorProps {
  /** 是否显示"跟随系统"选项 */
  showSystem?: boolean
  /** 紧凑模式：小尺寸，适合弹窗 */
  compact?: boolean
  /** 受控模式：外部指定选中值 */
  value?: string
  /** 受控模式：外部 onChange（第二个参数为触发按钮中心坐标，用于主题揭示动画） */
  onChange?: (id: string, origin?: ThemeRevealOrigin) => void
  /** 是否包含个人自定义主题（管理员设置全局默认主题时应传 false） */
  personal?: boolean
}

/** 主题变量 "H S% L%" → css hsl() */
const hsl = (value?: string) => (value ? `hsl(${value})` : undefined)

/** 主题预览小样：底色 + 侧栏 + 卡片 + 主按钮 + 强调色 */
function ThemePreview({ theme, size }: { theme?: Theme; size: 'sm' | 'md' }) {
  if (!theme) return null
  const v = theme.vars

  return (
    <div
      className={cn(
        'relative shrink-0 overflow-hidden rounded-[4px] border',
        size === 'sm' ? 'w-7 h-6' : 'w-12 h-9',
      )}
      style={{ backgroundColor: hsl(v['--background']), borderColor: hsl(v['--border']) }}
    >
      {/* 侧边栏 */}
      <span
        className="absolute inset-y-0 left-0 w-[22%]"
        style={{ backgroundColor: hsl(v['--sidebar-background']) }}
      />
      {/* 卡片 */}
      <span
        className="absolute left-[30%] right-[9%] top-[16%] h-[40%] rounded-[2px] border"
        style={{ backgroundColor: hsl(v['--card']), borderColor: hsl(v['--border']) }}
      />
      {/* 主按钮 */}
      <span
        className="absolute left-[30%] bottom-[16%] h-[18%] w-[38%] rounded-full"
        style={{ backgroundColor: hsl(v['--primary']) }}
      />
      {/* 强调色 */}
      <span
        className="absolute right-[9%] bottom-[16%] h-[18%] w-[16%] rounded-[2px]"
        style={{ backgroundColor: hsl(v['--accent']) }}
      />
    </div>
  )
}

interface RingRect {
  left: number
  top: number
  width: number
  height: number
}

/** 测量当前选中卡片相对网格的位置，用于滑动选中环 */
function useThemeRing(activeId: string) {
  const gridRef = useRef<HTMLDivElement>(null)
  const buttonRefs = useRef(new Map<string, HTMLButtonElement>())
  const [rect, setRect] = useState<RingRect | null>(null)

  const measure = useCallback(() => {
    const grid = gridRef.current
    const btn = buttonRefs.current.get(activeId)
    if (!grid || !btn) {
      setRect(null)
      return
    }
    const g = grid.getBoundingClientRect()
    const b = btn.getBoundingClientRect()
    const next: RingRect = {
      left: b.left - g.left,
      top: b.top - g.top,
      width: b.width,
      height: b.height,
    }
    setRect((prev) =>
      prev &&
      prev.left === next.left &&
      prev.top === next.top &&
      prev.width === next.width &&
      prev.height === next.height
        ? prev
        : next,
    )
  }, [activeId])

  useLayoutEffect(() => {
    measure()
  }, [measure])

  useEffect(() => {
    const grid = gridRef.current
    if (!grid) return
    let cancelled = false
    const safeMeasure = () => {
      if (!cancelled) measure()
    }
    const observer = new ResizeObserver(safeMeasure)
    observer.observe(grid)
    window.addEventListener('resize', safeMeasure)
    document.fonts?.ready.then(safeMeasure).catch(() => {})
    return () => {
      cancelled = true
      observer.disconnect()
      window.removeEventListener('resize', safeMeasure)
    }
  }, [measure])

  const setButtonRef = (id: string) => (el: HTMLButtonElement | null) => {
    if (el) buttonRefs.current.set(id, el)
    else buttonRefs.current.delete(id)
  }

  return { gridRef, setButtonRef, rect }
}

export function ThemeSelector({ showSystem = true, compact = false, value, onChange, personal = true }: ThemeSelectorProps) {
  const ctx = useThemeContext()
  // 非受控模式使用 context，受控模式使用外部 props
  const themeId = value !== undefined ? value : ctx.themeId
  const setTheme = onChange || ctx.setTheme
  const themeMap = ctx.themeMap
  const selectableThemes = personal ? ctx.themeList : ctx.globalThemeList
  /** 以主题按钮中心作为圆形揭示动效的圆心 */
  const triggerTheme = (id: string, el: HTMLElement) => {
    const rect = el.getBoundingClientRect()
    setTheme(id, { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
  }

  const allOptions = [
    ...(showSystem ? [{ id: 'system', name: '跟随系统', description: '自动匹配系统明暗模式', type: 'system' as const }] : []),
    { id: 'light', name: '浅色', description: '干净清爽的浅色主题', type: 'light' as const },
    { id: 'dark', name: '深色', description: '深色背景配橙色强调', type: 'dark' as const },
    ...selectableThemes.map(t => ({ id: t.id, name: t.name, description: t.description, type: 'creative' as const })),
  ]

  const { gridRef, setButtonRef, rect } = useThemeRing(themeId)
  const ring = rect ? (
    <span
      className={cn('theme-ring', !compact && 'theme-ring-lg')}
      style={{
        transform: `translate(${rect.left}px, ${rect.top}px)`,
        width: rect.width,
        height: rect.height,
      }}
      aria-hidden="true"
    >
      {!compact && (
        <span className="theme-ring-check">
          <Check strokeWidth={3} />
        </span>
      )}
    </span>
  ) : null

  if (compact) {
    return (
      <div ref={gridRef} className="relative grid grid-cols-2 gap-2">
        {ring}
        {allOptions.map((opt) => {
          const isActive = themeId === opt.id || (opt.id === 'system' && themeId === 'system')
          const t = themeMap[opt.id]
          return (
            <button
              key={opt.id}
              ref={setButtonRef(opt.id)}
              type="button"
              onClick={(e) => triggerTheme(opt.id, e.currentTarget)}
              aria-pressed={isActive}
              className={cn(
                'flex items-center gap-2 p-2 rounded-[10px] border text-left transition-colors',
                // 选中态不使用 bg-accent/text-accent-foreground：部分主题会把描边按钮/圆角卡片的
                // 背景强制改成纸面或漆面，导致 accent 前景色与背景同色、文字「消失」
                'border-border hover:bg-accent',
              )}
            >
              {opt.type === 'system' ? (
                <div className="flex items-center justify-center w-7 h-6 shrink-0 rounded-[4px] bg-muted">
                  <Monitor size={13} className="text-muted-foreground" />
                </div>
              ) : (
                <ThemePreview theme={t} size="sm" />
              )}
              <span className="text-[13px] leading-tight flex-1 whitespace-nowrap">{opt.name}</span>
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div ref={gridRef} className="relative grid grid-cols-2 gap-3">
      {ring}
      {allOptions.map((opt) => {
        const isActive = themeId === opt.id
        const t = themeMap[opt.id]
        return (
          <button
            key={opt.id}
            ref={setButtonRef(opt.id)}
            type="button"
            onClick={(e) => triggerTheme(opt.id, e.currentTarget)}
            aria-pressed={isActive}
            className={cn(
              'flex flex-col gap-2 p-4 rounded-xl border-2 text-left transition-colors',
              // 选中态只由滑动环表示，文字保持主题前景色，避免被卡片纹理背景吞掉
              'border-border hover:bg-accent hover:border-[hsl(var(--ring))]',
            )}
          >
            <div className="flex items-center gap-2.5">
              {opt.type === 'system' ? (
                <div className="flex items-center justify-center w-12 h-9 shrink-0 rounded-md bg-muted">
                  <Monitor size={18} className="text-muted-foreground" />
                </div>
              ) : (
                <ThemePreview theme={t} size="md" />
              )}
              <span className="font-semibold text-sm">{opt.name}</span>
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{opt.description}</p>
          </button>
        )
      })}
    </div>
  )
}
