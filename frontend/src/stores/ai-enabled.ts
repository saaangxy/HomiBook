import { useEffect, useSyncExternalStore } from 'react'
import { useAuthStore } from './auth'
import { fetchAIConfig } from '@/api/chat'

/**
 * AI 助手总开关（按账号隔离）。
 * 关闭后全局隐藏 AI 助手入口（形象与聊天窗口）。
 */
const cache = new Map<string, boolean>()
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
  const task = fetchAIConfig()
    .then((res) => {
      cache.set(userId, !!res.enabled)
      notify()
    })
    .catch(() => {
      /* 加载失败按未启用处理，不展示 AI 入口 */
    })
    .finally(() => {
      pending.delete(userId)
    })
  pending.set(userId, task)
}

/** 设置页保存成功后调用，让全局入口立即响应开关变化 */
export function setAiAssistantEnabled(enabled: boolean) {
  const userId = useAuthStore.getState().user?.id
  if (!userId) return
  cache.set(userId, enabled)
  notify()
}

export function useAiAssistantEnabled(): boolean {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const enabled = useSyncExternalStore(
    subscribe,
    () => (userId ? cache.get(userId) ?? false : false),
    () => false,
  )
  useEffect(() => {
    if (userId) ensureLoaded(userId)
  }, [userId])
  return enabled
}
