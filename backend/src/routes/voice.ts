import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../app.js'
import { authenticate } from '../middleware/auth.js'
import { SENSE_VOICE_MANIFEST, TINYASR_MANIFEST, tinyAsrLanguageName } from '../services/voice/manifest.js'
import {
  getServerModelStatus,
  startServerModelDownload,
  stopServerModelDownload,
  uninstallServerModel,
} from '../services/voice/model-store.js'
import {
  isServerRecognizerLoaded,
  loadServerRecognizer,
  transcribeServerWav,
  unloadServerRecognizer,
} from '../services/voice/sensevoice.js'
import {
  getTinyAsrStatus,
  startTinyAsrDownload,
  stopTinyAsrDownload,
  deleteTinyAsrPack,
  listDownloadedTinyAsrLanguages,
} from '../services/voice/tinyasr-store.js'
import {
  describeTinyAsrRuntime,
  getDefaultTinyAsrLang,
  isTinyAsrLoaded,
  loadTinyAsrPack,
  setDefaultTinyAsrLang,
  transcribeTinyAsrWav,
  unloadTinyAsr,
  unloadTinyAsrIfPack,
} from '../services/voice/tinyasr.js'
import { getActiveModel } from '../services/voice/active-model.js'
import { transcribeWithCloud } from '../services/voice/cloud.js'

/** 单次上传音频上限（16kHz 单声道 PCM16 WAV 约 8MB ≈ 4 分钟） */
const MAX_AUDIO_BYTES = 10 * 1024 * 1024

const asrConfigSchema = z.object({
  name: z.string().max(60).optional(),
  baseURL: z.string().max(500).optional(),
  apiKey: z.string().max(500).optional(),
  model: z.string().max(120).optional(),
  shared: z.boolean().optional(),
})

const asrConfigCreateSchema = asrConfigSchema.extend({
  baseURL: z.string().min(1, '请填写语音识别接口地址').max(500),
  model: z.string().min(1, '请填写语音识别模型名').max(120),
})

function isValidBaseUrl(value: string): boolean {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

interface AsrConfigRow {
  id: string
  userId: string
  name: string
  baseURL: string
  apiKey: string
  model: string
  shared: boolean
  sortOrder: number
  createdAt: Date
  updatedAt: Date
  user?: { id: string; nickname: string | null; username: string } | null
}

/** 对外脱敏：绝不返回 apiKey 明文，只告知是否已配置 */
function publicAsrConfig(c: AsrConfigRow, userId: string) {
  return {
    id: c.id,
    name: c.name,
    baseURL: c.baseURL,
    model: c.model,
    shared: c.shared,
    hasApiKey: !!c.apiKey,
    isOwner: c.userId === userId,
    ownerName: c.user ? c.user.nickname || c.user.username : '',
    sortOrder: c.sortOrder,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  }
}

async function isAdminUser(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, status: true } })
  return !!user && user.status === 'ACTIVE' && user.role === 'ADMIN'
}

async function readMultipartTranscribe(req: any): Promise<{ mode: string; configId: string; wav: Buffer | null; tooLarge: boolean }> {
  let mode = ''
  let configId = ''
  let wav: Buffer | null = null
  let tooLarge = false
  for await (const part of req.parts()) {
    // @fastify/multipart@6 的 part 没有 `type` 字段：文件 part 带 `file` 流，普通字段带 `value`。
    // 必须消费每个文件流，否则 busboy 不会结束，整个请求会一直 pending。
    if (part.file) {
      if (part.fieldname === 'file') {
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of part.file) {
          size += chunk.length
          if (size > MAX_AUDIO_BYTES) {
            tooLarge = true
            part.file.destroy()
            break
          }
          chunks.push(Buffer.from(chunk))
        }
        if (!tooLarge && !wav) wav = Buffer.concat(chunks)
      } else {
        // 丢弃其它文件字段，避免流未消费阻塞后续 part
        for await (const _ of part.file) { /* drain */ }
      }
    } else if (part.fieldname === 'mode') {
      mode = String(part.value ?? '')
    } else if (part.fieldname === 'configId') {
      configId = String(part.value ?? '')
    }
  }
  return { mode, configId, wav, tooLarge }
}

export async function voiceRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // ── 云语音识别配置（每用户自配，可公开给他人使用） ──
  app.get('/asr-configs', {
    schema: { summary: '获取云语音识别配置列表（自己的 + 他人公开的）', tags: ['语音记账'] },
  }, async (req) => {
    const userId = (req as any).user.id as string
    const configs = await prisma.voiceAsrConfig.findMany({
      where: { OR: [{ userId }, { shared: true }] },
      include: { user: { select: { id: true, nickname: true, username: true } } },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    })
    // 自己的排前面，其余按原名次
    const mapped = configs.map((c) => publicAsrConfig(c as AsrConfigRow, userId))
    return mapped.sort((a, b) => Number(b.isOwner) - Number(a.isOwner))
  })

  app.post('/asr-configs', {
    schema: { summary: '新增云语音识别配置', tags: ['语音记账'] },
  }, async (req, reply) => {
    const parsed = asrConfigCreateSchema.safeParse(req.body)
    if (!parsed.success) return reply.status(400).send({ message: parsed.error.issues[0].message })
    if (!isValidBaseUrl(parsed.data.baseURL)) {
      return reply.status(400).send({ message: '语音识别接口地址需为 http/https URL' })
    }
    const userId = (req as any).user.id as string
    const count = await prisma.voiceAsrConfig.count({ where: { userId } })
    const created = await prisma.voiceAsrConfig.create({
      data: {
        userId,
        name: parsed.data.name?.trim() || parsed.data.model.trim(),
        baseURL: parsed.data.baseURL.trim(),
        apiKey: parsed.data.apiKey?.trim() || '',
        model: parsed.data.model.trim(),
        shared: parsed.data.shared === true,
        sortOrder: count,
      },
      include: { user: { select: { id: true, nickname: true, username: true } } },
    })
    return publicAsrConfig(created as AsrConfigRow, userId)
  })

  app.put('/asr-configs/:id', {
    schema: { summary: '更新云语音识别配置（仅创建者）', tags: ['语音记账'] },
  }, async (req, reply) => {
    const parsed = asrConfigSchema.safeParse(req.body)
    if (!parsed.success) return reply.status(400).send({ message: parsed.error.issues[0].message })
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }
    const existing = await prisma.voiceAsrConfig.findUnique({ where: { id } })
    if (!existing || existing.userId !== userId) return reply.status(404).send({ message: '配置不存在' })

    const data: Record<string, unknown> = {}
    if (parsed.data.name !== undefined) data.name = parsed.data.name.trim()
    if (parsed.data.baseURL !== undefined) {
      if (!isValidBaseUrl(parsed.data.baseURL)) {
        return reply.status(400).send({ message: '语音识别接口地址需为 http/https URL' })
      }
      data.baseURL = parsed.data.baseURL.trim()
    }
    if (parsed.data.model !== undefined) {
      if (!parsed.data.model.trim()) return reply.status(400).send({ message: '模型名不能为空' })
      data.model = parsed.data.model.trim()
    }
    // 留空表示不修改 API Key
    if (parsed.data.apiKey !== undefined && parsed.data.apiKey.trim() !== '') data.apiKey = parsed.data.apiKey.trim()
    if (parsed.data.shared !== undefined) data.shared = parsed.data.shared

    const updated = await prisma.voiceAsrConfig.update({
      where: { id },
      data,
      include: { user: { select: { id: true, nickname: true, username: true } } },
    })
    return publicAsrConfig(updated as AsrConfigRow, userId)
  })

  app.delete('/asr-configs/:id', {
    schema: { summary: '删除云语音识别配置（仅创建者）', tags: ['语音记账'] },
  }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }
    const existing = await prisma.voiceAsrConfig.findUnique({ where: { id } })
    if (!existing || existing.userId !== userId) return reply.status(404).send({ message: '配置不存在' })
    await prisma.voiceAsrConfig.delete({ where: { id } })
    return { success: true }
  })

  // ── 离线模型清单（服务端与 App 本地共用同一版本文件） ──
  app.get('/model-manifest', {
    schema: { summary: '获取离线语音模型清单（含镜像地址与校验值）', tags: ['语音记账'] },
  }, async () => SENSE_VOICE_MANIFEST)

  // ── 服务器 ASR 模型：状态 / 下载 / 停止 / 加载·卸载（内存） / 删除文件 ──
  /** 状态里补上「是否已加载进内存」与当前激活引擎；与是否已下载/删除文件相互独立 */
  async function serverModelView() {
    const status = await getServerModelStatus()
    const active = getActiveModel()
    return {
      ...status,
      loaded: status.installed && active?.engine === 'sensevoice' && isServerRecognizerLoaded(),
      activeEngine: active?.engine ?? null,
      activePackId: active?.engine === 'tinyasr' ? (active.packId ?? null) : null,
    }
  }

  /** 服务端模型操作（下载/停止/加载/卸载/删除）全部仅管理员可用 */
  async function requireAdmin(req: any, reply: any): Promise<boolean> {
    const userId = req.user?.id as string
    if (!userId || !(await isAdminUser(userId))) {
      reply.status(403).send({ message: '需要管理员权限' })
      return false
    }
    return true
  }

  app.get('/server-model', {
    schema: { summary: '获取服务器语音识别模型状态', tags: ['语音记账'] },
  }, async () => serverModelView())

  app.post('/server-model/download', {
    schema: { summary: '开始下载服务器 SenseVoice 模型（仅管理员，可断点续传）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    await startServerModelDownload()
    return serverModelView()
  })

  app.post('/server-model/stop', {
    schema: { summary: '停止下载服务器 SenseVoice 模型（仅管理员，保留已下载分片）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    await stopServerModelDownload()
    return serverModelView()
  })

  app.post('/server-model/load', {
    schema: { summary: '把服务器 SenseVoice 模型加载进内存（仅管理员，会卸载 TinyASR）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    // 单活：加载 SenseVoice 前释放 TinyASR
    await unloadTinyAsr()
    await loadServerRecognizer()
    return serverModelView()
  })

  app.post('/server-model/unload', {
    schema: { summary: '从内存卸载服务器 SenseVoice 模型（仅管理员，不删除模型文件）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    await unloadServerRecognizer()
    return serverModelView()
  })

  app.delete('/server-model', {
    schema: { summary: '删除服务器 SenseVoice 模型文件（仅管理员，停止下载并清空模型目录）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    await unloadServerRecognizer()
    await uninstallServerModel()
    return { ...(await serverModelView()), loaded: false }
  })

  // ── 服务器 TinyASR 模型：清单 / 状态 / 语言包下载·停止·删除 / 加载·卸载 / 默认语言 ──
  app.get('/tinyasr/manifest', {
    schema: { summary: '获取 TinyASR 语言包清单（含镜像与校验值）', tags: ['语音记账'] },
  }, async () => TINYASR_MANIFEST)

  async function tinyAsrView() {
    const status = await getTinyAsrStatus()
    const active = getActiveModel()
    const runtime = describeTinyAsrRuntime()
    const defaultLang = await getDefaultTinyAsrLang()
    const downloadedLangs = await listDownloadedTinyAsrLanguages()
    // 默认语言选项：仅已下载语言包的语言；若默认语言不在其中，回退第一个已下载语言
    const languages = downloadedLangs.map((code) => ({ code, name: tinyAsrLanguageName(code) }))
    const effectiveDefault = downloadedLangs.includes(defaultLang)
      ? defaultLang
      : (downloadedLangs[0] ?? defaultLang)
    return {
      ...status,
      activeEngine: active?.engine ?? null,
      loadedPackId: runtime.loadedPackId,
      loaded: isTinyAsrLoaded() && active?.engine === 'tinyasr',
      activeSessions: runtime.activeSessions,
      lidLoaded: runtime.lidLoaded,
      nativeAvailable: runtime.nativeAvailable,
      defaultLang: effectiveDefault,
      defaultLangStored: defaultLang,
      defaultLanguageOptions: languages,
    }
  }

  app.get('/tinyasr/status', {
    schema: { summary: '获取服务器 TinyASR 模型状态', tags: ['语音记账'] },
  }, async () => tinyAsrView())

  app.post('/tinyasr/download', {
    schema: { summary: '开始下载 TinyASR 语言包（仅管理员，含 tinylid / VAD 公共文件）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    const body = (req.body ?? {}) as { packId?: string }
    const packId = String(body.packId ?? '').trim()
    if (!packId) return reply.status(400).send({ message: '缺少语言包标识' })
    await startTinyAsrDownload(packId)
    return tinyAsrView()
  })

  app.post('/tinyasr/stop', {
    schema: { summary: '停止下载 TinyASR 语言包（仅管理员，保留分片可续传）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    await stopTinyAsrDownload()
    return tinyAsrView()
  })

  app.post('/tinyasr/load', {
    schema: { summary: '加载 TinyASR 语言包到内存（仅管理员，会卸载 SenseVoice 与其它语言包）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    const body = (req.body ?? {}) as { packId?: string }
    const packId = String(body.packId ?? '').trim()
    if (!packId) return reply.status(400).send({ message: '缺少语言包标识' })
    await loadTinyAsrPack(packId)
    return tinyAsrView()
  })

  app.post('/tinyasr/unload', {
    schema: { summary: '从内存卸载 TinyASR 语言包（仅管理员，不删除模型文件）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    await unloadTinyAsr()
    return tinyAsrView()
  })

  app.delete('/tinyasr/packs/:packId', {
    schema: { summary: '删除服务器 TinyASR 语言包文件（仅管理员）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    const { packId } = req.params as { packId: string }
    const id = String(packId || '').trim()
    if (!id) return reply.status(400).send({ message: '缺少语言包标识' })
    await unloadTinyAsrIfPack(id)
    await deleteTinyAsrPack(id)
    return tinyAsrView()
  })

  app.get('/tinyasr/default-lang', {
    schema: { summary: '获取服务器 TinyASR 默认语言（自动语种识别失败时回退）', tags: ['语音记账'] },
  }, async () => {
    const stored = await getDefaultTinyAsrLang()
    const downloaded = await listDownloadedTinyAsrLanguages()
    return {
      defaultLang: downloaded.includes(stored) ? stored : (downloaded[0] ?? stored),
      stored,
      options: downloaded.map((code) => ({ code, name: tinyAsrLanguageName(code) })),
    }
  })

  app.post('/tinyasr/default-lang', {
    schema: { summary: '设置服务器 TinyASR 默认语言（仅管理员）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!(await requireAdmin(req, reply))) return
    const body = (req.body ?? {}) as { lang?: string }
    const lang = String(body.lang ?? '').trim()
    if (!lang) return reply.status(400).send({ message: '缺少默认语言' })
    const downloaded = await listDownloadedTinyAsrLanguages()
    if (!downloaded.includes(lang)) {
      return reply.status(400).send({ message: '默认语言必须属于已下载的 TinyASR 语言包' })
    }
    await setDefaultTinyAsrLang(lang)
    return { success: true, defaultLang: lang }
  })

  // ── 语音转写：cloud（后端代理云供应商） / server（服务器本地模型） ──
  app.post('/transcribe', {
    schema: { summary: '语音转文字（cloud 云供应商 / server 服务器模型）', tags: ['语音记账'] },
  }, async (req, reply) => {
    if (!req.isMultipart()) return reply.status(400).send({ message: '请使用 multipart/form-data 上传音频' })
    let input: Awaited<ReturnType<typeof readMultipartTranscribe>>
    try {
      input = await readMultipartTranscribe(req)
    } catch {
      return reply.status(400).send({ message: '上传内容解析失败' })
    }
    if (input.tooLarge) return reply.status(413).send({ message: '录音文件过大（最多 10MB）' })
    if (!input.wav || input.wav.length === 0) return reply.status(400).send({ message: '未上传录音文件' })
    const mode = input.mode.trim()

    const userId = (req as any).user.id as string

    if (mode === 'cloud') {
      if (!input.configId) return reply.status(400).send({ message: '缺少云语音识别配置' })
      const config = await prisma.voiceAsrConfig.findFirst({
        where: { id: input.configId, OR: [{ userId }, { shared: true }] },
      })
      if (!config) return reply.status(404).send({ message: '语音识别配置不存在或无权使用' })
      if (!config.baseURL.trim() || !config.model.trim()) {
        return reply.status(400).send({ message: '云语音识别配置不完整，请先在设置中完善' })
      }
      const text = await transcribeWithCloud(
        { baseURL: config.baseURL, apiKey: config.apiKey, model: config.model },
        input.wav,
      )
      return { text, mode: 'cloud', configName: config.name }
    }

    if (mode === 'server') {
      // 按服务器当前激活的引擎识别：TinyASR（含自动加载匹配语言包）或 SenseVoice
      const active = getActiveModel()
      if (active?.engine === 'tinyasr') {
        const text = await transcribeTinyAsrWav(input.wav)
        return { text, mode: 'server', engine: 'tinyasr' }
      }
      const text = await transcribeServerWav(input.wav)
      return { text, mode: 'server', engine: 'sensevoice' }
    }

    return reply.status(400).send({ message: '不支持的语音识别方式' })
  })
}
