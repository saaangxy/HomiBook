import path from 'node:path'
import {
  ALLOWED_ASSET_EXT,
  BASE_VARS_BY_MODE,
  CORE_WEB_VARS,
  DEFAULT_FONT_FAMILY,
  LIMITS,
  THEME_ID_RE,
} from './constants.js'

export interface ThemeTabColorDef {
  background?: string
  activeBackground?: string
  foreground?: string
  activeForeground?: string
  border?: string
  activeBorder?: string
}

/** 底部导航栏主题配置：separated = 分离式按钮组件（每个 Tab 独立卡片 + 自定义色号/图标） */
export interface ThemeTabBarDef {
  variant?: 'default' | 'separated'
  barBackground?: string
  buttonBackground?: string
  activeBackground?: string
  border?: string
  activeBorder?: string
  foreground?: string
  activeForeground?: string
  radius?: number
  fabBackground?: string
  fabBorder?: string
  fabForeground?: string
  tabColors?: Record<string, ThemeTabColorDef>
}

export type ThemeMotionName = 'none' | 'float' | 'bob' | 'sway' | 'pulse' | 'spin' | 'sparkle'

export interface ThemeMotionDef {
  animation: ThemeMotionName
  duration?: number
  delay?: number
}

export interface ThemeDecorationDef {
  image: string
  position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'top-center'
  offsetX?: number
  offsetY?: number
  size?: number
  opacity?: number
  /** 装饰图循环动效：float 上下漂浮 / bob 上下微晃 / sway 左右摇摆 / pulse 呼吸缩放 / spin 旋转 / sparkle 闪烁 */
  animation?: ThemeMotionName
  duration?: number
  delay?: number
}

/** 主题插槽：首页主视觉、气泡文案、空状态插画、分类图标/功能图标映射、语义卡片配色、卡片插画、顶部横幅与装饰（图片值为 assets/ 下相对路径） */
export interface ThemeSlotsDef {
  homeHero?: string
  homeBannerText?: string
  emptyState?: string
  categoryIcons?: Record<string, string>
  /** 功能图标集：图标名（home/stats/calendar/settings/wallet/income/expense/net…）→ 图片路径 */
  iconSet?: Record<string, string>
  /** 语义卡片配色：收入/支出/结余/账户等卡片的底色 */
  statCardColors?: {
    income?: string
    expense?: string
    net?: string
    accounts?: string
    foreground?: string
    mutedForeground?: string
  }
  /** 卡片插画：卡片 key（hero/accounts/budget/trend/category/recent…）→ 图片路径 */
  cardIllustrations?: Record<string, string>
  /** 首页顶部横幅图 */
  headerBanner?: string
  /** 固定装饰图（按锚点定位） */
  decorations?: ThemeDecorationDef[]
  /** 底部导航栏样式（移动端）：separated 为分离式按钮 */
  tabBar?: ThemeTabBarDef
  /** 元素循环动效：hero 首页主视觉 / banner 顶部横幅 / empty 空状态插画 / cardArt 卡片插画 */
  motions?: {
    hero?: ThemeMotionDef
    banner?: ThemeMotionDef
    empty?: ThemeMotionDef
    cardArt?: ThemeMotionDef
  }
}

/** Web 端主题定义（theme.json 规范化后，vars 已按 mode 继承补全） */
export interface WebThemeDef {
  name: string
  description: string
  mode: 'light' | 'dark'
  fontFamily: string
  vars: Record<string, string>
  hasCss: boolean
  assets: string[]
  slots?: ThemeSlotsDef
}

/** 移动端主题定义（mobile.json 规范化后，未填字段由移动端按 mode 回退内置默认值） */
export interface MobileThemeDef {
  name: string
  description: string
  mode: 'light' | 'dark'
  colors?: Record<string, unknown>
  radius?: Record<string, number>
  fonts?: Record<string, string>
  cardStyle?: {
    borderWidth?: number
    shadow?: 'soft' | 'tinted' | 'none' | 'hard'
    innerBorderWidth?: number
    innerBorderColor?: string
  }
  fab?: { gradient?: boolean; borderWidth?: number; borderColor?: string | null; shadow?: 'glow' | 'hard' }
  decor?: Record<string, unknown>
  glass?: boolean
  sidebar?: Record<string, string>
  slots?: ThemeSlotsDef
}

export function fail(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 })
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function expectObject(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) fail(`${label} 必须是对象`)
  return value
}

function readName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} 必填`)
  const name = value.trim()
  if (name.length > LIMITS.nameMax) fail(`${label} 不能超过 ${LIMITS.nameMax} 个字符`)
  return name
}

function readDescription(value: unknown, label: string): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') fail(`${label} 必须是字符串`)
  const desc = value.trim()
  if (desc.length > LIMITS.descriptionMax) fail(`${label} 不能超过 ${LIMITS.descriptionMax} 个字符`)
  return desc
}

function readMode(value: unknown, label: string): 'light' | 'dark' {
  if (value !== 'light' && value !== 'dark') fail(`${label} 必须是 light 或 dark`)
  return value
}

function readThemeId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !THEME_ID_RE.test(value)) {
    fail(`${label} 必须是小写字母开头的 2-32 位小写字母/数字/连字符`)
  }
  return value
}

/** 校验 HSL 三元组 "H S% L%"（前端以 hsl(var(--x)) 消费，必须是三元组格式） */
function isHslTriplet(value: string): boolean {
  const match = value.trim().match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%$/)
  if (!match) return false
  const h = Number(match[1])
  const s = Number(match[2])
  const l = Number(match[3])
  return h >= 0 && h <= 360 && s >= 0 && s <= 100 && l >= 0 && l <= 100
}

/** 校验 CSS 颜色字符串（移动端颜色允许 hsl()/hex/rgb()/颜色名） */
function isColorString(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const v = value.trim()
  if (!v || v.length > 100) return false
  if (!/^[#a-zA-Z0-9(),.%\s/-]+$/.test(v)) return false
  if (/[;{}<>]/.test(v)) return false
  return true
}

function readFontFamily(value: unknown, label: string): string {
  if (value === undefined || value === null) return DEFAULT_FONT_FAMILY
  if (typeof value !== 'string') fail(`${label} 必须是字符串`)
  const font = value.trim()
  if (!font) return DEFAULT_FONT_FAMILY
  if (font.length > LIMITS.fontFamilyMax) fail(`${label} 不能超过 ${LIMITS.fontFamilyMax} 个字符`)
  if (/[;{}<>\\]/.test(font)) fail(`${label} 含有非法字符`)
  return font
}

const MOTION_NAMES = ['none', 'float', 'bob', 'sway', 'pulse', 'spin', 'sparkle'] as const

/** 校验循环动效定义（animation 必填，duration 200-20000ms，delay 0-10000ms） */
function parseMotion(raw: Record<string, unknown>, label: string, optionalAnimation = false): ThemeMotionDef | undefined {
  const animation = raw.animation
  if (animation === undefined) {
    if (optionalAnimation) return undefined
    fail(`${label} 的 animation 必填`)
  }
  if (!MOTION_NAMES.includes(animation as ThemeMotionName)) {
    fail(`${label} 的 animation 必须是 ${MOTION_NAMES.join('/')} 之一`)
  }
  const out: ThemeMotionDef = { animation: animation as ThemeMotionName }
  if (raw.duration !== undefined) out.duration = readNumber(raw.duration, `${label} 的 duration`, 200, 20000)
  if (raw.delay !== undefined) out.delay = readNumber(raw.delay, `${label} 的 delay`, 0, 10000)
  return out
}

/** 校验主题插槽（theme.json / mobile.json 共用） */
export function parseThemeSlots(raw: unknown, label: string): ThemeSlotsDef | undefined {
  if (raw === undefined || raw === null) return undefined
  const obj = expectObject(raw, label)
  const slots: ThemeSlotsDef = {}
  const readAssetRef = (value: unknown, field: string): string => {
    if (typeof value !== 'string' || !value.trim()) fail(`${label} 的 ${field} 必须是 assets/ 下的资源路径字符串`)
    const cleaned = value.trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/^assets\//, '')
    return normalizeAssetPath(cleaned)
  }
  for (const key of ['homeHero', 'emptyState', 'headerBanner'] as const) {
    const value = obj[key]
    if (value === undefined) continue
    slots[key] = readAssetRef(value, key)
  }
  if (obj.homeBannerText !== undefined) {
    if (typeof obj.homeBannerText !== 'string') fail(`${label} 的 homeBannerText 必须是字符串`)
    const text = obj.homeBannerText.trim()
    if (!text || text.length > 120) fail(`${label} 的 homeBannerText 长度需在 1-120 字符之间`)
    slots.homeBannerText = text
  }
  if (obj.categoryIcons !== undefined) {
    const icons = expectObject(obj.categoryIcons, `${label} 的 categoryIcons`)
    const entries = Object.entries(icons)
    if (entries.length > 80) fail(`${label} 的 categoryIcons 最多 80 项`)
    const normalized: Record<string, string> = {}
    for (const [name, value] of entries) {
      if (!name.trim() || name.length > 40) fail(`${label} 的 categoryIcons 键名需为 1-40 字符`)
      if (typeof value !== 'string' || !value.trim()) fail(`${label} 的 categoryIcons.${name} 必须是资源路径字符串`)
      const cleaned = value.trim().replace(/\\/g, '/').replace(/^\.?\//, '').replace(/^assets\//, '')
      normalized[name] = normalizeAssetPath(cleaned)
    }
    if (Object.keys(normalized).length > 0) slots.categoryIcons = normalized
  }
  for (const mapKey of ['iconSet', 'cardIllustrations'] as const) {
    if (obj[mapKey] === undefined) continue
    const map = expectObject(obj[mapKey], `${label} 的 ${mapKey}`)
    const entries = Object.entries(map)
    if (entries.length > 120) fail(`${label} 的 ${mapKey} 最多 120 项`)
    const normalized: Record<string, string> = {}
    for (const [name, value] of entries) {
      if (!name.trim() || name.length > 40) fail(`${label} 的 ${mapKey} 键名需为 1-40 字符`)
      normalized[name] = readAssetRef(value, `${mapKey}.${name}`)
    }
    if (Object.keys(normalized).length > 0) slots[mapKey] = normalized
  }
  if (obj.statCardColors !== undefined) {
    const colors = expectObject(obj.statCardColors, `${label} 的 statCardColors`)
    const allowed = ['income', 'expense', 'net', 'accounts', 'foreground', 'mutedForeground'] as const
    const normalized: Record<string, string> = {}
    for (const [key, value] of Object.entries(colors)) {
      if (!(allowed as readonly string[]).includes(key)) fail(`${label} 的 statCardColors 包含未知字段：${key}`)
      if (!isColorString(value)) fail(`${label} 的 statCardColors.${key} 必须是颜色字符串`)
      normalized[key] = value.trim()
    }
    if (Object.keys(normalized).length > 0) slots.statCardColors = normalized
  }
  if (obj.decorations !== undefined) {
    if (!Array.isArray(obj.decorations)) fail(`${label} 的 decorations 必须是数组`)
    if (obj.decorations.length > 8) fail(`${label} 的 decorations 最多 8 项`)
    const positions = ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'top-center']
    const list: ThemeDecorationDef[] = []
    for (const item of obj.decorations) {
      const deco = expectObject(item, `${label} 的 decorations 元素`)
      if (!positions.includes(deco.position as string)) {
        fail(`${label} 的 decorations.position 必须是 ${positions.join('/')} 之一`)
      }
      const entry: ThemeDecorationDef = {
        image: readAssetRef(deco.image, 'decorations.image'),
        position: deco.position as ThemeDecorationDef['position'],
      }
      if (deco.offsetX !== undefined) entry.offsetX = readNumber(deco.offsetX, `${label} 的 decorations.offsetX`, -400, 2000)
      if (deco.offsetY !== undefined) entry.offsetY = readNumber(deco.offsetY, `${label} 的 decorations.offsetY`, -400, 2000)
      if (deco.size !== undefined) entry.size = readNumber(deco.size, `${label} 的 decorations.size`, 8, 400)
      if (deco.opacity !== undefined) entry.opacity = readNumber(deco.opacity, `${label} 的 decorations.opacity`, 0, 1)
      const motion = parseMotion(deco, `${label} 的 decorations 元素`, true)
      if (motion?.animation) entry.animation = motion.animation
      if (motion?.duration !== undefined) entry.duration = motion.duration
      if (motion?.delay !== undefined) entry.delay = motion.delay
      list.push(entry)
    }
    if (list.length > 0) slots.decorations = list
  }
  if (obj.motions !== undefined) {
    const rawMotions = expectObject(obj.motions, `${label} 的 motions`)
    const keys = ['hero', 'banner', 'empty', 'cardArt'] as const
    const motions: NonNullable<ThemeSlotsDef['motions']> = {}
    for (const key of Object.keys(rawMotions)) {
      if (!(keys as readonly string[]).includes(key)) fail(`${label} 的 motions 包含未知字段：${key}`)
    }
    for (const key of keys) {
      if (rawMotions[key] === undefined) continue
      const motion = parseMotion(expectObject(rawMotions[key], `${label} 的 motions.${key}`), `${label} 的 motions.${key}`)
      if (motion) motions[key] = motion
    }
    if (Object.keys(motions).length > 0) slots.motions = motions
  }
  if (obj.tabBar !== undefined) {
    const bar = expectObject(obj.tabBar, `${label} 的 tabBar`)
    const out: ThemeTabBarDef = {}
    if (bar.variant !== undefined) {
      if (bar.variant !== 'default' && bar.variant !== 'separated') fail(`${label} 的 tabBar.variant 必须是 default 或 separated`)
      out.variant = bar.variant
    }
    const colorKeys = ['barBackground', 'buttonBackground', 'activeBackground', 'border', 'activeBorder', 'foreground', 'activeForeground', 'fabBackground', 'fabBorder', 'fabForeground'] as const
    for (const key of colorKeys) {
      if (bar[key] === undefined) continue
      if (!isColorString(bar[key])) fail(`${label} 的 tabBar.${key} 必须是颜色字符串`)
      out[key] = (bar[key] as string).trim()
    }
    if (bar.radius !== undefined) out.radius = readNumber(bar.radius, `${label} 的 tabBar.radius`, 0, 40)
    if (bar.tabColors !== undefined) {
      const map = expectObject(bar.tabColors, `${label} 的 tabBar.tabColors`)
      const entries = Object.entries(map)
      if (entries.length > 20) fail(`${label} 的 tabBar.tabColors 最多 20 项`)
      const normalized: Record<string, ThemeTabColorDef> = {}
      const tabColorKeys = ['background', 'activeBackground', 'foreground', 'activeForeground', 'border', 'activeBorder'] as const
      for (const [name, value] of entries) {
        if (!name.trim() || name.length > 30) fail(`${label} 的 tabBar.tabColors 键名需为 1-30 字符`)
        const item = expectObject(value, `${label} 的 tabBar.tabColors.${name}`)
        const one: ThemeTabColorDef = {}
        for (const key of tabColorKeys) {
          if (item[key] === undefined) continue
          if (!isColorString(item[key])) fail(`${label} 的 tabBar.tabColors.${name}.${key} 必须是颜色字符串`)
          one[key] = (item[key] as string).trim()
        }
        normalized[name] = one
      }
      if (Object.keys(normalized).length > 0) out.tabColors = normalized
    }
    if (Object.keys(out).length > 0) slots.tabBar = out
  }
  return Object.keys(slots).length > 0 ? slots : undefined
}

export interface ParsedWebManifest {
  id: string
  def: Omit<WebThemeDef, 'hasCss' | 'assets'>
}

export function parseWebManifest(raw: unknown): ParsedWebManifest {
  const obj = expectObject(raw, 'theme.json')
  const id = readThemeId(obj.id, 'theme.json 的 id')
  const name = readName(obj.name, 'theme.json 的 name')
  const description = readDescription(obj.description, 'theme.json 的 description')
  const mode = readMode(obj.mode, 'theme.json 的 mode')
  const fontFamily = readFontFamily(obj.fontFamily, 'theme.json 的 fontFamily')

  const rawVars = expectObject(obj.vars, 'theme.json 的 vars')
  const base = BASE_VARS_BY_MODE[mode]
  const vars: Record<string, string> = { ...base }
  const missing: string[] = []
  for (const key of CORE_WEB_VARS) {
    if (!(key in rawVars)) missing.push(key)
  }
  if (missing.length > 0) fail(`theme.json 的 vars 缺少核心变量：${missing.join('、')}`)

  for (const [key, value] of Object.entries(rawVars)) {
    if (!(key in base)) fail(`theme.json 的 vars 包含未知变量：${key}`)
    if (typeof value !== 'string' || !isHslTriplet(value)) {
      fail(`theme.json 的变量 ${key} 必须是 "H S% L%" 格式的 HSL 三元组，例如 "42 38% 94%"`)
    }
    vars[key] = value.trim().replace(/\s+/g, ' ')
  }

  const slots = parseThemeSlots(obj.slots, 'theme.json 的 slots')
  return { id, def: { name, description, mode, fontFamily, vars, ...(slots ? { slots } : {}) } }
}

const MOBILE_COLOR_KEYS = [
  'background', 'card', 'elevated', 'foreground', 'muted', 'mutedForeground', 'border', 'hairline',
  'primary', 'primaryForeground', 'secondary', 'secondaryForeground', 'accent', 'accentForeground',
  'destructive', 'ring', 'income', 'expense', 'transfer', 'warning', 'white',
] as const

const MOBILE_RADIUS_KEYS = ['card', 'input', 'button', 'sheet'] as const
const MOBILE_FONT_KEYS = ['regular', 'medium', 'bold', 'display', 'numeric'] as const
const MOBILE_SIDEBAR_KEYS = [
  'background', 'foreground', 'primary', 'primaryForeground', 'accent', 'accentForeground', 'border',
] as const
const MOBILE_BACKDROPS = new Set(['none', 'ledger', 'scanlines', 'fiber', 'grid', 'lace', 'washi', 'gold', 'aurora'])
const MOBILE_DECOR_NUMBER_KEYS = ['backgroundScrim', 'cardImageOpacity', 'chromeCardImageOpacity', 'patternOpacity'] as const

function readNumber(value: unknown, label: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    fail(`${label} 必须是 ${min}-${max} 之间的数字`)
  }
  return value
}

export interface ParsedMobileManifest {
  id: string
  def: MobileThemeDef
}

export function parseMobileManifest(raw: unknown): ParsedMobileManifest {
  const obj = expectObject(raw, 'mobile.json')
  const id = readThemeId(obj.id, 'mobile.json 的 id')
  const name = readName(obj.name, 'mobile.json 的 name')
  const description = readDescription(obj.description, 'mobile.json 的 description')
  const mode = readMode(obj.mode, 'mobile.json 的 mode')
  const def: MobileThemeDef = { name, description, mode }

  if (obj.colors !== undefined) {
    const colors = expectObject(obj.colors, 'mobile.json 的 colors')
    const normalized: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(colors)) {
      if (key === 'chart') {
        if (!Array.isArray(value) || value.length < 3 || value.length > 12 || !value.every(isColorString)) {
          fail('mobile.json 的 colors.chart 必须是 3-12 个颜色字符串的数组')
        }
        normalized.chart = value.map((v) => (v as string).trim())
        continue
      }
      if (key === 'gradient') {
        if (!Array.isArray(value) || value.length !== 3 || !value.every(isColorString)) {
          fail('mobile.json 的 colors.gradient 必须是 3 个颜色字符串的数组')
        }
        normalized.gradient = value.map((v) => (v as string).trim())
        continue
      }
      if (!(MOBILE_COLOR_KEYS as readonly string[]).includes(key)) {
        fail(`mobile.json 的 colors 包含未知字段：${key}`)
      }
      if (!isColorString(value)) fail(`mobile.json 的 colors.${key} 必须是颜色字符串`)
      normalized[key] = value.trim()
    }
    if (Object.keys(normalized).length > 0) def.colors = normalized
  }

  if (obj.radius !== undefined) {
    const radius = expectObject(obj.radius, 'mobile.json 的 radius')
    const normalized: Record<string, number> = {}
    for (const [key, value] of Object.entries(radius)) {
      if (!(MOBILE_RADIUS_KEYS as readonly string[]).includes(key)) fail(`mobile.json 的 radius 包含未知字段：${key}`)
      // button 允许 999 表示胶囊形按钮
      normalized[key] = readNumber(value, `mobile.json 的 radius.${key}`, 0, key === 'button' ? 999 : 100)
    }
    if (Object.keys(normalized).length > 0) def.radius = normalized
  }

  if (obj.fonts !== undefined) {
    const fonts = expectObject(obj.fonts, 'mobile.json 的 fonts')
    const normalized: Record<string, string> = {}
    for (const [key, value] of Object.entries(fonts)) {
      if (!(MOBILE_FONT_KEYS as readonly string[]).includes(key)) fail(`mobile.json 的 fonts 包含未知字段：${key}`)
      if (typeof value !== 'string' || !value.trim() || value.length > LIMITS.fontFamilyMax) {
        fail(`mobile.json 的 fonts.${key} 必须是不超过 ${LIMITS.fontFamilyMax} 字符的字符串`)
      }
      let fontVal = value.trim()
      // 字体文件路径（如 fonts/pixel.ttf）会被移动端动态加载；否则视为已预加载字体名/系统字体
      if (/\.(woff2?|ttf|otf)$/i.test(fontVal) || fontVal.includes('/')) {
        fontVal = normalizeAssetPath(fontVal.replace(/^\.?\//, '').replace(/^assets\//, ''))
      }
      normalized[key] = fontVal
    }
    if (Object.keys(normalized).length > 0) def.fonts = normalized
  }

  if (obj.cardStyle !== undefined) {
    const cardStyle = expectObject(obj.cardStyle, 'mobile.json 的 cardStyle')
    const next: NonNullable<MobileThemeDef['cardStyle']> = {}
    if (cardStyle.borderWidth !== undefined) next.borderWidth = readNumber(cardStyle.borderWidth, 'mobile.json 的 cardStyle.borderWidth', 0, 8)
    if (cardStyle.shadow !== undefined) {
      if (!['soft', 'tinted', 'none', 'hard'].includes(cardStyle.shadow as string)) {
        fail('mobile.json 的 cardStyle.shadow 必须是 soft/tinted/none/hard')
      }
      next.shadow = cardStyle.shadow as NonNullable<MobileThemeDef['cardStyle']>['shadow']
    }
    if (cardStyle.innerBorderWidth !== undefined) {
      next.innerBorderWidth = readNumber(cardStyle.innerBorderWidth, 'mobile.json 的 cardStyle.innerBorderWidth', 0, 8)
    }
    if (cardStyle.innerBorderColor !== undefined) {
      if (!isColorString(cardStyle.innerBorderColor)) fail('mobile.json 的 cardStyle.innerBorderColor 必须是颜色字符串')
      next.innerBorderColor = cardStyle.innerBorderColor.trim()
    }
    if (Object.keys(next).length > 0) def.cardStyle = next
  }

  if (obj.fab !== undefined) {
    const fab = expectObject(obj.fab, 'mobile.json 的 fab')
    const next: NonNullable<MobileThemeDef['fab']> = {}
    if (fab.gradient !== undefined) {
      if (typeof fab.gradient !== 'boolean') fail('mobile.json 的 fab.gradient 必须是布尔值')
      next.gradient = fab.gradient
    }
    if (fab.borderWidth !== undefined) next.borderWidth = readNumber(fab.borderWidth, 'mobile.json 的 fab.borderWidth', 0, 12)
    if (fab.borderColor !== undefined) {
      if (fab.borderColor !== null && !isColorString(fab.borderColor)) fail('mobile.json 的 fab.borderColor 必须是颜色字符串或 null')
      next.borderColor = fab.borderColor === null ? null : (fab.borderColor as string).trim()
    }
    if (fab.shadow !== undefined) {
      if (!['glow', 'hard'].includes(fab.shadow as string)) fail('mobile.json 的 fab.shadow 必须是 glow 或 hard')
      next.shadow = fab.shadow as NonNullable<MobileThemeDef['fab']>['shadow']
    }
    if (Object.keys(next).length > 0) def.fab = next
  }

  if (obj.decor !== undefined) {
    const decor = expectObject(obj.decor, 'mobile.json 的 decor')
    const next: Record<string, unknown> = {}
    if (decor.backdrop !== undefined) {
      if (!MOBILE_BACKDROPS.has(decor.backdrop as string)) {
        fail(`mobile.json 的 decor.backdrop 必须是 ${[...MOBILE_BACKDROPS].join('/')} 之一`)
      }
      next.backdrop = decor.backdrop
    }
    if (decor.scrim !== undefined) {
      if (typeof decor.scrim !== 'string' || !/^\d{1,3},\d{1,3},\d{1,3}$/.test(decor.scrim)) {
        fail('mobile.json 的 decor.scrim 必须是 "r,g,b" 形式的字符串')
      }
      next.scrim = decor.scrim
    }
    if (decor.backgroundImage !== undefined) {
      if (typeof decor.backgroundImage !== 'string' || !decor.backgroundImage.trim()) {
        fail('mobile.json 的 decor.backgroundImage 必须是 assets/ 下的资源路径字符串')
      }
      // 统一存成 assets/ 下的相对路径（允许写 "bg.jpg" 或 "assets/bg.jpg"）
      const cleaned = decor.backgroundImage.trim()
        .replace(/\\/g, '/')
        .replace(/^\.?\//, '')
        .replace(/^assets\//, '')
      next.backgroundImage = normalizeAssetPath(cleaned)
    }
    if (decor.cardImage !== undefined) {
      if (typeof decor.cardImage !== 'string' || !decor.cardImage.trim()) {
        fail('mobile.json 的 decor.cardImage 必须是 assets/ 下的资源路径字符串')
      }
      const cleaned = decor.cardImage.trim()
        .replace(/\\/g, '/')
        .replace(/^\.?\//, '')
        .replace(/^assets\//, '')
      next.cardImage = normalizeAssetPath(cleaned)
    }
    for (const key of MOBILE_DECOR_NUMBER_KEYS) {
      if (decor[key] !== undefined) next[key] = readNumber(decor[key], `mobile.json 的 decor.${key}`, 0, 1)
    }
    if (Object.keys(next).length > 0) def.decor = next
  }

  if (obj.glass !== undefined) {
    if (typeof obj.glass !== 'boolean') fail('mobile.json 的 glass 必须是布尔值')
    def.glass = obj.glass
  }

  if (obj.sidebar !== undefined) {
    const sidebar = expectObject(obj.sidebar, 'mobile.json 的 sidebar')
    const normalized: Record<string, string> = {}
    for (const [key, value] of Object.entries(sidebar)) {
      if (!(MOBILE_SIDEBAR_KEYS as readonly string[]).includes(key)) fail(`mobile.json 的 sidebar 包含未知字段：${key}`)
      if (!isColorString(value)) fail(`mobile.json 的 sidebar.${key} 必须是颜色字符串`)
      normalized[key] = value.trim()
    }
    if (Object.keys(normalized).length > 0) def.sidebar = normalized
  }

  const slots = parseThemeSlots(obj.slots, 'mobile.json 的 slots')
  if (slots) def.slots = slots

  return { id, def }
}

/** 校验资源相对路径（assets/ 下）并返回规范化路径 */
export function normalizeAssetPath(rawPath: string): string {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.?\//, '')
  const segments = normalized.split('/')
  if (segments.length === 0) fail('资源文件路径不能为空')
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !/^[A-Za-z0-9._-]+$/.test(seg)) {
      fail(`资源文件路径非法：${rawPath}`)
    }
  }
  if (normalized.length > 120) fail(`资源文件路径过长：${rawPath}`)
  const ext = path.extname(normalized).toLowerCase()
  if (!ALLOWED_ASSET_EXT.has(ext)) {
    fail(`资源文件类型不支持：${rawPath}（仅支持 ${[...ALLOWED_ASSET_EXT].join(' ')}）`)
  }
  return normalized
}

/** 校验一批资源文件（数量/单文件体积/路径） */
export function validateAssets(files: Map<string, Buffer>): string[] {
  if (files.size > LIMITS.assetCount) fail(`资源文件数量超过上限（最多 ${LIMITS.assetCount} 个）`)
  const names: string[] = []
  for (const [rel, buf] of files) {
    const normalized = normalizeAssetPath(rel)
    if (buf.length > LIMITS.assetBytes) {
      fail(`资源文件 ${normalized} 超过 ${Math.round(LIMITS.assetBytes / 1024)}KB 上限`)
    }
    names.push(normalized)
  }
  return names.sort()
}

/** 解码 base64 资源（MCP 上传用） */
export function decodeBase64Asset(content: string): Buffer {
  if (typeof content !== 'string') fail('资源文件 contentBase64 必须是字符串')
  const cleaned = content.replace(/^data:[^;,]+;base64,/, '').trim()
  if (!/^[A-Za-z0-9+/=\s]*$/.test(cleaned)) fail('资源文件 contentBase64 不是合法的 base64')
  return Buffer.from(cleaned, 'base64')
}
