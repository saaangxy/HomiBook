import { api } from './http'

// 语音记账数据访问层：云 ASR 配置（可公开给他人使用）、服务器离线模型管理、语音转写、本机偏好。
// Web 端支持「云供应商」与「服务器 ASR」两种识别方式；App 本地 ASR 为移动端专属。

export type VoiceMode = 'cloud' | 'server'

export const VOICE_MODE_LABELS: Record<VoiceMode, string> = {
  cloud: '云供应商',
  server: '服务器 ASR',
}

export interface VoiceAsrConfig {
  id: string
  name: string
  baseURL: string
  model: string
  shared: boolean
  hasApiKey: boolean
  isOwner: boolean
  ownerName: string
  sortOrder?: number
  createdAt?: string
  updatedAt?: string
}

export type VoiceModelPhase = 'idle' | 'downloading' | 'verifying' | 'paused' | 'error'

export interface VoiceModelFileStatus {
  name: string
  bytes: number
  ready: boolean
  partialBytes: number
}

export interface VoiceModelStatus {
  modelId: string
  displayName: string
  description: string
  engine: string
  license: string
  installed: boolean
  /** 服务器模型是否已加载进内存（与是否已下载/删除文件独立） */
  loaded?: boolean
  /** 服务器当前激活的离线引擎（SenseVoice / TinyASR，单活） */
  activeEngine?: 'sensevoice' | 'tinyasr' | null
  /** activeEngine=tinyasr 时加载的语言包 id */
  activePackId?: string | null
  downloading: boolean
  phase: VoiceModelPhase
  downloadedBytes: number
  totalBytes: number
  progress: number
  currentFile: string | null
  error: string | null
  files: VoiceModelFileStatus[]
  updatedAt: string | null
}

// ── 服务器 TinyASR 模型（按语言包下载，单活加载） ──
export interface TinyAsrPackStatus {
  id: string
  name: string
  languages: string[]
  fileName: string
  bytes: number
  downloaded: boolean
  partialBytes: number
}

export interface TinyAsrSharedFileStatus {
  name: string
  output: string
  bytes: number
  ready: boolean
  partialBytes: number
}

export interface TinyAsrStatus {
  modelId: string
  displayName: string
  engine: string
  license: string
  description: string
  packs: TinyAsrPackStatus[]
  sharedFiles: TinyAsrSharedFileStatus[]
  installedPacks: string[]
  sharedReady: boolean
  downloading: boolean
  phase: VoiceModelPhase
  currentPackId: string | null
  currentFile: string | null
  downloadedBytes: number
  totalBytes: number
  progress: number
  error: string | null
  updatedAt: string | null
  activeEngine: 'sensevoice' | 'tinyasr' | null
  loadedPackId: string | null
  loaded: boolean
  activeSessions: number
  lidLoaded: boolean
  nativeAvailable: boolean
  defaultLang: string
  defaultLanguageOptions: { code: string; name: string }[]
}

const BASE = '/api/voice'

export const voiceApi = {
  // 云语音识别配置（自己的 + 他人公开的；API Key 不回传）
  listAsrConfigs: () => api.get<VoiceAsrConfig[]>(`${BASE}/asr-configs`),
  createAsrConfig: (data: { name?: string; baseURL: string; model: string; apiKey?: string; shared?: boolean }) =>
    api.post<VoiceAsrConfig>(`${BASE}/asr-configs`, data),
  updateAsrConfig: (id: string, data: { name?: string; baseURL?: string; model?: string; apiKey?: string; shared?: boolean }) =>
    api.put<VoiceAsrConfig>(`${BASE}/asr-configs/${id}`, data),
  deleteAsrConfig: (id: string) => api.delete<{ success: boolean }>(`${BASE}/asr-configs/${id}`),

  // 服务器端离线模型：状态 / 下载 / 停止 / 加载·卸载（内存） / 删除文件
  fetchServerModelStatus: () => api.get<VoiceModelStatus>(`${BASE}/server-model`),
  startServerModelDownload: () => api.post<VoiceModelStatus>(`${BASE}/server-model/download`, {}),
  stopServerModelDownload: () => api.post<VoiceModelStatus>(`${BASE}/server-model/stop`, {}),
  /** 加载模型到服务器内存（预热） */
  loadServerModel: () => api.post<VoiceModelStatus>(`${BASE}/server-model/load`, {}),
  /** 从服务器内存卸载模型（不删除模型文件，可随时重新加载） */
  unloadServerModel: () => api.post<VoiceModelStatus>(`${BASE}/server-model/unload`, {}),
  /** 删除服务器上的模型文件（仅管理员） */
  uninstallServerModel: () => api.delete<VoiceModelStatus>(`${BASE}/server-model`),

  // 服务器端 TinyASR：状态 / 语言包下载·停止·删除 / 加载·卸载 / 默认语言（变更类仅管理员）
  fetchTinyAsrStatus: () => api.get<TinyAsrStatus>(`${BASE}/tinyasr/status`),
  startTinyAsrDownload: (packId: string) => api.post<TinyAsrStatus>(`${BASE}/tinyasr/download`, { packId }),
  stopTinyAsrDownload: () => api.post<TinyAsrStatus>(`${BASE}/tinyasr/stop`, {}),
  loadTinyAsrPack: (packId: string) => api.post<TinyAsrStatus>(`${BASE}/tinyasr/load`, { packId }),
  unloadTinyAsr: () => api.post<TinyAsrStatus>(`${BASE}/tinyasr/unload`, {}),
  deleteTinyAsrPack: (packId: string) => api.delete<TinyAsrStatus>(`${BASE}/tinyasr/packs/${encodeURIComponent(packId)}`),
  saveTinyAsrDefaultLang: (lang: string) => api.post<{ success: boolean; defaultLang: string }>(`${BASE}/tinyasr/default-lang`, { lang }),

  // 上传 16kHz 单声道 WAV 转写（cloud 走后端代理云供应商，server 走服务器本地模型）
  transcribe: (wav: Blob, mode: VoiceMode, configId?: string) => {
    const file = new File([wav], 'speech.wav', { type: 'audio/wav' })
    const fields: Record<string, string> = { mode }
    if (mode === 'cloud' && configId) fields.configId = configId
    return api.uploadForm<{ text: string; mode: string }>(`${BASE}/transcribe`, file, fields)
  },
}

// ── 本机语音偏好（与移动端共用同名 key，便于同一设备的 Web 预览保持一致） ──
const MODE_KEY = 'homibook.voice.mode'
const CONFIG_KEY = 'homibook.voice.asrConfigId'
const ENABLED_KEY = 'homibook.voice.enabled'

export interface VoicePrefs {
  /** 是否启用语音记账（默认启用）：关闭后隐藏麦克风入口且长按输入框不触发语音 */
  enabled: boolean
  mode: VoiceMode
  cloudConfigId: string | null
}

export function readVoicePrefs(): VoicePrefs {
  try {
    const rawMode = localStorage.getItem(MODE_KEY)
    const rawEnabled = localStorage.getItem(ENABLED_KEY)
    return {
      enabled: rawEnabled !== 'false',
      // Web 端不支持本地模型；历史值 local 回退为 server
      mode: rawMode === 'cloud' ? 'cloud' : 'server',
      cloudConfigId: localStorage.getItem(CONFIG_KEY) || null,
    }
  } catch {
    return { enabled: true, mode: 'server', cloudConfigId: null }
  }
}

export function saveVoiceMode(mode: VoiceMode): void {
  try { localStorage.setItem(MODE_KEY, mode) } catch { /* 隐私模式忽略 */ }
}

export function saveCloudConfigId(id: string | null): void {
  try {
    if (id) localStorage.setItem(CONFIG_KEY, id)
    else localStorage.removeItem(CONFIG_KEY)
  } catch { /* 隐私模式忽略 */ }
}

// ── 启用开关订阅（轻量外部 store，供 useSyncExternalStore 订阅） ──
const enabledListeners = new Set<() => void>()

export function getVoiceEnabledSnapshot(): boolean {
  return readVoicePrefs().enabled
}

export function subscribeVoiceEnabled(listener: () => void): () => void {
  enabledListeners.add(listener)
  return () => { enabledListeners.delete(listener) }
}

export function saveVoiceEnabled(enabled: boolean): void {
  try { localStorage.setItem(ENABLED_KEY, enabled ? 'true' : 'false') } catch { /* 隐私模式忽略 */ }
  enabledListeners.forEach((listener) => {
    try { listener() } catch { /* ignore */ }
  })
}