// 服务端 TinyASR 流式识别 WebSocket 客户端（/api/voice/stream）。
// 协议：subprotocol 携带 `voice.v1` 与 JWT；上行二进制 PCM16 16kHz 单声道 + 文本 finish/cancel；
// 下行 JSON 事件 { type: 'ready'|'lang'|'partial'|'commit'|'final'|'error', text?, message? }。
// 连接/定稿都带超时兜底：失败或卡住时 finish() 会 reject，由调用方回退整段识别，避免一直停在「识别中」。

/** 连接建立超时（毫秒） */
const CONNECT_TIMEOUT_MS = 4000
/** 发送 finish 后等待最终结果的超时（毫秒） */
const FINISH_TIMEOUT_MS = 8000

export interface TinyAsrStreamCallbacks {
  onPartial?: (text: string) => void
  onCommit?: (text: string) => void
  onFinal?: (text: string) => void
  onError?: (message: string) => void
  onLang?: (lang: string) => void
}

export class TinyAsrStreamClient {
  private ws: WebSocket | null = null
  private opened = false
  private closed = false
  private pending: (ArrayBuffer | string)[] = []
  private finalText: string | null = null
  private finalResolve: ((text: string) => void) | null = null
  private finalReject: ((err: Error) => void) | null = null
  private errorMessage: string | null = null
  private connectTimer: ReturnType<typeof setTimeout> | null = null
  private finishTimer: ReturnType<typeof setTimeout> | null = null

  private readonly callbacks: TinyAsrStreamCallbacks

  constructor(callbacks: TinyAsrStreamCallbacks = {}) {
    this.callbacks = callbacks
  }

  connect(token: string): void {
    if (typeof WebSocket === 'undefined') {
      throw new Error('当前浏览器不支持 WebSocket')
    }
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
    const url = `${proto}://${window.location.host}/api/voice/stream`
    const ws = new WebSocket(url, ['voice.v1', token])
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    this.connectTimer = setTimeout(() => {
      if (this.opened || this.closed) return
      this.errorMessage = '流式识别连接超时'
      this.callbacks.onError?.(this.errorMessage)
      this.closed = true
      this.failFinal(new Error(this.errorMessage))
      try { ws.close() } catch { /* ignore */ }
    }, CONNECT_TIMEOUT_MS)

    ws.onopen = () => {
      this.clearConnectTimer()
      if (this.closed) {
        try { ws.close() } catch { /* ignore */ }
        return
      }
      this.opened = true
      for (const item of this.pending.splice(0)) {
        try { ws.send(item) } catch { /* ignore */ }
      }
    }
    ws.onmessage = (ev) => {
      let data: { type?: string; text?: string; message?: string; lang?: string } | null
      try {
        data = JSON.parse(String(ev.data))
      } catch {
        return
      }
      if (!data?.type) return
      if (data.type === 'partial') this.callbacks.onPartial?.(data.text || '')
      else if (data.type === 'commit') this.callbacks.onCommit?.(data.text || '')
      else if (data.type === 'final') {
        this.finalText = data.text || ''
        this.callbacks.onFinal?.(this.finalText)
        this.settleFinal(this.finalText)
      } else if (data.type === 'error') {
        this.errorMessage = data.message || '流式识别失败'
        this.callbacks.onError?.(this.errorMessage)
        this.failFinal(new Error(this.errorMessage))
      } else if (data.type === 'lang' && data.lang) {
        this.callbacks.onLang?.(data.lang)
      }
    }
    ws.onerror = () => {
      if (!this.errorMessage) {
        this.errorMessage = this.opened ? '流式识别连接异常' : '流式识别连接失败'
        this.callbacks.onError?.(this.errorMessage)
      }
      this.clearConnectTimer()
      if (!this.opened) {
        this.closed = true
        this.failFinal(new Error(this.errorMessage))
      }
    }
    ws.onclose = () => {
      this.clearConnectTimer()
      this.closed = true
      if (this.finalText == null && this.finalReject) {
        this.failFinal(new Error(this.errorMessage || '流式识别连接已断开'))
      }
    }
  }

  /** 发送 16kHz 单声道 float 音频块（转为 PCM16 二进制帧） */
  pushPcm(samples: Float32Array): void {
    if (this.closed || samples.length === 0) return
    const buf = new ArrayBuffer(samples.length * 2)
    const view = new DataView(buf)
    for (let i = 0; i < samples.length; i++) {
      const s = Math.max(-1, Math.min(1, samples[i]))
      view.setInt16(i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true)
    }
    this.send(buf)
  }

  private send(item: ArrayBuffer | string): void {
    if (!this.ws || this.closed) return
    if (!this.opened || this.ws.readyState !== WebSocket.OPEN) {
      this.pending.push(item)
      return
    }
    try { this.ws.send(item) } catch { /* ignore */ }
  }

  /** 结束录音：发送 finish 并等待最终文本（失败/断线/超时 reject，由调用方回退整段识别） */
  finish(): Promise<string> {
    if (this.finalText != null) return Promise.resolve(this.finalText)
    if (this.closed) return Promise.reject(new Error(this.errorMessage || '流式识别连接已断开'))
    return new Promise<string>((resolve, reject) => {
      this.finalResolve = resolve
      this.finalReject = reject
      // 连接还没建立时只给短暂宽限，尽快回退整段识别；已连接则等待定稿结果
      const waitMs = this.opened ? FINISH_TIMEOUT_MS : 1500
      this.finishTimer = setTimeout(() => {
        this.errorMessage = '流式识别超时'
        this.closed = true
        this.failFinal(new Error(this.errorMessage))
        try { this.ws?.close() } catch { /* ignore */ }
      }, waitMs)
      this.send('finish')
    })
  }

  /** 取消本次流式识别 */
  cancel(): void {
    this.clearConnectTimer()
    if (this.closed) return
    try {
      if (this.opened && this.ws?.readyState === WebSocket.OPEN) this.ws.send('cancel')
      else this.ws?.close()
    } catch { /* ignore */ }
    this.closed = true
    this.failFinal(new Error('已取消'))
  }

  private clearConnectTimer(): void {
    if (this.connectTimer) {
      clearTimeout(this.connectTimer)
      this.connectTimer = null
    }
  }

  private clearFinishTimer(): void {
    if (this.finishTimer) {
      clearTimeout(this.finishTimer)
      this.finishTimer = null
    }
  }

  private settleFinal(text: string): void {
    this.clearFinishTimer()
    const resolve = this.finalResolve
    this.finalResolve = null
    this.finalReject = null
    resolve?.(text)
  }

  private failFinal(err: Error): void {
    this.clearFinishTimer()
    const reject = this.finalReject
    this.finalResolve = null
    this.finalReject = null
    reject?.(err)
  }
}
