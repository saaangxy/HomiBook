// 浏览器录音 → 16kHz 单声道 PCM16 WAV（与后端 /api/voice/transcribe 要求的格式一致）。

export interface BrowserRecording {
  /** 停止录音并返回 16kHz 单声道采样 */
  stop: () => Promise<Float32Array>
  /** 取消录音（丢弃已录内容） */
  cancel: () => void
  /** 当前输入电平（0~1，实时 RMS，静音接近 0），用于音量条动效 */
  getLevel: () => number
}

function pickRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
  return candidates.find((m) => MediaRecorder.isTypeSupported(m))
}

/** 开始录音；权限被拒 / 浏览器不支持时抛出中文错误 */
export async function startBrowserRecording(): Promise<BrowserRecording> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('当前浏览器不支持录音（需 HTTPS 或 localhost）')
  }
  if (typeof MediaRecorder === 'undefined') {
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

  const mime = pickRecorderMime()
  let recorder: MediaRecorder
  try {
    recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream)
  } catch {
    stream.getTracks().forEach((t) => t.stop())
    throw new Error('当前浏览器不支持录制该音频格式')
  }

  // 实时音量：AnalyserNode 取时域采样算 RMS（不连扬声器，避免回放自己的声音）
  let audioCtx: AudioContext | null = null
  let analyser: AnalyserNode | null = null
  let timeData: Uint8Array<ArrayBuffer> | null = null
  let level = 0
  try {
    const Ctx = window.AudioContext
      || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (Ctx) {
      audioCtx = new Ctx()
      void audioCtx.resume().catch(() => {})
      const source = audioCtx.createMediaStreamSource(stream)
      analyser = audioCtx.createAnalyser()
      analyser.fftSize = 512
      analyser.smoothingTimeConstant = 0.3
      const mute = audioCtx.createGain()
      mute.gain.value = 0
      source.connect(analyser)
      analyser.connect(mute)
      mute.connect(audioCtx.destination)
      timeData = new Uint8Array(analyser.fftSize)
    }
  } catch {
    audioCtx = null
    analyser = null
    timeData = null
  }

  const releaseAudio = () => {
    stream.getTracks().forEach((t) => t.stop())
    if (audioCtx) {
      void audioCtx.close().catch(() => {})
      audioCtx = null
    }
    analyser = null
    timeData = null
  }

  const readLevel = (): number => {
    if (!analyser || !timeData) return 0
    analyser.getByteTimeDomainData(timeData)
    let sum = 0
    for (let i = 0; i < timeData.length; i++) {
      const v = (timeData[i] - 128) / 128
      sum += v * v
    }
    const target = Math.min(1, Math.sqrt(sum / timeData.length) * 5)
    level = target > level ? level + (target - level) * 0.5 : level + (target - level) * 0.2
    return level
  }

  const chunks: Blob[] = []
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data)
  }
  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.onstop = () => {
      releaseAudio()
      resolve(new Blob(chunks, { type: recorder.mimeType || 'audio/webm' }))
    }
    recorder.onerror = () => {
      releaseAudio()
      reject(new Error('录音失败'))
    }
  })
  recorder.start(250)

  let released = false
  return {
    stop: async () => {
      if (released) return new Float32Array(0)
      released = true
      if (recorder.state !== 'inactive') recorder.stop()
      const blob = await stopped
      return blobTo16kMono(blob)
    },
    cancel: () => {
      if (released) return
      released = true
      try {
        if (recorder.state !== 'inactive') recorder.stop()
      } catch { /* ignore */ }
      releaseAudio()
    },
    getLevel: readLevel,
  }
}

async function blobTo16kMono(blob: Blob): Promise<Float32Array> {
  const arrayBuffer = await blob.arrayBuffer()
  const Ctx = window.AudioContext
    || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctx) throw new Error('当前浏览器不支持音频解码')
  const ctx = new Ctx()
  let decoded: AudioBuffer
  try {
    decoded = await ctx.decodeAudioData(arrayBuffer.slice(0))
  } finally {
    ctx.close().catch(() => {})
  }
  return resampleTo16kMono(decoded)
}

/** 用 OfflineAudioContext 重采样到 16kHz 单声道 */
async function resampleTo16kMono(buffer: AudioBuffer): Promise<Float32Array> {
  const targetRate = 16000
  if (buffer.sampleRate === targetRate && buffer.numberOfChannels === 1) {
    return new Float32Array(buffer.getChannelData(0))
  }
  const length = Math.max(1, Math.ceil(buffer.duration * targetRate))
  const offline = new OfflineAudioContext(1, length, targetRate)
  const src = offline.createBufferSource()
  src.buffer = buffer
  src.connect(offline.destination)
  src.start(0)
  const rendered = await offline.startRendering()
  return new Float32Array(rendered.getChannelData(0))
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