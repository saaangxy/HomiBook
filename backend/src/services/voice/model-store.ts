import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { EnvHttpProxyAgent, fetch as undiciFetch } from 'undici'
import { SENSE_VOICE_MANIFEST, getVoiceModelDir, type VoiceModelFile } from './manifest.js'

/**
 * 服务端离线语音模型管理：断点续传下载（.part + Range）、逐个镜像重试、
 * 落盘前 SHA-256 校验；支持随时停止（保留 .part 可续传）与卸载（清空目录）。
 * 只允许一个下载任务并发（单飞）；进度通过轮询状态接口获取。
 */
export type VoiceModelPhase = 'idle' | 'downloading' | 'verifying' | 'paused' | 'error'

export interface VoiceModelFileStatus {
  name: string
  bytes: number
  ready: boolean
  partialBytes: number
}

export interface VoiceModelStatus {
  modelId: string
  displayName: string
  description: string
  engine: string
  license: string
  installed: boolean
  /** 模型是否已加载进内存（由路由层合并 sensevoice 状态；与是否安装/删除文件相互独立） */
  loaded?: boolean
  downloading: boolean
  phase: VoiceModelPhase
  downloadedBytes: number
  totalBytes: number
  progress: number
  currentFile: string | null
  error: string | null
  files: VoiceModelFileStatus[]
  updatedAt: string | null
}

let phase: VoiceModelPhase = 'idle'
let lastError: string | null = null
let currentFile: string | null = null
let updatedAt: string | null = null
let activeRun: Promise<void> | null = null
let cancelled = false
const activeControllers = new Set<AbortController>()

const fileTarget = (f: VoiceModelFile) => path.join(getVoiceModelDir(), f.name)
const filePart = (f: VoiceModelFile) => `${fileTarget(f)}.part`

/**
 * 模型下载使用 undici 的 EnvHttpProxyAgent：读取 HTTPS_PROXY / HTTP_PROXY / ALL_PROXY / NO_PROXY。
 * Node 内置 fetch 不会读取系统代理或这些环境变量，本地有代理但未开 TUN 时需通过环境变量指定。
 */
let proxyAgent: EnvHttpProxyAgent | null = null
function modelFetch(url: string, init: Parameters<typeof undiciFetch>[1] = {}) {
  if (!proxyAgent) proxyAgent = new EnvHttpProxyAgent()
  return undiciFetch(url, { ...init, dispatcher: proxyAgent })
}

/** 把 fetch 失败的底层原因（如 ENOTFOUND / ECONNREFUSED / UND_ERR_CONNECT_TIMEOUT）拼进错误信息 */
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

/** 已落盘（名称正确且大小匹配） */
async function isFileReady(f: VoiceModelFile): Promise<boolean> {
  return (await statSize(fileTarget(f))) === f.bytes
}

export async function isServerModelInstalled(): Promise<boolean> {
  for (const f of SENSE_VOICE_MANIFEST.files) {
    if (!(await isFileReady(f))) return false
  }
  return true
}

async function scanFileStatus(f: VoiceModelFile): Promise<VoiceModelFileStatus> {
  const ready = await isFileReady(f)
  const full = ready ? f.bytes : 0
  const part = ready ? 0 : Math.min(await statSize(filePart(f)), f.bytes)
  return { name: f.name, bytes: f.bytes, ready, partialBytes: part + full }
}

async function scanDownloadedBytes(): Promise<number> {
  let done = 0
  for (const f of SENSE_VOICE_MANIFEST.files) {
    const ready = await isFileReady(f)
    done += ready ? f.bytes : Math.min(await statSize(filePart(f)), f.bytes)
  }
  return done
}

export async function getServerModelStatus(): Promise<VoiceModelStatus> {
  const files = await Promise.all(SENSE_VOICE_MANIFEST.files.map(scanFileStatus))
  const installed = files.every((f) => f.ready)
  const downloadedBytes = files.reduce((sum, f) => sum + f.partialBytes, 0)
  const totalBytes = SENSE_VOICE_MANIFEST.totalBytes
  const downloading = activeRun != null && !cancelled
  return {
    modelId: SENSE_VOICE_MANIFEST.id,
    displayName: SENSE_VOICE_MANIFEST.displayName,
    description: SENSE_VOICE_MANIFEST.description,
    engine: SENSE_VOICE_MANIFEST.engine,
    license: SENSE_VOICE_MANIFEST.license,
    installed,
    downloading,
    phase: installed ? 'idle' : phase,
    downloadedBytes,
    totalBytes,
    progress: totalBytes > 0 ? Math.min(1, downloadedBytes / totalBytes) : 0,
    currentFile,
    error: lastError,
    files,
    updatedAt,
  }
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
async function fetchFile(file: VoiceModelFile): Promise<void> {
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
        start = 0 // 对端不支持 Range：从头开始
      } else if (res.status !== 206) {
        await res.body?.cancel().catch(() => {})
        throw new Error(`HTTP ${res.status}`)
      }
      if (!res.body) throw new Error('响应没有数据流')

      await fsp.mkdir(getVoiceModelDir(), { recursive: true })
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
      // 被用户停止：继续抛出交由外层标记为 paused
      if (cancelled) throw new Error('已停止下载')
      lastErr = new Error(describeFetchError(err))
      // 切下一个镜像；已有 .part 会被沿用续传
      offset = Math.min(await statSize(part), file.bytes)
    } finally {
      if (stallTimer) clearTimeout(stallTimer)
      activeControllers.delete(controller)
    }
  }
  throw lastErr ?? new Error('所有下载源均不可用')
}

async function runDownload(): Promise<void> {
  phase = 'downloading'
  lastError = null
  try {
    await fsp.mkdir(getVoiceModelDir(), { recursive: true })
    for (const file of SENSE_VOICE_MANIFEST.files) {
      if (cancelled) break
      if (await isFileReady(file)) continue
      if (await statSize(fileTarget(file)) > 0 && !(await isFileReady(file))) {
        await fsp.rm(fileTarget(file), { force: true })
      }
      currentFile = file.name
      await fetchFile(file)
      if (cancelled) break
      phase = 'verifying'
      const digest = await sha256File(filePart(file))
      if (cancelled) break
      if (digest !== file.sha256) {
        await fsp.rm(filePart(file), { force: true })
        throw new Error(`模型文件校验失败: ${file.name}`)
      }
      await fsp.rename(filePart(file), fileTarget(file))
      phase = 'downloading'
    }
    if (cancelled) {
      phase = 'paused'
    } else {
      phase = 'idle'
    }
  } catch (err: any) {
    if (cancelled) {
      phase = 'paused'
    } else {
      phase = 'error'
      lastError = err?.message || '模型下载失败'
    }
  } finally {
    currentFile = null
    updatedAt = new Date().toISOString()
  }
}

/** 开始下载（幂等：已有任务时直接返回当前状态） */
export async function startServerModelDownload(): Promise<VoiceModelStatus> {
  if (!activeRun) {
    if (await isServerModelInstalled()) {
      phase = 'idle'
      lastError = null
      return getServerModelStatus()
    }
    cancelled = false
    lastError = null
    activeRun = runDownload().finally(() => {
      activeRun = null
    })
  }
  return getServerModelStatus()
}

/** 停止下载：中断连接，保留 .part 以便续传 */
export async function stopServerModelDownload(): Promise<VoiceModelStatus> {
  if (activeRun) {
    cancelled = true
    for (const c of [...activeControllers]) {
      try { c.abort(new Error('已停止下载')) } catch { /* ignore */ }
    }
    await activeRun.catch(() => {})
  }
  if (phase === 'downloading' || phase === 'verifying') phase = 'paused'
  updatedAt = new Date().toISOString()
  return getServerModelStatus()
}

/** 删除模型文件：停止下载并清空模型目录（含 .part）；仅删除文件，内存中的识别器由调用方先卸载 */
export async function uninstallServerModel(): Promise<VoiceModelStatus> {
  await stopServerModelDownload()
  await fsp.rm(getVoiceModelDir(), { recursive: true, force: true })
  phase = 'idle'
  lastError = null
  updatedAt = new Date().toISOString()
  return getServerModelStatus()
}
