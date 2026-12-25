import { getVoiceModelFile } from './manifest.js'
import { isServerModelInstalled } from './model-store.js'
import { parseWavPcm16, WavFormatError } from './wav.js'

/**
 * 服务端离线 ASR（SenseVoiceSmall int8 + Silero VAD，sherpa-onnx-node）。
 * - 懒加载：只有真正请求「服务器识别」时才加载模型与原生 addon
 * - 单飞队列：识别按请求串行执行，避免并发把 CPU/内存打满
 * - 依赖模型目录已下载完成（见 model-store）
 */

type SherpaModule = typeof import('sherpa-onnx-node')

const MAX_AUDIO_SECONDS = 120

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

/** 用 VAD 切出语音段；无有效语音时返回空数组（调用方回退整段识别） */
function splitWithVad(sherpa: SherpaModule, samples: Float32Array): Float32Array[] {
  const detector = ensureVad(sherpa)
  try {
    detector.reset()
    detector.acceptWaveform(samples)
    detector.flush()
    const segments: Float32Array[] = []
    while (!detector.isEmpty()) {
      const seg = detector.front()
      if (seg?.samples?.length) segments.push(seg.samples)
      detector.pop()
    }
    return segments
  } catch {
    return []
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
    const segments = splitWithVad(sherpa, samples)
    if (segments.length > 0) {
      return segments
        .map((seg) => decodeSamples(sherpa, seg))
        .filter(Boolean)
        .join(' ')
        .trim()
    }
    return decodeSamples(sherpa, samples)
  })
}
