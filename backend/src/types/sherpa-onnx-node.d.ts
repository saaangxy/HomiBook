// sherpa-onnx-node 只提供 JSDoc 类型（.js），这里声明后端用到的最小面
declare module 'sherpa-onnx-node' {
  export interface Waveform {
    samples: Float32Array
    sampleRate: number
  }

  export interface OfflineRecognizerResult {
    text: string
    tokens?: string[]
    lang?: string
    emotion?: string
    event?: string
  }

  export interface OfflineStream {
    acceptWaveform(wave: Waveform): void
    setOption?(key: string, value: string): void
  }

  export class OfflineRecognizer {
    constructor(config: Record<string, unknown>)
    createStream(hotwords?: string): OfflineStream
    decode(stream: OfflineStream): void
    getResult(stream: OfflineStream): OfflineRecognizerResult
  }

  export interface SpeechSegment {
    start: number
    samples: Float32Array
  }

  export class Vad {
    constructor(config: Record<string, unknown>, bufferSizeInSeconds: number)
    acceptWaveform(samples: Float32Array): void
    isEmpty(): boolean
    isDetected(): boolean
    front(enableExternalBuffer?: boolean): SpeechSegment
    pop(): void
    reset(): void
    repair?(): void
    flush(): void
  }

  export const version: string
  export const onnxruntimeVersion: string
}
