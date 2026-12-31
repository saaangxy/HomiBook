// 浏览器录音 → 16kHz 单声道 PCM 实时采集（WAV 编码与后端 /api/voice/transcribe 要求的格式一致）。
// 使用 Web Audio 实时采集 PCM：整段上传时在 stop 汇总全部采样；TinyASR 流式识别时通过 onChunk 边录边发送。

export interface BrowserRecording {
  /** 停止录音并返回 16kHz 单声道采样 */
  stop: () => Promise<Float32Array>
  /** 取消录音（丢弃已录内容） */
  cancel: () => void
  /** 当前输入电平（0~1，实时 RMS，静音接近 0），用于音量条动效 */
  getLevel: () => number
}

export interface BrowserRecordingOptions {
  /** 实时 PCM 回调（16kHz 单声道 float，约 128ms 一块）；用于流式识别 */
  onChunk?: (samples: Float32Array) => void
}

function getAudioContextCtor(): typeof AudioContext | undefined {
  if (typeof window === 'undefined') return undefined
  return window.AudioContext
    || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
}

/** 线性插值重采样（仅在 AudioContext 实际采样率不是 16kHz 时兜底） */
function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  const ratio = fromRate / toRate
  const length = Math.max(1, Math.floor(input.length / ratio))
  const out = new Float32Array(length)
  for (let i = 0; i < length; i++) {
    const pos = i * ratio
    const i0 = Math.floor(pos)
    const frac = pos - i0
    const a = input[i0] ?? 0
    const b = input[Math.min(input.length - 1, i0 + 1)] ?? a
    out[i] = a + (b - a) * frac
  }
  return out
}

/** 开始录音；权限被拒 / 浏览器不支持时抛出中文错误 */
export async function startBrowserRecording(opts: BrowserRecordingOptions = {}): Promise<BrowserRecording> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前浏览器不支持录音（需 HTTPS 或 localhost）')
  }
  const Ctx = getAudioContextCtor()
  if (!Ctx) {
    throw new Error('当前浏览器不支持录音')
  }
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
  } catch (e) {
    const name = e instanceof DOMException ? e.name : ''
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      throw new Error('需要麦克风权限才能语音记账', { cause: e })
    }
    throw new Error('无法访问麦克风，请检查系统权限或音频设备', { cause: e })
  }

  let audioCtx: AudioContext
  try {
    audioCtx = new Ctx({ sampleRate: 16000 })
  } catch {
    audioCtx = new Ctx()
  }
  const sourceRate = audioCtx.sampleRate
  let source: MediaStreamAudioSourceNode | null = null
  let processor: ScriptProcessorNode | null = null
  let mute: GainNode | null = null
  const chunks: Float32Array[] = []
  let total = 0
  let level = 0
  let released = false

  const release = () => {
    if (released) return
    released = true
    try { processor?.disconnect() } catch { /* ignore */ }
    try { source?.disconnect() } catch { /* ignore */ }
    try { mute?.disconnect() } catch { /* ignore */ }
    processor = null
    source = null
    mute = null
    stream.getTracks().forEach((t) => t.stop())
    void audioCtx.close().catch(() => {})
  }

  try {
    source = audioCtx.createMediaStreamSource(stream)
    processor = audioCtx.createScriptProcessor(2048, 1, 1)
    mute = audioCtx.createGain()
    mute.gain.value = 0
    processor.onaudioprocess = (e) => {
      if (released) return
      const input = e.inputBuffer.getChannelData(0)
      const samples = sourceRate === 16000 ? new Float32Array(input) : resampleLinear(input, sourceRate, 16000)
      chunks.push(samples)
      total += samples.length
      let sum = 0
      for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i]
      const target = Math.min(1, Math.sqrt(sum / samples.length) * 5)
      level = target > level ? level + (target - level) * 0.5 : level + (target - level) * 0.2
      try { opts.onChunk?.(samples) } catch { /* 回调异常不影响录音 */ }
    }
    source.connect(processor)
    processor.connect(mute)
    mute.connect(audioCtx.destination)
    await audioCtx.resume().catch(() => {})
  } catch (e) {
    release()
    throw new Error('无法启动录音采集', { cause: e })
  }

  const collect = (): Float32Array => {
    const out = new Float32Array(total)
    let offset = 0
    for (const c of chunks) {
      out.set(c, offset)
      offset += c.length
    }
    return out
  }

  return {
    stop: async () => {
      release()
      return collect()
    },
    cancel: () => {
      release()
    },
    getLevel: () => level,
  }
}

/** Float32 采样 → 16bit PCM 单声道 WAV Blob */
export function encodeWavPcm16(samples: Float32Array, sampleRate = 16000): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2)
  const view = new DataView(buffer)
  const writeString = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i))
  }
  writeString(0, 'RIFF')
  view.setUint32(4, 36 + samples.length * 2, true)
  writeString(8, 'WAVE')
  writeString(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true) // PCM
  view.setUint16(22, 1, true) // 单声道
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeString(36, 'data')
  view.setUint32(40, samples.length * 2, true)
  let offset = 44
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]))
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true)
    offset += 2
  }
  return new Blob([view], { type: 'audio/wav' })
}
