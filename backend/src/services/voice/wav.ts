/**
 * 极简 WAV 解析：只接受客户端录音统一产出的 16kHz 单声道 PCM16。
 * 不做重采样与多声道混音——格式不符直接报错，避免静默产出错误文本。
 */
export interface ParsedWav {
  samples: Float32Array
  sampleRate: number
  channels: number
}

export class WavFormatError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WavFormatError'
  }
}

/** 解析 RIFF/WAVE PCM16；仅支持 16kHz 单声道（App 端与 dsh-go 同口径） */
export function parseWavPcm16(buffer: Buffer): ParsedWav {
  if (buffer.length < 44) throw new WavFormatError('音频文件过小或不完整')
  if (buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new WavFormatError('不是有效的 WAV 文件')
  }

  let offset = 12
  let audioFormat = 0
  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let dataStart = -1
  let dataSize = 0

  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const size = buffer.readUInt32LE(offset + 4)
    const body = offset + 8
    if (id === 'fmt ') {
      if (body + 16 > buffer.length) throw new WavFormatError('WAV fmt 块不完整')
      audioFormat = buffer.readUInt16LE(body)
      channels = buffer.readUInt16LE(body + 2)
      sampleRate = buffer.readUInt32LE(body + 4)
      bitsPerSample = buffer.readUInt16LE(body + 14)
    } else if (id === 'data') {
      dataStart = body
      dataSize = Math.min(size, buffer.length - body)
      break
    }
    offset = body + size + (size % 2)
  }

  if (audioFormat !== 1) throw new WavFormatError('仅支持 PCM 编码的 WAV')
  if (channels !== 1) throw new WavFormatError('仅支持单声道 WAV')
  if (sampleRate !== 16000) throw new WavFormatError('仅支持 16000Hz 采样率的 WAV')
  if (bitsPerSample !== 16) throw new WavFormatError('仅支持 16bit 采样位深的 WAV')
  if (dataStart < 0 || dataSize <= 0) throw new WavFormatError('WAV 中没有音频数据')

  const sampleCount = Math.floor(dataSize / 2)
  const samples = new Float32Array(sampleCount)
  for (let i = 0; i < sampleCount; i++) {
    samples[i] = buffer.readInt16LE(dataStart + i * 2) / 32768
  }
  return { samples, sampleRate, channels }
}

/** 生成 16kHz 单声道 PCM16 WAV（测试与本地调试用） */
export function buildWavPcm16(samples: Float32Array, sampleRate = 16000): Buffer {
  const dataSize = samples.length * 2
  const buffer = Buffer.alloc(44 + dataSize)
  buffer.write('RIFF', 0, 'ascii')
  buffer.writeUInt32LE(36 + dataSize, 4)
  buffer.write('WAVE', 8, 'ascii')
  buffer.write('fmt ', 12, 'ascii')
  buffer.writeUInt32LE(16, 16)
  buffer.writeUInt16LE(1, 20)
  buffer.writeUInt16LE(1, 22)
  buffer.writeUInt32LE(sampleRate, 24)
  buffer.writeUInt32LE(sampleRate * 2, 28)
  buffer.writeUInt16LE(2, 32)
  buffer.writeUInt16LE(16, 34)
  buffer.write('data', 36, 'ascii')
  buffer.writeUInt32LE(dataSize, 40)
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]))
    buffer.writeInt16LE(Math.round(v * 32767), 44 + i * 2)
  }
  return buffer
}
