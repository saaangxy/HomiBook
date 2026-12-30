import { createContext, useContext, useEffect, useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { useAuthStore } from '@/stores/auth'
import { authApi } from '@/api/auth'
import { settingsApi } from '@/api/settings'
import { themesApi, type CustomThemeItem } from '@/api/themes'
import { themes, defaultTheme, getSystemThemeId, creativeThemeIds, type Theme } from '@/themes'
import { buildPaletteVars, getThemePalette } from '@/themes/palettes'

const STORAGE_KEY = 'homibook-theme'
const PREFS_KEY = 'homibook-theme-prefs'
const CUSTOM_CSS_STYLE_ID = 'homibook-custom-theme-css'

export interface ThemePreferences {
  /** 界面动效开关 */
  motion: boolean
  /** 每个主题单独保存的 Grabient 配色 id */
  palettes: Record<string, string>
  /** 未登录时本机保存的「跟随系统」浅色/深色主题映射（登录后以账号字段为准） */
  systemLight: string
  systemDark: string
}

const DEFAULT_PREFERENCES: ThemePreferences = { motion: true, palettes: {}, systemLight: '', systemDark: '' }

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
      systemLight: typeof parsed.systemLight === 'string' ? parsed.systemLight : '',
      systemDark: typeof parsed.systemDark === 'string' ? parsed.systemDark : '',
    }
  } catch {
    return DEFAULT_PREFERENCES
  }
}

function savePreferences(prefs: ThemePreferences) {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)) } catch { /* noop */ }
}

/** 主题切换圆形揭示动画的圆心（视口坐标，通常是主题按钮中心） */
export interface ThemeRevealOrigin {
  x: number
  y: number
}

interface ThemeContextValue {
  theme: Theme
  themeId: string
  setTheme: (id: string, origin?: ThemeRevealOrigin) => void
  /** 用户可选的创意主题：内置创意主题 + 全局自定义主题 + 个人自定义主题（Web 定义） */
  themeList: Theme[]
  /** 可用于全局默认主题的列表：内置创意主题 + 全局自定义主题 */
  globalThemeList: Theme[]
  /** 全部 Web 可用主题（含 light/dark 与自定义主题），按 id 索引 */
  themeMap: Record<string, Theme>
  /** 自定义主题原始列表（含移动端定义标记，供管理弹窗使用） */
  customThemeItems: CustomThemeItem[]
  themesLoaded: boolean
  refreshThemes: () => Promise<void>
  preferences: ThemePreferences
  /** 当前实际主题选中的配色 id（无则 null） */
  activePaletteId: string | null
  setMotionEnabled: (enabled: boolean) => void
  setThemePalette: (themeId: string, paletteId: string | null) => void
  clearThemePalette: () => void
  /** 跟随系统时使用的浅色/深色主题 id（'' 表示内置 light/dark） */
  systemLightTheme: string
  systemDarkTheme: string
  setSystemMapping: (light: string | null, dark: string | null) => Promise<void>
}

const ThemeContext = createContext<ThemeContextValue>({
  theme: themes[defaultTheme],
  themeId: defaultTheme,
  setTheme: () => {},
  themeList: Object.values(themes),
  globalThemeList: Object.values(themes),
  themeMap: themes,
  customThemeItems: [],
  themesLoaded: false,
  refreshThemes: async () => {},
  preferences: DEFAULT_PREFERENCES,
  activePaletteId: null,
  setMotionEnabled: () => {},
  setThemePalette: () => {},
  clearThemePalette: () => {},
  systemLightTheme: '',
  systemDarkTheme: '',
  setSystemMapping: async () => {},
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

/** 把主题变量/明暗/字体写入 document（供常规 effect 与 View Transition 同步切换共用） */
function applyThemeToDocument(theme: Theme, actualId: string, activePaletteId: string | null, motionEnabled: boolean) {
  const palette = getThemePalette(activePaletteId)
  applyThemeVars({ ...theme.vars, ...(palette ? buildPaletteVars(palette) : {}) })
  // 自定义主题没有 index.css 里的 --theme-font 定义，统一由主题元数据写入
  document.documentElement.style.setProperty('--theme-font', theme.fontFamily)
  document.documentElement.setAttribute('data-theme', actualId)
  // Tailwind 的 dark: 变体依赖 html.dark；按主题明暗同步切换，保证深色主题下 dark: 样式生效。
  // telegram 虽是暗色终端风，但卡片/弹窗是浅色纸张，启用 dark: 变体会让浅底上的浅色文字不可读，故排除。
  const useDarkVariants = theme.mode === 'dark' && theme.id !== 'telegram'
  document.documentElement.classList.toggle('dark', useDarkVariants)
  document.documentElement.style.colorScheme = theme.mode
  document.documentElement.dataset.motion = motionEnabled ? 'on' : 'off'
}

function applyCustomCss(css: string | null) {
  let style = document.getElementById(CUSTOM_CSS_STYLE_ID) as HTMLStyleElement | null
  if (!css) {
    if (style) style.textContent = ''
    return
  }
  if (!style) {
    style = document.createElement('style')
    style.id = CUSTOM_CSS_STYLE_ID
    document.head.appendChild(style)
  }
  style.textContent = css
}

function getStoredPreference(): string | null {
  try { return localStorage.getItem(STORAGE_KEY) } catch { return null }
}

function savePreference(id: string) {
  try { localStorage.setItem(STORAGE_KEY, id) } catch { /* noop */ }
}

function customItemToTheme(item: CustomThemeItem): Theme | null {
  if (!item.web) return null
  const assetUrl = (p?: string) =>
    p ? `/api/themes/${encodeURIComponent(item.id)}/assets/${p.replace(/^assets\//, '')}` : undefined
  const rawSlots = item.web.slots
  const mapUrls = (map?: Record<string, string>) =>
    map ? Object.fromEntries(Object.entries(map).map(([k, v]) => [k, assetUrl(v)!])) : undefined
  const slots: Theme['slots'] = rawSlots
    ? {
        ...(rawSlots.homeHero ? { homeHero: assetUrl(rawSlots.homeHero) } : {}),
        ...(rawSlots.homeBannerText ? { homeBannerText: rawSlots.homeBannerText } : {}),
        ...(rawSlots.emptyState ? { emptyState: assetUrl(rawSlots.emptyState) } : {}),
        ...(rawSlots.categoryIcons ? { categoryIcons: mapUrls(rawSlots.categoryIcons) } : {}),
        ...(rawSlots.iconSet ? { iconSet: mapUrls(rawSlots.iconSet) } : {}),
        ...(rawSlots.statCardColors ? { statCardColors: rawSlots.statCardColors } : {}),
        ...(rawSlots.cardIllustrations ? { cardIllustrations: mapUrls(rawSlots.cardIllustrations) } : {}),
        ...(rawSlots.headerBanner ? { headerBanner: assetUrl(rawSlots.headerBanner) } : {}),
        ...(rawSlots.decorations
          ? { decorations: rawSlots.decorations.map((d) => ({ ...d, image: assetUrl(d.image)! })) }
          : {}),
        ...(rawSlots.motions ? { motions: rawSlots.motions } : {}),
      }
    : undefined
  return {
    id: item.id,
    name: item.web.name,
    description: item.web.description,
    mode: item.web.mode,
    fontFamily: item.web.fontFamily,
    vars: item.web.vars,
    ...(slots && Object.keys(slots).length > 0 ? { slots } : {}),
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const { user, updateUser } = useAuthStore()

  // 初始化偏好 ID：账号个人主题 > 本机缓存 > 待服务端全局默认主题
  const [prefId, setPrefId] = useState<string>(() => {
    if (user?.theme) return user.theme
    return getStoredPreference() ?? ''
  })
  const [systemScheme, setSystemScheme] = useState<string>(() => getSystemThemeId())
  const [preferences, setPreferences] = useState<ThemePreferences>(loadPreferences)
  /** 当前主题来自管理员全局默认（而非个人选择）：不写入本机缓存，下次仍跟随全局配置 */
  const [usingGlobalDefault, setUsingGlobalDefault] = useState(false)
  const [customThemeItems, setCustomThemeItems] = useState<CustomThemeItem[]>([])
  const [themesLoaded, setThemesLoaded] = useState(false)
  const cssCacheRef = useRef(new Map<string, string>())

  const refreshThemes = useCallback(async () => {
    try {
      const res = await themesApi.list()
      setCustomThemeItems(res.themes)
    } catch {
      // 后端不可用/网络失败时保持已有列表，内置主题照常可用
    } finally {
      setThemesLoaded(true)
    }
  }, [])

  // 首次加载与登录/退出时刷新主题列表（未登录只拿到全局主题）
  useEffect(() => {
    refreshThemes()
  }, [refreshThemes, user?.id])

  const themeMap = useMemo<Record<string, Theme>>(() => {
    const map: Record<string, Theme> = { ...themes }
    for (const item of customThemeItems) {
      const t = customItemToTheme(item)
      if (t) map[t.id] = t
    }
    return map
  }, [customThemeItems])

  const builtinCreative = useMemo(
    () => creativeThemeIds.map((id) => themes[id]).filter(Boolean),
    [],
  )
  const customThemes = useMemo(
    () => customThemeItems.map(customItemToTheme).filter((t): t is Theme => !!t),
    [customThemeItems],
  )
  const globalCustomThemes = useMemo(
    () => customThemeItems
      .filter((item) => item.scope === 'global')
      .map(customItemToTheme)
      .filter((t): t is Theme => !!t),
    [customThemeItems],
  )
  const themeList = useMemo(() => [...builtinCreative, ...customThemes], [builtinCreative, customThemes])
  const globalThemeList = useMemo(
    () => [...builtinCreative, ...globalCustomThemes],
    [builtinCreative, globalCustomThemes],
  )

  // 跟随系统映射：登录后以账号字段为准，未登录用本机偏好兜底
  const systemLightTheme = user ? (user.themeLight ?? '') : preferences.systemLight
  const systemDarkTheme = user ? (user.themeDark ?? '') : preferences.systemDark

  const resolveActualId = useCallback((pref: string): string => {
    if (pref === 'system') {
      if (systemScheme === 'dark') {
        return systemDarkTheme && themeMap[systemDarkTheme] ? systemDarkTheme : 'dark'
      }
      return systemLightTheme && themeMap[systemLightTheme] ? systemLightTheme : 'light'
    }
    return themeMap[pref] ? pref : defaultTheme
  }, [systemScheme, systemLightTheme, systemDarkTheme, themeMap])

  /** 尚未确定个人偏好时先按跟随系统渲染，等全局默认主题返回 */
  const effectivePrefId = prefId || 'system'
  const actualId = resolveActualId(effectivePrefId)
  const theme = themeMap[actualId] ?? themes[defaultTheme]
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
        // 全局默认可能是自定义主题 id，先原样保存，解析时按 themeMap 校验回退
        setPrefId(typeof t === 'string' && t ? t : 'system')
      })
      .catch(() => {
        if (!cancelled) setPrefId('system')
      })
    return () => { cancelled = true }
  }, [prefId, user?.theme])

  // 主题列表加载完成后，本机缓存/账号里的主题 id 若已不存在则回退到跟随系统
  useEffect(() => {
    if (!themesLoaded) return
    if (prefId && prefId !== 'system' && !themeMap[prefId]) {
      setPrefId('system')
    }
  }, [themesLoaded, prefId, themeMap])

  // 应用主题 CSS 变量 + 配色覆盖 + 动效属性
  useEffect(() => {
    const t = themeMap[actualId] ?? themes[defaultTheme]
    applyThemeToDocument(t, actualId, activePaletteId, preferences.motion)
    if (prefId && !usingGlobalDefault) savePreference(prefId)
  }, [actualId, prefId, preferences, activePaletteId, usingGlobalDefault, themeMap])

  // 当前主题为自定义主题时注入其 CSS（已按 [data-theme="<id>"] 限定作用域）
  useEffect(() => {
    const item = customThemeItems.find((i) => i.id === actualId)
    if (!item?.web?.hasCss) {
      applyCustomCss(null)
      return
    }
    const cached = cssCacheRef.current.get(actualId)
    if (cached !== undefined) {
      applyCustomCss(cached)
      return
    }
    let cancelled = false
    themesApi.getCss(actualId)
      .then(({ css }) => {
        cssCacheRef.current.set(actualId, css)
        if (!cancelled) applyCustomCss(css)
      })
      .catch(() => {
        if (!cancelled) applyCustomCss(null)
      })
    return () => { cancelled = true }
  }, [actualId, customThemeItems])

  useEffect(() => {
    savePreferences(preferences)
  }, [preferences])

  const setTheme = useCallback((newPrefId: string, origin?: ThemeRevealOrigin) => {
    if (newPrefId !== 'system' && !themeMap[newPrefId]) return
    if (newPrefId === prefId && !usingGlobalDefault) return

    // 同步应用本地主题：flushSync 内完成 React 提交 + DOM 变量写入，保证 View Transition 快照拿到新主题
    const applyLocal = () => {
      setUsingGlobalDefault(false)
      setPrefId(newPrefId)
      savePreference(newPrefId)
      const nextActual = resolveActualId(newPrefId)
      const nextTheme = themeMap[nextActual] ?? themes[defaultTheme]
      applyThemeToDocument(nextTheme, nextActual, preferences.palettes[nextActual] ?? null, preferences.motion)
      // 自定义主题 CSS：已缓存则同步切换，未缓存由下方 effect 异步拉取
      const item = customThemeItems.find((i) => i.id === nextActual)
      if (!item?.web?.hasCss) {
        applyCustomCss(null)
      } else {
        const cached = cssCacheRef.current.get(nextActual)
        if (cached !== undefined) applyCustomCss(cached)
      }
    }

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const startViewTransition = (document as Document & {
      startViewTransition?: (update: () => void | Promise<void>) => unknown
    }).startViewTransition
    if (startViewTransition && origin && !reduceMotion && preferences.motion) {
      // Circular Theme Reveal：以主题按钮中心为圆心，半径扩展到最远角
      const root = document.documentElement
      const { x, y } = origin
      const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
      root.style.setProperty('--theme-reveal-x', `${x}px`)
      root.style.setProperty('--theme-reveal-y', `${y}px`)
      root.style.setProperty('--theme-reveal-r', `${radius}px`)
      startViewTransition.call(document, () => {
        flushSync(applyLocal)
      })
    } else {
      applyLocal()
    }

    if (user) {
      authApi.updateProfile(undefined, newPrefId)
        .then((updated) => updateUser(updated))
        .catch(() => { /* 后端失败不影响前端 */ })
    }
  }, [prefId, usingGlobalDefault, user, updateUser, themeMap, resolveActualId, preferences, customThemeItems])

  // 用户登录/切换时同步个人主题
  useEffect(() => {
    if (user?.theme && user.theme !== prefId) {
      if (user.theme === 'system' || themeMap[user.theme] || !themesLoaded) {
        setUsingGlobalDefault(false)
        setPrefId(user.theme)
      }
    }
  }, [user?.theme, themesLoaded]) // eslint-disable-line react-hooks/exhaustive-deps

  // 监听系统主题变化（偏好为 "system" 时）
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const handler = () => setSystemScheme(getSystemThemeId())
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

  const setSystemMapping = useCallback(async (light: string | null, dark: string | null) => {
    const nextLight = light && themeMap[light] ? light : ''
    const nextDark = dark && themeMap[dark] ? dark : ''
    setPreferences((prev) => ({ ...prev, systemLight: nextLight, systemDark: nextDark }))
    if (user) {
      try {
        const updated = await authApi.updateThemePrefs({
          themeLight: nextLight || null,
          themeDark: nextDark || null,
        })
        updateUser(updated)
      } catch { /* 后端失败时本机仍生效 */ }
    }
  }, [user, updateUser, themeMap])

  const value = useMemo<ThemeContextValue>(() => ({
    theme,
    themeId: effectivePrefId,
    setTheme,
    themeList,
    globalThemeList,
    themeMap,
    customThemeItems,
    themesLoaded,
    refreshThemes,
    preferences,
    activePaletteId,
    setMotionEnabled,
    setThemePalette,
    clearThemePalette,
    systemLightTheme,
    systemDarkTheme,
    setSystemMapping,
  }), [
    theme, effectivePrefId, setTheme, themeList, globalThemeList, themeMap, customThemeItems,
    themesLoaded, refreshThemes, preferences, activePaletteId, setMotionEnabled, setThemePalette,
    clearThemePalette, systemLightTheme, systemDarkTheme, setSystemMapping,
  ])

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  )
}
