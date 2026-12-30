import { create } from 'zustand'
import { persist } from 'zustand/middleware'

interface User {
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
  /** 是否已完成/跳过配置引导（仅管理员首次登录展示） */
  onboardingCompleted?: boolean
}

interface AuthState {
  token: string | null
  user: User | null
  setAuth: (token: string, user: User) => void
  updateUser: (user: User) => void
  logout: () => void
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      user: null,
      setAuth: (token, user) => set({ token, user }),
      updateUser: (user) => set({ user }),
      logout: () => set({ token: null, user: null }),
    }),
    {
      name: 'auth-storage',
    }
  )
)