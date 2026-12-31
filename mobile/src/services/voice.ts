import AsyncStorage from '@react-native-async-storage/async-storage';
import { getBaseUrl, http, uploadFileNative } from './http';
import type { TinyAsrManifest } from './tinyasr-protocol';

// 语音记账数据访问层：云 ASR 配置（可公开给他人使用）、服务器离线模型管理、语音转写、本机模式偏好。

export type VoiceMode = 'cloud' | 'server' | 'local';

export const VOICE_MODE_LABELS: Record<VoiceMode, string> = {
  cloud: '云供应商',
  server: '服务器 ASR',
  local: 'App 本地 ASR',
};

export interface VoiceAsrConfig {
  id: string;
  name: string;
  baseURL: string;
  model: string;
  shared: boolean;
  hasApiKey: boolean;
  isOwner: boolean;
  ownerName: string;
  sortOrder?: number;
  createdAt?: string;
  updatedAt?: string;
}

export interface VoiceModelFile {
  name: string;
  bytes: number;
  sha256: string;
  urls: string[];
}

export interface VoiceModelManifest {
  id: string;
  displayName: string;
  engine: string;
  license: string;
  description: string;
  files: VoiceModelFile[];
  totalBytes: number;
}

export type VoiceModelPhase = 'idle' | 'downloading' | 'verifying' | 'paused' | 'error';

export interface VoiceModelFileStatus {
  name: string;
  bytes: number;
  ready: boolean;
  partialBytes: number;
}

export interface VoiceModelStatus {
  modelId: string;
  displayName: string;
  description: string;
  engine: string;
  license: string;
  installed: boolean;
  /** 服务器模型是否已加载进内存（仅 server 模式有意义；与是否已下载/删除文件独立） */
  loaded?: boolean;
  /** 服务器当前激活的离线引擎（SenseVoice / TinyASR 单活） */
  activeEngine?: 'sensevoice' | 'tinyasr' | null;
  activePackId?: string | null;
  downloading: boolean;
  phase: VoiceModelPhase;
  downloadedBytes: number;
  totalBytes: number;
  progress: number;
  currentFile: string | null;
  error: string | null;
  files: VoiceModelFileStatus[];
  updatedAt: string | null;
}

export interface TinyAsrPackStatus {
  id: string;
  name: string;
  languages: string[];
  fileName: string;
  bytes: number;
  downloaded: boolean;
  partialBytes: number;
}

export interface TinyAsrSharedFileStatus {
  name: string;
  output: string;
  bytes: number;
  ready: boolean;
  partialBytes: number;
}

export interface TinyAsrServerStatus {
  modelId: string;
  displayName: string;
  engine: string;
  license: string;
  description: string;
  packs: TinyAsrPackStatus[];
  sharedFiles: TinyAsrSharedFileStatus[];
  installedPacks: string[];
  sharedReady: boolean;
  downloading: boolean;
  phase: VoiceModelPhase;
  currentPackId: string | null;
  currentFile: string | null;
  downloadedBytes: number;
  totalBytes: number;
  progress: number;
  error: string | null;
  updatedAt: string | null;
  activeEngine: 'sensevoice' | 'tinyasr' | null;
  loadedPackId: string | null;
  loaded: boolean;
  activeSessions: number;
  lidLoaded: boolean;
  nativeAvailable: boolean;
  defaultLang: string;
  defaultLanguageOptions: { code: string; name: string }[];
}

export type LocalVoiceModelType = 'sensevoice' | 'tinyasr';

export const LOCAL_VOICE_MODEL_LABELS: Record<LocalVoiceModelType, string> = {
  sensevoice: 'SenseVoice',
  tinyasr: 'TinyASR',
};

const BASE = '/api/voice';

// ── 云语音识别配置（每用户自配，可公开给他人使用；API Key 只留在服务端） ──
export const voiceApi = {
  listAsrConfigs: () => http.get<VoiceAsrConfig[]>(`${BASE}/asr-configs`),
  createAsrConfig: (data: { name?: string; baseURL: string; model: string; apiKey?: string; shared?: boolean }) =>
    http.post<VoiceAsrConfig>(`${BASE}/asr-configs`, data),
  updateAsrConfig: (id: string, data: { name?: string; baseURL?: string; model?: string; apiKey?: string; shared?: boolean }) =>
    http.put<VoiceAsrConfig>(`${BASE}/asr-configs/${id}`, data),
  deleteAsrConfig: (id: string) => http.delete<{ success: boolean }>(`${BASE}/asr-configs/${id}`),

  // 离线模型清单（服务端与 App 本地共用同一版本文件）
  fetchModelManifest: () => http.get<VoiceModelManifest>(`${BASE}/model-manifest`),

  // 服务器端离线模型：状态 / 下载 / 停止 / 加载·卸载（内存） / 删除文件
  fetchServerModelStatus: () => http.get<VoiceModelStatus>(`${BASE}/server-model`),
  startServerModelDownload: () => http.post<VoiceModelStatus>(`${BASE}/server-model/download`, {}),
  stopServerModelDownload: () => http.post<VoiceModelStatus>(`${BASE}/server-model/stop`, {}),
  /** 加载模型到服务器内存（预热） */
  loadServerModel: () => http.post<VoiceModelStatus>(`${BASE}/server-model/load`, {}),
  /** 从服务器内存卸载模型（不删除模型文件，可随时重新加载） */
  unloadServerModel: () => http.post<VoiceModelStatus>(`${BASE}/server-model/unload`, {}),
  /** 删除服务器上的模型文件（仅管理员） */
  uninstallServerModel: () => http.delete<VoiceModelStatus>(`${BASE}/server-model`),

  // 服务器端 TinyASR：清单 / 状态 / 语言包下载·停止·删除 / 加载·卸载 / 默认语言（变更类仅管理员）
  fetchTinyAsrManifest: () => http.get<TinyAsrManifest>(`${BASE}/tinyasr/manifest`),
  fetchTinyAsrStatus: () => http.get<TinyAsrServerStatus>(`${BASE}/tinyasr/status`),
  startTinyAsrDownload: (packId: string) => http.post<TinyAsrServerStatus>(`${BASE}/tinyasr/download`, { packId }),
  stopTinyAsrDownload: () => http.post<TinyAsrServerStatus>(`${BASE}/tinyasr/stop`, {}),
  loadTinyAsrPack: (packId: string) => http.post<TinyAsrServerStatus>(`${BASE}/tinyasr/load`, { packId }),
  unloadTinyAsr: () => http.post<TinyAsrServerStatus>(`${BASE}/tinyasr/unload`, {}),
  deleteTinyAsrPack: (packId: string) => http.delete<TinyAsrServerStatus>(`${BASE}/tinyasr/packs/${encodeURIComponent(packId)}`),
  saveTinyAsrDefaultLang: (lang: string) => http.post<{ success: boolean; defaultLang: string }>(`${BASE}/tinyasr/default-lang`, { lang }),
};

/** 上传 16kHz 单声道 WAV 到后端转写（cloud 走后端代理云供应商，server 走服务器本地模型） */
export async function transcribeWithBackend(params: {
  fileUri: string;
  mode: 'cloud' | 'server';
  configId?: string;
}): Promise<string> {
  const baseUrl = getBaseUrl();
  if (!baseUrl) throw new Error('请先配置服务器并登录');
  const fields: Record<string, string> = { mode: params.mode };
  if (params.mode === 'cloud') {
    if (!params.configId) throw new Error('请先选择云语音识别配置');
    fields.configId = params.configId;
  }
  const res = await uploadFileNative<{ text: string }>(`${baseUrl}${BASE}/transcribe`, params.fileUri, 'audio/wav', fields);
  return (res.text || '').trim();
}

// ── 本机语音偏好（模式与选中的云 ASR 配置随设备保存，对齐 dsh-go） ──
const MODE_KEY = 'homibook.voice.mode';
const CONFIG_KEY = 'homibook.voice.asrConfigId';
const ENABLED_KEY = 'homibook.voice.enabled';
const LOCAL_MODEL_KEY = 'homibook.voice.localModel';

export interface VoicePrefs {
  /** 是否启用语音记账（默认启用）：关闭后隐藏麦克风入口且长按输入框不触发语音 */
  enabled: boolean;
  mode: VoiceMode;
  cloudConfigId: string | null;
  /** App 本地识别引擎（默认 SenseVoice，保持历史用户行为不变） */
  localModel: LocalVoiceModelType;
}

let prefsSnapshot: VoicePrefs = { enabled: true, mode: 'server', cloudConfigId: null, localModel: 'sensevoice' };
let prefsLoaded = false;
let prefsLoading: Promise<VoicePrefs> | null = null;

/** 内存快照：长按语音时同步读取，避免每次都等 AsyncStorage 造成「正在开启麦克风」等待 */
export function getVoicePrefsSnapshot(): VoicePrefs {
  return prefsSnapshot;
}

async function loadVoicePrefs(): Promise<VoicePrefs> {
  try {
    const [mode, cloudConfigId, enabled, localModel] = await Promise.all([
      AsyncStorage.getItem(MODE_KEY),
      AsyncStorage.getItem(CONFIG_KEY),
      AsyncStorage.getItem(ENABLED_KEY),
      AsyncStorage.getItem(LOCAL_MODEL_KEY),
    ]);
    const next: VoicePrefs = {
      enabled: enabled !== 'false',
      mode: mode === 'cloud' || mode === 'server' || mode === 'local' ? mode : 'server',
      cloudConfigId: cloudConfigId || null,
      localModel: localModel === 'tinyasr' ? 'tinyasr' : 'sensevoice',
    };
    prefsSnapshot = next;
    prefsLoaded = true;
    return next;
  } catch {
    return { ...prefsSnapshot };
  }
}

export function readVoicePrefs(): Promise<VoicePrefs> {
  if (prefsLoaded) return Promise.resolve(prefsSnapshot);
  if (!prefsLoading) {
    prefsLoading = loadVoicePrefs().finally(() => { prefsLoading = null; });
  }
  return prefsLoading;
}

/** 进入聊天界面时预热偏好缓存，首次长按语音也能直接命中快照 */
export function preloadVoicePrefs(): void {
  if (prefsLoaded || prefsLoading) return;
  void readVoicePrefs().catch(() => {});
}

/** 保存识别方式（写入失败会抛错，由调用方提示用户，避免静默丢失） */
export async function saveVoiceMode(mode: VoiceMode): Promise<void> {
  await AsyncStorage.setItem(MODE_KEY, mode);
  prefsSnapshot = { ...prefsSnapshot, mode };
}

export async function saveCloudConfigId(id: string | null): Promise<void> {
  if (id) await AsyncStorage.setItem(CONFIG_KEY, id).catch(() => {});
  else await AsyncStorage.removeItem(CONFIG_KEY).catch(() => {});
  prefsSnapshot = { ...prefsSnapshot, cloudConfigId: id };
}

/** 保存 App 本地识别引擎（SenseVoice / TinyASR）；写入失败抛错由调用方提示 */
export async function saveLocalVoiceModel(model: LocalVoiceModelType): Promise<void> {
  await AsyncStorage.setItem(LOCAL_MODEL_KEY, model);
  prefsSnapshot = { ...prefsSnapshot, localModel: model };
}

// ── 启用开关（轻量外部 store + AsyncStorage，供 useSyncExternalStore 订阅） ──
let enabledSnapshot = true;
const enabledListeners = new Set<() => void>();

function emitEnabled(next: boolean): void {
  if (enabledSnapshot === next) return;
  enabledSnapshot = next;
  enabledListeners.forEach((listener) => {
    try { listener(); } catch { /* ignore */ }
  });
}

export function getVoiceEnabledSnapshot(): boolean {
  return enabledSnapshot;
}

export function subscribeVoiceEnabled(listener: () => void): () => void {
  enabledListeners.add(listener);
  return () => { enabledListeners.delete(listener); };
}

/** 从本地存储同步启用状态（进入输入框/设置页时调用） */
export async function refreshVoiceEnabled(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(ENABLED_KEY);
    const enabled = raw !== 'false';
    emitEnabled(enabled);
    prefsSnapshot = { ...prefsSnapshot, enabled };
  } catch { /* 读取失败保持当前值 */ }
  return enabledSnapshot;
}

/** 保存启用状态（写入失败会抛错，由调用方提示用户） */
export async function saveVoiceEnabled(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(ENABLED_KEY, enabled ? 'true' : 'false');
  emitEnabled(enabled);
  prefsSnapshot = { ...prefsSnapshot, enabled };
}
