import { useEffect, useMemo, useState } from 'react';
import { AppState, useWindowDimensions } from 'react-native';
import { useAuth } from '@/stores/auth';
import { getBaseUrl } from '@/services/http';
import { BUILTIN_PET_ASSET_VERSION, isBuiltinPackId } from '@/services/petx';
import {
  avatarDisplayName,
  buildBuiltinPreviewUrl,
  buildModelUrl,
  coreKindForModel,
  fetchLive2DCoreStatus,
  fetchLive2DAvatarConfig,
  type Live2DAvatarConfig,
  type Live2DCoreStatus,
} from '@/services/live2d';

/** Live2D 渲染所需的最小状态（Live2DPet 组件用） */
export interface Live2DPetState {
  /** 是否配置了可展示的形象（已启用且有可用模型） */
  active: boolean;
  /** 可动模型的 WebView 地址；缺少运行库时为 null */
  webUrl: string | null;
  /** 缺少运行库时的静态兜底（只有内置模型有） */
  staticUrl: string | null;
  /** 建议展示尺寸（dp） */
  size: number;
  /** 缓存标识：模型或配置变化时改变，用来刷新静态图缓存与 WebView */
  cacheKey: string;
}

/** 形象状态：Live2D 与 PetX 两套渲染共用一个入口 */
export interface AiPetState extends Live2DPetState {
  /** 形象类型：petx = 精灵图；live2d = WebView 模型 */
  kind: 'live2d' | 'petx';
  /** PetX 精灵图地址 */
  spriteUrl: string | null;
  /** 精灵图版本：1 = 8×9，2 = 8×11 */
  spriteVersionNumber: 1 | 2;
  /** 每帧停留毫秒 */
  frameInterval: number;
  // ── PetX 自主活动 ──
  activityMode: 'free' | 'fixed' | 'mouse' | 'action';
  activityTravel: 'step' | 'teleport';
  activitySpeed: number;
  activityScope: 'screen' | 'bottom';
  activityScale: number;
  /** 贴边隐藏比例（0~100%）与倾斜角度（0~60°） */
  tuckRatio: number;
  tuckAngle: number;
  /** 行动频率倍率（0.25~3）：越大停顿越短 */
  activityFrequency: number;
  /** 每次决定下一步时开始行动的概率（0~100） */
  activityMoveChance: number;
  /** 跳到更高/附近位置的概率（0~100） */
  activityHopChance: number;
  /** 走出边缘掉落的概率（0~100） */
  activityStepOffChance: number;
  /** 精灵图校准：帧内裁剪边界与偏移（与 Web 端一致） */
  calibLeft: number;
  calibRight: number;
  calibTop: number;
  calibBottom: number;
  calibFoot: number;
  calibOffsetX: number;
  calibOffsetY: number;
  /** 角色台词语气、话量与台词 */
  voiceVolume: 'off' | 'low' | 'medium' | 'high';
  voiceTone: string;
  /** 是否允许结合页面上下文调用 AI 生成台词 */
  aiContextLines: boolean;
  interactionTexts: string[];
  /** 当前形象标识（用于台词缓存隔离） */
  avatarId: string;
  avatarName: string;
  avatarKey: string;
  /** 事件 → 动作绑定（PetX: 动作行；Live2D: 动作组名） */
  actionMap: Record<string, string>;
}

const INACTIVE: AiPetState = {
  kind: 'live2d',
  active: false,
  webUrl: null,
  staticUrl: null,
  spriteUrl: null,
  spriteVersionNumber: 1,
  frameInterval: 140,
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
  calibLeft: 0,
  calibRight: 100,
  calibTop: 0,
  calibBottom: 100,
  calibFoot: 100,
  calibOffsetX: 0,
  calibOffsetY: 0,
  voiceVolume: 'medium',
  voiceTone: '',
  aiContextLines: false,
  interactionTexts: [],
  avatarId: '',
  avatarName: '',
  avatarKey: '',
  actionMap: {},
  size: 0,
  cacheKey: '',
};

const refreshListeners = new Set<() => void>();

/**
 * 通知所有在用形象的地方重新拉取配置（切换模型、回到前台、保存设置后调用）。
 * 配置是按账号存在后端的，本地没有任何缓存，重新拉取即可拿到最新形象。
 */
export function refreshLive2DAvatar() {
  for (const listener of refreshListeners) listener();
}

/** 桌宠尺寸（dp）：下限 72；上限按屏幕宽度收，最多 360，避免把整屏盖住 */
export function petSizeBounds(viewportWidth: number) {
  return {
    min: 72,
    max: Math.max(140, Math.min(360, Math.round(viewportWidth * 0.8))),
  };
}

function encodePath(rel: string): string {
  return rel
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

/**
 * 由配置（+ 运行库状态）拼出渲染所需的最小状态。
 * 桌宠与形象工作室的预览共用：工作室传草稿并 forceActive，保证未启用也能预览。
 */
export function buildAiPetState(
  config: Live2DAvatarConfig | null,
  core: Live2DCoreStatus | null,
  userId: string | null,
  viewportWidth: number,
  revision = 0,
  forceActive = false,
): AiPetState {
  if (!userId) return INACTIVE;
  if (!config?.enabled && !forceActive) return INACTIVE;
  const base = getBaseUrl();
  if (!modelBaseReady(base)) return INACTIVE;
  if (!config) return INACTIVE;

  const sizeBounds = petSizeBounds(viewportWidth);
  const size = Math.round(
    Math.max(sizeBounds.min, Math.min(sizeBounds.max, config.size || 160)),
  );
  const avatarId = (config.kind === 'petx' ? config.packId : config.modelId) ?? '';
  const avatarName = avatarDisplayName(
    avatarId,
    (config.kind === 'petx' ? config.packName : config.modelName) || '',
    config.avatarNames,
  );
  /** 外观/校准/台词相关字段：PetX 与 Live2D 共用 */
  const shared = {
    tuckRatio: typeof config.tuckRatio === 'number' ? config.tuckRatio : 66,
    tuckAngle: typeof config.tuckAngle === 'number' ? config.tuckAngle : 24,
    calibLeft: typeof config.calibLeft === 'number' ? config.calibLeft : 0,
    calibRight: typeof config.calibRight === 'number' ? config.calibRight : 100,
    calibTop: typeof config.calibTop === 'number' ? config.calibTop : 0,
    calibBottom: typeof config.calibBottom === 'number' ? config.calibBottom : 100,
    calibFoot: typeof config.calibFoot === 'number' ? config.calibFoot : 100,
    calibOffsetX: typeof config.calibOffsetX === 'number' ? config.calibOffsetX : 0,
    calibOffsetY: typeof config.calibOffsetY === 'number' ? config.calibOffsetY : 0,
    voiceVolume: config.voiceVolume ?? 'medium',
    voiceTone: config.voiceTone ?? '',
    aiContextLines: config.aiContextLines === true,
    interactionTexts: Array.isArray(config.interactionTexts) ? config.interactionTexts : [],
    avatarId,
    avatarName,
    avatarKey: `${config.kind}:${avatarId}:${avatarName}:${config.voiceTone ?? ''}`,
    size,
  } as const;

  // ── PetX 精灵图：不需要运行库，直接按包 id + 相对路径拼资源地址 ──
  if (config.kind === 'petx') {
    if (!config.packId || !config.packEntry) return INACTIVE;
    const spriteUrl = isBuiltinPackId(config.packId)
      ? `${base}/pets/${encodePath(config.packEntry)}?v=${BUILTIN_PET_ASSET_VERSION}`
      : `${base}/api/petx/assets/${encodeURIComponent(userId)}/${encodeURIComponent(
          config.packId,
        )}/${encodePath(config.packEntry)}`;
    return {
      ...shared,
      kind: 'petx' as const,
      active: true,
      webUrl: null,
      staticUrl: null,
      spriteUrl,
      spriteVersionNumber: config.spriteVersionNumber === 2 ? 2 : 1,
      frameInterval: config.frameInterval || 140,
      activityMode:
        config.activityMode === 'free' || config.activityMode === 'mouse' || config.activityMode === 'action'
          ? config.activityMode
          : 'fixed',
      activityTravel: config.activityTravel === 'teleport' ? 'teleport' : 'step',
      activitySpeed: config.activitySpeed || 1,
      activityScope: config.activityScope === 'screen' ? 'screen' : 'bottom',
      activityScale: config.activityScale || 1,
      activityFrequency: config.activityFrequency || 1,
      activityMoveChance:
        typeof config.activityMoveChance === 'number' ? config.activityMoveChance : 90,
      activityHopChance:
        typeof config.activityHopChance === 'number' ? config.activityHopChance : 45,
      activityStepOffChance:
        typeof config.activityStepOffChance === 'number' ? config.activityStepOffChance : 25,
      actionMap: config.actionMap ?? {},
      cacheKey: `petx:${config.packId}:${config.packEntry}:${revision}`,
    };
  }

  // ── Live2D：需要对应版本的 Core，缺失时降级为静态图 ──
  if (!config.modelId || !config.entry) return INACTIVE;
  const modelUrl = buildModelUrl(userId, config);
  if (!modelUrl) return INACTIVE;

  const kind = coreKindForModel(config.version, config.entry);
  // 内置模型随包带 preview.png：缺运行库、或 WebView 迟迟不就绪时都用它兜底。
  // 用户上传的模型没有预览，返回 null。
  const previewUrl = buildBuiltinPreviewUrl(config);
  const cacheKey = `${config.modelId}:${config.entry}:${revision}`;

  if (core?.[kind]?.installed) {
    // 不用 URLSearchParams：部分 RN/Hermes 环境没有完整实现
    const query = [
      `model=${encodeURIComponent(modelUrl)}`,
      `kind=${kind}`,
      `scale=${encodeURIComponent(String(config.modelScale))}`,
      `aspect=${encodeURIComponent(String(config.aspect))}`,
      `ox=${encodeURIComponent(String(config.offsetX))}`,
      `oy=${encodeURIComponent(String(config.offsetY))}`,
    ].join('&');
    return {
      ...shared,
      kind: 'live2d' as const,
      active: true,
      webUrl: `${base}/live2d-pet.html?${query}`,
      staticUrl: previewUrl,
      spriteUrl: null,
      spriteVersionNumber: 1 as const,
      frameInterval: config.frameInterval || 140,
      activityMode: 'fixed' as const,
      activityTravel: 'step' as const,
      activitySpeed: 1,
      activityScope: 'bottom' as const,
      activityScale: 1,
      activityFrequency: 1,
      activityMoveChance: 90,
      activityHopChance: 0,
      activityStepOffChance: 0,
      actionMap: config.actionMap ?? {},
      cacheKey,
    };
  }

  // 缺少运行库：内置模型用打包的静态预览，用户模型没有预览则不展示
  return {
    ...shared,
    kind: 'live2d' as const,
    active: true,
    webUrl: null,
    staticUrl: previewUrl,
    spriteUrl: null,
    spriteVersionNumber: 1 as const,
    frameInterval: config.frameInterval || 140,
    activityMode: 'fixed' as const,
    activityTravel: 'step' as const,
    activitySpeed: 1,
    activityScope: 'bottom' as const,
    activityScale: 1,
    activityFrequency: 1,
    activityMoveChance: 90,
    activityHopChance: 0,
    activityStepOffChance: 0,
    actionMap: config.actionMap ?? {},
    cacheKey,
  };
}

/**
 * 读取当前账号的形象配置（Live2D 模型或 PetX 精灵图包）与部署服务器的运行库状态。
 * 形象配置由 Web 端/工作室保存，移动端桌宠只负责展示。
 */
export function useLive2DAvatar(): AiPetState {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const { width: viewportWidth } = useWindowDimensions();
  const [config, setConfig] = useState<Live2DAvatarConfig | null>(null);
  const [core, setCore] = useState<Live2DCoreStatus | null>(null);
  /** 每成功拉取一次配置就 +1：让静态图 URL / WebView 跟着换 key，绕开图片与页面缓存 */
  const [revision, setRevision] = useState(0);
  const [refreshTick, setRefreshTick] = useState(0);

  // 外部触发刷新（切换模型、App 回到前台、保存设置后）
  useEffect(() => {
    const listener = () => setRefreshTick((v) => v + 1);
    refreshListeners.add(listener);
    return () => {
      refreshListeners.delete(listener);
    };
  }, []);

  // 回到前台时重新拉取：用户在 Web 端或其他页面换了模型，回来立刻生效
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refreshLive2DAvatar();
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    let alive = true;
    if (!userId) return;
    void Promise.all([
      fetchLive2DAvatarConfig()
        .then((res) => res.config)
        .catch(() => null),
      fetchLive2DCoreStatus()
        .then((res) => res.core)
        .catch(() => null),
    ]).then(([cfg, coreStatus]) => {
      if (!alive) return;
      setConfig(cfg);
      setCore(coreStatus);
      setRevision((v) => v + 1);
    });
    return () => {
      alive = false;
    };
  }, [userId, refreshTick]);

  return useMemo(
    () => buildAiPetState(config, core, userId, viewportWidth, revision),
    [config, core, userId, revision, viewportWidth],
  );
}

/** 没有部署地址时无法拼资源地址 */
function modelBaseReady(base: string | null | undefined): base is string {
  return !!base;
}
