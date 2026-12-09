import { useEffect, useSyncExternalStore } from 'react'
import { useAuthStore } from './auth'
import { fetchAssistantProfile } from '@/api/chat'

/**
 * 助手个性化信息（按账号隔离）。
 * 名称参与系统提示词与标题；欢迎语只用于聊天界面，不影响提示词缓存。
 */
export const DEFAULT_ASSISTANT_NAME = 'AI 助手'

/** 默认欢迎语：{name} 会替换成助手名称 */
export const DEFAULT_ASSISTANT_GREETING =
  '你好，我是 {name}。可以问我：本月花了多少？餐饮超预算了吗？帮我分析一下支出趋势。'

interface CachedProfile {
  name: string
  greeting: string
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
      cache.set(userId, { name: res.name || '', greeting: res.greeting || '' })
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
export function setAssistantProfileCache(profile: { name: string; greeting: string }) {
  const userId = useAuthStore.getState().user?.id
  if (!userId) return
  cache.set(userId, { name: profile.name, greeting: profile.greeting })
  notify()
}

export function useAssistantName(): string {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const name = useSyncExternalStore(
    subscribe,
    () => (userId ? cache.get(userId)?.name ?? '' : ''),
    () => '',
  )
  useEffect(() => {
    if (userId) ensureLoaded(userId)
  }, [userId])
  return name || DEFAULT_ASSISTANT_NAME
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
