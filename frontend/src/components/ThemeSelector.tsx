import { useThemeContext } from '@/components/ThemeProvider'
import { creativeThemeIds, themes, type Theme } from '@/themes'
import { Monitor, Check } from 'lucide-react'
import { cn } from '@/lib/utils'

interface ThemeSelectorProps {
  /** 是否显示"跟随系统"选项 */
  showSystem?: boolean
  /** 紧凑模式：小尺寸，适合弹窗 */
  compact?: boolean
  /** 受控模式：外部指定选中值 */
  value?: string
  /** 受控模式：外部 onChange */
  onChange?: (id: string) => void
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

export function ThemeSelector({ showSystem = true, compact = false, value, onChange }: ThemeSelectorProps) {
  const ctx = useThemeContext()
  // 非受控模式使用 context，受控模式使用外部 props
  const themeId = value !== undefined ? value : ctx.themeId
  const setTheme = onChange || ctx.setTheme

  const allOptions = [
    ...(showSystem ? [{ id: 'system', name: '跟随系统', description: '自动匹配系统明暗模式', type: 'system' as const }] : []),
    { id: 'light', name: '浅色', description: '干净清爽的浅色主题', type: 'light' as const },
    { id: 'dark', name: '深色', description: '深色背景配橙色强调', type: 'dark' as const },
    ...creativeThemeIds.map(id => ({ id, name: themes[id].name, description: themes[id].description, type: 'creative' as const })),
  ]

  if (compact) {
    return (
      <div className="grid grid-cols-2 gap-2">
        {allOptions.map((opt) => {
          const isActive = themeId === opt.id || (opt.id === 'system' && themeId === 'system')
          const t = themes[opt.id]
          return (
            <button
              key={opt.id}
              onClick={() => setTheme(opt.id)}
              aria-pressed={isActive}
              className={cn(
                'flex items-center gap-2 p-2 rounded-[10px] border text-left transition-all',
                // 选中态不使用 bg-accent/text-accent-foreground：部分主题会把描边按钮/圆角卡片的
                // 背景强制改成纸面或漆面，导致 accent 前景色与背景同色、文字「消失」
                isActive
                  ? 'border-[hsl(var(--ring))] text-foreground shadow-sm'
                  : 'border-border hover:bg-accent',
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
              {isActive && <Check size={13} className="text-[hsl(var(--ring))] shrink-0" />}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <div className="grid grid-cols-2 gap-3">
      {allOptions.map((opt) => {
        const isActive = themeId === opt.id
        const t = themes[opt.id]
        return (
          <button
            key={opt.id}
            onClick={() => setTheme(opt.id)}
            className={cn(
              'flex flex-col gap-2 p-4 rounded-xl border-2 text-left transition-all',
              // 同上：选中态只改描边与图标，文字保持主题前景色，避免被卡片纹理背景吞掉
              isActive
                ? 'border-[hsl(var(--ring))] text-foreground shadow-md'
                : 'border-border hover:bg-accent hover:border-[hsl(var(--ring))]',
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
              {isActive && <Check size={16} className="text-[hsl(var(--ring))] shrink-0 ml-auto" />}
            </div>
            <p className="text-xs leading-relaxed text-muted-foreground">{opt.description}</p>
          </button>
        )
      })}
    </div>
  )
}
