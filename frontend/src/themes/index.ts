export type ThemeMotionName = 'none' | 'float' | 'bob' | 'sway' | 'pulse' | 'spin' | 'sparkle'

export interface ThemeMotion {
  animation: ThemeMotionName
  duration?: number
  delay?: number
}

export interface ThemeDecoration {
  image: string
  position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'top-center'
  offsetX?: number
  offsetY?: number
  size?: number
  opacity?: number
  /** 装饰图循环动效 */
  animation?: ThemeMotionName
  duration?: number
  delay?: number
}

export interface ThemeSlots {
  /** 首页主视觉插画 URL */
  homeHero?: string
  /** 首页气泡文案 */
  homeBannerText?: string
  /** 空状态插画 URL */
  emptyState?: string
  /** 分类名/分类编码 → 图标 URL */
  categoryIcons?: Record<string, string>
  /** 功能图标名 → 图标 URL */
  iconSet?: Record<string, string>
  /** 语义卡片配色（收入/支出/结余/账户） */
  statCardColors?: {
    income?: string
    expense?: string
    net?: string
    accounts?: string
    foreground?: string
    mutedForeground?: string
  }
  /** 卡片 key → 插画 URL */
  cardIllustrations?: Record<string, string>
  /** 首页顶部横幅 URL */
  headerBanner?: string
  /** 固定装饰图 */
  decorations?: ThemeDecoration[]
  /** 元素循环动效：hero 首页主视觉 / banner 顶部横幅 / empty 空状态插画 / cardArt 卡片插画 */
  motions?: {
    hero?: ThemeMotion
    banner?: ThemeMotion
    empty?: ThemeMotion
    cardArt?: ThemeMotion
  }
}

export interface Theme {
  id: string
  name: string
  description: string
  vars: Record<string, string>
  fontFamily: string
  mode: 'light' | 'dark'
  /** 主题插槽（自定义主题由 theme.json 的 slots 提供，路径已转为素材 URL） */
  slots?: ThemeSlots
}

export const themes: Record<string, Theme> = {
  // ==================== 手工记账本 ====================
  craft: {
    id: 'craft',
    name: '手工记账本',
    description: '手工票据、复古收银机、牛皮纸、橡皮章、手写笔记',
    mode: 'light',
    fontFamily: '"Crimson Text", "Noto Serif SC", "宋体", SimSun, serif',
    vars: {
      '--background': '42 38% 94%',
      '--foreground': '215 28% 20%',
      '--card': '42 30% 98%',
      '--card-foreground': '215 28% 20%',
      '--popover': '42 30% 98%',
      '--popover-foreground': '215 28% 20%',
      '--primary': '15 50% 44%',
      '--primary-foreground': '42 35% 96%',
      '--secondary': '42 18% 88%',
      '--secondary-foreground': '215 28% 22%',
      '--muted': '42 12% 85%',
      '--muted-foreground': '215 12% 48%',
      '--accent': '212 28% 38%',
      '--accent-foreground': '42 35% 96%',
      '--destructive': '0 60% 48%',
      '--destructive-foreground': '42 35% 96%',
      '--border': '215 12% 65%',
      '--input': '42 10% 82%',
      '--ring': '15 50% 44%',
      '--sidebar-background': '212 25% 26%',
      '--sidebar-foreground': '42 28% 90%',
      '--sidebar-primary': '15 55% 48%',
      '--sidebar-primary-foreground': '42 35% 96%',
      '--sidebar-accent': '212 20% 30%',
      '--sidebar-accent-foreground': '42 28% 90%',
      '--sidebar-border': '212 18% 20%',
      '--sidebar-ring': '15 50% 44%',
    },
  },

  // ==================== 旧式电报机·CRT 绿屏终端 ====================
  telegram: {
    id: 'telegram',
    name: '旧式电报机',
    description: 'CRT 绿屏终端、荧光字符、点阵打印纸、电报机纸条、80年代办公室',
    mode: 'dark',
    fontFamily: '"JetBrains Mono", "Courier New", monospace',
    vars: {
      '--background': '120 12% 8%',
      '--foreground': '120 45% 78%',
      '--card': '42 25% 93%',
      '--card-foreground': '120 9% 13%',
      '--popover': '42 25% 93%',
      '--popover-foreground': '120 9% 13%',
      '--primary': '120 45% 42%',
      '--primary-foreground': '120 45% 92%',
      '--secondary': '120 8% 16%',
      '--secondary-foreground': '120 45% 78%',
      '--muted': '120 8% 14%',
      '--muted-foreground': '120 25% 58%',
      '--accent': '6 70% 56%',
      '--accent-foreground': '0 0% 95%',
      '--destructive': '6 70% 50%',
      '--destructive-foreground': '0 0% 95%',
      '--border': '120 15% 32%',
      '--input': '120 10% 14%',
      '--ring': '120 45% 45%',
      '--sidebar-background': '120 14% 6%',
      '--sidebar-foreground': '120 42% 62%',
      '--sidebar-primary': '120 45% 48%',
      '--sidebar-primary-foreground': '120 45% 92%',
      '--sidebar-accent': '120 14% 12%',
      '--sidebar-accent-foreground': '120 42% 62%',
      '--sidebar-border': '120 14% 16%',
      '--sidebar-ring': '120 45% 45%',
    },
  },

  // ==================== 植物记账簿·清新绿 ====================
  botanical: {
    id: 'botanical',
    name: '植物记账簿',
    description: '浅苔白底、白卡片、嫩芽绿与珊瑚点缀，清爽简洁',
    mode: 'light',
    fontFamily: '"Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    vars: {
      '--background': '90 25% 97%',
      '--foreground': '150 12% 16%',
      '--card': '0 0% 100%',
      '--card-foreground': '150 12% 16%',
      '--popover': '0 0% 100%',
      '--popover-foreground': '150 12% 16%',
      '--primary': '146 48% 38%',
      '--primary-foreground': '0 0% 100%',
      '--secondary': '100 22% 94%',
      '--secondary-foreground': '150 12% 18%',
      '--muted': '100 20% 95%',
      '--muted-foreground': '150 6% 44%',
      '--accent': '12 70% 60%',
      '--accent-foreground': '0 0% 100%',
      '--destructive': '2 65% 52%',
      '--destructive-foreground': '0 0% 100%',
      '--border': '110 14% 89%',
      '--input': '110 14% 91%',
      '--ring': '146 48% 38%',
      '--sidebar-background': '110 28% 95%',
      '--sidebar-foreground': '150 14% 24%',
      '--sidebar-primary': '146 48% 38%',
      '--sidebar-primary-foreground': '0 0% 100%',
      '--sidebar-accent': '110 24% 90%',
      '--sidebar-accent-foreground': '150 14% 24%',
      '--sidebar-border': '110 15% 87%',
      '--sidebar-ring': '146 48% 38%',
    },
  },

  // ==================== 糖果铺·玻璃罐记账 ====================
  candy: {
    id: 'candy',
    name: '糖果铺',
    description: '薄荷绿玻璃罐、草莓硬糖粉、柠檬黄点缀、透明质感、奶油色背景',
    mode: 'light',
    fontFamily: '"Fredoka", "Nunito", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif',
    vars: {
      '--background': '39 88% 97%',
      '--foreground': '289 14% 22%',
      '--card': '0 0% 100%',
      '--card-foreground': '289 14% 22%',
      '--popover': '0 0% 100%',
      '--popover-foreground': '289 14% 22%',
      '--primary': '0 77% 74%',
      '--primary-foreground': '0 0% 100%',
      '--secondary': '160 38% 75%',
      '--secondary-foreground': '289 14% 22%',
      '--muted': '39 40% 94%',
      '--muted-foreground': '283 9% 40%',
      '--accent': '45 86% 72%',
      '--accent-foreground': '289 14% 22%',
      '--destructive': '0 65% 55%',
      '--destructive-foreground': '0 0% 100%',
      '--border': '160 38% 80%',
      '--input': '39 50% 94%',
      '--ring': '0 77% 74%',
      '--sidebar-background': '39 88% 97%',
      '--sidebar-foreground': '289 14% 22%',
      '--sidebar-primary': '0 77% 74%',
      '--sidebar-primary-foreground': '0 0% 100%',
      '--sidebar-accent': '160 38% 85%',
      '--sidebar-accent-foreground': '289 14% 22%',
      '--sidebar-border': '160 38% 82%',
      '--sidebar-ring': '0 77% 74%',
    },
  },

  // ==================== 抽象艺术构成 · 原色记账 ====================
  mondrian: {
    id: 'mondrian',
    name: '原色构成',
    description: '蒙德里安几何抽象、红黄蓝原色块、黑线分割、包豪斯网格',
    mode: 'light',
    fontFamily: '"Bebas Neue", "DM Sans", "Noto Sans SC", "PingFang SC", sans-serif',
    vars: {
      '--background': '0 0% 96%',
      '--foreground': '0 0% 10%',
      '--card': '0 0% 100%',
      '--card-foreground': '0 0% 10%',
      '--popover': '0 0% 100%',
      '--popover-foreground': '0 0% 10%',
      '--primary': '355 78% 56%',
      '--primary-foreground': '0 0% 100%',
      '--secondary': '0 0% 92%',
      '--secondary-foreground': '0 0% 10%',
      '--muted': '0 0% 88%',
      '--muted-foreground': '0 0% 40%',
      '--accent': '203 100% 36%',
      '--accent-foreground': '0 0% 100%',
      '--destructive': '355 78% 56%',
      '--destructive-foreground': '0 0% 100%',
      '--border': '0 0% 10%',
      '--input': '0 0% 90%',
      '--ring': '203 100% 36%',
      '--sidebar-background': '0 0% 100%',
      '--sidebar-foreground': '0 0% 10%',
      '--sidebar-primary': '355 78% 56%',
      '--sidebar-primary-foreground': '0 0% 100%',
      '--sidebar-accent': '0 0% 92%',
      '--sidebar-accent-foreground': '0 0% 10%',
      '--sidebar-border': '0 0% 10%',
      '--sidebar-ring': '203 100% 36%',
    },
  },

  // ==================== 蕾丝洛可可：象牙奶油纸 + 香槟金线 + 藕粉缎带 ====================
  rococo: {
    id: 'rococo',
    name: '蕾丝洛可可',
    description: '象牙奶油纸、香槟金双描边、四角花饰、藕粉缎带按钮、页眉蕾丝牙边',
    mode: 'light',
    fontFamily: '"Playfair Display", "Noto Serif SC", "Songti SC", serif',
    vars: {
      '--background': '38 42% 96%',
      '--foreground': '330 12% 21%',
      '--card': '40 56% 99%',
      '--card-foreground': '330 12% 21%',
      '--popover': '40 56% 99%',
      '--popover-foreground': '330 12% 21%',
      '--primary': '344 42% 55%',
      '--primary-foreground': '40 56% 98%',
      '--secondary': '36 32% 91%',
      '--secondary-foreground': '330 12% 23%',
      '--muted': '36 26% 91%',
      '--muted-foreground': '330 8% 44%',
      '--accent': '38 46% 63%',
      '--accent-foreground': '330 14% 16%',
      '--destructive': '0 52% 48%',
      '--destructive-foreground': '40 56% 98%',
      '--border': '36 26% 83%',
      '--input': '38 30% 95%',
      '--ring': '344 42% 55%',
      '--sidebar-background': '332 16% 23%',
      '--sidebar-foreground': '40 42% 91%',
      '--sidebar-primary': '38 50% 64%',
      '--sidebar-primary-foreground': '332 16% 14%',
      '--sidebar-accent': '332 14% 29%',
      '--sidebar-accent-foreground': '40 42% 91%',
      '--sidebar-border': '332 14% 18%',
      '--sidebar-ring': '38 50% 64%',
    },
  },

  // ==================== 茶室：宣纸 + 朱印 + 茶绿 + 冰裂纹 ====================
  washi: {
    id: 'washi',
    name: '茶室',
    description: '中式茶室实景、宣纸底纹、冰裂纹、朱印红按钮、墨线双框',
    mode: 'light',
    fontFamily: '"Cormorant Garamond", "Noto Serif SC", "Songti SC", serif',
    vars: {
      '--background': '40 28% 93%',
      '--foreground': '25 14% 19%',
      '--card': '40 34% 97%',
      '--card-foreground': '25 14% 19%',
      '--popover': '40 34% 97%',
      '--popover-foreground': '25 14% 19%',
      '--primary': '6 58% 47%',
      '--primary-foreground': '40 40% 97%',
      '--secondary': '40 22% 87%',
      '--secondary-foreground': '25 14% 21%',
      '--muted': '40 18% 87%',
      '--muted-foreground': '25 8% 43%',
      '--accent': '100 20% 35%',
      '--accent-foreground': '40 40% 97%',
      '--destructive': '0 55% 44%',
      '--destructive-foreground': '40 40% 97%',
      '--border': '30 16% 73%',
      '--input': '40 22% 90%',
      '--ring': '6 58% 47%',
      '--sidebar-background': '160 12% 19%',
      '--sidebar-foreground': '40 28% 88%',
      '--sidebar-primary': '6 55% 52%',
      '--sidebar-primary-foreground': '40 40% 97%',
      '--sidebar-accent': '160 10% 25%',
      '--sidebar-accent-foreground': '40 28% 88%',
      '--sidebar-border': '160 10% 14%',
      '--sidebar-ring': '6 55% 52%',
    },
  },

  // ==================== 黑金账簿：墨黑漆面 + 金线 + 金箔按钮 ====================
  noir: {
    id: 'noir',
    name: '黑金账簿',
    description: '墨黑漆面、金丝双描边、角部金饰、金箔渐变按钮、顶部金光',
    mode: 'dark',
    fontFamily: '"Cormorant Garamond", "Noto Serif SC", "Songti SC", serif',
    vars: {
      '--background': '220 9% 8%',
      '--foreground': '40 18% 88%',
      '--card': '220 8% 12%',
      '--card-foreground': '40 18% 90%',
      '--popover': '220 8% 13%',
      '--popover-foreground': '40 18% 90%',
      '--primary': '38 50% 55%',
      '--primary-foreground': '220 12% 8%',
      '--secondary': '220 6% 17%',
      '--secondary-foreground': '40 18% 88%',
      '--muted': '220 6% 15%',
      '--muted-foreground': '40 9% 60%',
      '--accent': '38 38% 44%',
      '--accent-foreground': '220 12% 8%',
      '--destructive': '0 55% 48%',
      '--destructive-foreground': '40 20% 94%',
      '--border': '40 10% 26%',
      '--input': '220 6% 15%',
      '--ring': '38 50% 58%',
      '--sidebar-background': '220 11% 6%',
      '--sidebar-foreground': '40 16% 80%',
      '--sidebar-primary': '38 50% 56%',
      '--sidebar-primary-foreground': '220 12% 8%',
      '--sidebar-accent': '220 8% 12%',
      '--sidebar-accent-foreground': '40 16% 80%',
      '--sidebar-border': '40 8% 20%',
      '--sidebar-ring': '38 50% 56%',
    },
  },

  // ==================== 霜玻璃：iOS 毛玻璃（浅） ====================
  frost: {
    id: 'frost',
    name: '霜玻璃',
    description: '五色柔光壁纸、三档亚克力玻璃、分段控件、胶囊按钮',
    mode: 'light',
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    vars: {
      '--background': '210 40% 97%',
      '--foreground': '222 22% 18%',
      '--card': '0 0% 100%',
      '--card-foreground': '222 22% 18%',
      '--popover': '0 0% 100%',
      '--popover-foreground': '222 22% 18%',
      '--primary': '211 100% 50%',
      '--primary-foreground': '0 0% 100%',
      '--secondary': '210 26% 93%',
      '--secondary-foreground': '222 22% 20%',
      '--muted': '210 22% 92%',
      '--muted-foreground': '215 14% 45%',
      '--accent': '199 90% 52%',
      '--accent-foreground': '0 0% 100%',
      '--destructive': '0 72% 51%',
      '--destructive-foreground': '0 0% 100%',
      '--border': '215 20% 88%',
      '--input': '215 20% 88%',
      '--ring': '211 100% 50%',
      '--sidebar-background': '0 0% 100%',
      '--sidebar-foreground': '222 22% 20%',
      '--sidebar-primary': '211 100% 50%',
      '--sidebar-primary-foreground': '0 0% 100%',
      '--sidebar-accent': '210 30% 94%',
      '--sidebar-accent-foreground': '222 22% 20%',
      '--sidebar-border': '215 20% 88%',
      '--sidebar-ring': '211 100% 50%',
    },
  },

  // ==================== 夜间霜玻璃：iOS 毛玻璃（深） ====================
  'frost-dark': {
    id: 'frost-dark',
    name: '夜间霜玻璃',
    description: '深海军蓝壁纸、三档暗色玻璃、分段控件、胶囊按钮',
    mode: 'dark',
    fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    vars: {
      '--background': '220 20% 10%',
      '--foreground': '210 20% 96%',
      '--card': '220 16% 16%',
      '--card-foreground': '210 20% 96%',
      '--popover': '220 16% 18%',
      '--popover-foreground': '210 20% 96%',
      '--primary': '211 100% 58%',
      '--primary-foreground': '0 0% 100%',
      '--secondary': '220 12% 20%',
      '--secondary-foreground': '210 20% 94%',
      '--muted': '220 12% 20%',
      '--muted-foreground': '215 12% 66%',
      '--accent': '199 88% 50%',
      '--accent-foreground': '0 0% 100%',
      '--destructive': '0 65% 52%',
      '--destructive-foreground': '0 0% 100%',
      '--border': '220 10% 28%',
      '--input': '220 10% 26%',
      '--ring': '211 100% 62%',
      '--sidebar-background': '220 18% 12%',
      '--sidebar-foreground': '210 18% 88%',
      '--sidebar-primary': '211 100% 62%',
      '--sidebar-primary-foreground': '0 0% 100%',
      '--sidebar-accent': '220 12% 22%',
      '--sidebar-accent-foreground': '210 18% 92%',
      '--sidebar-border': '220 10% 24%',
      '--sidebar-ring': '211 100% 62%',
    },
  },

  // ==================== 基础浅色（系统默认浅色） ====================
  light: {
    id: 'light',
    name: '浅色',
    description: '干净清爽的浅色主题',
    mode: 'light',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif',
    vars: {
      '--background': '0 0% 100%',
      '--foreground': '222.2 47% 11%',
      '--card': '0 0% 100%',
      '--card-foreground': '222.2 47% 11%',
      '--popover': '0 0% 100%',
      '--popover-foreground': '222.2 47% 11%',
      '--primary': '24 95% 53%',
      '--primary-foreground': '0 0% 100%',
      '--secondary': '210 40% 96%',
      '--secondary-foreground': '222.2 47% 11%',
      '--muted': '210 40% 96%',
      '--muted-foreground': '215 16% 47%',
      '--accent': '210 40% 96%',
      '--accent-foreground': '222.2 47% 11%',
      '--destructive': '0 72% 51%',
      '--destructive-foreground': '210 40% 98%',
      '--border': '214 32% 91%',
      '--input': '214 32% 91%',
      '--ring': '24 95% 53%',
      '--sidebar-background': '0 0% 98%',
      '--sidebar-foreground': '222.2 47% 11%',
      '--sidebar-primary': '24 95% 53%',
      '--sidebar-primary-foreground': '0 0% 100%',
      '--sidebar-accent': '210 40% 96%',
      '--sidebar-accent-foreground': '222.2 47% 11%',
      '--sidebar-border': '214 32% 91%',
      '--sidebar-ring': '24 95% 53%',
    },
  },

  // ==================== 基础深色（系统默认深色） ====================
  dark: {
    id: 'dark',
    name: '深色',
    description: '深色背景配橙色强调',
    mode: 'dark',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif',
    vars: {
      '--background': '222.2 47% 11%',
      '--foreground': '210 40% 98%',
      '--card': '217 33% 17%',
      '--card-foreground': '210 40% 98%',
      '--popover': '217 33% 17%',
      '--popover-foreground': '210 40% 98%',
      '--primary': '24 95% 53%',
      '--primary-foreground': '0 0% 100%',
      '--secondary': '217 19% 27%',
      '--secondary-foreground': '210 40% 98%',
      '--muted': '217 19% 27%',
      '--muted-foreground': '215 20% 65%',
      '--accent': '217 19% 27%',
      '--accent-foreground': '210 40% 98%',
      '--destructive': '0 72% 51%',
      '--destructive-foreground': '210 40% 98%',
      '--border': '217 19% 27%',
      '--input': '217 19% 27%',
      '--ring': '24 95% 53%',
      '--sidebar-background': '222.2 47% 11%',
      '--sidebar-foreground': '210 40% 98%',
      '--sidebar-primary': '24 95% 53%',
      '--sidebar-primary-foreground': '0 0% 100%',
      '--sidebar-accent': '217 19% 27%',
      '--sidebar-accent-foreground': '210 40% 98%',
      '--sidebar-border': '217 19% 27%',
      '--sidebar-ring': '24 95% 53%',
    },
  },
}

/** 用户可选的创意主题 ID 列表（不含基础 light/dark） */
export const creativeThemeIds = ['craft', 'telegram', 'botanical', 'candy', 'mondrian', 'rococo', 'washi', 'noir', 'frost', 'frost-dark']

export const defaultTheme = 'dark'

export function getTheme(id: string): Theme {
  return themes[id] || themes[defaultTheme]
}

/** 检测系统是否为深色模式 */
export function getSystemThemeId(): string {
  if (typeof window === 'undefined') return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}
