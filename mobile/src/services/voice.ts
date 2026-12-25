import AsyncStorage from '@react-native-async-storage/async-storage';
import { getBaseUrl, http, uploadFileNative } from './http';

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

  // 服务器端离线模型：状态 / 下载 / 停止 / 卸载
  fetchServerModelStatus: () => http.get<VoiceModelStatus>(`${BASE}/server-model`),
  startServerModelDownload: () => http.post<VoiceModelStatus>(`${BASE}/server-model/download`, {}),
  stopServerModelDownload: () => http.post<VoiceModelStatus>(`${BASE}/server-model/stop`, {}),
  uninstallServerModel: () => http.delete<VoiceModelStatus>(`${BASE}/server-model`),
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

export interface VoicePrefs {
  mode: VoiceMode;
  cloudConfigId: string | null;
}

export async function readVoicePrefs(): Promise<VoicePrefs> {
  try {
    const [mode, cloudConfigId] = await Promise.all([
      AsyncStorage.getItem(MODE_KEY),
      AsyncStorage.getItem(CONFIG_KEY),
    ]);
    return {
      mode: mode === 'cloud' || mode === 'server' || mode === 'local' ? mode : 'server',
      cloudConfigId: cloudConfigId || null,
    };
  } catch {
    return { mode: 'server', cloudConfigId: null };
  }
}

export async function saveVoiceMode(mode: VoiceMode): Promise<void> {
  await AsyncStorage.setItem(MODE_KEY, mode).catch(() => {});
}

export async function saveCloudConfigId(id: string | null): Promise<void> {
  if (id) await AsyncStorage.setItem(CONFIG_KEY, id).catch(() => {});
  else await AsyncStorage.removeItem(CONFIG_KEY).catch(() => {});
}
