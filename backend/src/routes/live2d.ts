import type { FastifyInstance, FastifyReply } from 'fastify'
import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { pipeline } from 'stream/promises'
import unzipper from 'unzipper'
import { prisma } from '../app.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { dateTimeKey } from '../lib/date-time.js'
import {
  ensureDir, isSafeSegment, isZipDecodeError, moveDir, normalizeZipPath, safeJoin, walkFiles,
} from '../lib/uploadZip.js'
import { BUILTIN_PACK_PREFIX, isBuiltinPackId, readPackMeta, sanitizePackFile } from '../lib/petx-packs.js'
import { MAX_AVATAR_PROFILES, avatarLimitMessage, countUploadedAvatars } from '../lib/avatar-limits.js'
import { generateAvatarLines } from '../services/ai/avatar-lines.js'

/**
 * Live2D 桌宠模型：各账号隔离上传与访问。
 *
 * 目录结构：
 *   uploads/live2d/{userId}/{modelId}/...      模型文件
 *   uploads/live2d/{userId}/{modelId}/meta.json 列表展示用的元数据
 *   uploads/live2d/core/{live2d.min.js | live2dcubismcore.min.js} 运行库（全站共享，仅管理员安装）
 *
 * 模型文件由 PIXI 直接按 URL 拉取，无法携带 Authorization 头，
 * 因此静态资源走「不可猜测的 userId + modelId」路径；列表/删除仍走 JWT 鉴权。
 */

const ROOT = path.join(process.cwd(), 'uploads', 'live2d')
/** 超过该体积只提示「首次加载较慢」，不阻止上传 */
const ZIP_WARN_SIZE = 30 * 1024 * 1024
/** 硬上限只用于防止异常文件拖垮服务，正常模型不会触及 */
const MAX_ZIP_SIZE = 300 * 1024 * 1024
const MAX_EXTRACT_SIZE = 300 * 1024 * 1024
const MAX_ENTRIES = 1200
const MAX_TOTAL_PER_USER = 1024 * 1024 * 1024

/** Cubism Core：全站共享一份，存放在服务器，只有管理员能写入 */
const CORE_DIR = path.join(ROOT, 'core')
const CORE_FILE_NAMES: Record<Live2DVersion, string> = {
  cubism2: 'live2d.min.js',
  cubism4: 'live2dcubismcore.min.js',
}
const CORE_MAX_SIZE = 8 * 1024 * 1024

/** 内置默认形象（随前端发布包放在 public/pets、public/live2d/models 下） */
const BUILTIN_DEFAULT_MODEL = {
  id: 'builtin:hijiki',
  name: 'Hijiki（ひじき）',
  version: 'cubism2' as Live2DVersion,
  entry: 'hijiki/hijiki.model.json',
}
const BUILTIN_DEFAULT_PACK = {
  id: 'builtin:homi-cat',
  name: '记账猫',
  entry: 'homi-cat/spritesheet.png',
}

const ALLOWED_EXT = new Set([
  '.json', '.moc3', '.moc', '.mtn', '.png', '.jpg', '.jpeg', '.webp', '.wav', '.mp3', '.ogg', '.txt',
])

const MIME_TYPES: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.moc3': 'application/octet-stream',
  '.moc': 'application/octet-stream',
  '.mtn': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.txt': 'text/plain; charset=utf-8',
}

type Live2DVersion = 'cubism2' | 'cubism4'

/** 同一模型目录下的不同服装（多个 model*.json） */
interface Live2DModelVariant {
  name: string
  entry: string
}

interface Live2DModelMeta {
  id: string
  name: string
  /** cubism2 = .model.json；cubism4 覆盖 Cubism 3 / 4 的 .model3.json */
  version: Live2DVersion
  /** 默认服装的模型 JSON */
  entry: string
  /** 全部服装；只有一个时也返回一项 */
  variants: Live2DModelVariant[]
  size: number
  createdAt: string
  /** 预览图版本（预览文件最后修改时间）；没有预览图时缺省 */
  previewVersion?: number
}

function userRoot(userId: string): string {
  if (!isSafeSegment(userId)) throw Object.assign(new Error('非法用户标识'), { statusCode: 400 })
  return path.join(ROOT, userId)
}

function isCoreKind(value: string): value is Live2DVersion {
  return value === 'cubism2' || value === 'cubism4'
}

function coreFilePath(kind: Live2DVersion): string {
  return path.join(CORE_DIR, CORE_FILE_NAMES[kind])
}

/** 从 model.default.json / model.2016.xmas.1.json / 服装目录/model.json 里提取服装名 */
function variantName(entryPath: string): string {
  const segments = entryPath.split('/')
  const filename = segments[segments.length - 1] ?? entryPath
  const base = filename
    .replace(/\.json$/i, '')
    .replace(/\.model3$/i, '')
    .replace(/^model\./i, '')
  // model.json / index.json 这类通用文件名：用父目录名区分不同服装
  if (!base || /^(model|index)$/i.test(base)) {
    const parent = segments.length > 1 ? segments[segments.length - 2] : ''
    return parent || base || '默认'
  }
  return base
}

/**
 * 有些模型 JSON 把引用写成绝对路径（/model.moc、/textures/xx.png）。
 * 静态资源挂在 /api/live2d/assets/... 下，绝对路径会指向站点根目录导致 404，
 * 这里统一去掉开头的 / 或 ./，让它相对模型 JSON 解析。
 */
function normalizeModelRefs(json: any): boolean {
  const before = JSON.stringify(json)
  const strip = (value: unknown) =>
    typeof value === 'string' ? value.replace(/^\.?\//, '') : value

  if (typeof json?.model === 'string') json.model = strip(json.model)
  if (Array.isArray(json?.textures)) json.textures = json.textures.map(strip)
  if (typeof json?.physics === 'string') json.physics = strip(json.physics)
  if (typeof json?.pose === 'string') json.pose = strip(json.pose)
  if (Array.isArray(json?.expressions)) {
    for (const expression of json.expressions) {
      if (expression?.file) expression.file = strip(expression.file)
    }
  }
  if (json?.motions && typeof json.motions === 'object') {
    for (const group of Object.values(json.motions)) {
      if (!Array.isArray(group)) continue
      for (const motion of group as any[]) {
        if (motion?.file) motion.file = strip(motion.file)
        if (motion?.sound) motion.sound = strip(motion.sound)
      }
    }
  }

  const refs = json?.FileReferences
  if (refs) {
    if (typeof refs.Moc === 'string') refs.Moc = strip(refs.Moc)
    if (Array.isArray(refs.Textures)) refs.Textures = refs.Textures.map(strip)
    if (typeof refs.Physics === 'string') refs.Physics = strip(refs.Physics)
    if (typeof refs.Pose === 'string') refs.Pose = strip(refs.Pose)
    if (Array.isArray(refs.Expressions)) {
      for (const expression of refs.Expressions) {
        if (expression?.File) expression.File = strip(expression.File)
      }
    }
    if (refs.Motions && typeof refs.Motions === 'object') {
      for (const group of Object.values(refs.Motions)) {
        if (!Array.isArray(group)) continue
        for (const motion of group as any[]) {
          if (motion?.File) motion.File = strip(motion.File)
          if (motion?.Sound) motion.Sound = strip(motion.Sound)
        }
      }
    }
  }

  return JSON.stringify(json) !== before
}

function readMeta(dir: string): Live2DModelMeta | null {
  try {
    const raw = fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')
    const meta = JSON.parse(raw) as Partial<Live2DModelMeta>
    if (!meta.id || !meta.entry) return null
    // 兼容本功能早期没有 version / variants 字段的 meta
    const version: Live2DVersion = meta.version === 'cubism2'
      ? 'cubism2'
      : meta.entry.toLowerCase().endsWith('.model3.json') ? 'cubism4' : 'cubism2'
    const variants: Live2DModelVariant[] = Array.isArray(meta.variants)
      ? meta.variants
          .filter((v) => v && typeof v.entry === 'string')
          .map((v) => ({ name: String(v.name || v.entry), entry: String(v.entry) }))
      : []
    return {
      id: meta.id,
      name: meta.name || meta.id,
      version,
      entry: meta.entry,
      variants: variants.length > 0 ? variants : [{ name: '默认', entry: meta.entry }],
      size: Number(meta.size) || 0,
      createdAt: meta.createdAt || dateTimeKey(new Date()),
    }
  } catch {
    return null
  }
}

function listModels(userId: string): Live2DModelMeta[] {
  const root = userRoot(userId)
  if (!fs.existsSync(root)) return []
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => readMeta(path.join(root, d.name)))
    .filter((m): m is Live2DModelMeta => !!m)
    .map((meta) => {
      const previewVersion = previewVersionOf(userId, meta.id)
      return previewVersion > 0 ? { ...meta, previewVersion } : meta
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
}

// ==== 模型预览图（前端渲染后回传，列表直接按 URL 加载） ====
/** 预览图放在模型目录的隐藏子目录里，删模型时一起清掉 */
const PREVIEW_DIR = '.preview'
const PREVIEW_MAX_SIZE = 384 * 1024

function previewDir(userId: string, modelId: string): string {
  return path.join(ROOT, userId, modelId, PREVIEW_DIR)
}

/** 同一模型的不同服装各存一张，用 entry 的哈希做文件名 */
function previewFile(userId: string, modelId: string, entry: string): string {
  const name = crypto.createHash('sha1').update(entry).digest('hex').slice(0, 16)
  return path.join(previewDir(userId, modelId), `${name}.png`)
}

/** 预览图版本号：目录内最新的修改时间，用来给图片地址加缓存戳 */
function previewVersionOf(userId: string, modelId: string): number {
  const dir = previewDir(userId, modelId)
  try {
    let latest = 0
    for (const name of fs.readdirSync(dir)) {
      if (!name.endsWith('.png')) continue
      latest = Math.max(latest, Math.floor(fs.statSync(path.join(dir, name)).mtimeMs))
    }
    return latest
  } catch {
    return 0
  }
}

function sendError(reply: FastifyReply, message: string) {
  return reply.status(400).send({ message })
}

/** 桌宠外观配置：按账号存 systemConfig，换设备登录后可恢复 */
interface Live2DUserConfig {
  /** 形象类型：petx = 精灵图形象；缺省按 live2d 处理（兼容存量配置） */
  kind: 'live2d' | 'petx'
  enabled: boolean
  modelId: string | null
  modelName: string
  version: Live2DVersion | ''
  entry: string
  size: number
  modelScale: number
  aspect: number
  offsetY: number
  offsetX: number
  interactionTexts: string[]
  /** PetX 形象包（builtin:xxx 或上传包的 uuid），与 modelId 互不影响，切换类型时不丢配置 */
  packId: string | null
  packName: string
  /** 精灵图在包目录内的相对路径（随配置存，渲染时不必再拉包列表） */
  packEntry: string
  /** 精灵图版本：1 = 8×9，2 = 8×11（第 9-10 行为视线方向） */
  spriteVersionNumber: 1 | 2
  /** 每帧停留毫秒 */
  frameInterval: number
  /** V2 是否跟随鼠标 / 拖动方向 */
  lookDirection: boolean
  // ── PetX 自主活动 ──
  activityMode: 'free' | 'fixed' | 'mouse' | 'action'
  activityTravel: 'step' | 'teleport'
  activitySpeed: number
  /** 活动范围：screen = 整屏（卡片/按钮/图表等页面元素） / bottom = 页面底部 */
  activityScope: 'screen' | 'bottom'
  activityScale: number
  /** 贴边隐藏比例（0~100%）：越大收起时露出的部分越少 */
  tuckRatio: number
  /** 贴边倾斜角度（-90~90°） */
  tuckAngle: number
  /** 行动频率倍率（0.25~3）：越大越活跃 */
  activityFrequency: number
  /** 开始移动的概率（0~100） */
  activityMoveChance: number
  /** 跳到更高平台的概率（0~100） */
  activityHopChance: number
  /** 走出平台边缘掉落的概率（0~100） */
  activityStepOffChance: number
  // ── 角色台词（话量 = 说话频率，不涉及语音播报） ──
  voiceVolume: 'off' | 'low' | 'medium' | 'high'
  /** 语气（提供给 LLM 生成台词）：元气/温柔/沉稳/俏皮/冷淡/傲娇/慵懒/毒舌/治愈/中二 */
  voiceTone: string
  /** 是否允许站在页面元素上时调用 AI 生成语境台词（关闭后只用本地兜底） */
  aiContextLines: boolean
  // ── 精灵图校准（百分比 -100~100 / 0~100） ──
  calibLeft: number
  calibRight: number
  calibTop: number
  calibBottom: number
  calibFoot: number
  calibOffsetX: number
  calibOffsetY: number
  /** 事件 → 动作绑定（PetX: 动作行；Live2D: 动作组名） */
  actionMap: Record<string, string>
  /** 模型/形象的账号自定义名称（key = modelId / packId；留空表示恢复原名） */
  avatarNames: Record<string, string>
  /**
   * 每个形象各自的配置快照（key = `${kind}:${modelId|packId}`）。
   * 切换形象时把当前设置存回旧形象、再把新形象的快照套到顶层字段，
   * 顶层字段始终是「当前形象」的配置，渲染端不用关心 profile。
   */
  profiles: Record<string, Live2DProfile>
}

/** 单个形象的外观/动作配置（高度、缩放、位置、活动、校准、动作绑定） */
interface Live2DProfile {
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
  /** 右键互动文本（随形象保存；缺省表示沿用通用默认值） */
  interactionTexts?: string[]
}

const CONFIG_KEY_PREFIX = 'ai_live2d_config:'
const MAX_INTERACTION_TEXTS = 20
const MAX_INTERACTION_TEXT_LENGTH = 50
/** 内置模型：文件在前端 public/live2d/models 下，id 带 builtin: 前缀 */
const BUILTIN_MODEL_PREFIX = 'builtin:'
/** 是否允许用户上传模型：默认关闭，确认 Live2D 授权后再由部署者开启 */
const UPLOAD_ENABLED = process.env.LIVE2D_UPLOAD_ENABLED === 'true'

function isBuiltinModelId(value: string) {
  return value.startsWith(BUILTIN_MODEL_PREFIX)
}

/** 内置模型的 entry 只接受安全的相对路径 */
function sanitizeEntry(value: unknown): string {
  if (typeof value !== 'string') return ''
  const entry = value.replace(/\\/g, '/').replace(/^\.?\//, '')
  if (!entry || entry.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(entry)) return ''
  return entry
}

function configKey(userId: string) {
  return `${CONFIG_KEY_PREFIX}${userId}`
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.round(n)))
}

/** 通用数值钳制（允许小数：速度/倍率） */
function clampFloat(value: unknown, min: number, max: number, fallback: number): number {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** 角色台词语气预设（与前端 AI_PET_VOICE_TONES 一致） */
const VOICE_TONES = [
  '元气', '温柔', '沉稳', '俏皮', '冷淡', '傲娇',
  '慵懒', '毒舌', '治愈', '中二',
] as const
const VOICE_TONE_DEFAULT = ''

/** 语气归一化：允许为空（不指定语气），只接受预设值，其他值按空处理 */
function sanitizeVoiceTone(value: unknown): string {
  if (value === '') return VOICE_TONE_DEFAULT
  return typeof value === 'string' && (VOICE_TONES as readonly string[]).includes(value)
    ? value
    : VOICE_TONE_DEFAULT
}

/** 活动范围：screen = 整屏（卡片/流水行/按钮/图表等页面元素） / bottom = 页面底部 */
function sanitizeActivityScope(value: unknown): 'screen' | 'bottom' {
  return value === 'screen' ? 'screen' : 'bottom'
}

/** 活动方式：free 自主活动 / mouse 跟随鼠标 / action 走向最后操作位置 / fixed 固定 */
function sanitizeActivityMode(value: unknown): 'free' | 'fixed' | 'mouse' | 'action' {
  return value === 'free' || value === 'mouse' || value === 'action' ? value : 'fixed'
}

/** 目标移动方式：step 逐个跳跃 / teleport 传送 */
function sanitizeActivityTravel(value: unknown): 'step' | 'teleport' {
  return value === 'teleport' ? 'teleport' : 'step'
}

/** 话量（说话频率）：off = 静默 / low / medium / high，默认 medium */
function sanitizeVoiceRate(value: unknown): 'off' | 'low' | 'medium' | 'high' {
  return value === 'off' || value === 'low' || value === 'high' ? value : 'medium'
}

/** 校验并归一化前端提交的配置：模型/形象包必须存在，位置/尺寸限制在允许范围内 */
function sanitizeUserConfig(userId: string, raw: unknown): Live2DUserConfig {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const kind: 'live2d' | 'petx' = source.kind === 'petx' ? 'petx' : 'live2d'
  const avatarNames = sanitizeAvatarNames(source.avatarNames)
  let enabled = source.enabled === true

  // ── Live2D 部分：切到 PetX 时也保留原来的模型选择，来回切换不用重新挑 ──
  const rawModelId = typeof source.modelId === 'string' ? source.modelId : ''
  let modelId: string | null = null
  if (isBuiltinModelId(rawModelId)) {
    const id = rawModelId.slice(BUILTIN_MODEL_PREFIX.length)
    modelId = isSafeSegment(id) ? rawModelId : null
  } else if (rawModelId && isSafeSegment(rawModelId)) {
    modelId = rawModelId
  }
  let modelName = typeof source.modelName === 'string' ? source.modelName.slice(0, 60) : ''
  let version: Live2DVersion | '' = source.version === 'cubism2' || source.version === 'cubism4' ? source.version : ''
  let entry = typeof source.entry === 'string' ? source.entry : ''

  if (modelId && isBuiltinModelId(modelId)) {
    // 内置模型的文件在前端，后端只校验路径形状，不检查磁盘
    entry = sanitizeEntry(source.entry)
    if (!entry) {
      modelId = null
      modelName = ''
      version = ''
    } else {
      modelName = avatarNames[modelId] || (modelName.trim() ? modelName : '内置模型')
      if (version !== 'cubism2' && version !== 'cubism4') {
        version = entry.toLowerCase().endsWith('.model3.json') ? 'cubism4' : 'cubism2'
      }
    }
  } else if (modelId) {
    const meta = readMeta(path.join(userRoot(userId), modelId))
    if (!meta) {
      // 模型已被删除：配置自动失效，避免桌宠一直加载失败
      modelId = null
      modelName = ''
      version = ''
      entry = ''
    } else {
      modelName = avatarNames[modelId] || meta.name
      version = meta.version
      entry = meta.variants.some((v) => v.entry === entry) ? entry : meta.entry
    }
  } else {
    entry = ''
  }

  // ── PetX 部分：内置包只校验 id 形状，上传包必须存在于该账号目录 ──
  const rawPackId = typeof source.packId === 'string' ? source.packId : ''
  let packId: string | null = null
  let packName = typeof source.packName === 'string' ? source.packName.slice(0, 60) : ''
  let packEntry = ''
  if (isBuiltinPackId(rawPackId)) {
    const slug = rawPackId.slice(BUILTIN_PACK_PREFIX.length)
    if (isSafeSegment(slug)) {
      packId = rawPackId
      packEntry = sanitizePackFile(source.packEntry)
      if (!packEntry) packId = null
    }
    if (packId) packName = avatarNames[packId] || packName.trim()
  } else if (rawPackId && isSafeSegment(rawPackId)) {
    const meta = readPackMeta(userId, rawPackId)
    if (meta) {
      packId = rawPackId
      packName = avatarNames[rawPackId] || meta.displayName
      packEntry = meta.spritesheet
    }
  }
  if (!packId) {
    packName = ''
    packEntry = ''
  }

  let spriteVersionNumber: 1 | 2 = source.spriteVersionNumber === 2 ? 2 : 1

  // 启用时如果当前类型还没有有效形象（从未选择过、或已选模型/形象包已被删除），
  // 回退到随前端发布的内置默认形象，而不是把 enabled 置回 false 让开关闪回关闭。
  if (enabled) {
    if (kind === 'petx') {
      if (!packId) {
        packId = BUILTIN_DEFAULT_PACK.id
        packName = avatarNames[packId] || BUILTIN_DEFAULT_PACK.name
        packEntry = BUILTIN_DEFAULT_PACK.entry
        spriteVersionNumber = 1
      }
    } else if (!modelId) {
      modelId = BUILTIN_DEFAULT_MODEL.id
      modelName = avatarNames[modelId] || BUILTIN_DEFAULT_MODEL.name
      version = BUILTIN_DEFAULT_MODEL.version
      entry = BUILTIN_DEFAULT_MODEL.entry
    }
  }

  const rawTexts = Array.isArray(source.interactionTexts) ? source.interactionTexts : []
  const interactionTexts = sanitizeInteractionTexts(rawTexts)

  return {
    kind,
    enabled,
    modelId,
    modelName,
    version,
    entry,
    size: clampInt(source.size, 40, 600, 160),
    modelScale: clampInt(source.modelScale, 20, 300, 100),
    aspect: clampInt(source.aspect, 25, 300, 100),
    offsetY: clampInt(source.offsetY, -120, 120, 0),
    offsetX: clampInt(source.offsetX, -120, 120, 0),
    interactionTexts,
    packId,
    packName,
    packEntry,
    spriteVersionNumber,
    frameInterval: clampInt(source.frameInterval, 60, 400, 140),
    lookDirection: source.lookDirection !== false,
    activityMode: sanitizeActivityMode(source.activityMode),
    activityTravel: sanitizeActivityTravel(source.activityTravel),
    activitySpeed: clampFloat(source.activitySpeed, 0.2, 3, 1),
    activityScope: sanitizeActivityScope(source.activityScope),
    activityScale: clampFloat(source.activityScale, 0.5, 2, 1),
    tuckRatio: clampInt(source.tuckRatio, 0, 100, 66),
    tuckAngle: clampInt(source.tuckAngle, -90, 90, 24),
    activityFrequency: clampFloat(source.activityFrequency, 0.25, 3, 1),
    activityMoveChance: clampInt(source.activityMoveChance, 0, 100, 90),
    activityHopChance: clampInt(source.activityHopChance, 0, 100, 45),
    activityStepOffChance: clampInt(source.activityStepOffChance, 0, 100, 25),
    voiceVolume: sanitizeVoiceRate(source.voiceVolume),
    voiceTone: sanitizeVoiceTone(source.voiceTone),
    aiContextLines: source.aiContextLines === true,
    calibLeft: clampInt(source.calibLeft, 0, 100, 0),
    calibRight: clampInt(source.calibRight, 0, 100, 100),
    calibTop: clampInt(source.calibTop, 0, 100, 0),
    calibBottom: clampInt(source.calibBottom, 0, 100, 100),
    calibFoot: clampInt(source.calibFoot, 0, 100, 100),
    calibOffsetX: clampInt(source.calibOffsetX, -100, 100, 0),
    calibOffsetY: clampInt(source.calibOffsetY, -100, 100, 0),
    actionMap: sanitizeActionMap(source.actionMap),
    avatarNames,
    profiles: sanitizeProfiles(source.profiles),
  }
}

/** 模型/形象自定义名称：key 需与 id 形状一致，名称去空且限长，最多 200 项 */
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

/** 右键互动文本：去空行、限条数与长度 */
function sanitizeInteractionTexts(value: unknown[]): string[] {
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, MAX_INTERACTION_TEXTS)
    .map((item) => item.slice(0, MAX_INTERACTION_TEXT_LENGTH))
}

/** 单形象配置快照：只保留外观/动作相关字段，数值一律钳制 */
function sanitizeProfile(value: unknown): Live2DProfile {
  const p = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  return {
    size: clampInt(p.size, 40, 600, 160),
    modelScale: clampInt(p.modelScale, 20, 300, 100),
    aspect: clampInt(p.aspect, 25, 300, 100),
    offsetX: clampInt(p.offsetX, -120, 120, 0),
    offsetY: clampInt(p.offsetY, -120, 120, 0),
    frameInterval: clampInt(p.frameInterval, 60, 400, 140),
    lookDirection: p.lookDirection !== false,
    activityMode: sanitizeActivityMode(p.activityMode),
    activityTravel: sanitizeActivityTravel(p.activityTravel),
    activitySpeed: clampFloat(p.activitySpeed, 0.2, 3, 1),
    activityScope: sanitizeActivityScope(p.activityScope),
    activityScale: clampFloat(p.activityScale, 0.5, 2, 1),
    tuckRatio: clampInt(p.tuckRatio, 0, 100, 66),
    tuckAngle: clampInt(p.tuckAngle, -90, 90, 24),
    activityFrequency: clampFloat(p.activityFrequency, 0.25, 3, 1),
    activityMoveChance: clampInt(p.activityMoveChance, 0, 100, 90),
    activityHopChance: clampInt(p.activityHopChance, 0, 100, 45),
    activityStepOffChance: clampInt(p.activityStepOffChance, 0, 100, 25),
    voiceVolume: sanitizeVoiceRate(p.voiceVolume),
    voiceTone: sanitizeVoiceTone(p.voiceTone),
    aiContextLines: p.aiContextLines === true,
    calibLeft: clampInt(p.calibLeft, 0, 100, 0),
    calibRight: clampInt(p.calibRight, 0, 100, 100),
    calibTop: clampInt(p.calibTop, 0, 100, 0),
    calibBottom: clampInt(p.calibBottom, 0, 100, 100),
    calibFoot: clampInt(p.calibFoot, 0, 100, 100),
    calibOffsetX: clampInt(p.calibOffsetX, -100, 100, 0),
    calibOffsetY: clampInt(p.calibOffsetY, -100, 100, 0),
    actionMap: sanitizeActionMap(p.actionMap),
    // 没传过就省略该字段，前端用通用默认值兜底
    ...(Array.isArray(p.interactionTexts)
      ? { interactionTexts: sanitizeInteractionTexts(p.interactionTexts) }
      : {}),
  }
}

/** 每个形象的配置快照：key 形如 `live2d:builtin:xxx` / `petx:uuid`，上限由 MAX_AVATAR_PROFILES 控制 */
function sanitizeProfiles(value: unknown): Record<string, Live2DProfile> {
  if (!value || typeof value !== 'object') return {}
  const out: Record<string, Live2DProfile> = {}
  let count = 0
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (count >= MAX_AVATAR_PROFILES) break
    if (typeof key !== 'string' || !/^[A-Za-z0-9_:.-]{1,96}$/.test(key)) continue
    if (!raw || typeof raw !== 'object') continue
    out[key] = sanitizeProfile(raw)
    count++
  }
  return out
}

/** 事件 → 动作绑定：只收字符串值（可以是 JSON 绑定），最多 32 项 */
function sanitizeActionMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {}
  const out: Record<string, string> = {}
  let count = 0
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (count >= 32) break
    if (typeof key !== 'string' || !key || !/^[A-Za-z0-9_-]{1,32}$/.test(key)) continue
    if (typeof raw !== 'string' || !raw) continue
    out[key] = raw.slice(0, 800)
    count++
  }
  return out
}

export async function live2dRoutes(app: FastifyInstance) {
  app.addHook('onRoute', (opts) => {
    opts.schema = { ...(opts.schema || {}), tags: ['AI 桌宠'] }
  })

  // ==== 桌宠外观配置（仅当前账号，跨设备同步） ====
  app.get('/config', { onRequest: [authenticate] }, async (req) => {
    const userId = (req as any).user.id as string
    const row = await prisma.systemConfig.findUnique({ where: { key: configKey(userId) } })
    if (!row) return { config: null }
    try {
      return { config: sanitizeUserConfig(userId, JSON.parse(row.value)) }
    } catch {
      return { config: null }
    }
  })

  app.put('/config', { onRequest: [authenticate] }, async (req) => {
    const userId = (req as any).user.id as string
    const config = sanitizeUserConfig(userId, req.body)
    const value = JSON.stringify(config)
    await prisma.systemConfig.upsert({
      where: { key: configKey(userId) },
      create: { key: configKey(userId), value },
      update: { value },
    })
    return { success: true, config }
  })

  // ==== 角色台词：让用户已配置的 AI 根据角色形象 / 当前卡片按钮内容生成台词 ====
  app.post('/avatar-lines', { onRequest: [authenticate] }, async (req, reply) => {
    const userId = (req as any).user.id as string
    try {
      const lines = await generateAvatarLines(userId, (req.body ?? {}) as Record<string, unknown>)
      return { lines }
    } catch (err: any) {
      if (err?.statusCode === 400) return sendError(reply, err.message)
      req.log.error(err)
      return reply.status(err?.statusCode === 502 ? 502 : 500).send({ message: err?.message ?? 'AI 台词生成失败' })
    }
  })

  // ==== 功能开关（前端据此决定是否显示上传入口） ====
  app.get('/upload-status', async () => ({ enabled: UPLOAD_ENABLED }))

  // ==== 模型列表（仅当前账号） ====
  app.get('/models', { onRequest: [authenticate] }, async (req) => {
    const userId = (req as any).user.id as string
    // 上传关闭时（默认）不暴露账号下的用户模型，公开版只使用内置模型
    if (!UPLOAD_ENABLED) return { models: [] }
    return { models: listModels(userId) }
  })

  // ==== 上传模型（zip） ====
  app.post('/models', { onRequest: [authenticate] }, async (req, reply) => {
    if (!UPLOAD_ENABLED) return reply.status(403).send({ message: '当前版本未开启模型上传' })
    const userId = (req as any).user.id as string
    const data = await req.file()
    if (!data) return sendError(reply, '缺少模型文件')

    const root = userRoot(userId)
    ensureDir(root)

    // 总大小在解压后校验（用压缩体积判断会误伤）
    const existing = listModels(userId)
    const totalSize = existing.reduce((sum, m) => sum + m.size, 0)

    const modelId = crypto.randomUUID()
    const tempDir = path.join(root, `.tmp-${modelId}`)
    const finalDir = path.join(root, modelId)
    const tempZip = path.join(root, `.upload-${modelId}.zip`)
    let committed = false

    try {
      // 先把请求体完整接收，再校验：否则在客户端还在上传时提前返回 400 会被浏览器报成 Failed to fetch
      await pipeline(data.file, fs.createWriteStream(tempZip))
      if (!/\.zip$/i.test(data.filename || '')) return sendError(reply, '请上传 zip 压缩包或文件夹')
      const zipSize = fs.statSync(tempZip).size
      if (zipSize === 0) return sendError(reply, '文件为空')
      if (zipSize > MAX_ZIP_SIZE) {
        return sendError(reply, `模型压缩包不能超过 ${MAX_ZIP_SIZE / 1024 / 1024}MB`)
      }
      // 账号总形象数量（Live2D + 桌宠）达到上限时禁止继续上传
      if (countUploadedAvatars(userId) >= MAX_AVATAR_PROFILES) {
        return sendError(reply, avatarLimitMessage())
      }
      const warnings = zipSize > ZIP_WARN_SIZE
        ? [`模型压缩包 ${(zipSize / 1024 / 1024).toFixed(1)}MB，首次加载可能较慢`]
        : []

      const directory = await unzipper.Open.file(tempZip)
      const files = directory.files
        .filter((f) => f.type === 'File')
        .map((f) => ({ entry: f, rel: normalizeZipPath(f.path) }))
        .filter((f) => f.rel && !f.rel.startsWith('__MACOSX/') && !f.rel.endsWith('.DS_Store'))

      if (files.length === 0) return sendError(reply, '压缩包内没有文件')
      if (files.length > MAX_ENTRIES) return sendError(reply, `文件数量超出上限（${MAX_ENTRIES}）`)

      // 压缩包可能带一层顶层目录：若所有文件共享同一个根目录则剥掉
      const firstSegments = new Set(files.map((f) => f.rel.split('/')[0]))
      const canStrip = firstSegments.size === 1 && files.every((f) => f.rel.includes('/'))
      const stripPrefix = canStrip ? `${files[0].rel.split('/')[0]}/` : ''
      const skippedFiles: string[] = []
      for (const f of files) {
        f.rel = f.rel.startsWith(stripPrefix) ? f.rel.slice(stripPrefix.length) : f.rel
        if (!ALLOWED_EXT.has(path.extname(f.rel).toLowerCase())) {
          // 非模型必需文件（如工程文件、说明文档）跳过即可，不因此拒绝整个模型
          skippedFiles.push(f.rel)
        }
      }

      ensureDir(tempDir)
      let extracted = 0
      for (const f of files) {
        if (!f.rel || f.rel.endsWith('/')) continue
        if (!ALLOWED_EXT.has(path.extname(f.rel).toLowerCase())) continue
        const content = await f.entry.buffer()
        extracted += content.length
        if (extracted > MAX_EXTRACT_SIZE) {
          return sendError(reply, `解压后体积超出 ${MAX_EXTRACT_SIZE / 1024 / 1024}MB 限制`)
        }
        const dest = safeJoin(tempDir, f.rel)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, content)
      }
      if (skippedFiles.length > 0) {
        const preview = skippedFiles.slice(0, 5).join('、')
        warnings.push(
          `已跳过 ${skippedFiles.length} 个不支持的文件：${preview}${skippedFiles.length > 5 ? ' 等' : ''}`,
        )
      }

      if (totalSize + extracted > MAX_TOTAL_PER_USER) {
        return sendError(reply, `模型总大小超出账号配额（${MAX_TOTAL_PER_USER / 1024 / 1024}MB）`)
      }

      const allFiles = walkFiles(tempDir)
      // 不能只按文件名后缀判断：Cubism 2 的模型文件常命名为 model.default.json、
      // model.2016.xmas.1.json 这类「model.*.json」，并不以 .model.json 结尾。
      // 这里统一按 JSON 结构识别：Cubism 3/4 看 FileReferences.Moc，Cubism 2 看 model + textures。
      const jsonFiles = allFiles.filter((f) => f.toLowerCase().endsWith('.json'))
      const model3Jsons: string[] = []
      const model2Jsons: string[] = []
      const jsonCache = new Map<string, any>()
      for (const file of jsonFiles) {
        let parsed: any
        try {
          parsed = JSON.parse(fs.readFileSync(path.join(tempDir, file), 'utf8'))
        } catch {
          continue
        }
        // 去掉模型引用里的绝对路径前缀，并把修正后的 JSON 写回磁盘
        if (normalizeModelRefs(parsed)) {
          fs.writeFileSync(path.join(tempDir, file), JSON.stringify(parsed, null, '\t'))
        }
        if (parsed?.FileReferences?.Moc) {
          model3Jsons.push(file)
          jsonCache.set(file, parsed)
          continue
        }
        if (
          typeof parsed?.model === 'string' &&
          parsed.model.toLowerCase().endsWith('.moc') &&
          Array.isArray(parsed.textures)
        ) {
          model2Jsons.push(file)
          jsonCache.set(file, parsed)
        }
      }

      if (model3Jsons.length === 0 && model2Jsons.length === 0) {
        return sendError(reply, '压缩包内没有识别到 Live2D 模型文件（需要 model*.json 或 .model3.json）')
      }
      if (model3Jsons.length > 0 && model2Jsons.length > 0) {
        return sendError(reply, '同一个压缩包不能同时包含 Cubism 2 与 Cubism 3/4 模型')
      }

      const isCubism2 = model2Jsons.length > 0
      const version: Live2DVersion = isCubism2 ? 'cubism2' : 'cubism4'
      // 同一模型目录下可能有多个服装文件（model.default.json、model.2016.xmas.1.json …）
      const entryFiles = (isCubism2 ? model2Jsons : model3Jsons).sort()

      // 同名文件索引：模型 JSON 里的目录名写错时（如 montions/ → motions/），
      // 若同名文件在全包内唯一，就复制到引用路径，避免整个模型因一个拼写错误被拒绝。
      const fileIndex = new Map<string, string[]>()
      for (const file of allFiles) {
        const posixPath = file.split(path.sep).join('/')
        const base = path.posix.basename(posixPath)
        const list = fileIndex.get(base) ?? []
        list.push(posixPath)
        fileIndex.set(base, list)
      }
      const variantWarnings: string[] = []

      /**
       * 解析模型 JSON 里的相对引用。
       * 引用路径相对于「模型 JSON 所在目录」，不是压缩包根目录。
       * essential=false 的文件缺失只记警告，不阻断上传。
       */
      const resolveRef = (entryPath: string, ref: unknown, essential: boolean): string | null => {
        if (!ref) return null
        const entryDir = path.posix.dirname(entryPath.split(path.sep).join('/'))
        const relative = normalizeZipPath(String(ref))
        const wanted = path.posix.normalize(
          path.posix.join(entryDir === '.' ? '' : entryDir, relative),
        )
        const target = safeJoin(tempDir, wanted)
        if (fs.existsSync(target)) return null

        const matches = fileIndex.get(path.posix.basename(relative)) ?? []
        if (matches.length === 1) {
          const source = safeJoin(tempDir, matches[0])
          fs.mkdirSync(path.dirname(target), { recursive: true })
          fs.copyFileSync(source, target)
          variantWarnings.push(`已自动补全 ${wanted}（使用 ${matches[0]}）`)
          return null
        }

        const message = `引用的文件不存在：${String(ref)}`
        if (!essential) {
          variantWarnings.push(`${message}，已跳过该文件`)
          return null
        }
        return message
      }

      const validateVariant = (entryPath: string, modelJson: any): string | null => {
        if (isCubism2) {
          // Cubism 2.1：model 是 .moc，textures 为贴图数组，motions / expressions 各自带 file 字段
          if (!modelJson?.model) return 'model.json 缺少 model 字段'
          const mocError = resolveRef(entryPath, modelJson.model, true)
          if (mocError) return mocError

          const textures2: unknown[] = Array.isArray(modelJson.textures) ? modelJson.textures : []
          for (const texture of textures2) {
            const textureError = resolveRef(entryPath, texture, true)
            if (textureError) return textureError
          }

          for (const extra of [modelJson.physics, modelJson.pose]) {
            resolveRef(entryPath, extra, false)
          }

          const expressions2: any[] = Array.isArray(modelJson.expressions) ? modelJson.expressions : []
          for (const expression of expressions2) {
            resolveRef(entryPath, expression?.file, false)
          }

          const motions2 = modelJson.motions ?? {}
          for (const group of Object.values(motions2)) {
            if (!Array.isArray(group)) continue
            for (const motion of group as any[]) {
              resolveRef(entryPath, motion?.file, false)
            }
          }
          return null
        }

        const refs = modelJson?.FileReferences ?? {}
        if (!refs.Moc) return 'model3.json 缺少 FileReferences.Moc'
        const mocError = resolveRef(entryPath, refs.Moc, true)
        if (mocError) return mocError

        const textures: unknown[] = Array.isArray(refs.Textures) ? refs.Textures : []
        for (const texture of textures) {
          const textureError = resolveRef(entryPath, texture, true)
          if (textureError) return textureError
        }
        return null
      }

      const variants: Live2DModelVariant[] = []
      let firstModelJson: any = null
      for (const entryPath of entryFiles) {
        const modelJson = jsonCache.get(entryPath)
        if (!modelJson) return sendError(reply, `无法解析模型 JSON：${path.basename(entryPath)}`)
        const refError = validateVariant(entryPath, modelJson)
        if (refError) return sendError(reply, `${path.basename(entryPath)}：${refError}`)
        if (!firstModelJson) firstModelJson = modelJson
        variants.push({
          name: variantName(entryPath),
          entry: entryPath.split(path.sep).join('/'),
        })
      }
      warnings.push(...variantWarnings)

      // 默认服装优先取文件名带 default 的，否则按文件名排序取第一个
      const defaultVariant = variants.find((v) => /default/i.test(v.entry)) ?? variants[0]

      await moveDir(tempDir, finalDir)
      committed = true

      const baseName = path.basename(data.filename || 'model.zip', path.extname(data.filename || '')).trim()
      const meta: Live2DModelMeta = {
        id: modelId,
        name: (baseName || String(firstModelJson?.Name || '未命名模型')).slice(0, 60),
        version,
        entry: defaultVariant.entry,
        variants,
        size: extracted,
        createdAt: dateTimeKey(new Date()),
      }
      fs.writeFileSync(path.join(finalDir, 'meta.json'), JSON.stringify(meta, null, 2))

      return { model: meta, warnings }
    } catch (err: any) {
      if (err?.statusCode === 400) return sendError(reply, err.message)
      req.log.error(err)
      // 压缩包本身的问题（上传中断、文件损坏、不是 zip）重传即可解决，不算服务端故障
      if (isZipDecodeError(err)) {
        return sendError(reply, '压缩包无法解压，可能上传中断或文件已损坏，请重新压缩后再上传')
      }
      // 其余异常把真实原因带回前端，否则「请确认压缩包完整」会掩盖磁盘/权限等问题
      const reason = typeof err?.message === 'string' && err.message ? `：${err.message}` : ''
      return reply.status(500).send({ message: `模型解析失败${reason}` })
    } finally {
      // 提前 return 或异常时清理临时目录与临时 zip；rename 成功后 tempDir 已不存在
      try {
        if (!committed && fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true })
        if (!committed && fs.existsSync(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true })
        if (fs.existsSync(tempZip)) fs.rmSync(tempZip, { force: true })
      } catch {
        /* 清理失败不影响主流程 */
      }
    }
  })

  // ==== 删除模型（仅本人） ====
  app.delete('/models/:id', { onRequest: [authenticate] }, async (req, reply) => {
    if (!UPLOAD_ENABLED) return reply.status(403).send({ message: '当前版本未开启模型上传' })
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }
    if (!isSafeSegment(id)) return reply.status(404).send({ message: '模型不存在' })

    const root = userRoot(userId)
    const target = path.join(root, id)
    if (!fs.existsSync(target) || !fs.statSync(target).isDirectory()) {
      return reply.status(404).send({ message: '模型不存在' })
    }
    fs.rmSync(target, { recursive: true, force: true })
    return { success: true }
  })

  // ==== Core 运行库：管理员安装到服务器，全站共享 ====
  app.get('/core/status', async () => {
    const info = (kind: Live2DVersion) => {
      try {
        const stat = fs.statSync(coreFilePath(kind))
        return { installed: stat.isFile(), size: stat.size, updatedAt: dateTimeKey(stat.mtime) }
      } catch {
        return { installed: false, size: 0, updatedAt: '' }
      }
    }
    return { core: { cubism2: info('cubism2'), cubism4: info('cubism4') } }
  })

  // <script> 注入无法携带 Authorization，运行库文件公开读取（只有管理员能写入）
  app.get('/core/file/:kind', async (req, reply) => {
    const { kind } = req.params as { kind: string }
    if (!isCoreKind(kind)) return reply.status(404).send({ message: '文件不存在' })
    const file = coreFilePath(kind)
    if (!fs.existsSync(file)) return reply.status(404).send({ message: '文件不存在' })
    reply.header('Content-Type', 'text/javascript; charset=utf-8')
    // 管理员可能替换文件，前端会在 URL 上带 updatedAt 做版本区分
    reply.header('Cache-Control', 'no-cache')
    return reply.send(fs.createReadStream(file))
  })

  app.post('/core/:kind', { onRequest: [authenticate, requireAdmin] }, async (req, reply) => {
    const { kind } = req.params as { kind: string }
    if (!isCoreKind(kind)) return sendError(reply, '未知的运行库类型')
    const data = await req.file()
    if (!data) return sendError(reply, '缺少运行库文件')
    if (!/\.js$/i.test(data.filename || '')) return sendError(reply, '请选择 .js 文件')

    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of data.file) {
      size += chunk.length
      if (size > CORE_MAX_SIZE) {
        data.file.resume()
        return sendError(reply, '运行库文件异常，请确认选择了正确的 Core')
      }
      chunks.push(chunk as Buffer)
    }
    const buffer = Buffer.concat(chunks)
    if (buffer.length === 0) return sendError(reply, '文件为空')

    const text = buffer.toString('utf8')
    if (kind === 'cubism4' && !text.includes('Live2DCubismCore')) {
      return sendError(reply, '这不是 Cubism 3/4 的 live2dcubismcore.min.js')
    }
    if (kind === 'cubism2' && !text.includes('Live2D')) {
      return sendError(reply, '这不是 Cubism 2.1 的 live2d.min.js')
    }

    ensureDir(CORE_DIR)
    const target = coreFilePath(kind)
    const temp = `${target}.tmp`
    fs.writeFileSync(temp, buffer)
    fs.renameSync(temp, target)
    return { success: true }
  })

  app.delete('/core/:kind', { onRequest: [authenticate, requireAdmin] }, async (req, reply) => {
    const { kind } = req.params as { kind: string }
    if (!isCoreKind(kind)) return reply.status(404).send({ message: '运行库不存在' })
    fs.rmSync(coreFilePath(kind), { force: true })
    return { success: true }
  })

  // ==== 模型预览图：前端渲染好后回传，形象列表/下拉直接按 URL 加载 ====
  app.put('/models/:id/preview', { onRequest: [authenticate] }, async (req, reply) => {
    if (!UPLOAD_ENABLED) return reply.status(403).send({ message: '当前版本未开启模型上传' })
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }
    if (!isSafeSegment(id)) return reply.status(404).send({ message: '模型不存在' })
    const modelDir = path.join(userRoot(userId), id)
    const meta = readMeta(modelDir)
    if (!meta) return reply.status(404).send({ message: '模型不存在' })

    const body = (req.body ?? {}) as { entry?: unknown; image?: unknown }
    const entry = typeof body.entry === 'string' ? body.entry : ''
    const image = typeof body.image === 'string' ? body.image : ''
    // 只接受模型里登记过的服装，避免随意往目录里塞文件
    if (!entry || !meta.variants.some((variant) => variant.entry === entry)) {
      return sendError(reply, '服装不存在')
    }
    const matched = /^data:image\/png;base64,(.+)$/.exec(image)
    if (!matched) return sendError(reply, '预览图格式不正确')
    const buffer = Buffer.from(matched[1], 'base64')
    if (buffer.length === 0) return sendError(reply, '预览图内容为空')
    if (buffer.length > PREVIEW_MAX_SIZE) return sendError(reply, '预览图过大')

    ensureDir(previewDir(userId, id))
    const target = previewFile(userId, id, entry)
    const temp = `${target}.tmp`
    fs.writeFileSync(temp, buffer)
    fs.renameSync(temp, target)
    const previewVersion = previewVersionOf(userId, id)
    return {
      previewVersion,
      previewUrl: `/api/live2d/previews/${userId}/${id}?entry=${encodeURIComponent(entry)}&v=${previewVersion}`,
    }
  })

  // 预览图按不可猜测路径公开（与 /assets 一致），带 v 参数可长期缓存
  app.get('/previews/:userId/:modelId', async (req, reply) => {
    const { userId, modelId } = req.params as { userId: string; modelId: string }
    const query = (req.query ?? {}) as { entry?: unknown; v?: unknown }
    const entry = typeof query.entry === 'string' ? query.entry : ''
    if (!isSafeSegment(userId) || !isSafeSegment(modelId) || !entry) {
      return reply.status(404).send({ message: '预览图不存在' })
    }
    const meta = readMeta(path.join(ROOT, userId, modelId))
    if (!meta || !meta.variants.some((variant) => variant.entry === entry)) {
      return reply.status(404).send({ message: '预览图不存在' })
    }
    const file = previewFile(userId, modelId, entry)
    if (!fs.existsSync(file)) return reply.status(404).send({ message: '预览图不存在' })

    reply.header('Content-Type', 'image/png')
    reply.header('Cache-Control', query.v ? 'public, max-age=31536000, immutable' : 'no-cache')
    return reply.send(fs.createReadStream(file))
  })

  // ==== 静态资源（无 Authorization 头，靠不可猜测路径隔离） ====
  app.get('/assets/:userId/:modelId/*', async (req, reply) => {
    const { userId, modelId } = req.params as { userId: string; modelId: string }
    const wildcard = String((req.params as any)['*'] ?? '')
    if (!isSafeSegment(userId) || !isSafeSegment(modelId) || !wildcard) {
      return reply.status(404).send({ message: '文件不存在' })
    }

    const modelRoot = path.join(ROOT, userId, modelId)
    const relative = normalizeZipPath(wildcard)
    if (relative.split('/').some((part) => part === '..' || part === '.')) {
      return reply.status(403).send({ message: '非法路径' })
    }

    let filePath: string
    try {
      filePath = safeJoin(modelRoot, relative)
    } catch {
      return reply.status(403).send({ message: '非法路径' })
    }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return reply.status(404).send({ message: '文件不存在' })
    }

    const ext = path.extname(filePath).toLowerCase()
    if (!ALLOWED_EXT.has(ext) && path.basename(filePath) !== 'meta.json') {
      return reply.status(404).send({ message: '文件不存在' })
    }

    reply.header('Content-Type', MIME_TYPES[ext] || 'application/octet-stream')
    // modelId 每次上传都新建，内容不会变，可长期缓存
    reply.header('Cache-Control', 'public, max-age=31536000, immutable')
    return reply.send(fs.createReadStream(filePath))
  })
}
