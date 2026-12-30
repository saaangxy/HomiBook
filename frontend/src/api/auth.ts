import { api } from './http'

export interface AuthUser {
  id: string
  email: string
  username: string | null
  nickname: string | null
  role: string
  theme: string
  mobileTheme?: string
  themeLight?: string | null
  themeDark?: string | null
  mobileThemeLight?: string | null
  mobileThemeDark?: string | null
  onboardingCompleted?: boolean
}

export const authApi = {
  login: (account: string, password: string) =>
    api.post<{ token: string; user: AuthUser }>('/api/auth/login', { account, password }),

  register: (username: string, email: string, password: string, nickname?: string) =>
    api.post<{ id: string; username: string; email: string; nickname: string | null; role: string }>('/api/auth/register', { username, email, password, nickname }),

  me: () =>
    api.get<AuthUser>('/api/auth/me'),

  updateProfile: (nickname?: string, theme?: string) =>
    api.patch<AuthUser>('/api/auth/me', { nickname, theme }),

  /** 更新跟随系统的浅色/深色主题映射（null 表示回退内置 light/dark） */
  updateThemePrefs: (data: { themeLight?: string | null; themeDark?: string | null }) =>
    api.patch<AuthUser>('/api/auth/me', data),

  completeOnboarding: () =>
    api.patch<AuthUser>('/api/auth/me', { onboardingCompleted: true }),

  changePassword: (currentPassword: string, newPassword: string) =>
    api.patch<{ success: boolean }>('/api/auth/me/password', { currentPassword, newPassword }),
}
