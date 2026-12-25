import { createContext, useContext, useEffect, useCallback, useMemo, useState, type ReactNode } from 'react'
import { useAuthStore } from '@/stores/auth'
import { authApi } from '@/api/auth'
import { settingsApi } from '@/api/settings'
import { themes, defaultTheme, getTheme, getSystemThemeId, creativeThemeIds, type Theme } from '@/themes'
import { buildPaletteVars, getThemePalette } from '@/themes/palettes'

const STORAGE_KEY = 'homibook-theme'
const PREFS_KEY = 'homibook-theme-prefs'

export interface ThemePreferences {
  /** 界面动效开关 */
  motion: boolean
  /** 每个主题单独保存的 Grabient 配色 id */
  palettes: Record<string, string>
}

const DEFAULT_PREFERENCES: ThemePreferences = { motion: true, palettes: {} }

function loadPreferences(): ThemePreferences {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return DEFAULT_PREFERENCES
    const parsed = JSON.parse(raw) as Partial<ThemePreferences>
    const palettes: Record<string, string> = {}
    if (parsed.palettes && typeof parsed.palettes === 'object') {
      for (const [themeId, paletteId] of Object.entries(parsed.palettes)) {
        if (typeof paletteId === 'string' && getThemePalette(paletteId)) palettes[themeId] = paletteId
      }
    }
    return {
      motion: typeof parsed.motion === 'boolean' ? parsed.motion : true,
      palettes,
    }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

function savePreferences(prefs: ThemePreferences) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)) } catch { /* noop */ }
}

interface ThemeContextValue {
  theme: Theme
  themeId: string
  setTheme: (id: string) => void
  themeList: Theme[]
  preferences: ThemePreferences
  /** 当前实际主题选中的配色 id（无则 null） */
  activePaletteId: string | null
  setMotionEnabled: (enabled: boolean) => void
  setThemePalette: (themeId: string, paletteId: string | null) => void
  clearThemePalette: () => void
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: themes[defaultTheme],
  themeId: defaultTheme,
  setTheme: () => {},
  themeList: Object.values(themes),
  preferences: DEFAULT_PREFERENCES,
  activePaletteId: null,
  setMotionEnabled: () => {},
  setThemePalette: () => {},
  clearThemePalette: () => {},
})

export function useThemeContext() {
  return useContext(ThemeContext)
}

function applyThemeVars(vars: Record<string, string>) {
  const root = document.documentElement
  for (const [key, value] of Object.entries(vars)) {
    root.style.setProperty(key, value)
  }
}

function getStoredPreference(): string | null {
  try { return localStorage.getItem(STORAGE_KEY) } catch { return null }
}

function savePreference(id: string) {
  try { localStorage.setItem(STORAGE_KEY, id) } catch { /* noop */ }
}

/** 解析偏好 ID → 实际主题 ID */
function resolveActualId(prefId: string): string {
  if (prefId === 'system') return getSystemThemeId()
  if (themes[prefId]) return prefId
  return defaultTheme
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { user, updateUser } = useAuthStore()

  // 初始化偏好 ID：账号个人主题 > 本机缓存 > 待服务端全局默认主题
  const [prefId, setPrefId] = useState<string>(() => {
    if (user?.theme) return user.theme
    return getStoredPreference() ?? ''
  })
  const [systemTheme, setSystemTheme] = useState<string>(() => getSystemThemeId())
  const [preferences, setPreferences] = useState<ThemePreferences>(loadPreferences)
  /** 当前主题来自管理员全局默认（而非个人选择）：不写入本机缓存，下次仍跟随全局配置 */
  const [usingGlobalDefault, setUsingGlobalDefault] = useState(false)

  /** 尚未确定个人偏好时先按跟随系统渲染，等全局默认主题返回 */
  const effectivePrefId = prefId || 'system'
  const actualId = effectivePrefId === 'system' ? systemTheme : resolveActualId(effectivePrefId)
  const theme = getTheme(actualId)
  const activePaletteId = preferences.palettes[actualId] ?? null

  // 首次访问（无账号个人主题、本机也无缓存）时读取管理员配置的全局默认主题
  useEffect(() => {
    if (prefId || user?.theme) return
    let cancelled = false
    settingsApi.getPublicConfig()
      .then((cfg) => {
        if (cancelled) return
        const t = cfg.defaultTheme
        setUsingGlobalDefault(true)
        setPrefId(t && (t === 'system' || themes[t]) ? t : 'system')
      })
      .catch(() => {
        if (!cancelled) setPrefId('system')
      })
    return () => { cancelled = true }
  }, [prefId, user?.theme])

  // 应用主题 CSS 变量 + 配色覆盖 + 动效属性
  useEffect(() => {
    const t = themes[actualId] ?? themes[defaultTheme]
    const palette = getThemePalette(activePaletteId)
    applyThemeVars({ ...t.vars, ...(palette ? buildPaletteVars(palette) : {}) })
    document.documentElement.setAttribute('data-theme', actualId)
    // Tailwind 的 dark: 变体依赖 html.dark；按主题明暗同步切换，保证深色主题下 dark: 样式生效。
    // telegram 虽是暗色终端风，但卡片/弹窗是浅色纸张，启用 dark: 变体会让浅底上的浅色文字不可读，故排除。
    const useDarkVariants = t.mode === 'dark' && t.id !== 'telegram'
    document.documentElement.classList.toggle('dark', useDarkVariants)
    document.documentElement.style.colorScheme = t.mode
    document.documentElement.dataset.motion = preferences.motion ? 'on' : 'off'
    if (prefId && !usingGlobalDefault) savePreference(prefId)
  }, [actualId, prefId, preferences, activePaletteId, usingGlobalDefault])

  useEffect(() => {
    savePreferences(preferences)
  }, [preferences])

  const setTheme = useCallback(async (newPrefId: string) => {
    const newActual = resolveActualId(newPrefId)
    if (!themes[newActual]) return
    setUsingGlobalDefault(false)
    setPrefId(newPrefId)

    if (user) {
      try {
        const updated = await authApi.updateProfile(undefined, newPrefId)
        updateUser(updated)
      } catch { /* 后端失败不影响前端 */ }
    }
  }, [user, updateUser])

  // 用户登录/切换时同步个人主题
  useEffect(() => {
    if (user?.theme && user.theme !== prefId) {
      if (themes[resolveActualId(user.theme)]) {
        setUsingGlobalDefault(false)
        setPrefId(user.theme)
      }
    }
  }, [user?.theme]) // eslint-disable-line react-hooks/exhaustive-deps

  // 监听系统主题变化（偏好为 "system" 时）
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = () => setSystemTheme(getSystemThemeId())
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])

  const setMotionEnabled = useCallback((enabled: boolean) => {
    setPreferences((prev) => ({ ...prev, motion: enabled }))
  }, [])
  const setThemePalette = useCallback((themeId: string, paletteId: string | null) => {
    setPreferences((prev) => {
      const palettes = { ...prev.palettes }
      if (paletteId && getThemePalette(paletteId)) palettes[themeId] = paletteId
      else delete palettes[themeId]
      return { ...prev, palettes }
    })
  }, [])
  const clearThemePalette = useCallback(() => {
    setThemePalette(actualId, null)
  }, [setThemePalette, actualId])

  const themeList = useMemo(() => creativeThemeIds.map(id => themes[id]).filter(Boolean), [])

  const value = useMemo<ThemeContextValue>(() => ({
    theme,
    themeId: effectivePrefId,
    setTheme,
    themeList,
    preferences,
    activePaletteId,
    setMotionEnabled,
    setThemePalette,
    clearThemePalette,
  }), [theme, effectivePrefId, setTheme, themeList, preferences, activePaletteId, setMotionEnabled, setThemePalette, clearThemePalette])

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  )
}
