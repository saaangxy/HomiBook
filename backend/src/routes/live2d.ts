import type { FastifyInstance, FastifyReply } from 'fastify'
import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { pipeline } from 'stream/promises'
import unzipper from 'unzipper'
import { prisma } from '../app.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'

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
}

/** 目录名只允许安全字符，避免任何路径拼接风险 */
function isSafeSegment(seg: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(seg)
}

function userRoot(userId: string): string {
  if (!isSafeSegment(userId)) throw Object.assign(new Error('非法用户标识'), { statusCode: 400 })
  return path.join(ROOT, userId)
}

function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
}

/** 拼接后必须仍位于 root 内 */
function safeJoin(root: string, relative: string): string {
  const target = path.resolve(root, relative)
  const prefix = path.resolve(root) + path.sep
  if (target !== path.resolve(root) && !target.startsWith(prefix)) {
    throw Object.assign(new Error('非法的文件路径'), { statusCode: 400 })
  }
  return target
}

function normalizeZipPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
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

function walkFiles(dir: string, base = ''): string[] {
  const out: string[] = []
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${item.name}` : item.name
    if (item.isDirectory()) out.push(...walkFiles(path.join(dir, item.name), rel))
    else if (item.isFile()) out.push(rel)
  }
  return out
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
      createdAt: meta.createdAt || new Date().toISOString(),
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
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

function sendError(reply: FastifyReply, message: string) {
  return reply.status(400).send({ message })
}

/** 桌宠外观配置：按账号存 systemConfig，换设备登录后可恢复 */
interface Live2DUserConfig {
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

/** 校验并归一化前端提交的配置：模型必须存在，位置/尺寸限制在允许范围内 */
function sanitizeUserConfig(userId: string, raw: unknown): Live2DUserConfig {
  const source = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}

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
  let enabled = source.enabled === true

  if (modelId && isBuiltinModelId(modelId)) {
    // 内置模型的文件在前端，后端只校验路径形状，不检查磁盘
    entry = sanitizeEntry(source.entry)
    if (!entry) {
      modelId = null
      modelName = ''
      version = ''
      enabled = false
    } else {
      modelName = modelName.trim() ? modelName : '内置模型'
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
      enabled = false
    } else {
      modelName = meta.name
      version = meta.version
      entry = meta.variants.some((v) => v.entry === entry) ? entry : meta.entry
    }
  } else {
    enabled = false
    entry = ''
  }

  const rawTexts = Array.isArray(source.interactionTexts) ? source.interactionTexts : []
  const interactionTexts = rawTexts
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, MAX_INTERACTION_TEXTS)
    .map((item) => item.slice(0, MAX_INTERACTION_TEXT_LENGTH))

  return {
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
  }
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

    // 总大小在解压后校验（用压缩体积判断会误伤）；不再限制模型数量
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

      fs.renameSync(tempDir, finalDir)
      committed = true

      const baseName = path.basename(data.filename || 'model.zip', path.extname(data.filename || '')).trim()
      const meta: Live2DModelMeta = {
        id: modelId,
        name: (baseName || String(firstModelJson?.Name || '未命名模型')).slice(0, 60),
        version,
        entry: defaultVariant.entry,
        variants,
        size: extracted,
        createdAt: new Date().toISOString(),
      }
      fs.writeFileSync(path.join(finalDir, 'meta.json'), JSON.stringify(meta, null, 2))

      return { model: meta, warnings }
    } catch (err: any) {
      if (err?.statusCode === 400) return sendError(reply, err.message)
      req.log.error(err)
      return reply.status(500).send({ message: '模型解析失败，请确认压缩包完整' })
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
        return { installed: stat.isFile(), size: stat.size, updatedAt: stat.mtime.toISOString() }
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
