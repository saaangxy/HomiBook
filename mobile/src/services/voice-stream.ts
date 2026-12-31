import { getBaseUrl, getCredential } from './http';
import { floatToPcm16Bytes, type TinyAsrStreamEvent } from './tinyasr-protocol';

// 服务端 TinyASR 流式识别 WebSocket 客户端（/api/voice/stream）。
// 认证：JWT/API Key 放在 Sec-WebSocket-Protocol 请求头（`voice.v1, <token>`），避免 token 进入访问日志。
// 上行：二进制 PCM16 16kHz 单声道分片；文本 finish / cancel；下行 JSON 事件 partial/commit/final/error。
// 连接/定稿都带超时兜底：失败或卡住时 finish() 会 reject，由上层回退整段识别，避免一直停在「识别中」。

/** 连接建立超时（毫秒） */
const CONNECT_TIMEOUT_MS = 5000;
/** 发送 finish 后等待最终结果的超时（毫秒） */
const FINISH_TIMEOUT_MS = 8000;

export interface ServerStreamCallbacks {
  onEvent?: (ev: TinyAsrStreamEvent) => void;
  onLang?: (lang: string) => void;
  onError?: (message: string) => void;
}

export class TinyAsrServerStreamClient {
  private ws: WebSocket | null = null;
  private opened = false;
  private closed = false;
  private pending: (ArrayBuffer | string)[] = [];
  private finalText: string | null = null;
  private finalResolve: ((text: string) => void) | null = null;
  private finalReject: ((err: Error) => void) | null = null;
  private errorMessage: string | null = null;
  private finishTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly callbacks: ServerStreamCallbacks = {}) {}

  /** 建立连接（token 从本机凭据读取）；连接失败/超时 reject，由上层回退整段识别 */
  async connect(): Promise<void> {
    const base = getBaseUrl();
    if (!base) throw new Error('请先配置服务器并登录');
    const cred = await getCredential();
    if (!cred?.value) throw new Error('登录已过期，请重新登录');
    const wsBase = base.replace(/^http:\/\//i, 'ws://').replace(/^https:\/\//i, 'wss://');
    const url = `${wsBase}/api/voice/stream`;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let ws: WebSocket;
      try {
        ws = new WebSocket(url, ['voice.v1', cred.value]);
      } catch (e: any) {
        reject(new Error(e?.message || '无法建立流式识别连接'));
        return;
      }
      ws.binaryType = 'arraybuffer';
      this.ws = ws;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.errorMessage = '流式识别连接超时';
        this.closed = true;
        this.callbacks.onError?.(this.errorMessage);
        this.failFinal(new Error(this.errorMessage));
        reject(new Error(this.errorMessage));
        try { ws.close(); } catch { /* ignore */ }
      }, CONNECT_TIMEOUT_MS);
      ws.onopen = () => {
        if (this.closed) {
          try { ws.close(); } catch { /* ignore */ }
          return;
        }
        this.opened = true;
        for (const item of this.pending.splice(0)) {
          try { ws.send(item as any) } catch { /* ignore */ }
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve();
        }
      };
      ws.onmessage = (ev: any) => {
        let data: { type?: string; text?: string; message?: string; lang?: string } | null = null;
        try {
          data = JSON.parse(String(ev?.data ?? ''));
        } catch {
          return;
        }
        if (!data?.type) return;
        if (data.type === 'partial') this.callbacks.onEvent?.({ type: 'partial', text: data.text || '' });
        else if (data.type === 'commit') this.callbacks.onEvent?.({ type: 'commit', text: data.text || '' });
        else if (data.type === 'final') {
          this.finalText = data.text || '';
          this.callbacks.onEvent?.({ type: 'final', text: this.finalText });
          this.settleFinal(this.finalText);
        } else if (data.type === 'error') {
          this.errorMessage = data.message || '流式识别失败';
          this.callbacks.onError?.(this.errorMessage);
          this.failFinal(new Error(this.errorMessage));
        } else if (data.type === 'lang' && data.lang) {
          this.callbacks.onLang?.(data.lang);
        }
      };
      ws.onerror = () => {
        if (!this.errorMessage) {
          this.errorMessage = this.opened ? '流式识别连接异常' : '流式识别连接失败';
          this.callbacks.onError?.(this.errorMessage);
        }
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.closed = true;
          this.failFinal(new Error(this.errorMessage));
          reject(new Error(this.errorMessage));
        }
      };
      ws.onclose = () => {
        this.closed = true;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(this.errorMessage || '流式识别连接已断开'));
        }
        if (this.finalText == null && this.finalReject) {
          this.failFinal(new Error(this.errorMessage || '流式识别连接已断开'));
        }
      };
    });
  }

  /** 发送 16kHz 单声道 float 音频块（转为 PCM16 二进制帧） */
  pushPcm(samples: Float32Array): void {
    if (this.closed || samples.length === 0) return;
    const bytes = floatToPcm16Bytes(samples);
    const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    this.send(buf);
  }

  private send(item: ArrayBuffer | string): void {
    if (this.closed) return;
    if (!this.ws || !this.opened || this.ws.readyState !== WebSocket.OPEN) {
      // 连接尚未建立（connect 异步进行中）：先排队，open 后统一发出
      this.pending.push(item);
      return;
    }
    try { this.ws.send(item as any) } catch { /* ignore */ }
  }

  /** 结束录音：发送 finish 并等待最终文本（失败/断线/超时 reject，由上层回退整段识别） */
  finish(): Promise<string> {
    if (this.finalText != null) return Promise.resolve(this.finalText);
    if (this.closed) return Promise.reject(new Error(this.errorMessage || '流式识别连接已断开'));
    return new Promise<string>((resolve, reject) => {
      this.finalResolve = resolve;
      this.finalReject = reject;
      // 连接还没建立时只给短暂宽限，尽快回退整段识别；已连接则等待定稿结果
      const waitMs = this.opened ? FINISH_TIMEOUT_MS : 1500;
      this.finishTimer = setTimeout(() => {
        this.errorMessage = '流式识别超时';
        this.closed = true;
        this.failFinal(new Error(this.errorMessage));
        try { this.ws?.close(); } catch { /* ignore */ }
      }, waitMs);
      this.send('finish');
    });
  }

  /** 取消本次流式识别 */
  cancel(): void {
    if (this.closed) return;
    try {
      if (this.opened && this.ws?.readyState === WebSocket.OPEN) this.ws.send('cancel');
      else this.ws?.close();
    } catch { /* ignore */ }
    this.closed = true;
    this.failFinal(new Error('已取消'));
  }

  private clearFinishTimer(): void {
    if (this.finishTimer) {
      clearTimeout(this.finishTimer);
      this.finishTimer = null;
    }
  }

  private settleFinal(text: string): void {
    this.clearFinishTimer();
    const resolve = this.finalResolve;
    this.finalResolve = null;
    this.finalReject = null;
    resolve?.(text);
  }

  private failFinal(err: Error): void {
    this.clearFinishTimer();
    const reject = this.finalReject;
    this.finalResolve = null;
    this.finalReject = null;
    reject?.(err);
  }
}
