import { getBaseUrl, http, uploadFileNative } from './http';

/**
 * Live2D 桌宠配置（与 Web 端共用后端）。
 *
 * 移动端不打包 Core：
 *   · 内置模型：/live2d/models/{entry}（随部署者的前端一起发布）
 *   · 用户模型：/api/live2d/assets/{userId}/{modelId}/{entry}
 *   · 运行库：/api/live2d/core/file/{kind}（由管理员安装到部署者服务器）
 * 配置、模型上传、运行库安装都与 Web 端走同一套接口。
 */

export type Live2DVersion = 'cubism2' | 'cubism4';

/** 角色台词语气预设（与 Web 端一致） */
export const AI_PET_VOICE_TONES = [
  '元气', '温柔', '沉稳', '俏皮', '冷淡', '傲娇',
  '慵懒', '毒舌', '治愈', '中二',
] as const;

/** 未配置角色台词时的默认兜底短句（与 Web 端一致） */
export const AI_PET_INTERACTION_DEFAULTS = [
  '别戳啦，我在认真记账～',
  '今天也要好好记账哦',
  '有需要随时叫我',
  '要不要看看这个月的花销？',
  '一起攒钱吧！',
];

/** 角色台词最长条数与单条长度（与 Web 端一致） */
export const AI_PET_INTERACTION_MAX_COUNT = 20;
export const AI_PET_INTERACTION_MAX_LENGTH = 50;

/** AI 角色台词 / 语境台词请求 */
export interface AvatarLineContext {
  kind?: string;
  title: string;
  summary?: string;
  scene?: 'landing' | 'interact';
}

export interface AvatarLinesPayload {
  name: string;
  description?: string;
  kind?: 'live2d' | 'petx';
  tone?: string;
  prompt?: string;
  count?: number;
  context?: AvatarLineContext;
}

export interface Live2DAvatarConfig {
  /** 形象类型：petx = 精灵图形象；缺省按 live2d 处理（兼容旧配置） */
  kind: 'live2d' | 'petx';
  enabled: boolean;
  modelId: string | null;
  modelName: string;
  version: Live2DVersion | '';
  entry: string;
  size: number;
  modelScale: number;
  aspect: number;
  offsetY: number;
  offsetX: number;
  interactionTexts: string[];
  /** PetX 形象包（builtin:xxx 或上传包 uuid）；与 Live2D 选择互不影响 */
  packId: string | null;
  packName: string;
  /** 精灵图在包目录内的相对路径（随配置存，渲染时不必再拉包列表） */
  packEntry: string;
  spriteVersionNumber: 1 | 2;
  frameInterval: number;
  lookDirection: boolean;
  /** free = 自主活动；fixed = 固定在角落；mouse = 跟随鼠标（Web）；action = 走向最后操作位置 */
  activityMode: 'free' | 'fixed' | 'mouse' | 'action';
  /** 目标移动方式：step = 逐个跳跃；teleport = 传送 */
  activityTravel: 'step' | 'teleport';
  activitySpeed: number;
  activityScope: 'screen' | 'bottom';
  activityScale: number;
  /** 贴边隐藏比例（0~100%）与倾斜角度（0~60°） */
  tuckRatio: number;
  tuckAngle: number;
  activityFrequency: number;
  activityMoveChance: number;
  activityHopChance: number;
  activityStepOffChance: number;
  /** 话量（说话频率） */
  voiceVolume: 'off' | 'low' | 'medium' | 'high';
  voiceTone: string;
  /** 是否允许站在页面元素上时调用 AI 生成语境台词 */
  aiContextLines: boolean;
  calibLeft: number;
  calibRight: number;
  calibTop: number;
  calibBottom: number;
  calibFoot: number;
  calibOffsetX: number;
  calibOffsetY: number;
  /** 模型/形象的账号自定义名称（key = modelId / packId；留空表示恢复原名） */
  avatarNames: Record<string, string>;
  /** 事件 → 动作绑定（PetX: 动作行；Live2D: 动作组名） */
  actionMap: Record<string, string>;
  /**
   * 每个形象各自的配置快照（key = `${kind}:${modelId|packId}`）。
   * 顶层字段始终是「当前形象」的配置，渲染端不用关心 profile。
   */
  profiles: Record<string, AvatarProfile>;
}

/** 单个形象的外观/动作配置：高度、缩放、位置、活动、校准、动作绑定 */
export interface AvatarProfile {
  size: number;
  modelScale: number;
  aspect: number;
  offsetX: number;
  offsetY: number;
  frameInterval: number;
  lookDirection: boolean;
  activityMode: 'free' | 'fixed' | 'mouse' | 'action';
  activityTravel: 'step' | 'teleport';
  activitySpeed: number;
  activityScope: 'screen' | 'bottom';
  activityScale: number;
  /** 贴边隐藏比例（0~100%）与倾斜角度（0~60°） */
  tuckRatio: number;
  tuckAngle: number;
  activityFrequency: number;
  activityMoveChance: number;
  activityHopChance: number;
  activityStepOffChance: number;
  /** 话量（说话频率） */
  voiceVolume: 'off' | 'low' | 'medium' | 'high';
  voiceTone: string;
  /** 是否允许站在页面元素上时调用 AI 生成语境台词 */
  aiContextLines: boolean;
  calibLeft: number;
  calibRight: number;
  calibTop: number;
  calibBottom: number;
  calibFoot: number;
  calibOffsetX: number;
  calibOffsetY: number;
  actionMap: Record<string, string>;
  /** 右键互动文本（随形象保存；缺省/空数组表示沿用通用默认值） */
  interactionTexts?: string[];
}

export interface Live2DCoreEntry {
  installed: boolean;
  size: number;
  updatedAt: string;
}

export interface Live2DModelVariant {
  name: string;
  entry: string;
}

export interface Live2DModelInfo {
  /** 内置模型带 `builtin:` 前缀，上传模型是 UUID */
  id: string;
  name: string;
  version: Live2DVersion;
  entry: string;
  variants: Live2DModelVariant[];
  size: number;
  createdAt: string;
}

export interface Live2DCoreStatus {
  cubism2: Live2DCoreEntry;
  cubism4: Live2DCoreEntry;
}

const BUILTIN_MODEL_PREFIX = 'builtin:';

export function fetchLive2DAvatarConfig() {
  return http.get<{ config: Live2DAvatarConfig | null }>('/api/live2d/config');
}

export function fetchLive2DCoreStatus() {
  return http.get<{ core: Live2DCoreStatus }>('/api/live2d/core/status');
}

/** 保存当前账号的形象配置（名称/模型/尺寸/偏移/互动文本） */
export function saveLive2DAvatarConfig(config: Live2DAvatarConfig) {
  return http.put<{ success: boolean; config: Live2DAvatarConfig }>('/api/live2d/config', config);
}

/** 是否允许用户上传模型（后端运行时开关） */
export function fetchLive2DUploadStatus() {
  return http.get<{ enabled: boolean }>('/api/live2d/upload-status');
}

/** 当前账号上传的模型列表（上传开关关闭时后端返回空数组） */
export function fetchLive2DModels() {
  return http.get<{ models: Live2DModelInfo[] }>('/api/live2d/models');
}

/** 上传模型压缩包（zip） */
export function uploadLive2DModel(fileUri: string) {
  return uploadFileNative<{ model: Live2DModelInfo; warnings?: string[] }>(
    `${getBaseUrl()}/api/live2d/models`,
    fileUri,
    'application/zip',
  );
}

export function deleteLive2DModel(id: string) {
  return http.delete<{ success: boolean }>(`/api/live2d/models/${encodeURIComponent(id)}`);
}

/** 管理员安装运行库到部署服务器 */
export function uploadLive2DCore(kind: Live2DVersion, fileUri: string) {
  return uploadFileNative<{ success: boolean }>(
    `${getBaseUrl()}/api/live2d/core/${kind}`,
    fileUri,
    'application/javascript',
  );
}

export function deleteLive2DCore(kind: Live2DVersion) {
  return http.delete<{ success: boolean }>(`/api/live2d/core/${kind}`);
}

/** 让 AI 根据角色形象 / 页面上下文生成角色台词 */
export function generateAvatarLines(payload: AvatarLinesPayload) {
  return http.post<{ lines: string[] }>('/api/live2d/avatar-lines', payload);
}

/** 内置默认模型兜底（服务端静态清单不可用或为空时使用，与前端发布包保持一致） */
const BUILTIN_MODELS_FALLBACK: Live2DModelInfo[] = [
  {
    id: 'builtin:hijiki',
    name: 'Hijiki（ひじき）',
    version: 'cubism2',
    entry: 'hijiki/hijiki.model.json',
    variants: [{ name: '默认', entry: 'hijiki/hijiki.model.json' }],
    size: 0,
    createdAt: '',
  },
];

/** 内置模型清单：随前端发布，直接从部署站点读取并补上 `builtin:` 前缀；读取失败时回退内置默认清单 */
export async function fetchBuiltinModels(): Promise<Live2DModelInfo[]> {
  if (!getBaseUrl()) return BUILTIN_MODELS_FALLBACK;
  try {
    const raw = await http.get<unknown>('/live2d/models/models.json');
    if (!Array.isArray(raw)) return BUILTIN_MODELS_FALLBACK;
    const models: Live2DModelInfo[] = [];
    for (const item of raw as Record<string, unknown>[]) {
      if (!item || typeof item !== 'object') continue;
      const id = typeof item.id === 'string' ? item.id : '';
      const entry = typeof item.entry === 'string' ? item.entry : '';
      const version = item.version === 'cubism2' || item.version === 'cubism4' ? item.version : null;
      if (!id || !entry || !version) continue;
      const variants = Array.isArray(item.variants)
        ? (item.variants as { name?: unknown; entry?: unknown }[])
            .filter((v) => v && typeof v.entry === 'string')
            .map((v) => ({ name: String(v.name || v.entry), entry: String(v.entry) }))
        : [];
      models.push({
        id: `${BUILTIN_MODEL_PREFIX}${id}`,
        name: typeof item.name === 'string' && item.name ? item.name : id,
        version,
        entry,
        variants: variants.length > 0 ? variants : [{ name: '默认', entry }],
        size: 0,
        createdAt: '',
      });
    }
    return models.length > 0 ? models : BUILTIN_MODELS_FALLBACK;
  } catch {
    return BUILTIN_MODELS_FALLBACK;
  }
}

/** 模型/形象展示名：优先使用账号自定义名称，否则用原名 */
export function avatarDisplayName(
  id: string | null | undefined,
  fallback: string,
  names?: Record<string, string>,
): string {
  const custom = id ? names?.[id]?.trim() : '';
  return custom || fallback;
}

export function isBuiltinModelId(modelId: string | null | undefined): boolean {
  return !!modelId && modelId.startsWith(BUILTIN_MODEL_PREFIX);
}

/** 根据模型版本决定需要哪个 Core；旧配置没有 version 时按入口后缀推断 */
export function coreKindForModel(version: Live2DVersion | '', entry: string): Live2DVersion {
  if (version === 'cubism2' || version === 'cubism4') return version;
  return entry.toLowerCase().endsWith('.model3.json') ? 'cubism4' : 'cubism2';
}

function encodeEntry(entry: string): string {
  return entry
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/** 模型入口的完整 URL；没有可用路径时返回 null */
export function buildModelUrl(userId: string | null, config: Live2DAvatarConfig): string | null {
  const base = getBaseUrl();
  if (!base || !config.modelId || !config.entry) return null
  if (isBuiltinModelId(config.modelId)) {
    return `${base}/live2d/models/${encodeEntry(config.entry)}`
  }
  if (!userId) return null
  return `${base}/api/live2d/assets/${encodeURIComponent(userId)}/${encodeURIComponent(
    config.modelId,
  )}/${encodeEntry(config.entry)}`
}

/** 内置模型同目录下的静态预览图；用户上传的模型没有随包预览 */
export function buildBuiltinPreviewUrl(config: Live2DAvatarConfig): string | null {
  return builtinModelPreviewUrl(config.modelId, config.entry)
}

/** 内置模型的静态预览图（形象卡片/兜底图共用） */
export function builtinModelPreviewUrl(modelId: string | null, entry: string): string | null {
  const base = getBaseUrl();
  if (!base || !isBuiltinModelId(modelId) || !entry) return null
  const dir = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : ''
  const file = dir ? `${dir}/preview.png` : 'preview.png'
  return `${base}/live2d/models/${encodeEntry(file)}`
}
