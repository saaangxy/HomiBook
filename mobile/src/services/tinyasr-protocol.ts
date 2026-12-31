// TinyASR 公共协议：模型清单类型、PCM16 Base64 转换、事件 JSON 解析（本地原生模块与服务端 WS 共用）。

export interface TinyAsrModelFile {
  name: string;
  bytes: number;
  sha256: string;
  urls: string[];
}

export interface TinyAsrPack {
  id: string;
  name: string;
  languages: string[];
  file: TinyAsrModelFile;
}

export interface TinyAsrSharedFile {
  name: string;
  output: string;
  bytes: number;
  sha256: string;
  urls: string[];
}

export interface TinyAsrManifest {
  id: string;
  displayName: string;
  engine: string;
  license: string;
  description: string;
  packs: TinyAsrPack[];
  sharedFiles: TinyAsrSharedFile[];
  languageNames: Record<string, string>;
}

export interface TinyAsrStreamEvent {
  type: 'partial' | 'commit' | 'final';
  text: string;
}

/** 语言包展示排序优先级：中文 → 粤语 → 英文包 → 其它 */
export function tinyAsrPackPriority(pack: { id: string; languages: string[] }): number {
  if (pack.id === 'zh') return 0;
  if (pack.id === 'yue') return 1;
  if (pack.languages.includes('en')) return 2;
  return 3;
}

/** 语言包列表排序：已下载优先，其次中文、粤语、英文包，再按清单原顺序（与服务端一致） */
export function sortTinyAsrPackStatuses<T extends { id: string; languages: string[]; downloaded: boolean }>(
  packs: T[],
  manifestPacks: TinyAsrPack[],
): T[] {
  const order = new Map(manifestPacks.map((p, i) => [p.id, i]));
  return [...packs].sort((a, b) => {
    const da = a.downloaded ? 0 : 1;
    const db = b.downloaded ? 0 : 1;
    if (da !== db) return da - db;
    const pa = tinyAsrPackPriority(a);
    const pb = tinyAsrPackPriority(b);
    if (pa !== pb) return pa - pb;
    return (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999);
  });
}

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 字节数组 → Base64（不依赖运行时 btoa，保证 Hermes 各版本可用） */
export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    out += BASE64_CHARS[b0 >> 2];
    out += BASE64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
    out += i + 1 < len ? BASE64_CHARS[((b1 & 15) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < len ? BASE64_CHARS[b2 & 63] : '=';
  }
  return out;
}

/** Float32 [-1,1] 采样 → PCM16 小端字节（16kHz 单声道） */
export function floatToPcm16Bytes(samples: Float32Array): Uint8Array {
  const out = new Uint8Array(samples.length * 2);
  const view = new DataView(out.buffer);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return out;
}

/** Float32 采样 → PCM16 Base64（原生模块桥接用） */
export function floatToPcm16Base64(samples: Float32Array): string {
  return bytesToBase64(floatToPcm16Bytes(samples));
}

interface RawWord {
  text?: string;
}

interface RawEvent {
  type?: string;
  words?: RawWord[];
  open?: RawWord[];
  tail?: RawWord[];
}

const CJK_RE = /[\u3000-\u9fff\uf900-\ufaff]/;

function joinWords(words: RawWord[]): string {
  let out = '';
  for (const w of words) {
    const text = w?.text ?? '';
    if (!text) continue;
    if (!out) {
      out = text;
      continue;
    }
    const last = out[out.length - 1];
    const first = text[0];
    const noSpace = /[\s,.;:!?，。；：！？、）)】\]]/.test(first)
      || /[\s，。；：！？、（(【\[]/.test(last)
      || CJK_RE.test(last)
      || CJK_RE.test(first);
    out += noSpace ? text : ` ${text}`;
  }
  return out;
}

export function appendCommittedWords(committed: string, words: RawWord[]): string {
  const piece = joinWords(words);
  if (!piece) return committed;
  if (!committed) return piece;
  const last = committed[committed.length - 1];
  const first = piece[0];
  const needSpace = /[A-Za-z0-9]/.test(last) && /[A-Za-z0-9]/.test(first);
  return needSpace ? `${committed} ${piece}` : `${committed}${piece}`;
}

export interface TinyAsrTextState {
  committed: string;
  partial: string;
}

export function createTinyAsrTextState(): TinyAsrTextState {
  return { committed: '', partial: '' };
}

export function currentTinyAsrText(state: TinyAsrTextState): string {
  return state.committed + state.partial;
}

/**
 * 解析原生/服务端返回的 TinyASR 事件 JSON 数组，更新文本状态。
 * 返回是否有文本变化（供上层刷新实时文字）。
 */
export function applyTinyAsrEvents(json: string | null | undefined, state: TinyAsrTextState): boolean {
  if (!json) return false;
  let events: RawEvent[];
  try {
    const parsed = JSON.parse(json);
    events = Array.isArray(parsed) ? parsed : [];
  } catch {
    return false;
  }
  let changed = false;
  for (const ev of events) {
    if (ev.type === 'commit' && Array.isArray(ev.words)) {
      state.committed = appendCommittedWords(state.committed, ev.words);
      state.partial = '';
      changed = true;
    } else if (ev.type === 'replace' && Array.isArray(ev.words)) {
      state.committed = joinWords(ev.words);
      state.partial = '';
      changed = true;
    } else if (ev.type === 'partial') {
      const words = [...(ev.open ?? []), ...(ev.tail ?? [])];
      state.partial = joinWords(words);
      changed = true;
    }
  }
  return changed;
}
