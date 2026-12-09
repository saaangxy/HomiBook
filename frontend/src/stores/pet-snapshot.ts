import { useSyncExternalStore } from 'react'
import { useAuthStore } from './auth'
import { useAiAvatarConfig } from './ai-avatar'

/**
 * Live2D 桌宠静态截图（内存缓存，按账号 + 模型隔离）。
 *
 * 聊天记录里每条消息都挂一个 Live2D 实例代价太高，这里在桌宠加载完成后
 * 截一张图复用为助手头像；未启用 Live2D / 还没截到图时聊天头像留空。
 */
const cache = new Map<string, string>()
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

function snapshotKey(userId: string, modelId: string, entry: string) {
  return `${userId}:${modelId}:${entry}`
}

export function setPetSnapshot(userId: string, modelId: string, entry: string, dataUrl: string) {
  const key = snapshotKey(userId, modelId, entry)
  if (cache.get(key) === dataUrl) return
  cache.set(key, dataUrl)
  notify()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 是否启用了 Live2D 形象（聊天头像据此决定隐藏 Bot / 换截图） */
export function usePetAvatarEnabled(): boolean {
  const avatar = useAiAvatarConfig()
  return !!(avatar.enabled && avatar.modelId && avatar.entry)
}

/** 当前账号当前模型的桌宠截图；没有截图时返回 null */
export function usePetSnapshot(): string | null {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const avatar = useAiAvatarConfig()
  const key =
    userId && avatar.enabled && avatar.modelId && avatar.entry
      ? snapshotKey(userId, avatar.modelId, avatar.entry)
      : ''
  return useSyncExternalStore(
    subscribe,
    () => (key ? cache.get(key) ?? null : null),
    () => null,
  )
}
