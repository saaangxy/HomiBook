import { useEffect, useSyncExternalStore } from 'react'
import { useAuthStore } from './auth'
import { useAiAvatarConfig } from './ai-avatar'
import { fetchAssistantProfile } from '@/api/chat'

/**
 * 助手个性化信息（按账号隔离）。
 * 名称用于界面展示，并作为动态上下文注入到对话（不改变系统提示词）；欢迎语只用于聊天界面。
 */
export const DEFAULT_ASSISTANT_NAME = 'AI 助手'

/** 默认欢迎语：{name} 会替换成助手名称 */
export const DEFAULT_ASSISTANT_GREETING =
  '你好，我是 {name}。可以问我：本月花了多少？餐饮超预算了吗？帮我分析一下支出趋势。'

/** 未配置快捷短语时的默认值（与后端、移动端默认值一致） */
export const DEFAULT_QUICK_PROMPTS = ['本月花了多少？', '餐饮超预算了吗？', '帮我分析支出趋势']

interface CachedProfile {
  name: string
  greeting: string
  quickPrompts: string[]
}

const cache = new Map<string, CachedProfile>()
const pending = new Map<string, Promise<void>>()
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function ensureLoaded(userId: string) {
  if (cache.has(userId) || pending.has(userId)) return
  const task = fetchAssistantProfile()
    .then((res) => {
      cache.set(userId, {
        name: res.name || '',
        greeting: res.greeting || '',
        quickPrompts: res.quickPrompts ?? DEFAULT_QUICK_PROMPTS,
      })
      notify()
    })
    .catch(() => {
      /* 加载失败时保留默认名称，不阻塞界面 */
    })
    .finally(() => {
      pending.delete(userId)
    })
  pending.set(userId, task)
}

/** 设置页保存成功后调用，让所有使用名称/欢迎语的组件立即刷新 */
export function setAssistantProfileCache(profile: { name: string; greeting: string; quickPrompts: string[] }) {
  const userId = useAuthStore.getState().user?.id
  if (!userId) return
  cache.set(userId, { name: profile.name, greeting: profile.greeting, quickPrompts: profile.quickPrompts })
  notify()
}

export function useAssistantName(): string {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const avatar = useAiAvatarConfig()
  const name = useSyncExternalStore(
    subscribe,
    () => (userId ? cache.get(userId)?.name ?? '' : ''),
    () => '',
  )
  useEffect(() => {
    if (userId) ensureLoaded(userId)
  }, [userId])
  const avatarName = (avatar.kind === 'petx' ? avatar.packName : avatar.modelName).trim()
  return name.trim() || avatarName || DEFAULT_ASSISTANT_NAME
}

/** 自定义欢迎语；为空时调用方使用默认欢迎语 */
export function useAssistantGreeting(): string {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const greeting = useSyncExternalStore(
    subscribe,
    () => (userId ? cache.get(userId)?.greeting ?? '' : ''),
    () => '',
  )
  useEffect(() => {
    if (userId) ensureLoaded(userId)
  }, [userId])
  return greeting
}
