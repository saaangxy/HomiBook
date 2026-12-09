import { useEffect, useSyncExternalStore } from 'react'
import { useAuthStore } from './auth'
import { live2dApi, type Live2DVersion } from '@/api/live2d'

/**
 * AI 桌宠配置（按账号隔离）。
 * 后端 systemConfig 保存（key `ai_live2d_config:{userId}`），换设备登录可恢复；
 * localStorage 仅作为本机缓存，保证首屏立即可读、断网时也能用。
 */
export interface AiAvatarConfig {
  enabled: boolean
  modelId: string | null
  modelName: string
  /** Cubism 版本；旧配置可能为空，运行时按 entry 后缀推断 */
  version: Live2DVersion | ''
  /** 模型 JSON 相对路径，随配置一起存，桌宠启动时不必再拉一次列表 */
  entry: string
  /** 桌宠显示尺寸（px） */
  size: number
  /** 模型在整体区域内的占比（%）：只影响模型缩放，不改变拖拽/气泡区域 */
  modelScale: number
  /** 模型长宽比（%）：100 保持原比例，>100 变宽，<100 变窄 */
  aspect: number
  /** 垂直偏移：模型在画布内上下移动的百分比（-120 ~ 120），用于修正部分模型偏上 */
  offsetY: number
  /** 水平偏移：模型在画布内左右移动的百分比（-120 ~ 120） */
  offsetX: number
  /** 右键互动时随机展示的文本，一行一条 */
  interactionTexts: string[]
}

export const AI_PET_SIZE_MIN = 40
export const AI_PET_SIZE_MAX = 600
export const AI_PET_SIZE_DEFAULT = 160
export const AI_PET_MODEL_SCALE_MIN = 20
export const AI_PET_MODEL_SCALE_MAX = 300
export const AI_PET_MODEL_SCALE_DEFAULT = 100
export const AI_PET_ASPECT_MIN = 25
export const AI_PET_ASPECT_MAX = 300
export const AI_PET_ASPECT_DEFAULT = 100
export const AI_PET_OFFSET_MIN = -120
export const AI_PET_OFFSET_MAX = 120
export const AI_PET_OFFSET_X_MIN = -120
export const AI_PET_OFFSET_X_MAX = 120
/** 右键互动文本上限 */
export const AI_PET_INTERACTION_MAX_COUNT = 20
export const AI_PET_INTERACTION_MAX_LENGTH = 50

/** 默认互动文本：设置页留空时也会用这些 */
export const AI_PET_INTERACTION_DEFAULTS: string[] = [
  '别戳啦，我在认真记账～',
  '今天也要好好记账哦',
  '有需要随时叫我',
  '要不要看看这个月的花销？',
  '一起攒钱吧！',
]

function clampSize(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return AI_PET_SIZE_DEFAULT
  return Math.min(AI_PET_SIZE_MAX, Math.max(AI_PET_SIZE_MIN, Math.round(n)))
}

function clampModelScale(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return AI_PET_MODEL_SCALE_DEFAULT
  return Math.min(AI_PET_MODEL_SCALE_MAX, Math.max(AI_PET_MODEL_SCALE_MIN, Math.round(n)))
}

function clampAspect(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return AI_PET_ASPECT_DEFAULT
  return Math.min(AI_PET_ASPECT_MAX, Math.max(AI_PET_ASPECT_MIN, Math.round(n)))
}

function clampOffset(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return 0
  return Math.min(AI_PET_OFFSET_MAX, Math.max(AI_PET_OFFSET_MIN, Math.round(n)))
}

/** 互动文本：旧配置没有该字段时用默认值；用户清空则保留空数组 */
function sanitizeInteractionTexts(value: unknown): string[] {
  if (!Array.isArray(value)) return [...AI_PET_INTERACTION_DEFAULTS]
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, AI_PET_INTERACTION_MAX_COUNT)
    .map((item) => item.slice(0, AI_PET_INTERACTION_MAX_LENGTH))
}

const DEFAULTS: AiAvatarConfig = Object.freeze({
  enabled: false,
  modelId: null,
  modelName: '',
  version: '',
  entry: '',
  size: AI_PET_SIZE_DEFAULT,
  modelScale: AI_PET_MODEL_SCALE_DEFAULT,
  aspect: AI_PET_ASPECT_DEFAULT,
  offsetY: 0,
  offsetX: 0,
  interactionTexts: AI_PET_INTERACTION_DEFAULTS,
})

const KEY_PREFIX = 'homibook-ai-avatar:'
const cache = new Map<string, AiAvatarConfig>()
const listeners = new Set<() => void>()

/** 已从服务端同步过的账号；保存防抖与同步中的请求 */
const syncedUsers = new Set<string>()
const syncPending = new Map<string, Promise<void>>()
const saveTimers = new Map<string, number>()

function notify() {
  for (const listener of listeners) listener()
}

function storageKey(userId: string) {
  return `${KEY_PREFIX}${userId}`
}

/** 把任意来源（本地缓存 / 服务端）的配置归一化到合法范围 */
function normalizeConfig(parsed: Partial<AiAvatarConfig> | null | undefined): AiAvatarConfig {
  if (!parsed) return DEFAULTS
  return {
    enabled: !!parsed.enabled,
    modelId: typeof parsed.modelId === 'string' ? parsed.modelId : null,
    modelName: typeof parsed.modelName === 'string' ? parsed.modelName : '',
    version: parsed.version === 'cubism2' || parsed.version === 'cubism4' ? parsed.version : '',
    entry: typeof parsed.entry === 'string' ? parsed.entry : '',
    size: clampSize(parsed.size),
    modelScale: clampModelScale(parsed.modelScale),
    aspect: clampAspect(parsed.aspect),
    offsetY: clampOffset(parsed.offsetY),
    offsetX: clampOffset(parsed.offsetX),
    interactionTexts: sanitizeInteractionTexts(parsed.interactionTexts),
  }
}

function persistLocal(userId: string, value: AiAvatarConfig) {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(value))
  } catch {
    /* 隐私模式下 localStorage 不可用时忽略 */
  }
}

function hasLocalConfig(userId: string) {
  try {
    return !!localStorage.getItem(storageKey(userId))
  } catch {
    return false
  }
}

/** 首次挂载时从服务端拉取；服务端还没有配置而本机有时，做一次性迁移 */
function ensureServerConfig(userId: string) {
  if (syncedUsers.has(userId) || syncPending.has(userId)) return
  const task = live2dApi
    .getConfig()
    .then((res) => {
      if (res.config) {
        const config = normalizeConfig(res.config)
        cache.set(userId, config)
        persistLocal(userId, config)
        notify()
      } else if (hasLocalConfig(userId)) {
        void live2dApi.saveConfig(loadAiAvatarConfig(userId)).catch(() => {})
      }
      syncedUsers.add(userId)
    })
    .catch(() => {
      /* 网络失败时继续用本地缓存，下次挂载再试 */
    })
    .finally(() => {
      syncPending.delete(userId)
    })
  syncPending.set(userId, task)
}

/** 改动后防抖写回后端，避免拖动滑杆时每一步都发请求 */
function scheduleSave(userId: string) {
  const existing = saveTimers.get(userId)
  if (existing) window.clearTimeout(existing)
  saveTimers.set(
    userId,
    window.setTimeout(() => {
      saveTimers.delete(userId)
      const current = cache.get(userId)
      if (!current) return
      void live2dApi.saveConfig(current).catch(() => {
        /* 保存失败保留本地值，下次修改会再次提交 */
      })
    }, 350),
  )
}

export function loadAiAvatarConfig(userId: string | null): AiAvatarConfig {
  if (!userId) return DEFAULTS
  const cached = cache.get(userId)
  if (cached) return cached

  let value = DEFAULTS
  try {
    const raw = localStorage.getItem(storageKey(userId))
    if (raw) value = normalizeConfig(JSON.parse(raw) as Partial<AiAvatarConfig>)
  } catch {
    /* 隐私模式下 localStorage 不可用时用默认值 */
  }
  cache.set(userId, value)
  return value
}

export function updateAiAvatarConfig(patch: Partial<AiAvatarConfig>, userId?: string | null) {
  const uid = userId ?? useAuthStore.getState().user?.id
  if (!uid) return
  const next = { ...loadAiAvatarConfig(uid), ...patch }
  cache.set(uid, next)
  persistLocal(uid, next)
  scheduleSave(uid)
  notify()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** 多标签页同步：其他标签改了配置后清缓存并通知 */
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (event) => {
    if (!event.key || !event.key.startsWith(KEY_PREFIX)) return
    cache.delete(event.key.slice(KEY_PREFIX.length))
    notify()
  })
}

export function useAiAvatarConfig(): AiAvatarConfig {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const value = useSyncExternalStore(
    subscribe,
    () => loadAiAvatarConfig(userId),
    () => DEFAULTS,
  )
  useEffect(() => {
    if (userId) ensureServerConfig(userId)
  }, [userId])
  return value
}
