import fs from 'node:fs'
import path from 'node:path'
import { getVoiceModelFile } from './manifest.js'
import { isServerModelInstalled } from './model-store.js'
import { clearActiveModel, getActiveModel, setActiveModel } from './active-model.js'
import { parseWavPcm16, WavFormatError } from './wav.js'

/**
 * 服务端离线 ASR（SenseVoiceSmall int8 + Silero VAD，sherpa-onnx-node）。
 * - 懒加载：只有真正请求「服务器识别」时才加载模型与原生 addon
 * - 单飞队列：识别按请求串行执行，避免并发把 CPU/内存打满
 * - 依赖模型目录已下载完成（见 model-store）
 */

type SherpaModule = typeof import('sherpa-onnx-node')

const MAX_AUDIO_SECONDS = 120
/** Silero VAD 窗口大小（采样数，16kHz 下约 32ms），必须按该窗口分块喂入 */
const VAD_WINDOW_SIZE = 512
/** 低于该 RMS 视为静音/空段（SenseVoice 对空音频会幻觉出「Yeah.」等文本） */
const SPEECH_RMS_THRESHOLD = 0.001
/** 加载/卸载状态标记文件（放在模型目录内，删除模型文件时一并清除） */
const LOADED_STATE_FILE = '.server-loaded'

/** 持久化「已加载/已卸载」状态：服务重启后据此恢复上次的加载状态 */
function markLoadedState(loaded: boolean): void {
  const file = getVoiceModelFile(LOADED_STATE_FILE)
  try {
    if (loaded) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, new Date().toISOString())
    } else {
      fs.rmSync(file, { force: true })
    }
  } catch { /* 状态持久化失败不影响本次加载/卸载 */ }
}

function isLoadedStateMarked(): boolean {
  try {
    return fs.existsSync(getVoiceModelFile(LOADED_STATE_FILE))
  } catch {
    return false
  }
}

let sherpaModule: SherpaModule | null = null
let recognizer: InstanceType<SherpaModule['OfflineRecognizer']> | null = null
let vad: InstanceType<SherpaModule['Vad']> | null = null
let queue: Promise<unknown> = Promise.resolve()

function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode })
}

async function loadSherpa(): Promise<SherpaModule> {
  if (sherpaModule) return sherpaModule
  try {
    const mod: any = await import('sherpa-onnx-node')
    sherpaModule = (mod?.default ?? mod) as SherpaModule
    return sherpaModule
  } catch (err: any) {
    throw httpError(500, `服务器语音识别组件不可用：${err?.message || '未安装 sherpa-onnx-node'}`)
  }
}

function ensureRecognizer(sherpa: SherpaModule) {
  if (recognizer) return recognizer
  const model = getVoiceModelFile('model.int8.onnx')
  const tokens = getVoiceModelFile('tokens.txt')
  recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: {
        model,
        language: 'auto',
        useInverseTextNormalization: 1,
      },
      tokens,
      numThreads: 2,
      debug: false,
      provider: 'cpu',
    },
  })
  markLoadedState(true)
  // 服务端同一时间只允许一个离线引擎驻留内存：加载 SenseVoice 即标记为当前激活引擎
  setActiveModel({ engine: 'sensevoice' })
  return recognizer
}

function ensureVad(sherpa: SherpaModule) {
  if (vad) return vad
  vad = new sherpa.Vad(
    {
      sileroVad: {
        model: getVoiceModelFile('silero_vad.onnx'),
        threshold: 0.5,
        minSilenceDuration: 0.25,
        minSpeechDuration: 0.25,
        windowSize: 512,
        maxSpeechDuration: 30,
      },
      sampleRate: 16000,
      numThreads: 1,
      provider: 'cpu',
      debug: 0,
    },
    60,
  )
  return vad
}

function audioRms(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
  return Math.sqrt(sum / samples.length)
}

/** 用 VAD 切出语音段；ok=false 表示 VAD 不可用（调用方回退整段识别） */
function splitWithVad(sherpa: SherpaModule, samples: Float32Array): { ok: boolean; segments: Float32Array[] } {
  const detector = ensureVad(sherpa)
  try {
    detector.reset()
    const segments: Float32Array[] = []
    const collect = () => {
      while (!detector.isEmpty()) {
        // front(false) 拷贝出独立缓冲，避免外部缓冲在 pop 后失效
        const seg = detector.front(false)
        if (seg?.samples?.length) segments.push(seg.samples)
        detector.pop()
      }
    }
    // Silero VAD 必须按 windowSize（512 采样）分块喂入：一次性传入整段会产出尾部全零段，
    // 解码后固定幻觉成「Yeah.」（2026-12-27 修复：中文等语音无论说什么都返回 Yeah。）
    for (let offset = 0; offset < samples.length; offset += VAD_WINDOW_SIZE) {
      detector.acceptWaveform(samples.subarray(offset, Math.min(samples.length, offset + VAD_WINDOW_SIZE)))
      collect()
    }
    detector.flush()
    collect()
    return { ok: true, segments }
  } catch {
    return { ok: false, segments: [] }
  }
}

function decodeSamples(sherpa: SherpaModule, samples: Float32Array): string {
  const rec = ensureRecognizer(sherpa)
  const stream = rec.createStream()
  stream.acceptWaveform({ samples, sampleRate: 16000 })
  rec.decode(stream)
  return (rec.getResult(stream)?.text || '').trim()
}

function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const next = queue.then(task, task)
  queue = next.then(() => undefined, () => undefined)
  return next
}

/** 当前是否已把模型加载进内存 */
export function isServerRecognizerLoaded(): boolean {
  return recognizer !== null
}

/** 把模型加载进内存（预热；模型未下载时抛 409） */
export async function loadServerRecognizer(): Promise<void> {
  if (!(await isServerModelInstalled())) {
    throw httpError(409, '服务器语音识别模型尚未下载，请先下载模型文件')
  }
  const sherpa = await loadSherpa()
  ensureRecognizer(sherpa)
  try {
    ensureVad(sherpa)
  } catch { /* VAD 加载失败时识别会回退整段 */ }
}

/** 释放常驻识别器实例（不删除模型文件；下次识别或加载会重新创建） */
export function releaseServerRecognizer(): void {
  recognizer = null
  vad = null
  markLoadedState(false)
  clearActiveModel('sensevoice')
}

/**
 * 服务启动时恢复上次的加载/卸载状态：
 * 之前已加载 → 重新加载进内存并预热；之前已卸载/从未加载 → 保持释放状态。
 */
export async function restoreServerRecognizerState(): Promise<void> {
  // 当前激活引擎是 TinyASR：由 TinyASR 恢复流程负责，SenseVoice 保持释放
  const active = getActiveModel()
  if (active && active.engine !== 'sensevoice') return
  if (!isLoadedStateMarked()) return
  try {
    if (!(await isServerModelInstalled())) {
      // 模型文件已被手动删除：清理过期标记，避免之后重新下载时误自动加载
      markLoadedState(false)
      return
    }
    await loadServerRecognizer()
  } catch (err: any) {
    console.warn(`[voice] 恢复服务器语音模型加载状态失败: ${err?.message || err}`)
  }
}

/** 从内存卸载识别器：排到识别队列末尾执行，避免打断正在进行的识别 */
export async function unloadServerRecognizer(): Promise<void> {
  await enqueue(async () => {
    releaseServerRecognizer()
  })
}

/** 识别一段上传的 WAV（16kHz 单声道 PCM16） */
export async function transcribeServerWav(buffer: Buffer): Promise<string> {
  if (!(await isServerModelInstalled())) {
    throw httpError(409, '服务器语音识别模型尚未下载，请先在「语音记账」设置中下载')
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
    // 队列排队期间模型可能被卸载：执行前再确认一次
    if (!(await isServerModelInstalled())) {
      throw httpError(409, '服务器语音识别模型尚未下载')
    }
    const sherpa = await loadSherpa()
    const { ok: vadOk, segments } = splitWithVad(sherpa, samples)
    const speechSegments = segments.filter((seg) => audioRms(seg) >= SPEECH_RMS_THRESHOLD)
    if (speechSegments.length > 0) {
      return speechSegments
        .map((seg) => decodeSamples(sherpa, seg))
        .filter(Boolean)
        .join(' ')
        .trim()
    }
    // VAD 不可用时回退整段识别；VAD 正常但没有语音段（静音/纯噪声）直接返回空，
    // 避免把空音频送进 SenseVoice 幻觉出「Yeah.」
    if (vadOk) return ''
    return audioRms(samples) >= SPEECH_RMS_THRESHOLD ? decodeSamples(sherpa, samples) : ''
  })
}
