/**
 * 自定义主题的公共常量：内置主题 id、Web 变量白名单与继承基线、体积/数量限制。
 * 与前端 frontend/src/themes/index.ts 的内置 light/dark 变量保持同源。
 */

/** 内置主题 id：自定义主题不得占用 */
export const BUILTIN_THEME_IDS = new Set([
  'system', 'light', 'dark', 'craft', 'telegram', 'botanical', 'candy',
  'mondrian', 'rococo', 'washi', 'noir', 'frost', 'frost-dark',
])

/** 主题 id 规则：小写字母开头，仅含小写字母/数字/连字符，2-32 位 */
export const THEME_ID_RE = /^[a-z][a-z0-9-]{1,31}$/

/** Web 主题核心必填变量（其余变量按 mode 从内置 light/dark 继承） */
export const CORE_WEB_VARS = [
  '--background',
  '--foreground',
  '--card',
  '--primary',
  '--primary-foreground',
  '--accent',
  '--border',
  '--sidebar-background',
] as const

/** 内置浅色主题变量（继承基线） */
export const BASE_LIGHT_VARS: Record<string, string> = {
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
}

/** 内置深色主题变量（继承基线） */
export const BASE_DARK_VARS: Record<string, string> = {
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
}

export const BASE_VARS_BY_MODE: Record<'light' | 'dark', Record<string, string>> = {
  light: BASE_LIGHT_VARS,
  dark: BASE_DARK_VARS,
}

export const DEFAULT_FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang SC", "Microsoft YaHei", sans-serif'

/** 体积与数量限制 */
export const LIMITS = {
  /** 主题包（zip / 结构化 JSON 全部文件合计）上限 */
  packageBytes: 16 * 1024 * 1024,
  /** theme.css 上限 */
  cssBytes: 400 * 1024,
  /** 单个资源文件上限（含像素中文字体） */
  assetBytes: 6 * 1024 * 1024,
  /** 资源文件数量上限 */
  assetCount: 60,
  /** 压缩包条目数量上限 */
  entryCount: 200,
  /** 文本字段长度上限 */
  nameMax: 40,
  descriptionMax: 200,
  fontFamilyMax: 200,
}

/** 允许的资源文件扩展名（不含 svg：避免同源脚本执行风险） */
export const ALLOWED_ASSET_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif',
  '.woff', '.woff2', '.ttf', '.otf',
])

export const ASSET_MIME_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
}
