import { prisma } from '../../app.js'
import { TINYASR_MANIFEST, getTinyAsrModelFile, type TinyAsrPack } from './manifest.js'
import {
  getTinyAsrPack,
  isTinyAsrPackDownloaded,
  isTinyAsrSharedReady,
  listDownloadedTinyAsrPacks,
} from './tinyasr-store.js'
import {
  isTinyAsrNativeAvailable,
  requireTinyAsrNative,
  type NativeAsrModels,
  type NativeAsrSession,
  type NativeTinylid,
} from './tinyasr-native.js'
import { releaseServerRecognizer } from './sensevoice.js'
import { clearActiveModel, getActiveModel, setActiveModel } from './active-model.js'
import { parseWavPcm16, WavFormatError } from './wav.js'

/**
 * 服务端 TinyASR 运行时（libtinyasr 原生扩展）。
 * - 同一时间只驻留一个引擎：加载 TinyASR 语言包会先释放 SenseVoice，反之由路由层先卸载 TinyASR
 * - TinyASR 同一时间只加载一个语言包；加载 / 卸载 / 切包 / 识别 / 流式会话全部走全局串行队列
 * - 切包时等待活跃流式会话结束（新会话在切包期间排队等待）
 * - 语种识别：有 tinylid.bin 时先 tinylid_detect（候选为所有已下载语言包的语言），
 *   检测失败/低置信度回退默认语言（systemConfig: voice_tinyasr_default_lang，默认 zh）
 */

const DEFAULT_LANG_KEY = 'voice_tinyasr_default_lang'
const DEFAULT_LANG_FALLBACK = 'zh'
/** 语种检测置信度低于该值视为不可靠，回退默认语言 */
const LID_MIN_PROBABILITY = 0.35
/** 流式首包缓冲：约 0.8s 语音（或累计 1.5s 仍无足够音频时强制开始），用于 tinylid 判语种 */
const STREAM_FIRST_BUFFER_SAMPLES = Math.round(0.8 * 16000)
const STREAM_FIRST_BUFFER_TIMEOUT_MS = 1500
const MAX_AUDIO_SECONDS = 120

interface LoadedRuntime {
  models: NativeAsrModels
  packId: string
}

let runtime: LoadedRuntime | null = null
let lid: NativeTinylid | null = null
let lidLoading: Promise<NativeTinylid | null> | null = null
let activeSessions = 0
let pendingSwitches = 0
const sessionIdleWaiters: Array<() => void> = []
const switchWaiters: Array<() => void> = []
let queue: Promise<unknown> = Promise.resolve()

function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode })
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task)
  queue = next.then(() => undefined, () => undefined)
  return next
}

function notifySessionIdle(): void {
  if (activeSessions > 0) return
  for (const w of sessionIdleWaiters.splice(0)) {
    try { w() } catch { /* ignore */ }
  }
}

function waitSessionsIdle(): Promise<void> {
  if (activeSessions === 0) return Promise.resolve()
  return new Promise((resolve) => sessionIdleWaiters.push(resolve))
}

function notifySwitchDone(): void {
  if (pendingSwitches > 0) return
  for (const w of switchWaiters.splice(0)) {
    try { w() } catch { /* ignore */ }
  }
}

function waitNoPendingSwitch(): Promise<void> {
  if (pendingSwitches === 0) return Promise.resolve()
  return new Promise((resolve) => switchWaiters.push(resolve))
}

/** 独占切换：等待活跃会话全部结束，再在全局队列中执行切包/卸载；期间新会话排队等待 */
async function withSwitch<T>(task: () => Promise<T>): Promise<T> {
  pendingSwitches++
  try {
    await waitSessionsIdle()
    return await enqueue(task)
  } finally {
    pendingSwitches--
    notifySwitchDone()
  }
}

export function isTinyAsrLoaded(): boolean {
  return runtime != null
}

export function getLoadedTinyAsrPack(): string | null {
  return runtime?.packId ?? null
}

export function getActiveTinyAsrSessions(): number {
  return activeSessions
}

export function isTinyAsrLidLoaded(): boolean {
  return lid != null
}

export { isTinyAsrNativeAvailable }

// ───────────────────────────── 默认语言配置 ─────────────────────────────

export async function getDefaultTinyAsrLang(): Promise<string> {
  try {
    const row = await prisma.systemConfig.findUnique({ where: { key: DEFAULT_LANG_KEY } })
    const value = row?.value?.trim()
    return value || DEFAULT_LANG_FALLBACK
  } catch {
    return DEFAULT_LANG_FALLBACK
  }
}

export async function setDefaultTinyAsrLang(lang: string): Promise<void> {
  await prisma.systemConfig.upsert({
    where: { key: DEFAULT_LANG_KEY },
    create: { key: DEFAULT_LANG_KEY, value: lang },
    update: { value: lang },
  })
}

// ───────────────────────────── 语种识别 ─────────────────────────────

async function ensureLidLoadedNow(): Promise<NativeTinylid | null> {
  if (lid) return lid
  if (!isTinyAsrNativeAvailable()) return null
  const modelPath = getTinyAsrModelFile('tinylid.bin')
  const vadPath = getTinyAsrModelFile('silero_vad.onnx')
  try {
    const { existsSync } = await import('node:fs')
    if (!existsSync(modelPath) || !existsSync(vadPath)) return null
  } catch {
    return null
  }
  if (lidLoading) return lidLoading
  lidLoading = (async () => {
    try {
      const native = requireTinyAsrNative()
      const instance = native.loadTinylid(modelPath)
      try { instance.setVad(vadPath) } catch { /* 无 VAD 时 tinylid 直接听整段音频 */ }
      lid = instance
      return instance
    } catch {
      return null
    }
  })()
  try {
    return await lidLoading
  } finally {
    lidLoading = null
  }
}

function packOfLanguage(lang: string, packs: TinyAsrPack[]): TinyAsrPack | null {
  const exact = packs.find((p) => p.languages.includes(lang))
  if (exact) return exact
  const base = lang.split('-')[0].toLowerCase()
  return packs.find((p) => p.languages.some((l) => l.split('-')[0].toLowerCase() === base)) ?? null
}

/** 在已下载语言包范围内选出识别语言与对应语言包（须在队列内调用） */
async function detectLanguageNow(samples: Float32Array): Promise<{ lang: string; packId: string }> {
  const downloadedIds = new Set(await listDownloadedTinyAsrPacks())
  const packs = TINYASR_MANIFEST.packs.filter((p) => downloadedIds.has(p.id))
  if (packs.length === 0) {
    throw httpError(409, 'TinyASR 语言包尚未下载，请管理员先到「语音记账设置」下载语言包')
  }
  const candidates = packs.flatMap((p) => p.languages)
  const defaultLang = await getDefaultTinyAsrLang()
  const fallback = packOfLanguage(defaultLang, packs) ?? packs[0]
  const fallbackLang = fallback.languages.includes(defaultLang) ? defaultLang : fallback.languages[0]

  const instance = await ensureLidLoadedNow()
  if (instance && samples.length >= 1600) {
    try {
      const result = instance.detect(samples, candidates.join(','))
      if (result?.lang && result.p >= LID_MIN_PROBABILITY) {
        const matched = packOfLanguage(result.lang, packs)
        if (matched) {
          const lang = matched.languages.includes(result.lang)
            ? result.lang
            : matched.languages.find((l) => l.split('-')[0] === result.lang.split('-')[0]) ?? matched.languages[0]
          return { lang, packId: matched.id }
        }
      }
    } catch { /* 语种检测失败回退默认语言 */ }
  }
  return { lang: fallbackLang, packId: fallback.id }
}

// ───────────────────────────── 加载 / 卸载 ─────────────────────────────

async function loadPackNow(packId: string): Promise<void> {
  const pack = getTinyAsrPack(packId)
  if (!pack) throw httpError(400, '未知的 TinyASR 语言包')
  if (!(await isTinyAsrPackDownloaded(pack))) {
    throw httpError(409, `TinyASR 语言包「${pack.name}」尚未下载，请先到设置中下载`)
  }
  if (!(await isTinyAsrSharedReady())) {
    throw httpError(409, 'TinyASR 公共模型文件（tinylid / silero_vad）尚未下载完成，请重新下载语言包')
  }
  // 单活：加载 TinyASR 前释放 SenseVoice
  releaseServerRecognizer()
  if (runtime) {
    const old = runtime
    runtime = null
    try { old.models.free() } catch { /* ignore */ }
  }
  const native = requireTinyAsrNative()
  const threads = Math.max(1, Number(process.env.TINYASR_THREADS) || 2)
  let models: NativeAsrModels
  try {
    models = native.loadModels(getTinyAsrModelFile(`${pack.id}.tzf`), getTinyAsrModelFile('silero_vad.onnx'), threads)
  } catch (err: any) {
    clearActiveModel('tinyasr')
    throw httpError(500, `TinyASR 模型加载失败：${err?.message || err}`)
  }
  runtime = { models, packId: pack.id }
  setActiveModel({ engine: 'tinyasr', packId: pack.id })
}

/** 加载指定语言包（管理员操作；会卸载 SenseVoice 与其它语言包，等待活跃会话结束） */
export async function loadTinyAsrPack(packId: string): Promise<void> {
  await withSwitch(() => loadPackNow(packId))
}

/** 从内存卸载 TinyASR（不删除文件；等待活跃会话结束） */
export async function unloadTinyAsr(): Promise<void> {
  await withSwitch(async () => {
    if (runtime) {
      const old = runtime
      runtime = null
      try { old.models.free() } catch { /* ignore */ }
    }
    clearActiveModel('tinyasr')
  })
}

/** 删除语言包前调用：若删除的是当前加载的语言包则先卸载 */
export async function unloadTinyAsrIfPack(packId: string): Promise<void> {
  if (runtime?.packId !== packId) return
  await unloadTinyAsr()
}

/** 服务启动时按持久化的激活状态恢复（只有 active.json 指向 tinyasr 且语言包仍在时才加载） */
export async function restoreTinyAsrState(): Promise<void> {
  const active = getActiveModel()
  if (!active || active.engine !== 'tinyasr' || !active.packId) return
  try {
    const pack = getTinyAsrPack(active.packId)
    if (!pack || !(await isTinyAsrPackDownloaded(pack)) || !(await isTinyAsrSharedReady())) {
      clearActiveModel('tinyasr')
      return
    }
    await loadTinyAsrPack(active.packId)
  } catch (err: any) {
    console.warn(`[voice] 恢复 TinyASR 模型加载状态失败: ${err?.message || err}`)
  }
}

// ───────────────────────────── 整段识别 ─────────────────────────────

/** 整段 WAV 识别：tinylid 判语种 → 自动加载匹配语言包 → tinyasr_file 全上下文识别 */
export async function transcribeTinyAsrWav(buffer: Buffer): Promise<string> {
  if (!isTinyAsrNativeAvailable()) {
    requireTinyAsrNative()
  }
  let samples: Float32Array
  try {
    samples = parseWavPcm16(buffer).samples
  } catch (err: any) {
    if (err instanceof WavFormatError) throw httpError(400, err.message)
    throw httpError(400, '音频解析失败')
  }
  if (samples.length < 1600) throw httpError(400, '录音太短，请重试')
  if (samples.length / 16000 > MAX_AUDIO_SECONDS) throw httpError(400, `录音过长（最多 ${MAX_AUDIO_SECONDS} 秒）`)

  return enqueue(async () => {
    const { lang, packId } = await detectLanguageNow(samples)
    if (runtime?.packId !== packId) {
      if (activeSessions > 0) {
        throw httpError(409, '当前有正在进行的流式识别，请稍后再试')
      }
      await loadPackNow(packId)
    }
    if (!runtime) throw httpError(500, 'TinyASR 模型未加载')
    const text = runtime.models.transcribeFile(lang, samples, 0)
    return (text || '').trim()
  })
}

// ───────────────────────────── 流式识别 ─────────────────────────────

export interface TinyAsrStreamEvent {
  type: 'partial' | 'commit' | 'final'
  text: string
}

export interface TinyAsrStreamHandle {
  /** 喂入 16kHz 单声道 float 音频块（内部串行排队） */
  push: (samples: Float32Array) => Promise<void>
  /** 结束会话并返回最终文本 */
  finish: () => Promise<string>
  /** 取消会话（释放原生资源、不计最终文本） */
  cancel: () => Promise<void>
}

interface RawWord { text?: string }
interface RawEvent {
  type?: string
  words?: RawWord[]
  open?: RawWord[]
  tail?: RawWord[]
}

const CJK_RE = /[\u3000-\u9fff\uf900-\ufaff]/

function joinWords(words: RawWord[]): string {
  let out = ''
  for (const w of words) {
    const text = w?.text ?? ''
    if (!text) continue
    if (!out) { out = text; continue }
    const last = out[out.length - 1]
    const first = text[0]
    const noSpace = /[\s,.;:!?，。；：！？、）)】\]]/.test(first)
      || /[\s，。；：！？、（(【\[]/.test(last)
      || CJK_RE.test(last) || CJK_RE.test(first)
    out += noSpace ? text : ` ${text}`
  }
  return out
}

function appendCommitted(committed: string, words: RawWord[]): string {
  const piece = joinWords(words)
  if (!piece) return committed
  if (!committed) return piece
  const last = committed[committed.length - 1]
  const first = piece[0]
  const needSpace = /[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(first)
  return needSpace ? `${committed} ${piece}` : `${committed}${piece}`
}

interface SessionOptions {
  onEvent?: (ev: TinyAsrStreamEvent) => void
  onLang?: (lang: string) => void
}

/**
 * 创建流式会话句柄：首包缓冲约 0.8s 后判语种、加载/复用语言包、建立原生会话，
 * 之后边喂边输出 partial/commit，finish 输出 final。
 * 语言包未下载时 push 会抛 409（由上层回退整段识别）。
 */
export async function openTinyAsrStreamSession(opts: SessionOptions = {}): Promise<TinyAsrStreamHandle> {
  if (!isTinyAsrNativeAvailable()) requireTinyAsrNative()
  await waitNoPendingSwitch()
  activeSessions++
  let released = false
  const releaseSession = () => {
    if (released) return
    released = true
    activeSessions = Math.max(0, activeSessions - 1)
    notifySessionIdle()
  }

  const chunks: Float32Array[] = []
  let bufferedSamples = 0
  let createdAt = Date.now()
  let started = false
  let finished = false
  let nativeSession: NativeAsrSession | null = null
  let committed = ''
  let partialText = ''
  let chain: Promise<void> = Promise.resolve()

  const emit = (ev: TinyAsrStreamEvent) => {
    try { opts.onEvent?.(ev) } catch { /* 回调异常不影响识别 */ }
  }

  const handleEvents = (json: string | null | undefined) => {
    if (!json) return
    let events: RawEvent[]
    try {
      const parsed = JSON.parse(json)
      events = Array.isArray(parsed) ? parsed : []
    } catch {
      return
    }
    let changedPartial = false
    for (const ev of events) {
      if (ev.type === 'commit' && Array.isArray(ev.words)) {
        committed = appendCommitted(committed, ev.words)
        partialText = ''
        changedPartial = false
        emit({ type: 'commit', text: committed })
      } else if (ev.type === 'replace' && Array.isArray(ev.words)) {
        committed = joinWords(ev.words)
        partialText = ''
        emit({ type: 'commit', text: committed })
      } else if (ev.type === 'partial') {
        const words = [...(ev.open ?? []), ...(ev.tail ?? [])]
        partialText = joinWords(words)
        changedPartial = true
      }
    }
    if (changedPartial) {
      const text = committed + partialText
      if (text) emit({ type: 'partial', text })
    }
  }

  const ensureStartedNow = async (force: boolean): Promise<void> => {
    if (started) return
    if (!force) {
      const enough = bufferedSamples >= STREAM_FIRST_BUFFER_SAMPLES
      const timedOut = Date.now() - createdAt >= STREAM_FIRST_BUFFER_TIMEOUT_MS
      if (!enough && !timedOut) return
    }
    const total = bufferedSamples
    const all = new Float32Array(total)
    let offset = 0
    for (const c of chunks) {
      all.set(c, offset)
      offset += c.length
    }
    chunks.length = 0
    bufferedSamples = 0

    const { lang, packId } = await detectLanguageNow(all)
    if (runtime?.packId !== packId) {
      if (activeSessions > 1) {
        throw httpError(409, '正在切换语言包，请稍后重试')
      }
      await loadPackNow(packId)
    }
    if (!runtime) throw httpError(500, 'TinyASR 模型未加载')
    nativeSession = runtime.models.sessionNew(lang)
    started = true
    createdAt = Date.now()
    try { opts.onLang?.(lang) } catch { /* ignore */ }
    handleEvents(nativeSession.push(all))
  }

  const feedNow = async (samples: Float32Array): Promise<void> => {
    if (finished) return
    if (!started) {
      if (samples.length) {
        chunks.push(samples)
        bufferedSamples += samples.length
      }
      await ensureStartedNow(false)
      return
    }
    if (nativeSession && samples.length) {
      handleEvents(nativeSession.push(samples))
    }
  }

  const push = (samples: Float32Array): Promise<void> => {
    const next = chain.then(() => enqueue(() => feedNow(samples)))
    chain = next.then(() => undefined, () => undefined)
    return next
  }

  const finishInternal = async (): Promise<string> => {
    if (finished) return committed || partialText
    let finalText = committed
    try {
      await ensureStartedNow(true)
      if (nativeSession) {
        handleEvents(nativeSession.finish())
        finalText = committed || partialText
      } else {
        finalText = ''
      }
      return finalText
    } finally {
      finished = true
      if (nativeSession) {
        try { nativeSession.free() } catch { /* ignore */ }
        nativeSession = null
      }
      releaseSession()
    }
  }

  const finish = (): Promise<string> => {
    const next = chain.then(() => enqueue(async () => {
      const text = await finishInternal()
      emit({ type: 'final', text })
      return text
    }))
    chain = next.then(() => undefined, () => undefined)
    return next
  }

  const cancel = (): Promise<void> => {
    const next = chain.then(() => enqueue(async () => {
      if (finished) return
      finished = true
      if (nativeSession) {
        try { nativeSession.free() } catch { /* ignore */ }
        nativeSession = null
      }
      releaseSession()
    }))
    chain = next.then(() => undefined, () => undefined)
    return next
  }

  return { push, finish, cancel }
}

/** 供路由层读取当前会话的语言（调试/日志用，未开始为 null） */
export function describeTinyAsrRuntime() {
  return {
    loadedPackId: runtime?.packId ?? null,
    activeSessions,
    lidLoaded: lid != null,
    nativeAvailable: isTinyAsrNativeAvailable(),
  }
}
