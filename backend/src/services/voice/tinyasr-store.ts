import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { createGunzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { EnvHttpProxyAgent, fetch as undiciFetch } from 'undici'
import {
  TINYASR_MANIFEST,
  getTinyAsrModelDir,
  getTinyAsrModelFile,
  sortTinyAsrPacks,
  type TinyAsrPack,
  type TinyAsrSharedFile,
  type VoiceModelFile,
} from './manifest.js'

/**
 * TinyASR 模型存储：按语言包下载（.tzf.gz → 校验 SHA-256 → 解压为 .tzf），
 * 另需公共文件 tinylid.bin（语种识别）与 silero_vad.onnx（VAD，解压自 TinyASR 自带 v5/v6 版本）。
 * 复用与服务端 SenseVoice 一致的断点续传（.part + Range）、逐镜像重试、随时停止与删除逻辑。
 * 只允许一个下载任务并发；进度通过轮询状态接口获取。
 */
export type TinyAsrPhase = 'idle' | 'downloading' | 'verifying' | 'paused' | 'error'

export interface TinyAsrPackStatus {
  id: string
  name: string
  languages: string[]
  fileName: string
  bytes: number
  downloaded: boolean
  partialBytes: number
}

export interface TinyAsrSharedFileStatus {
  name: string
  output: string
  bytes: number
  ready: boolean
  partialBytes: number
}

export interface TinyAsrStatus {
  modelId: string
  displayName: string
  engine: string
  license: string
  description: string
  packs: TinyAsrPackStatus[]
  sharedFiles: TinyAsrSharedFileStatus[]
  /** 已下载完成（可加载）的语言包 id */
  installedPacks: string[]
  /** 公共文件（tinylid + VAD）是否就绪 */
  sharedReady: boolean
  downloading: boolean
  phase: TinyAsrPhase
  /** 当前下载的语言包 id（无任务时为 null） */
  currentPackId: string | null
  currentFile: string | null
  /** 当前下载任务已下载 / 总字节（仅统计本次任务） */
  downloadedBytes: number
  totalBytes: number
  progress: number
  error: string | null
  updatedAt: string | null
}

let phase: TinyAsrPhase = 'idle'
let lastError: string | null = null
let currentPackId: string | null = null
let currentFile: string | null = null
let updatedAt: string | null = null
let activeRun: Promise<void> | null = null
let activePackRun: string | null = null
let cancelled = false
let runDownloadedBytes = 0
let runTotalBytes = 0
const activeControllers = new Set<AbortController>()

const fileTarget = (f: { name: string }) => path.join(getTinyAsrModelDir(), f.name)
const filePart = (f: { name: string }) => `${fileTarget(f)}.part`
const outputPath = (name: string) => getTinyAsrModelFile(name)

let proxyAgent: EnvHttpProxyAgent | null = null
function modelFetch(url: string, init: Parameters<typeof undiciFetch>[1] = {}) {
  if (!proxyAgent) proxyAgent = new EnvHttpProxyAgent()
  return undiciFetch(url, { ...init, dispatcher: proxyAgent })
}

function describeFetchError(err: unknown): string {
  const e = err as { message?: string; code?: string; cause?: { code?: string } } | null
  const message = e?.message || String(err)
  const code = e?.cause?.code || e?.code
  return code && !message.includes(code) ? `${message}（${code}）` : message
}

async function statSize(file: string): Promise<number> {
  try {
    return (await fsp.stat(file)).size
  } catch {
    return 0
  }
}

async function isFileReady(f: VoiceModelFile): Promise<boolean> {
  return (await statSize(fileTarget(f))) === f.bytes
}

async function isSharedReady(f: TinyAsrSharedFile): Promise<boolean> {
  if (!(await isFileReady(f))) return false
  return (await statSize(outputPath(f.output))) > 0
}

/** 语言包是否已下载完成（压缩包校验通过且已解压出 .tzf） */
export async function isTinyAsrPackDownloaded(pack: TinyAsrPack): Promise<boolean> {
  if (!(await isFileReady(pack.file))) return false
  return (await statSize(outputPath(`${pack.id}.tzf`))) > 0
}

export function getTinyAsrPack(packId: string): TinyAsrPack | undefined {
  return TINYASR_MANIFEST.packs.find((p) => p.id === packId)
}

/** 已下载完成（可加载）的语言包 id 列表 */
export async function listDownloadedTinyAsrPacks(): Promise<string[]> {
  const out: string[] = []
  for (const pack of TINYASR_MANIFEST.packs) {
    if (await isTinyAsrPackDownloaded(pack)) out.push(pack.id)
  }
  return out
}

/** 已下载语言包包含的全部语言代码（按中文 → 粤语 → 英文包 → 其它排序） */
export async function listDownloadedTinyAsrLanguages(): Promise<string[]> {
  const ids = new Set(await listDownloadedTinyAsrPacks())
  const packs = sortTinyAsrPacks(
    TINYASR_MANIFEST.packs
      .filter((p) => ids.has(p.id))
      .map((p) => ({ ...p, downloaded: true })),
  )
  return packs.flatMap((p) => p.languages)
}

export async function isTinyAsrSharedReady(): Promise<boolean> {
  for (const f of TINYASR_MANIFEST.sharedFiles) {
    if (!(await isSharedReady(f))) return false
  }
  return true
}

async function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = fs.createReadStream(file)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}

/** 从已有 .part 续传一个文件；逐个镜像尝试 */
async function fetchFile(file: VoiceModelFile, onBytes?: (totalDone: number) => void): Promise<void> {
  const target = fileTarget(file)
  const part = filePart(file)
  let offset = await statSize(part)
  if (offset > file.bytes) {
    await fsp.rm(part, { force: true })
    offset = 0
  }
  if (offset === file.bytes) return

  let lastErr: Error | null = null
  for (const url of file.urls) {
    if (cancelled) throw new Error('已停止下载')
    const controller = new AbortController()
    activeControllers.add(controller)
    let stallTimer: NodeJS.Timeout | null = null
    const touch = () => {
      if (stallTimer) clearTimeout(stallTimer)
      stallTimer = setTimeout(() => controller.abort(new Error('下载超时（长时间无数据）')), 60_000)
    }
    let handle: fsp.FileHandle | null = null
    try {
      touch()
      const headers: Record<string, string> = {}
      if (offset > 0) headers.Range = `bytes=${offset}-`
      const res = await modelFetch(url, { headers, signal: controller.signal, redirect: 'follow' })
      if (cancelled) {
        await res.body?.cancel().catch(() => {})
        throw new Error('已停止下载')
      }
      let start = offset
      if (res.status === 200) {
        start = 0
      } else if (res.status !== 206) {
        await res.body?.cancel().catch(() => {})
        throw new Error(`HTTP ${res.status}`)
      }
      if (!res.body) throw new Error('响应没有数据流')

      await fsp.mkdir(getTinyAsrModelDir(), { recursive: true })
      handle = await fsp.open(part, start === 0 ? 'w' : 'a')
      let done = start
      const reader = res.body.getReader()
      while (true) {
        if (cancelled) {
          await reader.cancel().catch(() => {})
          throw new Error('已停止下载')
        }
        touch()
        const { done: finished, value } = await reader.read()
        if (finished) break
        if (!value || value.byteLength === 0) continue
        if (done + value.byteLength > file.bytes) {
          await reader.cancel().catch(() => {})
          throw new Error('文件大小超出预期')
        }
        await handle.write(Buffer.from(value))
        done += value.byteLength
        onBytes?.(done - offset)
      }
      if (done !== file.bytes) throw new Error(`文件不完整（${done}/${file.bytes}）`)
      await handle.close()
      handle = null
      return
    } catch (err: any) {
      if (handle) {
        try { await handle.close() } catch { /* ignore */ }
        handle = null
      }
      if (cancelled) throw new Error('已停止下载')
      lastErr = new Error(describeFetchError(err))
      offset = Math.min(await statSize(part), file.bytes)
    } finally {
      if (stallTimer) clearTimeout(stallTimer)
      activeControllers.delete(controller)
    }
  }
  throw lastErr ?? new Error('所有下载源均不可用')
}

/** 校验并解压一个 .gz 文件到目标路径（保留 .gz 便于必要时重新解压） */
async function verifyAndExtract(
  file: VoiceModelFile,
  outputName: string,
): Promise<void> {
  const part = filePart(file)
  const target = fileTarget(file)
  const digest = await sha256File(part)
  if (digest !== file.sha256) {
    await fsp.rm(part, { force: true })
    throw new Error(`模型文件校验失败: ${file.name}`)
  }
  await fsp.rename(part, target)
  await extractGzip(target, outputPath(outputName))
}

async function extractGzip(gzPath: string, outPath: string): Promise<void> {
  const tmp = `${outPath}.extracting`
  try {
    await pipeline(fs.createReadStream(gzPath), createGunzip(), fs.createWriteStream(tmp))
    await fsp.rename(tmp, outPath)
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {})
    throw err
  }
}

async function ensureSharedFiles(): Promise<void> {
  for (const f of TINYASR_MANIFEST.sharedFiles) {
    if (cancelled) return
    if (await isSharedReady(f)) continue
    currentFile = f.name
    await fetchFile(f, (delta) => {
      runDownloadedBytes += delta
      updatedAt = new Date().toISOString()
    })
    if (cancelled) return
    phase = 'verifying'
    await verifyAndExtract(f, f.output)
    phase = 'downloading'
  }
}

async function runDownload(packId: string): Promise<void> {
  phase = 'downloading'
  lastError = null
  currentPackId = packId
  runDownloadedBytes = 0
  runTotalBytes = 0
  try {
    const pack = getTinyAsrPack(packId)
    if (!pack) throw new Error('未知的语言包')
    await fsp.mkdir(getTinyAsrModelDir(), { recursive: true })

    // 先补齐公共文件（tinylid + VAD），再下载语言包
    const pendingShared = [] as TinyAsrSharedFile[]
    for (const f of TINYASR_MANIFEST.sharedFiles) {
      if (!(await isSharedReady(f))) pendingShared.push(f)
    }
    const needPack = !(await isTinyAsrPackDownloaded(pack))
    runTotalBytes =
      pendingShared.reduce((sum, f) => sum + f.bytes, 0) + (needPack ? pack.file.bytes : 0)
    if (runTotalBytes === 0) {
      // 已就绪：补解压缺失的 .tzf 后直接完成
      if ((await isFileReady(pack.file)) && (await statSize(outputPath(`${pack.id}.tzf`))) === 0) {
        await extractGzip(fileTarget(pack.file), outputPath(`${pack.id}.tzf`))
      }
      phase = 'idle'
      return
    }

    await ensureSharedFiles()
    if (cancelled) {
      phase = 'paused'
      return
    }

    if (needPack) {
      currentFile = pack.file.name
      const partBefore = await statSize(filePart(pack.file))
      // 续传时把已有分片计入总进度
      runDownloadedBytes += Math.min(partBefore, pack.file.bytes)
      await fetchFile(pack.file, (delta) => {
        runDownloadedBytes += delta
        updatedAt = new Date().toISOString()
      })
      if (cancelled) {
        phase = 'paused'
        return
      }
      phase = 'verifying'
      await verifyAndExtract(pack.file, `${pack.id}.tzf`)
      phase = 'downloading'
    }
    phase = 'idle'
  } catch (err: any) {
    if (cancelled) {
      phase = 'paused'
    } else {
      phase = 'error'
      lastError = err?.message || '模型下载失败'
    }
  } finally {
    currentFile = null
    currentPackId = null
    updatedAt = new Date().toISOString()
  }
}

/** 开始下载指定语言包（含公共文件）；已有同包任务时幂等返回，已有其它任务时抛 409 */
export async function startTinyAsrDownload(packId: string): Promise<void> {
  const pack = getTinyAsrPack(packId)
  if (!pack) throw Object.assign(new Error('未知的语言包'), { statusCode: 400 })
  if (activeRun) {
    if (activePackRun === packId) return
    throw Object.assign(new Error('已有语言包正在下载，请先停止后再下载其它语言包'), { statusCode: 409 })
  }
  cancelled = false
  lastError = null
  activePackRun = packId
  activeRun = runDownload(packId).finally(() => {
    activeRun = null
    activePackRun = null
  })
}

/** 停止下载：中断连接，保留 .part 以便续传 */
export async function stopTinyAsrDownload(): Promise<void> {
  if (activeRun) {
    cancelled = true
    for (const c of [...activeControllers]) {
      try { c.abort(new Error('已停止下载')) } catch { /* ignore */ }
    }
    await activeRun.catch(() => {})
  }
  if (phase === 'downloading' || phase === 'verifying') phase = 'paused'
  updatedAt = new Date().toISOString()
}

/** 删除一个语言包（压缩包 + 解压产物 + 分片）；内存中的模型由调用方先卸载 */
export async function deleteTinyAsrPack(packId: string): Promise<void> {
  const pack = getTinyAsrPack(packId)
  if (!pack) throw Object.assign(new Error('未知的语言包'), { statusCode: 400 })
  if (activePackRun === packId) await stopTinyAsrDownload()
  await fsp.rm(fileTarget(pack.file), { force: true })
  await fsp.rm(filePart(pack.file), { force: true })
  await fsp.rm(outputPath(`${pack.id}.tzf`), { force: true })
  await fsp.rm(`${outputPath(`${pack.id}.tzf`)}.extracting`, { force: true })
  updatedAt = new Date().toISOString()
}

/** 清空全部 TinyASR 模型文件（管理员删除全部） */
export async function uninstallTinyAsrAll(): Promise<void> {
  await stopTinyAsrDownload()
  await fsp.rm(getTinyAsrModelDir(), { recursive: true, force: true })
  phase = 'idle'
  lastError = null
  updatedAt = new Date().toISOString()
}

export async function getTinyAsrStatus(): Promise<TinyAsrStatus> {
  const packs: TinyAsrPackStatus[] = []
  for (const pack of TINYASR_MANIFEST.packs) {
    const downloaded = await isTinyAsrPackDownloaded(pack)
    const gzReady = await isFileReady(pack.file)
    const partial = downloaded
      ? pack.file.bytes
      : Math.min(await statSize(filePart(pack.file)), pack.file.bytes)
    packs.push({
      id: pack.id,
      name: pack.name,
      languages: pack.languages,
      fileName: pack.file.name,
      bytes: pack.file.bytes,
      downloaded,
      partialBytes: gzReady ? pack.file.bytes : partial,
    })
  }
  const sharedFiles: TinyAsrSharedFileStatus[] = []
  for (const f of TINYASR_MANIFEST.sharedFiles) {
    const ready = await isSharedReady(f)
    const gzReady = await isFileReady(f)
    sharedFiles.push({
      name: f.name,
      output: f.output,
      bytes: f.bytes,
      ready,
      partialBytes: ready || gzReady
        ? f.bytes
        : Math.min(await statSize(filePart(f)), f.bytes),
    })
  }
  const installedPacks = packs.filter((p) => p.downloaded).map((p) => p.id)
  const sharedReady = sharedFiles.every((f) => f.ready)
  const downloading = activeRun != null && !cancelled
  return {
    modelId: TINYASR_MANIFEST.id,
    displayName: TINYASR_MANIFEST.displayName,
    engine: TINYASR_MANIFEST.engine,
    license: TINYASR_MANIFEST.license,
    description: TINYASR_MANIFEST.description,
    // 已下载优先，其次中文、粤语、英文包，再按清单顺序
    packs: sortTinyAsrPacks(packs),
    sharedFiles,
    installedPacks,
    sharedReady,
    downloading,
    phase: downloading ? phase : (phase === 'error' ? 'error' : phase === 'paused' ? 'paused' : 'idle'),
    currentPackId,
    currentFile,
    downloadedBytes: Math.min(runDownloadedBytes, runTotalBytes),
    totalBytes: runTotalBytes,
    progress: runTotalBytes > 0 ? Math.min(1, runDownloadedBytes / runTotalBytes) : 0,
    error: lastError,
    updatedAt,
  }
}
