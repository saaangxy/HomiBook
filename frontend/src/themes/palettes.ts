export interface ThemePalette {
  id: string
  name: string
  description: string
  /** Grabient 原始色带（用于署名与参考） */
  colors: string[]
  /** 主色 → --primary / --ring / --sidebar-primary */
  primary: string
  primaryForeground: string
  /** 辅色 → --secondary / --sidebar-accent */
  secondary: string
  secondaryForeground: string
  /** 强调色 → --accent */
  accent: string
  accentForeground: string
  /** 图表色 → --chart-1..n 与图表系列配色 */
  chart: string[]
  /** 推荐适用的主题 id */
  recommendedFor: string[]
  sourceTitle: string
  sourceSeed: string
}

/**
 * 通过 Grabient 精选的几组配色。
 * 每个方案由一组色号同时驱动主色、辅色、强调色与图表色。
 */
export const themePalettes: ThemePalette[] = [
  {
    id: 'forest',
    name: '森林苔藓',
    description: '深林青绿',
    colors: ['#558862', '#025f3e', '#003729', '#001913'],
    primary: '#025f3e',
    primaryForeground: '#ffffff',
    secondary: '#558862',
    secondaryForeground: '#ffffff',
    accent: '#003729',
    accentForeground: '#d9f2e4',
    chart: ['#025f3e', '#558862', '#003729', '#7fb069', '#a3c9a8', '#4a7c9a', '#d9b249', '#c44e3a'],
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
    secondary: '#ffc2d3',
    secondaryForeground: '#3a1d30',
    accent: '#fee0c9',
    accentForeground: '#3a1d30',
    chart: ['#fe8cc6', '#ff8dd2', '#ffa1d6', '#ffc2d3', '#fee0c9', '#e86fa8', '#f7a1b8', '#d96a9a', '#f7c6a8', '#b86a9a'],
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
    secondary: '#3baea6',
    secondaryForeground: '#062b28',
    accent: '#fa613a',
    accentForeground: '#2a0d06',
    chart: ['#b93549', '#3baea6', '#fa613a', '#e0a458', '#4a7c9a', '#8c3a2f', '#6b8b5a', '#c98a9a', '#d94a3a', '#2e5a6b'],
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
    secondary: '#392b16',
    secondaryForeground: '#f5e6a8',
    accent: '#906b20',
    accentForeground: '#f5e6a8',
    chart: ['#d9b249', '#f5e6a8', '#906b20', '#392b16', '#c9a227', '#e0c070', '#8f7a3f', '#b08d57', '#6f6144', '#d9c08a'],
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
    secondary: '#a0bcce',
    secondaryForeground: '#14243a',
    accent: '#d7e9ef',
    accentForeground: '#14243a',
    chart: ['#465e85', '#6a89a9', '#2b3a5a', '#a0bcce', '#d7e9ef', '#3b82f6', '#22c55e', '#f59e0b', '#ef4444', '#8b5cf6'],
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
    secondary: '#72dec8',
    secondaryForeground: '#06231f',
    accent: '#f19057',
    accentForeground: '#2a1005',
    chart: ['#7b45c1', '#72dec8', '#f19057', '#0c1733', '#f6c453', '#e05d8a', '#5b8def', '#9b6be8', '#4fd1c5', '#f6a04d'],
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

/** 生成覆盖到当前主题的整套配色变量：主色、辅色、强调色与图表色 */
export function buildPaletteVars(palette: ThemePalette): Record<string, string> {
  const primary = hexToHslTriplet(palette.primary)
  if (!primary) return {}
  const primaryForeground = hexToHslTriplet(palette.primaryForeground) ?? '0 0% 100%'
  const vars: Record<string, string> = {
    '--primary': primary,
    '--primary-foreground': primaryForeground,
    '--ring': primary,
    '--sidebar-primary': primary,
    '--sidebar-primary-foreground': primaryForeground,
    '--sidebar-ring': primary,
  }
  const secondary = hexToHslTriplet(palette.secondary)
  if (secondary) {
    const secondaryForeground = hexToHslTriplet(palette.secondaryForeground) ?? '0 0% 100%'
    vars['--secondary'] = secondary
    vars['--secondary-foreground'] = secondaryForeground
    vars['--sidebar-accent'] = secondary
    vars['--sidebar-accent-foreground'] = secondaryForeground
  }
  const accent = hexToHslTriplet(palette.accent)
  if (accent) {
    vars['--accent'] = accent
    vars['--accent-foreground'] = hexToHslTriplet(palette.accentForeground) ?? '0 0% 100%'
  }
  palette.chart.forEach((color, index) => {
    const hsl = hexToHslTriplet(color)
    if (hsl) vars[`--chart-${index + 1}`] = hsl
  })
  return vars
}
