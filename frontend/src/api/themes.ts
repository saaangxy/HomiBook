import { api } from './http'

/** Web 端自定义主题定义（theme.json 规范化后，vars 已继承补全） */
export interface CustomWebThemeDef {
  name: string
  description: string
  mode: 'light' | 'dark'
  fontFamily: string
  vars: Record<string, string>
  hasCss: boolean
  assets: string[]
  slots?: {
    homeHero?: string
    homeBannerText?: string
    emptyState?: string
    categoryIcons?: Record<string, string>
    iconSet?: Record<string, string>
    statCardColors?: {
      income?: string
      expense?: string
      net?: string
      accounts?: string
      foreground?: string
      mutedForeground?: string
    }
    cardIllustrations?: Record<string, string>
    headerBanner?: string
    decorations?: Array<{
      image: string
      position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right' | 'top-center'
      offsetX?: number
      offsetY?: number
      size?: number
      opacity?: number
      animation?: 'none' | 'float' | 'bob' | 'sway' | 'pulse' | 'spin' | 'sparkle'
      duration?: number
      delay?: number
    }>
    motions?: {
      hero?: { animation: 'none' | 'float' | 'bob' | 'sway' | 'pulse' | 'spin' | 'sparkle'; duration?: number; delay?: number }
      banner?: { animation: 'none' | 'float' | 'bob' | 'sway' | 'pulse' | 'spin' | 'sparkle'; duration?: number; delay?: number }
      empty?: { animation: 'none' | 'float' | 'bob' | 'sway' | 'pulse' | 'spin' | 'sparkle'; duration?: number; delay?: number }
      cardArt?: { animation: 'none' | 'float' | 'bob' | 'sway' | 'pulse' | 'spin' | 'sparkle'; duration?: number; delay?: number }
    }
  }
}

/** 移动端自定义主题定义（mobile.json 规范化后） */
export interface CustomMobileThemeDef {
  name: string
  description: string
  mode: 'light' | 'dark'
  colors?: Record<string, unknown>
  radius?: Record<string, number>
  fonts?: Record<string, string>
  cardStyle?: Record<string, unknown>
  fab?: Record<string, unknown>
  decor?: Record<string, unknown>
  glass?: boolean
  sidebar?: Record<string, string>
}

export interface CustomThemeItem {
  id: string
  ownerId: string | null
  scope: 'global' | 'personal'
  web?: CustomWebThemeDef
  mobile?: CustomMobileThemeDef
  createdAt: string
  updatedAt: string
}

export const themesApi = {
  list: () => api.get<{ themes: CustomThemeItem[] }>('/api/themes'),

  getCss: (id: string) => api.get<{ css: string }>(`/api/themes/${encodeURIComponent(id)}/css`),

  uploadZip: (file: File, scope: 'personal' | 'global') =>
    api.uploadForm<{ theme: CustomThemeItem }>('/api/themes/upload', file, { scope }),

  deleteTheme: (id: string) =>
    api.delete<{ success: boolean }>(`/api/themes/${encodeURIComponent(id)}`),

  getGuide: () => api.get<{ markdown: string }>('/api/themes/guide'),
}
