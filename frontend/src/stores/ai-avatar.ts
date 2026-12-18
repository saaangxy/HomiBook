import { useEffect, useSyncExternalStore } from 'react'
import { useAuthStore } from './auth'
import { live2dApi, type Live2DVersion } from '@/api/live2d'

/**
 * AI 桌宠配置（按账号隔离）。
 * 后端 systemConfig 保存（key `ai_live2d_config:{userId}`），换设备登录可恢复；
 * localStorage 仅作为本机缓存，保证首屏立即可读、断网时也能用。
 */
export interface AiAvatarConfig {
  /** 形象类型：petx = 精灵图形象（@petx）；缺省按 live2d 处理，兼容存量配置 */
  kind: 'live2d' | 'petx'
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
  /** PetX 形象包（builtin:xxx 或上传包 uuid）；与 Live2D 选择互不影响 */
  packId: string | null
  packName: string
  /** 精灵图在包目录内的相对路径（随配置存，渲染时不必再拉包列表） */
  packEntry: string
  /** 精灵图版本：1 = 8×9，2 = 8×11（第 9-10 行为视线方向） */
  spriteVersionNumber: 1 | 2
  /** 每帧停留毫秒 */
  frameInterval: number
  /** V2 是否跟随鼠标 */
  lookDirection: boolean
  // ── PetX 自主活动（在页面上走动） ──
  /** free = 自主活动；fixed = 固定在角落；mouse = 跟随鼠标；action = 走向最后操作位置 */
  activityMode: 'free' | 'fixed' | 'mouse' | 'action'
  /** 目标移动方式：step = 逐个跳跃/走动靠近；teleport = 直接传送到目标 */
  activityTravel: 'step' | 'teleport'
  /** 移动速度倍率（0.2 ~ 3） */
  activitySpeed: number
  /** 活动范围：整屏（在卡片/按钮/图表等页面元素上活动） / 页面底部 */
  activityScope: 'screen' | 'bottom'
  /** 角色大小倍率（0.5 ~ 2），与 size 相乘 */
  activityScale: number
  // ── 固定在边缘时的贴边隐藏（Live2D / 桌宠通用） ──
  /** 贴边隐藏比例（0~100%）：收起时滑出屏幕的比例，越大露出的部分越少 */
  tuckRatio: number
  /** 贴边倾斜角度（-90~90°）：收起时的倾斜角度，正负表示相反方向，0 表示不倾斜 */
  tuckAngle: number
  // ── 自主活动节奏与行为概率 ──
  /** 行动频率倍率（0.25 ~ 3）：越大越活跃，发呆/停顿时间越短 */
  activityFrequency: number
  /** 开始移动（走动/跳跃/走出边缘）的概率（0~100） */
  activityMoveChance: number
  /** 跳到更高平台的概率（0~100） */
  activityHopChance: number
  /** 走到平台边缘后迈出去掉落的概率（0~100） */
  activityStepOffChance: number
  // ── 角色台词（话量决定哪些时机冒短句，不涉及语音播报） ──
  /** 话量（说话频率）：off = 静默，low = 偶尔开口，medium = 正常，high = 话痨 */
  voiceVolume: 'off' | 'low' | 'medium' | 'high'
  /** 语气：气泡短句的措辞风格（会提供给 LLM 生成台词） */
  voiceTone: string
  /** 是否允许站在卡片/按钮等元素上时调用 AI 生成语境台词（关闭后只用本地兜底台词） */
  aiContextLines: boolean
  // ── 精灵图校准（百分比 0~100） ──
  calibLeft: number
  calibRight: number
  calibTop: number
  calibBottom: number
  /** 脚底基线（0~100，越小越贴底） */
  calibFoot: number
  calibOffsetX: number
  calibOffsetY: number
  /** 事件 → 动作绑定（PetX: 动作行；Live2D: 动作组名），只存覆盖项 */
  actionMap: Partial<Record<string, string>>
  /** 模型/形象的账号自定义名称（key = modelId / packId；留空表示恢复原名） */
  avatarNames: Record<string, string>
  /** 每个形象各自的配置快照（key = `${kind}:${modelId|packId}`），切换形象时自动套用 */
  profiles: Record<string, AvatarProfile>
}

/** 单个形象的外观/动作配置：高度、缩放、位置、活动、校准、动作绑定 */
export interface AvatarProfile {
  size: number
  modelScale: number
  aspect: number
  offsetX: number
  offsetY: number
  frameInterval: number
  lookDirection: boolean
  activityMode: 'free' | 'fixed' | 'mouse' | 'action'
  activityTravel: 'step' | 'teleport'
  activitySpeed: number
  activityScope: 'screen' | 'bottom'
  activityScale: number
  tuckRatio: number
  tuckAngle: number
  activityFrequency: number
  activityMoveChance: number
  activityHopChance: number
  activityStepOffChance: number
  voiceVolume: 'off' | 'low' | 'medium' | 'high'
  voiceTone: string
  aiContextLines: boolean
  calibLeft: number
  calibRight: number
  calibTop: number
  calibBottom: number
  calibFoot: number
  calibOffsetX: number
  calibOffsetY: number
  actionMap: Record<string, string>
  /** 右键互动文本（随形象保存；空数组表示沿用通用默认值） */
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
/** PetX 帧间隔（毫秒） */
export const AI_PET_FRAME_INTERVAL_MIN = 60
export const AI_PET_FRAME_INTERVAL_MAX = 400
export const AI_PET_FRAME_INTERVAL_DEFAULT = 140

/** 默认互动文本：设置页留空时也会用这些 */
export const AI_PET_INTERACTION_DEFAULTS: string[] = [
  '别戳啦，我在认真记账～',
  '今天也要好好记账哦',
  '有需要随时叫我',
  '要不要看看这个月的花销？',
  '一起攒钱吧！',
]

/** 角色台词语气预设（提供给 LLM 生成台词，也用于气泡措辞） */
export const AI_PET_VOICE_TONES = [
  '元气', '温柔', '沉稳', '俏皮', '冷淡', '傲娇',
  '慵懒', '毒舌', '治愈', '中二',
] as const
/** 默认为空：不指定语气，不向助手提示词追加语气设定 */
export const AI_PET_VOICE_TONE_DEFAULT: string = ''

/** 语气归一化：允许为空；不在预设列表里的旧值按空处理 */
function sanitizeVoiceTone(value: unknown): string {
  if (value === '') return ''
  return typeof value === 'string' && (AI_PET_VOICE_TONES as readonly string[]).includes(value)
    ? value
    : AI_PET_VOICE_TONE_DEFAULT
}

/** 话量（说话频率）选项 */
export const AI_PET_VOICE_RATES = ['off', 'low', 'medium', 'high'] as const
export type AiPetVoiceRate = (typeof AI_PET_VOICE_RATES)[number]
export const AI_PET_VOICE_RATE_DEFAULT: AiPetVoiceRate = 'medium'

function sanitizeVoiceRate(value: unknown): AiPetVoiceRate {
  return typeof value === 'string' && (AI_PET_VOICE_RATES as readonly string[]).includes(value)
    ? (value as AiPetVoiceRate)
    : AI_PET_VOICE_RATE_DEFAULT
}

function sanitizeActivityMode(value: unknown): 'free' | 'fixed' | 'mouse' | 'action' {
  return value === 'free' || value === 'mouse' || value === 'action' ? value : 'fixed'
}

/** 贴边隐藏比例/角度范围 */
export const AI_PET_TUCK_RATIO_MIN = 0
export const AI_PET_TUCK_RATIO_MAX = 100
export const AI_PET_TUCK_RATIO_DEFAULT = 66
export const AI_PET_TUCK_ANGLE_MIN = -90
export const AI_PET_TUCK_ANGLE_MAX = 90
export const AI_PET_TUCK_ANGLE_DEFAULT = 24
/** 行动频率倍率范围 */
export const AI_PET_ACTIVITY_FREQUENCY_MIN = 0.25
export const AI_PET_ACTIVITY_FREQUENCY_MAX = 3
export const AI_PET_ACTIVITY_FREQUENCY_DEFAULT = 1
/** 行为概率默认值（0~100） */
export const AI_PET_ACTIVITY_MOVE_CHANCE_DEFAULT = 90
export const AI_PET_ACTIVITY_HOP_CHANCE_DEFAULT = 45
export const AI_PET_ACTIVITY_STEP_OFF_CHANCE_DEFAULT = 25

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

function clampFrameInterval(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return AI_PET_FRAME_INTERVAL_DEFAULT
  return Math.min(AI_PET_FRAME_INTERVAL_MAX, Math.max(AI_PET_FRAME_INTERVAL_MIN, Math.round(n)))
}

/** 通用数值钳制（允许小数，如速度/倍率） */
function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

const DEFAULTS: AiAvatarConfig = Object.freeze({
  kind: 'live2d' as const,
  enabled: false,
  modelId: null,
  modelName: '',
  version: '' as const,
  entry: '',
  size: AI_PET_SIZE_DEFAULT,
  modelScale: AI_PET_MODEL_SCALE_DEFAULT,
  aspect: AI_PET_ASPECT_DEFAULT,
  offsetY: 0,
  offsetX: 0,
  interactionTexts: AI_PET_INTERACTION_DEFAULTS,
  packId: null,
  packName: '',
  packEntry: '',
  spriteVersionNumber: 1 as const,
  frameInterval: AI_PET_FRAME_INTERVAL_DEFAULT,
  lookDirection: true,
  activityMode: 'fixed' as const,
  activityTravel: 'step' as const,
  activitySpeed: 1,
  activityScope: 'bottom' as const,
  activityScale: 1,
  tuckRatio: AI_PET_TUCK_RATIO_DEFAULT,
  tuckAngle: AI_PET_TUCK_ANGLE_DEFAULT,
  activityFrequency: AI_PET_ACTIVITY_FREQUENCY_DEFAULT,
  activityMoveChance: AI_PET_ACTIVITY_MOVE_CHANCE_DEFAULT,
  activityHopChance: AI_PET_ACTIVITY_HOP_CHANCE_DEFAULT,
  activityStepOffChance: AI_PET_ACTIVITY_STEP_OFF_CHANCE_DEFAULT,
  voiceVolume: AI_PET_VOICE_RATE_DEFAULT,
  voiceTone: AI_PET_VOICE_TONE_DEFAULT,
  aiContextLines: false,
  calibLeft: 0,
  calibRight: 100,
  calibTop: 0,
  calibBottom: 100,
  calibFoot: 100,
  calibOffsetX: 0,
  calibOffsetY: 0,
  actionMap: {},
  avatarNames: {},
  profiles: {},
})

/** 新形象第一次被选中时的默认配置 */
export const DEFAULT_AVATAR_PROFILE: AvatarProfile = Object.freeze({
  size: AI_PET_SIZE_DEFAULT,
  modelScale: AI_PET_MODEL_SCALE_DEFAULT,
  aspect: AI_PET_ASPECT_DEFAULT,
  offsetX: 0,
  offsetY: 0,
  frameInterval: AI_PET_FRAME_INTERVAL_DEFAULT,
  lookDirection: true,
  activityMode: 'fixed' as const,
  activityTravel: 'step' as const,
  activitySpeed: 1,
  activityScope: 'bottom' as const,
  activityScale: 1,
  tuckRatio: AI_PET_TUCK_RATIO_DEFAULT,
  tuckAngle: AI_PET_TUCK_ANGLE_DEFAULT,
  activityFrequency: AI_PET_ACTIVITY_FREQUENCY_DEFAULT,
  activityMoveChance: AI_PET_ACTIVITY_MOVE_CHANCE_DEFAULT,
  activityHopChance: AI_PET_ACTIVITY_HOP_CHANCE_DEFAULT,
  activityStepOffChance: AI_PET_ACTIVITY_STEP_OFF_CHANCE_DEFAULT,
  voiceVolume: AI_PET_VOICE_RATE_DEFAULT,
  voiceTone: AI_PET_VOICE_TONE_DEFAULT,
  aiContextLines: false,
  calibLeft: 0,
  calibRight: 100,
  calibTop: 0,
  calibBottom: 100,
  calibFoot: 100,
  calibOffsetX: 0,
  calibOffsetY: 0,
  actionMap: {},
  // 新形象默认使用通用的互动文本
  interactionTexts: [...AI_PET_INTERACTION_DEFAULTS],
})

/** profile 里的字段（切换形象时整份套用） */
const PROFILE_FIELDS = [
  'size', 'modelScale', 'aspect', 'offsetX', 'offsetY', 'frameInterval', 'lookDirection',
  'activityMode', 'activityTravel', 'activitySpeed', 'activityScope', 'activityScale', 'tuckRatio', 'tuckAngle',
  'activityFrequency', 'activityMoveChance', 'activityHopChance', 'activityStepOffChance',
  'voiceVolume', 'voiceTone', 'aiContextLines',
  'calibLeft', 'calibRight', 'calibTop', 'calibBottom', 'calibFoot', 'calibOffsetX', 'calibOffsetY',
  'actionMap', 'interactionTexts',
] as const

/** 形象配置快照的 key：live2d:builtin:xxx / petx:uuid */
export function avatarProfileKey(kind: 'live2d' | 'petx', id: string | null | undefined): string {
  return id ? `${kind}:${id}` : ''
}

/** 把当前配置里的外观/动作字段抽成快照 */
export function snapshotAvatarProfile(config: AiAvatarConfig): AvatarProfile {
  const out = {} as Record<(typeof PROFILE_FIELDS)[number], unknown>
  for (const key of PROFILE_FIELDS) out[key] = config[key]
  return out as unknown as AvatarProfile
}

/** 用快照覆盖配置里的外观/动作字段 */
export function applyAvatarProfile(config: AiAvatarConfig, profile: AvatarProfile): AiAvatarConfig {
  return { ...config, ...profile }
}

/** 保存前把当前设置写回「当前形象」的快照，保证下次切回来能恢复 */
export function syncActiveProfile(config: AiAvatarConfig): AiAvatarConfig {
  const key = avatarProfileKey(
    config.kind,
    config.kind === 'petx' ? config.packId : config.modelId,
  )
  if (!key) return config
  return {
    ...config,
    profiles: { ...config.profiles, [key]: snapshotAvatarProfile(config) },
  }
}

/** 选择形象时的目标（Live2D 模型或精灵图包） */
export interface AvatarTarget {
  kind: 'live2d' | 'petx'
  modelId?: string | null
  modelName?: string
  version?: Live2DVersion | ''
  entry?: string
  packId?: string | null
  packName?: string
  packEntry?: string
  spriteVersionNumber?: 1 | 2
}

/**
 * 切换形象：先把当前设置存回旧形象的快照，再套用新形象的快照（没有则用默认值）。
 * 顶层字段始终等于「当前形象」的配置，渲染端无需感知 profiles。
 */
export function selectAvatar(config: AiAvatarConfig, target: AvatarTarget): AiAvatarConfig {
  const currentKey = avatarProfileKey(
    config.kind,
    config.kind === 'petx' ? config.packId : config.modelId,
  )
  const nextKey = avatarProfileKey(
    target.kind,
    target.kind === 'petx' ? target.packId ?? null : target.modelId ?? null,
  )
  const profiles = { ...config.profiles }
  if (currentKey) profiles[currentKey] = snapshotAvatarProfile(config)
  const merged: AiAvatarConfig = { ...config, ...target, profiles }
  if (!nextKey || nextKey === currentKey) return merged
  return applyAvatarProfile(merged, profiles[nextKey] ?? DEFAULT_AVATAR_PROFILE)
}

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

/** 动作绑定：只收非空字符串，最多 32 项 */
function sanitizeActionMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => typeof v === 'string' && v)
      .slice(0, 32),
  ) as Record<string, string>
}

/** 单形象快照归一化；老快照缺互动文本时用 fallbackTexts 兜底 */
function normalizeProfile(
  raw: Partial<AvatarProfile> | null | undefined,
  fallbackTexts: string[] = AI_PET_INTERACTION_DEFAULTS,
): AvatarProfile {
  const p = raw ?? {}
  return {
    size: clampSize(p.size),
    modelScale: clampModelScale(p.modelScale),
    aspect: clampAspect(p.aspect),
    offsetX: clampOffset(p.offsetX),
    offsetY: clampOffset(p.offsetY),
    frameInterval: clampFrameInterval(p.frameInterval),
    lookDirection: p.lookDirection !== false,
    activityMode: sanitizeActivityMode(p.activityMode),
    activityTravel: p.activityTravel === 'teleport' ? 'teleport' : 'step',
    activitySpeed: clampNumber(p.activitySpeed, 0.2, 3, 1),
    activityScope: p.activityScope === 'screen' ? 'screen' : 'bottom',
    activityScale: clampNumber(p.activityScale, 0.5, 2, 1),
    tuckRatio: clampNumber(p.tuckRatio, AI_PET_TUCK_RATIO_MIN, AI_PET_TUCK_RATIO_MAX, AI_PET_TUCK_RATIO_DEFAULT),
    tuckAngle: clampNumber(p.tuckAngle, AI_PET_TUCK_ANGLE_MIN, AI_PET_TUCK_ANGLE_MAX, AI_PET_TUCK_ANGLE_DEFAULT),
    activityFrequency: clampNumber(
      p.activityFrequency, AI_PET_ACTIVITY_FREQUENCY_MIN, AI_PET_ACTIVITY_FREQUENCY_MAX,
      AI_PET_ACTIVITY_FREQUENCY_DEFAULT,
    ),
    activityMoveChance: clampNumber(
      p.activityMoveChance, 0, 100, AI_PET_ACTIVITY_MOVE_CHANCE_DEFAULT,
    ),
    activityHopChance: clampNumber(
      p.activityHopChance, 0, 100, AI_PET_ACTIVITY_HOP_CHANCE_DEFAULT,
    ),
    activityStepOffChance: clampNumber(
      p.activityStepOffChance, 0, 100, AI_PET_ACTIVITY_STEP_OFF_CHANCE_DEFAULT,
    ),
    voiceVolume: sanitizeVoiceRate(p.voiceVolume),
    voiceTone: sanitizeVoiceTone(p.voiceTone),
    aiContextLines: p.aiContextLines === true,
    calibLeft: clampNumber(p.calibLeft, 0, 100, 0),
    calibRight: clampNumber(p.calibRight, 0, 100, 100),
    calibTop: clampNumber(p.calibTop, 0, 100, 0),
    calibBottom: clampNumber(p.calibBottom, 0, 100, 100),
    calibFoot: clampNumber(p.calibFoot, 0, 100, 100),
    calibOffsetX: clampNumber(p.calibOffsetX, -100, 100, 0),
    calibOffsetY: clampNumber(p.calibOffsetY, -100, 100, 0),
    actionMap: sanitizeActionMap(p.actionMap),
    // 老快照没有该字段时沿用传入的通用文本
    interactionTexts: Array.isArray(p.interactionTexts)
      ? sanitizeInteractionTexts(p.interactionTexts)
      : [...fallbackTexts],
  }
}

/** 模型/形象自定义名称：key 需与 id 形状一致，名称去空且限长 */
function sanitizeAvatarNames(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  let count = 0
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 200) break
    if (!/^[A-Za-z0-9_:.-]{1,96}$/.test(key)) continue
    if (typeof raw !== 'string') continue
    const name = raw.trim().slice(0, 60)
    if (!name) continue
    out[key] = name
    count++
  }
  return out
}

/** 模型/形象展示名：优先使用账号自定义名称，否则用原名 */
export function avatarDisplayName(
  id: string | null | undefined,
  fallback: string,
  names?: Record<string, string>,
): string {
  const custom = id ? names?.[id]?.trim() : ''
  return custom || fallback
}

/**
 * 生成改名补丁：传空或与原名一致时清除自定义名称；
 * 若改的是当前选中形象，同步更新 modelName/packName（供助手名称与台词使用）。
 */
export function renameAvatarPatch(
  config: AiAvatarConfig,
  kind: 'live2d' | 'petx',
  id: string,
  value: string,
  fallback: string,
): Partial<AiAvatarConfig> {
  const trimmed = value.trim().slice(0, 60)
  const next = { ...config.avatarNames }
  if (trimmed && trimmed !== fallback.trim()) next[id] = trimmed
  else delete next[id]
  const patch: Partial<AiAvatarConfig> = { avatarNames: next }
  const selected = kind === 'live2d' ? config.modelId === id : config.packId === id
  if (selected) {
    if (kind === 'live2d') patch.modelName = trimmed || fallback
    else patch.packName = trimmed || fallback
  }
  return patch
}

function normalizeProfiles(value: unknown, fallbackTexts: string[]): Record<string, AvatarProfile> {
  if (!value || typeof value !== 'object') return {}
  const out: Record<string, AvatarProfile> = {}
  // 数量上限由后端 MAX_AVATAR_PROFILES 统一控制，前端不再截断，避免自定义上限时丢配置
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!/^[A-Za-z0-9_:.-]{1,96}$/.test(key)) continue
    if (!raw || typeof raw !== 'object') continue
    out[key] = normalizeProfile(raw as Partial<AvatarProfile>, fallbackTexts)
  }
  return out
}

/** 把任意来源（本地缓存 / 服务端）的配置归一化到合法范围 */
function normalizeConfig(parsed: Partial<AiAvatarConfig> | null | undefined): AiAvatarConfig {
  if (!parsed) return DEFAULTS
  return {
    kind: parsed.kind === 'petx' ? 'petx' : 'live2d',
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
    packId: typeof parsed.packId === 'string' ? parsed.packId : null,
    packName: typeof parsed.packName === 'string' ? parsed.packName : '',
    packEntry: typeof parsed.packEntry === 'string' ? parsed.packEntry : '',
    spriteVersionNumber: parsed.spriteVersionNumber === 2 ? 2 : 1,
    frameInterval: clampFrameInterval(parsed.frameInterval),
    lookDirection: parsed.lookDirection !== false,
    activityMode: sanitizeActivityMode(parsed.activityMode),
    activityTravel: parsed.activityTravel === 'teleport' ? 'teleport' : 'step',
    activitySpeed: clampNumber(parsed.activitySpeed, 0.2, 3, 1),
    activityScope: parsed.activityScope === 'screen' ? 'screen' : 'bottom',
    activityScale: clampNumber(parsed.activityScale, 0.5, 2, 1),
    tuckRatio: clampNumber(parsed.tuckRatio, AI_PET_TUCK_RATIO_MIN, AI_PET_TUCK_RATIO_MAX, AI_PET_TUCK_RATIO_DEFAULT),
    tuckAngle: clampNumber(parsed.tuckAngle, AI_PET_TUCK_ANGLE_MIN, AI_PET_TUCK_ANGLE_MAX, AI_PET_TUCK_ANGLE_DEFAULT),
    activityFrequency: clampNumber(
      parsed.activityFrequency, AI_PET_ACTIVITY_FREQUENCY_MIN, AI_PET_ACTIVITY_FREQUENCY_MAX,
      AI_PET_ACTIVITY_FREQUENCY_DEFAULT,
    ),
    activityMoveChance: clampNumber(
      parsed.activityMoveChance, 0, 100, AI_PET_ACTIVITY_MOVE_CHANCE_DEFAULT,
    ),
    activityHopChance: clampNumber(
      parsed.activityHopChance, 0, 100, AI_PET_ACTIVITY_HOP_CHANCE_DEFAULT,
    ),
    activityStepOffChance: clampNumber(
      parsed.activityStepOffChance, 0, 100, AI_PET_ACTIVITY_STEP_OFF_CHANCE_DEFAULT,
    ),
    voiceVolume: sanitizeVoiceRate(parsed.voiceVolume),
    voiceTone: sanitizeVoiceTone(parsed.voiceTone),
    aiContextLines: parsed.aiContextLines === true,
    calibLeft: clampNumber(parsed.calibLeft, 0, 100, 0),
    calibRight: clampNumber(parsed.calibRight, 0, 100, 100),
    calibTop: clampNumber(parsed.calibTop, 0, 100, 0),
    calibBottom: clampNumber(parsed.calibBottom, 0, 100, 100),
    calibFoot: clampNumber(parsed.calibFoot, 0, 100, 100),
    calibOffsetX: clampNumber(parsed.calibOffsetX, -100, 100, 0),
    calibOffsetY: clampNumber(parsed.calibOffsetY, -100, 100, 0),
    actionMap: sanitizeActionMap(parsed.actionMap),
    avatarNames: sanitizeAvatarNames(parsed.avatarNames),
    // 老快照没有互动文本字段时，继承配置里原有的互动文本（没有则用通用默认值）
    profiles: normalizeProfiles(parsed.profiles, sanitizeInteractionTexts(parsed.interactionTexts)),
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
      void live2dApi
        .saveConfig(current)
        .then((res) => {
          // 保存期间没有更新的改动时，用服务端归一化结果回写，避免无效形象导致本地与服务端不同步
          if (!res.config || cache.get(userId) !== current) return
          const config = normalizeConfig(res.config)
          cache.set(userId, config)
          persistLocal(userId, config)
          notify()
        })
        .catch(() => {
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
