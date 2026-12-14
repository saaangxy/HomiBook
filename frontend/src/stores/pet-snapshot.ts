import { useSyncExternalStore } from 'react'
import { useAuthStore } from './auth'
import { useAiAvatarConfig } from './ai-avatar'
import { builtinPreviewUrl, isBuiltinModelId } from '@/lib/live2d-builtin'

/**
 * Live2D 桌宠静态截图（内存缓存，按账号 + 模型隔离）。
 *
 * 桌宠加载完成后截一张图，供浮动入口等场景在缺少运行库时复用；
 * 还没截到图时，内置模型回退到随包发布的静态预览图。
 */
const cache = new Map<string, string>()
const listeners = new Set<() => void>()
/** 截图版本号：新增截图时自增，供 useSyncExternalStore 触发重渲染 */
let revision = 0

function notify() {
  revision++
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

/** 某个模型已有的截图（形象列表缩略图用）；没有则返回 null */
export function getPetSnapshot(
  userId: string | null,
  modelId: string,
  entry: string,
): string | null {
  if (!userId || !modelId || !entry) return null
  return cache.get(snapshotKey(userId, modelId, entry)) ?? null
}

/** 截图缓存版本号（新增截图后变化，用于列表/卡片刷新） */
export function usePetSnapshotRevision(): number {
  return useSyncExternalStore(
    subscribe,
    () => revision,
    () => 0,
  )
}

/** 订阅某个模型的截图：截图生成后卡片自动从占位图标换成图片 */
export function usePetSnapshotFor(
  modelId: string | null | undefined,
  entry: string | null | undefined,
): string | null {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  return useSyncExternalStore(
    subscribe,
    () => (userId && modelId && entry ? cache.get(snapshotKey(userId, modelId, entry)) ?? null : null),
    () => null,
  )
}

/** 当前账号当前模型的桌宠截图；没有截图时内置模型回退到打包的静态预览图 */
export function usePetSnapshot(): string | null {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const avatar = useAiAvatarConfig()
  const key =
    userId && avatar.enabled && avatar.modelId && avatar.entry
      ? snapshotKey(userId, avatar.modelId, avatar.entry)
      : ''
  const cached = useSyncExternalStore(
    subscribe,
    () => (key ? cache.get(key) ?? null : null),
    () => null,
  )
  if (cached) return cached
  // 内置模型带 preview.png：缺运行库/截图未生成时也能展示静态形象
  if (avatar.enabled && avatar.modelId && avatar.entry && isBuiltinModelId(avatar.modelId)) {
    return builtinPreviewUrl(avatar.entry)
  }
  return null
}
