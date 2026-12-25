export interface ThemePalette {
  id: string
  name: string
  description: string
  /** Grabient 原始色带（用于设置页预览与署名） */
  colors: string[]
  /** 作为主题 --primary 的强调色 */
  primary: string
  primaryForeground: string
  /** 推荐适用的主题 id */
  recommendedFor: string[]
  sourceTitle: string
  sourceSeed: string
}

/**
 * 通过 Grabient 精选的几组配色。
 * 每组都保留 Grabient 原始色带作为色板预览，强调色取色带中对比度合适的一档。
 */
export const themePalettes: ThemePalette[] = [
  {
    id: 'forest',
    name: '森林苔藓',
    description: '深林青绿',
    colors: ['#558862', '#025f3e', '#003729', '#001913'],
    primary: '#025f3e',
    primaryForeground: '#ffffff',
    recommendedFor: ['botanical', 'craft', 'washi', 'light'],
    sourceTitle: 'Sage to black forest',
    sourceSeed: 'kUkzprtqLBCYZwQYDsDA',
  },
  {
    id: 'peach',
    name: '粉桃糖霜',
    description: '糖果粉桃',
    colors: ['#fe8cc6', '#ff8dd2', '#ffa1d6', '#ffc2d3', '#fee0c9'],
    primary: '#fe8cc6',
    primaryForeground: '#3a1d30',
    recommendedFor: ['candy', 'rococo', 'frost'],
    sourceTitle: 'Candy pink to peach cream',
    sourceSeed: 'kWxm745Do_WgvQBvGkHdZDG4',
  },
  {
    id: 'coral',
    name: '珊瑚朱砂',
    description: '青绿与朱砂碰撞',
    colors: ['#3baea6', '#b93549', '#fa613a'],
    primary: '#b93549',
    primaryForeground: '#ffffff',
    recommendedFor: ['washi', 'mondrian', 'craft', 'telegram'],
    sourceTitle: 'Teal, olive, and coral red',
    sourceSeed: 'kSrkqGQ70rldHQi',
  },
  {
    id: 'gold',
    name: '黑金流沙',
    description: '暗夜鎏金',
    colors: ['#0c0906', '#392b16', '#906b20', '#d9b249', '#f5e6a8'],
    primary: '#d9b249',
    primaryForeground: '#1a1208',
    recommendedFor: ['noir', 'dark', 'rococo'],
    sourceTitle: 'Black to gold',
    sourceSeed: 'kWJAc5Jg6_UYkwJjL0D9R1Aw',
  },
  {
    id: 'frost',
    name: '霜蓝海岸',
    description: '海军蓝到霜白',
    colors: ['#2b3a5a', '#465e85', '#6a89a9', '#a0bcce', '#d7e9ef'],
    primary: '#465e85',
    primaryForeground: '#ffffff',
    recommendedFor: ['frost', 'frost-dark', 'dark', 'light'],
    sourceTitle: 'Navy to frost blue',
    sourceSeed: 'kWWSy8vRm_U6WPtjDr49Qe-I',
  },
  {
    id: 'aurora',
    name: '极光幻紫',
    description: '紫、薄荷与暖橙',
    colors: ['#f19057', '#7b45c1', '#72dec8', '#0c1733'],
    primary: '#7b45c1',
    primaryForeground: '#ffffff',
    recommendedFor: ['frost-dark', 'dark', 'noir'],
    sourceTitle: 'Orange, purple, and mint',
    sourceSeed: 'kUvWQjwkOy-mmsYbFUog',
  },
]

export function getThemePalette(id: string | null | undefined): ThemePalette | null {
  if (!id) return null
  return themePalettes.find((p) => p.id === id) ?? null
}

/** #rrggbb / #rgb → CSS 变量格式 "H S% L%" */
export function hexToHslTriplet(hex: string): string | null {
  const match = hex.trim().match(/^#?([0-9a-f]{3}|[0-9a-f]{6})$/i)
  if (!match) return null
  let raw = match[1]
  if (raw.length === 3) raw = raw.split('').map((c) => c + c).join('')
  const r = parseInt(raw.slice(0, 2), 16) / 255
  const g = parseInt(raw.slice(2, 4), 16) / 255
  const b = parseInt(raw.slice(4, 6), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  let h = 0
  let s = 0
  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)
    switch (max) {
      case r: h = (g - b) / d + (g < b ? 6 : 0); break
      case g: h = (b - r) / d + 2; break
      default: h = (r - g) / d + 4
    }
    h *= 60
  }
  return `${h.toFixed(1)} ${(s * 100).toFixed(1)}% ${(l * 100).toFixed(1)}%`
}

/** 生成覆盖到当前主题的强调色变量 */
export function buildPaletteVars(palette: ThemePalette): Record<string, string> {
  const primary = hexToHslTriplet(palette.primary)
  const foreground = hexToHslTriplet(palette.primaryForeground) ?? '0 0% 100%'
  if (!primary) return {}
  return {
    '--primary': primary,
    '--primary-foreground': foreground,
    '--ring': primary,
    '--sidebar-primary': primary,
    '--sidebar-primary-foreground': foreground,
    '--sidebar-ring': primary,
  }
}
