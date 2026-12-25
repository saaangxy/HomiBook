import { describe, expect, it } from 'vitest'
import { buildWavPcm16, parseWavPcm16, WavFormatError } from '../src/services/voice/wav.js'
import { SENSE_VOICE_MANIFEST } from '../src/services/voice/manifest.js'

describe('语音 WAV 解析', () => {
  it('往返解析 16kHz 单声道 PCM16', () => {
    const samples = new Float32Array([0, 0.5, -0.5, 1, -1])
    const wav = buildWavPcm16(samples)
    const parsed = parseWavPcm16(wav)
    expect(parsed.sampleRate).toBe(16000)
    expect(parsed.channels).toBe(1)
    expect(parsed.samples.length).toBe(samples.length)
    for (let i = 0; i < samples.length; i++) {
      expect(parsed.samples[i]).toBeCloseTo(samples[i], 3)
    }
  })

  it('拒绝非 WAV 数据', () => {
    expect(() => parseWavPcm16(Buffer.from('not a wav file at all, definitely not'))).toThrow(WavFormatError)
  })

  it('拒绝非 16kHz 采样率', () => {
    const wav = buildWavPcm16(new Float32Array([0, 0.1]), 44100)
    expect(() => parseWavPcm16(wav)).toThrow(/16000Hz/)
  })

  it('拒绝立体声', () => {
    const wav = buildWavPcm16(new Float32Array([0, 0.1]))
    wav.writeUInt16LE(2, 22) // channels = 2
    expect(() => parseWavPcm16(wav)).toThrow(/单声道/)
  })

  it('拒绝无音频数据', () => {
    const wav = buildWavPcm16(new Float32Array(0))
    expect(() => parseWavPcm16(wav)).toThrow(/没有音频数据/)
  })
})

describe('离线语音模型清单', () => {
  it('总字节数与文件一致，文件名唯一且校验值合法', () => {
    const { files, totalBytes } = SENSE_VOICE_MANIFEST
    expect(files.reduce((sum, f) => sum + f.bytes, 0)).toBe(totalBytes)
    expect(new Set(files.map((f) => f.name)).size).toBe(files.length)
    for (const f of files) {
      expect(f.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(f.urls.length).toBeGreaterThan(0)
      for (const u of f.urls) expect(() => new URL(u)).not.toThrow()
    }
  })
})
