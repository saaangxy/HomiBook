import { useState } from 'react'
import { Check, FolderCog, RotateCcw } from 'lucide-react'
import { useThemeContext } from '@/components/ThemeProvider'
import { ThemeSelector } from '@/components/ThemeSelector'
import { CustomThemeManagerDialog } from '@/components/CustomThemeManagerDialog'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { themePalettes } from '@/themes/palettes'
import { cn } from '@/lib/utils'

/** 主题设置面板：主题、系统映射、自定义主题、界面动效与 Grabient 主题色；弹窗和设置页共用 */
export function ThemeSettingsPanel() {
  const {
    theme,
    themeMap,
    customThemeItems,
    systemLightTheme,
    systemDarkTheme,
    setSystemMapping,
    preferences,
    activePaletteId,
    setMotionEnabled,
    setThemePalette,
    clearThemePalette,
  } = useThemeContext()
  const [managerOpen, setManagerOpen] = useState(false)
  const customIds = new Set(customThemeItems.map((i) => i.id))
  const mappingOptions = Object.values(themeMap).filter((t) => t.id !== 'system')
  const selectClass =
    'h-9 w-full rounded-lg border border-border bg-background px-2.5 text-sm text-foreground outline-none focus:ring-1 focus:ring-[hsl(var(--ring))]'

  const originalSwatches = ['--primary', '--accent', '--secondary', '--muted']
    .map((key) => theme.vars[key])
    .filter(Boolean)
    .map((value) => `hsl(${value})`)

  return (
    <div className="space-y-6">
      {/* 主题 */}
      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold">选择主题</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            当前：{theme.name} · {theme.description}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            个人主题：登录后同步到当前账号，未登录时仅保存在本机；全局默认主题由管理员在「通用设置 → 全局默认主题」配置
          </p>
        </div>
        <ThemeSelector compact />
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button size="sm" variant="outline" onClick={() => setManagerOpen(true)}>
            <FolderCog size={14} className="mr-1" />
            管理自定义主题{customThemeItems.length > 0 ? `（${customThemeItems.length}）` : ''}
          </Button>
          <span className="text-xs text-muted-foreground">上传 zip / 文件夹，或复制 AI 编写指南</span>
        </div>
      </section>

      <div className="border-t border-border" />

      {/* 跟随系统时的浅色/深色主题映射 */}
      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold">跟随系统时的主题</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            选择「跟随系统」时，系统浅色/深色模式下分别使用哪个主题（可选任意内置或自定义主题，登录后同步到账号）
          </p>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">系统浅色模式主题</span>
            <select
              className={selectClass}
              value={systemLightTheme}
              onChange={(e) => void setSystemMapping(e.target.value || null, systemDarkTheme || null)}
            >
              <option value="">默认（内置浅色）</option>
              {mappingOptions.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}{customIds.has(t.id) ? '（自定义）' : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1.5">
            <span className="text-xs font-medium text-muted-foreground">系统深色模式主题</span>
            <select
              className={selectClass}
              value={systemDarkTheme}
              onChange={(e) => void setSystemMapping(systemLightTheme || null, e.target.value || null)}
            >
              <option value="">默认（内置深色）</option>
              {mappingOptions.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}{customIds.has(t.id) ? '（自定义）' : ''}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <div className="border-t border-border" />

      {/* 界面动效 */}
      <section className="space-y-3">
        <div>
          <h3 className="text-sm font-semibold">界面动效</h3>
          <p className="mt-0.5 text-xs text-muted-foreground">控制界面过渡与组件动效（保存在本机浏览器）</p>
        </div>
        <div className="divide-y divide-border rounded-xl border border-border">
          <div className="flex items-center justify-between gap-4 p-3.5">
            <div className="min-w-0">
              <div className="text-sm font-medium">界面动效</div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                关闭后停用过渡动画、潮汐进度/加载图标等 JS 动效，交互改为即时响应
              </p>
            </div>
            <Switch
              checked={preferences.motion}
              onCheckedChange={setMotionEnabled}
              aria-label="界面动效"
            />
          </div>
        </div>
      </section>

      <div className="border-t border-border" />

      {/* 主题色 */}
      <section className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold">
              主题色
              <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                Grabient
              </span>
            </h3>
            <p className="mt-0.5 text-xs text-muted-foreground">
              从 Grabient 精选配色中为当前主题应用整套配色（主色、辅色、强调色与图表色），每个主题单独记忆（保存在本机浏览器）
            </p>
          </div>
          {activePaletteId && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 text-xs"
              onClick={clearThemePalette}
            >
              <RotateCcw size={12} className="mr-1" />
              恢复原色
            </Button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {/* 主题原色 */}
          <button
            type="button"
            data-ui-raw
            aria-pressed={!activePaletteId}
            onClick={clearThemePalette}
            className={cn(
              'overflow-hidden rounded-xl border p-3 text-left transition-all',
              !activePaletteId
                ? 'border-[hsl(var(--ring))] ring-2 ring-[hsl(var(--ring))]/25 shadow-sm'
                : 'border-border hover:border-[hsl(var(--ring))]/60 hover:bg-accent/40',
            )}
          >
            <span className="flex h-7 w-full overflow-hidden rounded-lg">
              {originalSwatches.map((color, index) => (
                <span key={`${color}-${index}`} className="flex-1" style={{ backgroundColor: color }} />
              ))}
            </span>
            <span className="mt-2.5 flex items-center gap-1.5">
              <span className="text-xs font-semibold">主题原色</span>
              {!activePaletteId && <Check size={14} className="ml-auto shrink-0 text-primary" />}
            </span>
            <span className="mt-0.5 block text-[10px] text-muted-foreground">当前主题默认强调色</span>
          </button>

          {themePalettes.map((palette) => {
            const active = activePaletteId === palette.id
            const recommended = palette.recommendedFor.includes(theme.id)
            return (
              <button
                key={palette.id}
                type="button"
                data-ui-raw
                aria-pressed={active}
                title={`Grabient · ${palette.sourceTitle}`}
                onClick={() => setThemePalette(theme.id, palette.id)}
                className={cn(
                  'overflow-hidden rounded-xl border p-3 text-left transition-all',
                  active
                    ? 'border-[hsl(var(--ring))] ring-2 ring-[hsl(var(--ring))]/25 shadow-sm'
                    : 'border-border hover:border-[hsl(var(--ring))]/60 hover:bg-accent/40',
                )}
              >
                <span className="flex h-7 w-full overflow-hidden rounded-lg">
                  {[palette.primary, palette.secondary, palette.accent, ...palette.chart.slice(0, 3)].map((color, index) => (
                    <span key={`${color}-${index}`} className="flex-1" style={{ backgroundColor: color }} />
                  ))}
                </span>
                <span className="mt-2.5 flex items-center gap-1.5">
                  <span className="text-xs font-semibold">{palette.name}</span>
                  {recommended && (
                    <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                      推荐
                    </span>
                  )}
                  {active && <Check size={14} className="ml-auto shrink-0 text-primary" />}
                </span>
                <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                  {palette.description} · Grabient · {palette.sourceTitle}
                </span>
              </button>
            )
          })}
        </div>
      </section>

      <CustomThemeManagerDialog open={managerOpen} onOpenChange={setManagerOpen} />
    </div>
  )
}
