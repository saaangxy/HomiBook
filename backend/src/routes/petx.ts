import type { FastifyInstance, FastifyReply } from 'fastify'
import path from 'path'
import fs from 'fs'
import crypto from 'crypto'
import { pipeline } from 'stream/promises'
import unzipper from 'unzipper'
import { authenticate } from '../middleware/auth.js'
import { dateTimeKey } from '../lib/date-time.js'
import { ZipArchive } from 'archiver'
import {
  ensureDir, isSafeSegment, isZipDecodeError, moveDir, normalizeZipPath, safeJoin, walkFiles,
} from '../lib/uploadZip.js'
import {
  packDir, petxUserRoot, listUserPacks, readPackMeta, sanitizeAnimations, sanitizePackFile,
  type PetxPackMeta,
} from '../lib/petx-packs.js'
import { MARKET_SOURCES, downloadMarketPack, isMarketSourceId, listMarketPets } from '../lib/petx-market.js'
import { assertAvatarLimit, avatarLimitMessage } from '../lib/avatar-limits.js'

/**
 * PetX 形象包（精灵图宠物）上传、导入与静态资源。
 *
 * 一个包 = pet.json（id/名称/精灵图路径/动作覆盖）+ spritesheet.webp/png。
 * 包按账号隔离存放：uploads/petx/{userId}/{packId}/，静态资源路径带不可猜测的 uuid，
 * 列表/删除走 JWT 鉴权；内置包随前端发布（frontend/public/pets），不走这里。
 */

/** 压缩包上限：精灵图通常几百 KB，留足余量但不允许拖垮服务 */
const MAX_ZIP_SIZE = 12 * 1024 * 1024
const MAX_EXTRACT_SIZE = 30 * 1024 * 1024
const MAX_ENTRIES = 60
/** URL 导入下载超时与上限 */
const IMPORT_TIMEOUT_MS = 15000
const MAX_TOTAL_PER_USER = 200 * 1024 * 1024

const ALLOWED_EXT = new Set(['.json', '.webp', '.png', '.jpg', '.jpeg'])

const MIME_TYPES: Record<string, string> = {
  '.json': 'application/json; charset=utf-8',
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
}

interface PetxPetJson {
  id?: unknown
  displayName?: unknown
  description?: unknown
  spritesheetPath?: unknown
  spriteVersionNumber?: unknown
  animations?: unknown
  author?: unknown
  tags?: unknown
}

function sendError(reply: FastifyReply, message: string) {
  return reply.status(400).send({ message })
}

type MarketTarget = {
  source: 'openpets' | 'codex' | 'codex-origin' | 'petdex'
  slug: string
}

/**
 * 解析各市场的页面链接或 CLI 安装命令：
 *   OpenPets  https://openpets.dev/zh/pets/<slug> / npx -y install-pet <slug>
 *   Codex     https://codexpets.net/gallery/<slug> / npx codex-pets add <slug>
 *   原站      https://codex-pets.net/#/pets/<slug>
 *   Petdex    https://petdex.dev/pets/<slug> / npx petdex@latest install <slug>
 * 同一条命令可能对应多个来源时返回候选列表，由调用方依次尝试。
 */
function parseMarketTarget(value: string): MarketTarget[] {
  const raw = value.trim()
  if (!raw) return []

  const urlMatch = raw.match(/https?:\/\/[^\s"'`]+/i)
  if (urlMatch) {
    const cleaned = urlMatch[0].replace(/[),.;]+$/, '')
    try {
      const url = new URL(cleaned)
      const host = url.hostname.toLowerCase()
      const combined = `${url.pathname}${url.hash}`
      const slugMatch = combined.match(/\/(?:pets|gallery)\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})/)
      if (host === 'openpets.dev' || host === 'www.openpets.dev') {
        const match = url.pathname.match(/(?:^|\/)(?:[a-z]{2}(?:-[A-Za-z]+)?\/)?pets\/([A-Za-z0-9][A-Za-z0-9._-]{0,63})\/?$/)
        return match ? [{ source: 'openpets', slug: decodeURIComponent(match[1]) }] : []
      }
      if (host === 'codexpets.net' || host === 'www.codexpets.net') {
        return slugMatch ? [{ source: 'codex', slug: slugMatch[1] }] : []
      }
      if (host === 'codex-pets.net' || host === 'www.codex-pets.net') {
        return slugMatch ? [{ source: 'codex-origin', slug: slugMatch[1] }] : []
      }
      if (host === 'petdex.dev' || host === 'www.petdex.dev') {
        return slugMatch ? [{ source: 'petdex', slug: slugMatch[1] }] : []
      }
    } catch {
      /* 非法 URL，继续按命令解析 */
    }
  }

  const petdex = raw.match(/^(?:npx\s+)?(?:-y\s+)?petdex(?:@[A-Za-z0-9._-]+)?\s+install\s+([A-Za-z0-9][A-Za-z0-9._-]{0,63})\b/i)
  if (petdex) return [{ source: 'petdex', slug: petdex[1] }]

  const openpets = raw.match(/^(?:npx\s+)?(?:-y\s+)?install-pet(?:@[A-Za-z0-9._-]+)?\s+([A-Za-z0-9][A-Za-z0-9._-]{0,63})\b/i)
  if (openpets) return [{ source: 'openpets', slug: openpets[1] }]

  const codex = raw.match(/^(?:npx\s+)?(?:-y\s+)?codex-pets(?:@[A-Za-z0-9._-]+)?\s+add\s+([A-Za-z0-9][A-Za-z0-9._-]{0,63})\b/i)
  if (codex) {
    return [
      { source: 'codex', slug: codex[1] },
      { source: 'codex-origin', slug: codex[1] },
    ]
  }

  return []
}

/** 精灵图尺寸校验：只认 1536×1872（V1）/ 1536×2288（V2） */
function readWebpOrPngSize(buffer: Buffer): { width: number; height: number } | null {
  // PNG：IHDR 宽高在第 16..24 字节
  if (buffer.length > 24 && buffer.toString('ascii', 1, 4) === 'PNG') {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  }
  // WebP（VP8X/VP8/VP8L）：从 'WEBP' 后读取
  if (buffer.length > 30 && buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = buffer.toString('ascii', 12, 16)
    if (chunk === 'VP8X') {
      const w = 1 + buffer.readUIntLE(24, 3)
      const h = 1 + buffer.readUIntLE(27, 3)
      return { width: w, height: h }
    }
    if (chunk === 'VP8 ') {
      const w = buffer.readUInt16LE(26) & 0x3fff
      const h = buffer.readUInt16LE(28) & 0x3fff
      return { width: w, height: h }
    }
    if (chunk === 'VP8L') {
      const bits = buffer.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
  }
  return null
}

/**
 * 解压 → 校验 → 落盘。
 * 返回归一化后的元数据；任何一步失败都会抛带 statusCode=400 的错误。
 */
async function installFromZip(userId: string, zipPath: string): Promise<PetxPackMeta> {
  const root = petxUserRoot(userId)
  ensureDir(root)

  const stat = fs.statSync(zipPath)
  if (stat.size === 0) throw Object.assign(new Error('文件为空'), { statusCode: 400 })
  if (stat.size > MAX_ZIP_SIZE) {
    throw Object.assign(new Error(`形象包不能超过 ${MAX_ZIP_SIZE / 1024 / 1024}MB`), { statusCode: 400 })
  }

  const directory = await unzipper.Open.file(zipPath)
  const files = directory.files
    .filter((f) => f.type === 'File')
    .map((f) => ({ entry: f, rel: normalizeZipPath(f.path) }))
    .filter((f) => f.rel && !f.rel.startsWith('__MACOSX/') && !f.rel.endsWith('.DS_Store'))
  if (files.length === 0) throw Object.assign(new Error('压缩包内没有文件'), { statusCode: 400 })
  if (files.length > MAX_ENTRIES) throw Object.assign(new Error(`文件数量超出上限（${MAX_ENTRIES}）`), { statusCode: 400 })

  // 允许压缩包带一层顶层目录
  const firstSegments = new Set(files.map((f) => f.rel.split('/')[0]))
  const canStrip = firstSegments.size === 1 && files.every((f) => f.rel.includes('/'))
  const stripPrefix = canStrip ? `${files[0]!.rel.split('/')[0]}/` : ''
  for (const f of files) {
    f.rel = f.rel.startsWith(stripPrefix) ? f.rel.slice(stripPrefix.length) : f.rel
  }

  const petJsonFile = files.find((f) => f.rel === 'pet.json')
  if (!petJsonFile) throw Object.assign(new Error('压缩包缺少 pet.json'), { statusCode: 400 })

  let pet: PetxPetJson
  try {
    pet = JSON.parse((await petJsonFile.entry.buffer()).toString('utf8')) as PetxPetJson
  } catch {
    throw Object.assign(new Error('pet.json 不是合法的 JSON'), { statusCode: 400 })
  }

  const spritesheet = sanitizePackFile(pet.spritesheetPath)
  if (!spritesheet) {
    throw Object.assign(new Error('pet.json 缺少 spritesheetPath'), { statusCode: 400 })
  }
  if (!/\.(webp|png)$/i.test(spritesheet)) {
    throw Object.assign(new Error('桌宠图片只支持 .webp / .png'), { statusCode: 400 })
  }
  const sheetFile = files.find((f) => f.rel === spritesheet)
  if (!sheetFile) {
    throw Object.assign(new Error(`压缩包内找不到桌宠图片：${spritesheet}`), { statusCode: 400 })
  }

  const spriteVersionNumber: 1 | 2 = Number(pet.spriteVersionNumber) === 2 ? 2 : 1
  const sheetBuffer = await sheetFile.entry.buffer()
  const size = readWebpOrPngSize(sheetBuffer)
  if (!size) throw Object.assign(new Error('无法识别桌宠图片尺寸，请确认为 png / webp'), { statusCode: 400 })
  const expected = spriteVersionNumber === 2 ? { width: 1536, height: 2288 } : { width: 1536, height: 1872 }
  if (size.width !== expected.width || size.height !== expected.height) {
    throw Object.assign(
      new Error(`桌宠图片尺寸应为 ${expected.width}×${expected.height}（当前 ${size.width}×${size.height}）`),
      { statusCode: 400 },
    )
  }

  const packId = crypto.randomUUID()
  const tempDir = path.join(root, `.tmp-${packId}`)
  const finalDir = packDir(userId, packId)
  let committed = false
  try {
    ensureDir(tempDir)
    let extracted = 0
    for (const f of files) {
      if (!ALLOWED_EXT.has(path.extname(f.rel).toLowerCase())) continue
      const content = await f.entry.buffer()
      extracted += content.length
      if (extracted > MAX_EXTRACT_SIZE) {
        throw Object.assign(new Error(`解压后体积超出 ${MAX_EXTRACT_SIZE / 1024 / 1024}MB 限制`), { statusCode: 400 })
      }
      const dest = safeJoin(tempDir, f.rel)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.writeFileSync(dest, content)
    }

    const existing = listUserPacks(userId)
    const totalSize = existing.reduce((sum, p) => sum + p.size, 0)
    if (totalSize + extracted > MAX_TOTAL_PER_USER) {
      throw Object.assign(new Error(`形象包总量超出账号配额（${MAX_TOTAL_PER_USER / 1024 / 1024}MB）`), { statusCode: 400 })
    }

    const meta: PetxPackMeta = {
      id: packId,
      displayName: typeof pet.displayName === 'string' && pet.displayName.trim()
        ? pet.displayName.trim().slice(0, 60)
        : (typeof pet.id === 'string' && pet.id ? pet.id.slice(0, 60) : '未命名形象'),
      description: typeof pet.description === 'string' ? pet.description.slice(0, 200) : '',
      spriteVersionNumber,
      spritesheet,
      animations: sanitizeAnimations(pet.animations),
      author: typeof pet.author === 'string' ? pet.author.slice(0, 40) : '',
      tags: Array.isArray(pet.tags)
        ? pet.tags.filter((t): t is string => typeof t === 'string').slice(0, 8)
        : undefined,
      size: extracted,
      createdAt: dateTimeKey(new Date()),
    }
    fs.writeFileSync(path.join(tempDir, 'meta.json'), JSON.stringify(meta, null, 2))
    await moveDir(tempDir, finalDir)
    committed = true
    return meta
  } finally {
    if (!committed) {
      try {
        if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true })
        if (fs.existsSync(finalDir)) fs.rmSync(finalDir, { recursive: true, force: true })
      } catch {
        /* 清理失败不影响主流程 */
      }
    }
  }
}

export async function petxRoutes(app: FastifyInstance) {
  app.addHook('onRoute', (opts) => {
    opts.schema = { ...(opts.schema || {}), tags: ['AI 形象'] }
  })

  // 当前账号已安装的形象包（内置包由前端清单提供，不在此返回）
  app.get('/packs', { onRequest: [authenticate] }, async (req) => {
    const userId = (req as any).user.id as string
    return { packs: listUserPacks(userId) }
  })

  // 上传 zip（pet.json + 精灵图）
  app.post('/packs/upload', { onRequest: [authenticate] }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const data = await req.file()
    if (!data) return sendError(reply, '缺少形象包文件')
    if (!/\.zip$/i.test(data.filename || '')) return sendError(reply, '请上传 zip 压缩包')

    const root = petxUserRoot(userId)
    ensureDir(root)
    const tempZip = path.join(root, `.upload-${crypto.randomUUID()}.zip`)
    try {
      await pipeline(data.file, fs.createWriteStream(tempZip))
      assertAvatarLimit(userId)
      const meta = await installFromZip(userId, tempZip)
      return { pack: meta }
    } catch (err: any) {
      if (err?.statusCode === 400) return sendError(reply, err.message)
      req.log.error(err)
      if (isZipDecodeError(err)) return sendError(reply, '压缩包无法解压，可能上传中断或文件已损坏')
      return reply.status(500).send({ message: `形象包解析失败：${err?.message ?? '未知错误'}` })
    } finally {
      try {
        if (fs.existsSync(tempZip)) fs.rmSync(tempZip, { force: true })
      } catch {
        /* ignore */
      }
    }
  })

  // 从链接导入（https zip 直链；也支持各市场页面链接与 npx 安装命令）
  app.post('/packs/import', { onRequest: [authenticate] }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const body = (req.body ?? {}) as { url?: unknown }
    const url = typeof body.url === 'string' ? body.url.trim() : ''

    // 刚触发导入就校验上限，避免先下载远程资源再失败
    try {
      assertAvatarLimit(userId)
    } catch (err: any) {
      return sendError(reply, err?.message ?? avatarLimitMessage())
    }

    const targets = parseMarketTarget(url)
    if (targets.length > 0) {
      let lastError: any = null
      for (const target of targets) {
        let download: { zipPath: string; cleanup: () => void } | null = null
        try {
          download = await downloadMarketPack(target.source, target.slug)
          const meta = await installFromZip(userId, download.zipPath)
          return { pack: meta }
        } catch (err: any) {
          lastError = err
          if (err?.statusCode !== 400) req.log.error(err)
        } finally {
          download?.cleanup()
        }
      }
      if (lastError?.statusCode === 400) return sendError(reply, lastError.message)
      if (isZipDecodeError(lastError)) return sendError(reply, '下载到的形象包无法解压')
      return reply.status(500).send({ message: `导入失败：${lastError?.message ?? '未知错误'}` })
    }

    if (!/^https:\/\//i.test(url)) {
      return sendError(reply, '只支持 zip 直链，或 OpenPets / Codex Pets / Petdex 页面链接与 npx 安装命令')
    }

    const root = petxUserRoot(userId)
    ensureDir(root)
    const tempZip = path.join(root, `.import-${crypto.randomUUID()}.zip`)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), IMPORT_TIMEOUT_MS)
    try {
      const res = await fetch(url, { signal: controller.signal, redirect: 'follow' })
      if (!res.ok) return sendError(reply, `下载失败（HTTP ${res.status}）`)
      const length = Number(res.headers.get('content-length') || 0)
      if (length > MAX_ZIP_SIZE) return sendError(reply, '远程形象包超过 12MB')

      const chunks: Buffer[] = []
      let total = 0
      for await (const chunk of res.body as any) {
        const buf = Buffer.from(chunk)
        total += buf.length
        if (total > MAX_ZIP_SIZE) {
          controller.abort()
          return sendError(reply, '远程形象包超过 12MB')
        }
        chunks.push(buf)
      }
      fs.writeFileSync(tempZip, Buffer.concat(chunks))
      const meta = await installFromZip(userId, tempZip)
      return { pack: meta }
    } catch (err: any) {
      if (err?.statusCode === 400) return sendError(reply, err.message)
      if (err?.name === 'AbortError') return sendError(reply, '下载超时，请检查链接是否可访问')
      req.log.error(err)
      if (isZipDecodeError(err)) return sendError(reply, '下载到的文件不是有效的 zip 压缩包')
      return reply.status(500).send({ message: `导入失败：${err?.message ?? '未知错误'}` })
    } finally {
      clearTimeout(timer)
      try {
        if (fs.existsSync(tempZip)) fs.rmSync(tempZip, { force: true })
      } catch {
        /* ignore */
      }
    }
  })

  // ==== 在线市场：OpenPets / Codex Pets（镜像 + 原站）/ Petdex ====
  app.get('/market/sources', async () => ({ sources: MARKET_SOURCES }))

  app.get('/market', { onRequest: [authenticate] }, async (req, reply) => {
    const query = (req.query ?? {}) as { source?: unknown; q?: unknown; page?: unknown; pageSize?: unknown }
    const source = typeof query.source === 'string' ? query.source : 'openpets'
    if (!isMarketSourceId(source)) return sendError(reply, '未知的市场来源')
    const keyword = typeof query.q === 'string' ? query.q.slice(0, 40) : ''
    const page = Number(query.page) || 1
    const pageSize = Number(query.pageSize) || 24
    try {
      return await listMarketPets(source, keyword, page, pageSize)
    } catch (err: any) {
      req.log.error(err)
      return reply.status(502).send({ message: err?.message ?? '市场加载失败' })
    }
  })

  // 从市场导入：后端抓取远程包 → 归一化 → 走和上传一样的校验/落盘
  app.post('/market/import', { onRequest: [authenticate] }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const body = (req.body ?? {}) as { source?: unknown; id?: unknown }
    const source = typeof body.source === 'string' ? body.source : ''
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    if (!isMarketSourceId(source)) return sendError(reply, '未知的市场来源')
    if (!id) return sendError(reply, '缺少形象标识')

    // 刚触发导入就校验上限，避免先下载远程资源再失败
    try {
      assertAvatarLimit(userId)
    } catch (err: any) {
      return sendError(reply, err?.message ?? avatarLimitMessage())
    }

    let download: { zipPath: string; cleanup: () => void } | null = null
    try {
      download = await downloadMarketPack(source, id)
      const meta = await installFromZip(userId, download.zipPath)
      return { pack: meta }
    } catch (err: any) {
      if (err?.statusCode === 400) return sendError(reply, err.message)
      req.log.error(err)
      if (isZipDecodeError(err)) return sendError(reply, '下载到的形象包无法解压')
      return reply.status(500).send({ message: `导入失败：${err?.message ?? '未知错误'}` })
    } finally {
      download?.cleanup()
    }
  })

  // 导出自己上传的形象包（重新打包为可导入的 zip：pet.json + 精灵图）
  app.get('/packs/:id/export', { onRequest: [authenticate] }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }
    if (!isSafeSegment(id)) return reply.status(404).send({ message: '形象包不存在' })
    let dir: string
    try {
      dir = packDir(userId, id)
    } catch {
      return reply.status(404).send({ message: '形象包不存在' })
    }
    const meta = readPackMeta(userId, id)
    if (!meta || !fs.existsSync(dir)) return reply.status(404).send({ message: '形象包不存在' })

    const files = walkFiles(dir).filter(
      (rel) => rel !== 'meta.json' && !rel.split('/').some((part) => part.startsWith('.')),
    )
    if (files.length === 0) return reply.status(404).send({ message: '形象包内没有可导出的文件' })

    const query = (req.query ?? {}) as { name?: unknown }
    const requestedName = typeof query.name === 'string' ? query.name.trim().slice(0, 60) : ''
    const safeName = (requestedName || meta.displayName || 'pet').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60) || 'pet'
    const filename = `${safeName}.zip`
    reply.hijack()
    reply.raw.setHeader('Content-Type', 'application/zip')
    reply.raw.setHeader(
      'Content-Disposition',
      `attachment; filename="pet.zip"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    )
    reply.raw.setHeader('Cache-Control', 'no-store')

    const archive = new ZipArchive({ zlib: { level: 6 } })
    archive.on('error', (err) => {
      req.log.error(err)
      reply.raw.destroy(err)
    })
    archive.pipe(reply.raw)
    for (const rel of files) {
      archive.file(path.join(dir, rel), { name: rel })
    }
    void archive.finalize()
  })

  // 删除自己上传的形象包
  app.delete('/packs/:id', { onRequest: [authenticate] }, async (req, reply) => {    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }
    if (!isSafeSegment(id)) return reply.status(404).send({ message: '形象包不存在' })
    let target: string
    try {
      target = packDir(userId, id)
    } catch {
      return reply.status(404).send({ message: '形象包不存在' })
    }
    if (!fs.existsSync(target)) return reply.status(404).send({ message: '形象包不存在' })
    fs.rmSync(target, { recursive: true, force: true })
    return { success: true }
  })

  // 静态资源：精灵图 / pet.json / meta.json
  app.get('/assets/:userId/:packId/*', async (req, reply) => {
    const { userId, packId } = req.params as { userId: string; packId: string }
    const wildcard = String((req.params as any)['*'] ?? '')
    if (!isSafeSegment(userId) || !isSafeSegment(packId) || !wildcard) {
      return reply.status(404).send({ message: '文件不存在' })
    }
    const relative = normalizeZipPath(wildcard)
    if (relative.split('/').some((part) => part === '..' || part === '.')) {
      return reply.status(403).send({ message: '非法路径' })
    }

    let filePath: string
    try {
      filePath = safeJoin(packDir(userId, packId), relative)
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
    reply.header('Cache-Control', 'public, max-age=31536000, immutable')
    return reply.send(fs.createReadStream(filePath))
  })
}
