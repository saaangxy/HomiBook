import type { AvatarProfile, Live2DAvatarConfig } from '@/services/live2d';

/**
 * 形象配置快照：每个模型/精灵图包各自保存一份外观与动作配置。
 * 切换形象时把当前设置存回旧形象、套用新形象的快照（没有则用默认值），
 * 顶层字段始终等于「当前形象」的配置，渲染端（桌宠）不用感知 profiles。
 */

/** 未保存过配置时的默认值（与 Web 端一致） */
export const EMPTY_AVATAR_CONFIG: Live2DAvatarConfig = {
  kind: 'live2d',
  enabled: false,
  modelId: null,
  modelName: '',
  version: '',
  entry: '',
  size: 160,
  modelScale: 100,
  aspect: 100,
  offsetY: 0,
  offsetX: 0,
  interactionTexts: [],
  packId: null,
  packName: '',
  packEntry: '',
  spriteVersionNumber: 1,
  frameInterval: 140,
  lookDirection: true,
  activityMode: 'fixed',
  activityTravel: 'step',
  activitySpeed: 1,
  activityScope: 'bottom',
  activityScale: 1,
  tuckRatio: 66,
  tuckAngle: 24,
  activityFrequency: 1,
  activityMoveChance: 90,
  activityHopChance: 45,
  activityStepOffChance: 25,
  voiceVolume: 'medium',
  voiceTone: '',
  aiContextLines: false,
  calibLeft: 0,
  calibRight: 100,
  calibTop: 0,
  calibBottom: 100,
  calibFoot: 100,
  calibOffsetX: 0,
  calibOffsetY: 0,
  avatarNames: {},
  actionMap: {},
  profiles: {},
};

/** 新形象第一次被选中时的默认配置 */
export const DEFAULT_AVATAR_PROFILE: AvatarProfile = {
  size: 160,
  modelScale: 100,
  aspect: 100,
  offsetX: 0,
  offsetY: 0,
  frameInterval: 140,
  lookDirection: true,
  activityMode: 'fixed',
  activityTravel: 'step',
  activitySpeed: 1,
  activityScope: 'bottom',
  activityScale: 1,
  tuckRatio: 66,
  tuckAngle: 24,
  activityFrequency: 1,
  activityMoveChance: 90,
  activityHopChance: 45,
  activityStepOffChance: 25,
  voiceVolume: 'medium',
  voiceTone: '',
  aiContextLines: false,
  calibLeft: 0,
  calibRight: 100,
  calibTop: 0,
  calibBottom: 100,
  calibFoot: 100,
  calibOffsetX: 0,
  calibOffsetY: 0,
  actionMap: {},
  interactionTexts: [],
};

/** profile 覆盖的字段 */
const PROFILE_FIELDS = [
  'size', 'modelScale', 'aspect', 'offsetX', 'offsetY', 'frameInterval', 'lookDirection',
  'activityMode', 'activityTravel', 'activitySpeed', 'activityScope', 'activityScale', 'tuckRatio', 'tuckAngle',
  'activityFrequency', 'activityMoveChance', 'activityHopChance', 'activityStepOffChance',
  'voiceVolume', 'voiceTone', 'aiContextLines',
  'calibLeft', 'calibRight', 'calibTop', 'calibBottom', 'calibFoot', 'calibOffsetX', 'calibOffsetY',
  'actionMap', 'interactionTexts',
] as const;

/** 形象配置快照的 key：live2d:builtin:xxx / petx:uuid */
export function avatarProfileKey(kind: 'live2d' | 'petx', id: string | null | undefined): string {
  return id ? `${kind}:${id}` : '';
}

/** 把当前配置里的外观/动作字段抽成快照 */
export function snapshotAvatarProfile(config: Live2DAvatarConfig): AvatarProfile {
  const out = {} as Record<(typeof PROFILE_FIELDS)[number], unknown>;
  for (const key of PROFILE_FIELDS) out[key] = config[key];
  return out as unknown as AvatarProfile;
}

/** 用快照覆盖配置里的外观/动作字段 */
export function applyAvatarProfile(config: Live2DAvatarConfig, profile: AvatarProfile): Live2DAvatarConfig {
  return { ...config, ...profile };
}

/** 保存前把当前设置写回「当前形象」的快照，保证下次切回来能恢复 */
export function syncActiveProfile(config: Live2DAvatarConfig): Live2DAvatarConfig {
  const key = avatarProfileKey(
    config.kind,
    config.kind === 'petx' ? config.packId : config.modelId,
  );
  if (!key) return config;
  return {
    ...config,
    profiles: { ...config.profiles, [key]: snapshotAvatarProfile(config) },
  };
}

/** 选择形象时的目标（Live2D 模型或精灵图包） */
export interface AvatarTarget {
  kind: 'live2d' | 'petx';
  modelId?: string | null;
  modelName?: string;
  version?: Live2DAvatarConfig['version'];
  entry?: string;
  packId?: string | null;
  packName?: string;
  packEntry?: string;
  spriteVersionNumber?: 1 | 2;
}

/**
 * 生成改名补丁：传空或与原名一致时清除自定义名称；
 * 若改的是当前选中形象，同步更新 modelName/packName（供助手名称与台词使用）。
 */
export function renameAvatarPatch(
  config: Live2DAvatarConfig,
  kind: 'live2d' | 'petx',
  id: string,
  value: string,
  fallback: string,
): Partial<Live2DAvatarConfig> {
  const trimmed = value.trim().slice(0, 60);
  const next = { ...config.avatarNames };
  if (trimmed && trimmed !== fallback.trim()) next[id] = trimmed;
  else delete next[id];
  const patch: Partial<Live2DAvatarConfig> = { avatarNames: next };
  const selected = kind === 'live2d' ? config.modelId === id : config.packId === id;
  if (selected) {
    if (kind === 'live2d') patch.modelName = trimmed || fallback;
    else patch.packName = trimmed || fallback;
  }
  return patch;
}

/** 切换形象：回存旧形象快照 + 套用新形象快照（没有则用默认值） */
export function selectAvatar(config: Live2DAvatarConfig, target: AvatarTarget): Live2DAvatarConfig {
  const currentKey = avatarProfileKey(
    config.kind,
    config.kind === 'petx' ? config.packId : config.modelId,
  );
  const nextKey = avatarProfileKey(
    target.kind,
    target.kind === 'petx' ? target.packId ?? null : target.modelId ?? null,
  );
  const profiles = { ...config.profiles };
  if (currentKey) profiles[currentKey] = snapshotAvatarProfile(config);
  const merged: Live2DAvatarConfig = { ...config, ...target, profiles };
  if (!nextKey || nextKey === currentKey) return merged;
  return applyAvatarProfile(merged, profiles[nextKey] ?? DEFAULT_AVATAR_PROFILE);
}
