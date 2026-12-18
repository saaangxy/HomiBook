import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, TextInput, useWindowDimensions, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, ChevronLeft, Download, Maximize2, Minimize2, Pause, Play, Repeat, RotateCcw, Trash2 } from 'lucide-react-native';
import { alpha, useTheme } from '@/theme';
import { useAuth } from '@/stores/auth';
import { Screen } from '@/components/Screen';
import { Card } from '@/components/ui/Card';
import { Text } from '@/components/ui/Text';
import { Btn, Chips, ErrorText, Field, LabeledInput, Slider } from '@/components/settings/shared';
import { Live2DAvatarSettings } from '@/components/settings/Live2DAvatarSettings';
import { ConfirmProvider, useConfirm } from '@/components/chrome/ConfirmSheet';
import { FormSheet } from '@/components/chrome/FormSheet';
import { showToast } from '@/components/chrome/Toast';
import { PetXPet } from '@/components/chat/PetXPet';
import { PetAvatar } from '@/components/chat/PetAvatar';
import { buildAiPetState, petSizeBounds, refreshLive2DAvatar } from '@/hooks/useLive2DAvatar';
import {
  MOTION_BIND_MODE_LABEL, PET_ANIMATIONS, PET_ANIMATION_LABEL, PET_BIND_EVENTS,
  PET_BIND_EVENT_LABEL, PET_BIND_DEFAULT_ANIMATION, PET_BIND_DEFAULT_MOTION, PET_FRAME_RATIO,
  parseMotionBinding, pickBoundMotion, serializeMotionBinding,
  type MotionBindMode, type MotionBinding, type PetAction, type PetBindEvent, type PetState,
} from '@/lib/pet-animations';
import { loadModelMotions, type ModelMotion } from '@/lib/live2d-motions';
import {
  fetchBuiltinPacks, fetchPetxPacks, deletePetxPack, importPetxPack,
  fetchPetxMarket, importPetxMarketPack,
  toPack, uploadPetxPack,
  type PetxPack, type PetxMarketPet, type PetxMarketSourceId,
} from '@/services/petx';
import {
  AI_PET_INTERACTION_DEFAULTS, AI_PET_INTERACTION_MAX_COUNT, AI_PET_VOICE_TONES,
  avatarDisplayName, fetchLive2DAvatarConfig, fetchLive2DCoreStatus, generateAvatarLines,
  saveLive2DAvatarConfig,
  type Live2DAvatarConfig, type Live2DCoreStatus,
} from '@/services/live2d';
import { avatarProfileKey, selectAvatar, snapshotAvatarProfile, syncActiveProfile } from '@/lib/avatar-profiles';

/** 试播动作 → 助手状态（Live2D 只有四种状态动作，其余就近映射） */
const ACTION_STATE: Record<PetAction, PetState> = {
  idle: 'idle',
  thinking: 'thinking',
  streaming: 'streaming',
  confirming: 'confirming',
  waving: 'confirming',
  jumping: 'streaming',
  waiting: 'idle',
  failed: 'idle',
};

/** Live2D 常见动作组名：模型动作列表读取失败时兜底 */
const MOTION_PRESETS = ['Idle', 'idle', 'TapBody', 'tap_body', 'TapHead', 'tap_head', 'FlickHead', 'flick_head', 'Talk', 'talk', 'Speak', 'speak'];

type StudioTab = 'activity' | 'map' | 'appearance' | 'market';

const PETX_TABS: { key: StudioTab; label: string }[] = [
  { key: 'appearance', label: '外观' },
  { key: 'activity', label: '活动' },
  { key: 'map', label: '映射' },
  { key: 'market', label: '形象市场' },
];

/** 在线市场每页数量（与 Web 端一致） */
const MARKET_PAGE_SIZE = 24;

/** 在线市场来源（与后端 lib/petx-market.ts 一致） */
const MARKET_SOURCES: { id: PetxMarketSourceId; label: string }[] = [
  { id: 'openpets', label: 'OpenPets' },
  { id: 'codex', label: 'Codex Pets' },
  { id: 'codex-origin', label: 'Codex Pets（原站）' },
  { id: 'petdex', label: 'Petdex' },
];

const LIVE2D_TABS: { key: StudioTab; label: string }[] = [
  { key: 'appearance', label: '外观' },
  { key: 'map', label: '映射' },
];

/** 预览区边长（dp）：取模型大小上限，尺寸再大也不会被裁 */

/** 未保存过配置时的默认值（与 Web 端一致） */
const EMPTY_CONFIG: Live2DAvatarConfig = {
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

/** 校准字段（单位：帧内百分比） */
const CALIB_FIELDS = [
  { key: 'calibLeft', label: '左边界', min: 0, max: 100 },
  { key: 'calibRight', label: '右边界', min: 0, max: 100 },
  { key: 'calibTop', label: '上边界', min: 0, max: 100 },
  { key: 'calibBottom', label: '下边界', min: 0, max: 100 },
  { key: 'calibFoot', label: '脚底基线', min: 0, max: 100 },
  { key: 'calibOffsetX', label: '水平偏移', min: -100, max: 100 },
  { key: 'calibOffsetY', label: '垂直偏移', min: -100, max: 100 },
] as const;

type CalibKey = (typeof CALIB_FIELDS)[number]['key'];

/** PetX 模型大小/帧间隔（与 Web 端 stores/ai-avatar.ts 一致） */
const PET_SIZE_MIN = 40;
const PET_SIZE_MAX = 600;
const PET_SIZE_DEFAULT = 160;
const PET_FRAME_INTERVAL_MIN = 60;
const PET_FRAME_INTERVAL_MAX = 400;

function clampNumber(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** 用精灵图首帧做缩略图：容器裁剪 + 图片放大到 8 列 × 行数 */
function PackThumb({ pack, size = 44 }: { pack: PetxPack; size?: number }) {
  const rows = pack.spriteVersionNumber === 2 ? 11 : 9;
  const w = size;
  const h = size * PET_FRAME_RATIO;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ width: w, height: h, overflow: 'hidden', borderRadius: 6 }}>
        <Image
          source={{ uri: pack.url }}
          style={{ width: w * 8, height: h * rows, marginLeft: 0, marginTop: 0 }}
          resizeMode="stretch"
        />
      </View>
    </View>
  );
}

/** 在线市场卡片缩略图：有精灵图版本时按 8 列网格裁出第一帧 */
function MarketThumb({ pet }: { pet: PetxMarketPet }) {
  const [failed, setFailed] = useState(false);
  if (!pet.thumbnail || failed) {
    return <Text variant="muted" style={{ fontSize: 10 }}>无预览</Text>;
  }
  if (pet.spriteVersionNumber) {
    const rows = pet.spriteVersionNumber === 2 ? 11 : 9;
    const w = 52;
    const h = w * PET_FRAME_RATIO;
    return (
      <View style={{ width: w, height: h, overflow: 'hidden', borderRadius: 6 }}>
        <Image
          source={{ uri: pet.thumbnail }}
          style={{ width: w * 8, height: h * rows }}
          resizeMode="stretch"
          onError={() => setFailed(true)}
        />
      </View>
    );
  }
  return (
    <Image
      source={{ uri: pet.thumbnail }}
      style={{ width: 64, height: 72 }}
      resizeMode="contain"
      onError={() => setFailed(true)}
    />
  );
}

/**
 * 形象工作室（移动端）：类型切换 + 实时预览/动作试播 + 参数调整 + 形象市场。
 * 与 Web 端 /settings/avatar-studio 能力一致，配置走同一套接口；
 * 所有调整只改草稿，点「保存调整」才写回账号配置（桌宠才会切换）。
 */
function AvatarStudioContent() {
  const { colors } = useTheme();
  const router = useRouter();
  const confirm = useConfirm();
  const insets = useSafeAreaInsets();
  const { width: viewportWidth } = useWindowDimensions();
  const { user } = useAuth();
  const userId = user?.id ?? '';

  const [saved, setSaved] = useState<Live2DAvatarConfig | null>(null);
  const [draft, setDraft] = useState<Live2DAvatarConfig | null>(null);
  const [core, setCore] = useState<Live2DCoreStatus | null>(null);
  /** 当前 Live2D 模型 JSON 里真实存在的动作（映射页用） */
  const [modelMotions, setModelMotions] = useState<ModelMotion[]>([]);
  const [tab, setTab] = useState<StudioTab>('appearance');
  const [action, setAction] = useState<PetAction>('idle');
  /** 映射页试播：当前强制播放的动作（null = 跟随助手状态） */
  const [previewMotion, setPreviewMotion] = useState<string | null>(null);
  const [playing, setPlaying] = useState(true);
  /** 重播计数：精灵图靠换 key 重启动画 */
  const [playTick, setPlayTick] = useState(0);
  /** 映射页当前编辑的助手动作 */
  const [focusEvent, setFocusEvent] = useState<PetBindEvent>('idle');
  /** 映射页动作选择底部弹窗 */
  const [motionPickerOpen, setMotionPickerOpen] = useState(false);
  /** 顺序播放试播的游标 */
  const playCursor = useRef<Record<string, { index: number }>>({});
  const [packs, setPacks] = useState<PetxPack[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [saving, setSaving] = useState(false);
  /** 预览区放大 / 收起：默认收起（300dp），放大为模型大小上限 */
  const [previewExpanded, setPreviewExpanded] = useState(false);
  /** 预览是否显示校准光圈（与 Web 端一致，默认开启） */
  const [showGuides, setShowGuides] = useState(true);
  const [error, setError] = useState('');
  const [importUrl, setImportUrl] = useState('');
  /** 在线市场：来源 / 关键词 / 列表 / 分页 / 导入中 */
  const [marketSource, setMarketSource] = useState<PetxMarketSourceId>('openpets');
  const [marketQuery, setMarketQuery] = useState('');
  const [marketPets, setMarketPets] = useState<PetxMarketPet[]>([]);
  const [marketTotal, setMarketTotal] = useState(0);
  const [marketPage, setMarketPage] = useState(1);
  const [marketLoading, setMarketLoading] = useState(false);
  const [marketError, setMarketError] = useState('');
  const [marketImporting, setMarketImporting] = useState('');
  /** 角色台词编辑：原始文本、AI 提示词与生成状态 */
  const [linesText, setLinesText] = useState('');
  const [linePrompt, setLinePrompt] = useState('');
  const [generatingLines, setGeneratingLines] = useState(false);
  const [lineError, setLineError] = useState('');
  const linesKeyRef = useRef('');
  const sizeBounds = petSizeBounds(viewportWidth);
  /** 预览区放大时为模型大小上限，收起时为 300dp */
  const previewBox = previewExpanded ? sizeBounds.max : Math.min(300, sizeBounds.max);

  const load = useCallback(async () => {
    setError('');
    try {
      const [configRes, builtin, uploaded, coreRes] = await Promise.all([
        fetchLive2DAvatarConfig().catch(() => ({ config: null })),
        fetchBuiltinPacks(),
        fetchPetxPacks().then((r) => r.packs).catch(() => []),
        fetchLive2DCoreStatus().then((r) => r.core).catch(() => null),
      ]);
      const config = configRes.config ?? EMPTY_CONFIG;
      setSaved(config);
      setDraft(config);
      setPacks([...builtin, ...uploaded.map((row) => toPack(row, userId))]);
      setCore(coreRes);
    } catch (e) {
      setError(e instanceof Error ? e.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, [userId]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  /** 只刷新形象包列表，不重载草稿（上传/导入/删除后调用） */
  const reloadPacks = useCallback(async (): Promise<PetxPack[]> => {
    const [builtin, uploaded] = await Promise.all([
      fetchBuiltinPacks(),
      fetchPetxPacks().then((r) => r.packs).catch(() => []),
    ]);
    const merged = [...builtin, ...uploaded.map((row) => toPack(row, userId))];
    setPacks(merged);
    return merged;
  }, [userId]);

  const isPetx = draft?.kind === 'petx';
  const tabs = isPetx ? PETX_TABS : LIVE2D_TABS;

  /** 在线市场请求序号：快速切换来源/搜索时丢弃过期响应 */
  const marketReqRef = useRef(0);

  /** 在线市场：按页拉列表 */
  const loadMarket = async (source: PetxMarketSourceId, query: string, page = 1) => {
    const reqId = ++marketReqRef.current;
    setMarketLoading(true);
    setMarketError('');
    try {
      const res = await fetchPetxMarket(source, query.trim(), page, MARKET_PAGE_SIZE);
      if (reqId !== marketReqRef.current) return;
      setMarketPets(res.pets);
      setMarketTotal(res.total);
      setMarketPage(res.page || page);
    } catch (e) {
      if (reqId !== marketReqRef.current) return;
      setMarketPets([]);
      setMarketTotal(0);
      const msg = e instanceof Error ? e.message : '市场加载失败';
      setMarketError(msg);
      showToast(msg);
    } finally {
      if (reqId === marketReqRef.current) setMarketLoading(false);
    }
  };

  // 打开「形象市场」页签或切换来源时加载列表
  useEffect(() => {
    if (!isPetx || tab !== 'market') return;
    const timer = setTimeout(() => { void loadMarket(marketSource, ''); }, 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPetx, tab, marketSource]);

  // 读取当前 Live2D 模型定义的动作组：换模型后映射页自动换成该角色的动作
  useEffect(() => {
    let alive = true;
    if (!draft || isPetx || !draft.modelId || !draft.entry) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setModelMotions([]);
      return;
    }
    void loadModelMotions(draft, userId).then((list) => {
      if (alive) setModelMotions(list);
    });
    return () => {
      alive = false;
    };
  }, [draft, isPetx, userId]);

  // 换形象/切页签时清掉映射试播动作，避免预览停在旧动作上
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreviewMotion(null);
    setPlaying(true);
  }, [draft?.kind, draft?.packId, draft?.modelId, draft?.entry, tab]);

  /** 预览状态：直接由草稿拼出来（换模型/改参数立刻反映），未启用也能预览 */
  const previewState = useMemo(
    () => (draft ? buildAiPetState(draft, core, userId, viewportWidth, 0, true) : null),
    [draft, core, userId, viewportWidth],
  );

  /** 改草稿：切换到另一个 Live2D 模型时自动套用该模型已保存的外观/动作配置 */
  const patch = (value: Partial<Live2DAvatarConfig>) => {
    setDraft((prev) => {
      if (!prev) return prev;
      if (typeof value.modelId === 'string' && value.modelId && value.modelId !== prev.modelId) {
        return selectAvatar(prev, {
          kind: 'live2d',
          modelId: value.modelId,
          modelName: value.modelName,
          version: value.version,
          entry: value.entry,
        });
      }
      return { ...prev, ...value };
    });
  };

  /** 当前在用的形象 key（不是工作室正在编辑的那个） */
  const savedKey = saved ? avatarProfileKey(saved.kind, saved.kind === 'petx' ? saved.packId : saved.modelId) : '';
  /** 工作室正在编辑的形象 key */
  const draftKey = draft ? avatarProfileKey(draft.kind, draft.kind === 'petx' ? draft.packId : draft.modelId) : '';
  const editingActive = !!draftKey && draftKey === savedKey;

  const dirty = (() => {
    if (!saved || !draft) return false;
    if (!draftKey) return JSON.stringify(saved) !== JSON.stringify(draft);
    // 编辑的就是当前形象：整份比较；编辑其他形象：只比较该形象的快照
    if (editingActive) return JSON.stringify(saved) !== JSON.stringify(draft);
    return JSON.stringify(saved.profiles[draftKey] ?? null) !== JSON.stringify(snapshotAvatarProfile(draft));
  })();

  const currentPack = draft?.packId ? packs.find((p) => p.id === draft.packId) ?? null : null;

  /** 切换形象时同步台词编辑框，打字过程不被覆盖 */
  const linesKey = `${draft?.kind ?? ''}:${draft?.packId ?? ''}:${draft?.modelId ?? ''}`;
  useEffect(() => {
    if (!draft || linesKeyRef.current === linesKey) return;
    linesKeyRef.current = linesKey;
    setLinesText((draft.interactionTexts ?? []).join('\n'));
    setLinePrompt('');
    setLineError('');
  }, [draft, linesKey]);

  const handleGenerateLines = async () => {
    if (!draft) return;
    const name = isPetx
      ? draft.packId
        ? avatarDisplayName(draft.packId, currentPack?.displayName || draft.packName, draft.avatarNames) || '桌宠'
        : draft.packName || '桌宠'
      : avatarDisplayName(draft.modelId, draft.modelName, draft.avatarNames) || draft.modelId || '桌宠';
    setGeneratingLines(true);
    setLineError('');
    try {
      const res = await generateAvatarLines({
        name,
        description: isPetx ? currentPack?.description ?? '' : '',
        kind: draft.kind,
        tone: draft.voiceTone || undefined,
        prompt: linePrompt.trim() || undefined,
        count: 6,
      });
      const lines = res.lines.map((line) => line.trim()).filter(Boolean).slice(0, AI_PET_INTERACTION_MAX_COUNT);
      if (lines.length === 0) return;
      setLinesText(lines.join('\n'));
      patch({ interactionTexts: lines });
    } catch (e) {
      setLineError(e instanceof Error && e.message ? e.message : 'AI 生成台词失败');
    } finally {
      setGeneratingLines(false);
    }
  };

  /** 当前角色可用的动作：Live2D 用模型里的动作，精灵图用动作行 */
  const motionOptions = useMemo<ModelMotion[]>(() => {
    if (isPetx) {
      const fromPack = currentPack?.animations ? Object.keys(currentPack.animations) : [];
      const names = fromPack.length ? fromPack : [...PET_ANIMATIONS];
      return names.map((name) => ({
        id: name,
        label: PET_ANIMATION_LABEL[name as keyof typeof PET_ANIMATION_LABEL] ?? name,
      }));
    }
    return modelMotions.length
      ? modelMotions
      : MOTION_PRESETS.map((name) => ({ id: name, label: name }));
  }, [isPetx, currentPack, modelMotions]);

  /** 绑定值 → 展示名（绑定里存的是 id） */
  const motionLabel = (id: string): string =>
    motionOptions.find((m) => m.id === id)?.label ??
    (isPetx ? (PET_ANIMATION_LABEL[id as keyof typeof PET_ANIMATION_LABEL] ?? id) : id);

  /** 读绑定：没配置过时按默认动作展示（默认动作不在当前模型里时取列表第一个） */
  const bindingOf = (event: PetBindEvent): MotionBinding => {
    const parsed = parseMotionBinding(draft?.actionMap?.[event]);
    if (parsed) return parsed;
    if (isPetx) {
      return { mode: 'single', motions: [PET_BIND_DEFAULT_ANIMATION[event]] };
    }
    const ids = motionOptions.map((m) => m.id);
    const preferred = PET_BIND_DEFAULT_MOTION[event].find((name) => ids.includes(name));
    const fallback = preferred ?? ids[0] ?? '';
    return { mode: 'single', motions: fallback ? [fallback] : [] };
  };
  const writeBinding = (event: PetBindEvent, binding: MotionBinding) => {
    if (!draft) return;
    patch({ actionMap: { ...draft.actionMap, [event]: serializeMotionBinding(binding) } });
  };
  const resetBinding = (event: PetBindEvent) => {
    if (!draft) return;
    const next = { ...draft.actionMap };
    delete next[event];
    patch({ actionMap: next });
  };
  /** 切换播放方式；从「无」改成其他方式时补一个默认动作 */
  const setBindMode = (event: PetBindEvent, mode: MotionBindMode) => {
    if (mode === 'none') {
      writeBinding(event, { mode, motions: [] });
      return;
    }
    const current = bindingOf(event);
    const motions = current.motions.filter(Boolean);
    writeBinding(event, {
      mode,
      motions: motions.length ? motions : motionOptions.slice(0, 1).map((m) => m.id),
    });
  };
  /** 顺序/随机模式：增删要播放的动作 */
  const toggleBindMotion = (event: PetBindEvent, name: string) => {
    const current = bindingOf(event);
    const has = current.motions.includes(name);
    writeBinding(event, {
      mode: current.mode,
      motions: has ? current.motions.filter((m) => m !== name) : [...current.motions, name],
    });
  };

  /** 右侧动作面板点选：指定/无模式直接替换，顺序/随机/循环模式多选 */
  const addMotionToEvent = (event: PetBindEvent, name: string) => {
    const current = bindingOf(event);
    if (current.mode === 'sequence' || current.mode === 'random' || current.mode === 'loop') {
      toggleBindMotion(event, name);
      return;
    }
    writeBinding(event, { mode: 'single', motions: [name] });
  };

  /** 助手动作 → 试播用的状态（新增事件借用最接近的试播动作） */
  const eventAction = (event: PetBindEvent): PetAction => {
    if (event === 'interact') return 'waving';
    if (event === 'done') return 'waving';
    if (event === 'error') return 'failed';
    if (event === 'tool') return 'thinking';
    if (event === 'greet') return 'waving';
    if (event === 'interrupted') return 'waiting';
    if (event === 'drag') return 'jumping';
    return event;
  };

  /** 播放队列的定时器：顺序/循环播放时逐个推进动作 */
  const playTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stopPlayback = useCallback(() => {
    if (playTimer.current) {
      clearTimeout(playTimer.current);
      playTimer.current = null;
    }
  }, []);
  useEffect(() => stopPlayback, [stopPlayback]);

  /** 单个动作的时长（毫秒）：等上一个动画播完再切下一个 */
  const motionDuration = useCallback(
    (motionId: string | null): number => {
      if (!motionId) return 1200;
      if (isPetx) {
        const frames = currentPack?.animations?.[motionId]?.frames ?? 8;
        return Math.max(600, frames * (draft?.frameInterval || 140) + 120);
      }
      const duration = modelMotions.find((m) => m.id === motionId)?.duration;
      return Math.max(900, (duration ?? 1700) + 220);
    },
    [isPetx, currentPack, draft?.frameInterval, modelMotions],
  );

  /** 播放当前选中行的映射：单个播一次，顺序逐个播，循环一直轮播 */
  const startPlayback = (event: PetBindEvent) => {
    stopPlayback();
    const binding = bindingOf(event);
    setFocusEvent(event);
    setAction(eventAction(event));
    setPlaying(true);
    if (binding.mode === 'none' || binding.motions.length === 0) {
      setPreviewMotion(null);
      return;
    }
    // 每次点播放都从第一个动作开始
    playCursor.current[event] = { index: 0 };
    // 顺序播放推进游标、随机播放重抽（逻辑在纯函数里）
    const step = (): string | null => {
      const cursor = playCursor.current[event] ?? { index: 0 };
      const motion = pickBoundMotion(binding, cursor);
      playCursor.current[event] = cursor;
      setPreviewMotion(motion);
      setPlayTick((v) => v + 1);
      return motion;
    };
    const first = step();
    if (binding.mode === 'single' || binding.mode === 'random') return;

    // 顺序：逐个播完就停；循环：一直播下去
    let remaining = binding.mode === 'sequence' ? binding.motions.length - 1 : Number.POSITIVE_INFINITY;
    const scheduleNext = (motion: string | null) => {
      if (remaining <= 0) return;
      playTimer.current = setTimeout(() => {
        playTimer.current = null;
        const next = step();
        remaining -= 1;
        scheduleNext(next);
      }, motionDuration(motion));
    };
    scheduleNext(first);
  };

  const pausePlayback = () => {
    stopPlayback();
    setPlaying(false);
  };

  /** 重播：先停一帧再播，精灵图会从头开始 */
  const replayPreview = (event: PetBindEvent) => {
    setPlaying(false);
    setTimeout(() => startPlayback(event), 30);
  };

  const handleSave = async () => {
    if (!draft || !dirty) return;
    setSaving(true);
    setError('');
    try {
      // 保存前把当前设置写回当前形象的快照，下次切回来能恢复
      const next = syncActiveProfile(draft);
      // 编辑的不是当前形象时只提交快照，当前选中的形象保持不变（切换去 AI 形象里操作）
      const payload = editingActive ? next : { ...(saved ?? next), profiles: next.profiles };
      const res = await saveLive2DAvatarConfig(payload);
      setSaved(res.config);
      setDraft(
        editingActive
          ? res.config
          : { ...draft, profiles: res.config.profiles ?? draft.profiles },
      );
      // 挂在别处的桌宠立即换成新形象
      refreshLive2DAvatar();
      showToast(editingActive ? '形象已更新' : '已保存该形象配置');
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleRevert = () => {
    if (!saved) return;
    setDraft(saved);
    setError('');
  };

  /** 切换形象类型：套用该类型下当前形象的快照 */
  const switchKind = (kind: 'live2d' | 'petx') => {
    setDraft((prev) =>
      prev
        ? selectAvatar(
            prev,
            kind === 'petx'
              ? {
                  kind,
                  packId: prev.packId,
                  packName: prev.packName,
                  packEntry: prev.packEntry,
                  spriteVersionNumber: prev.spriteVersionNumber,
                }
              : {
                  kind,
                  modelId: prev.modelId,
                  modelName: prev.modelName,
                  version: prev.version,
                  entry: prev.entry,
                },
          )
        : prev,
    );
    setTab('appearance');
    setAction('idle');
  };

  const applyPack = (pack: PetxPack) => {
    setDraft((prev) =>
      prev
        ? selectAvatar(prev, {
            kind: 'petx',
            packId: pack.id,
            packName: pack.displayName,
            packEntry: pack.entry,
            spriteVersionNumber: pack.spriteVersionNumber,
          })
        : prev,
    );
    setAction('idle');
  };

  const pickAndUpload = async () => {
    const DocumentPicker = await import('expo-document-picker');
    const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, type: '*/*' });
    if (res.canceled || !res.assets?.length) return;
    setBusy('upload');
    try {
      const uploaded = await uploadPetxPack(res.assets[0].uri);
      const merged = await reloadPacks();
      const created = merged.find((p) => p.id === uploaded.pack.id);
      if (created) applyPack(created);
      showToast('形象包已上传');
    } catch (e) {
      showToast(`上传失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setBusy('');
    }
  };

  const handleImport = async () => {
    if (!importUrl.trim()) return;
    setBusy('import');
    try {
      await importPetxPack(importUrl.trim());
      setImportUrl('');
      await reloadPacks();
      showToast('形象包已导入');
    } catch (e) {
      showToast(`导入失败：${e instanceof Error ? e.message : '未知错误'}`);
    } finally {
      setBusy('');
    }
  };

  /** 从在线市场导入：后端下载并归一化，成功后刷新列表并直接套用 */
  const handleMarketImport = async (pet: PetxMarketPet) => {
    const key = `${pet.source}:${pet.id}`;
    setMarketImporting(key);
    setMarketError('');
    try {
      const res = await importPetxMarketPack(pet.source, pet.id);
      const merged = await reloadPacks();
      const created = merged.find((p) => p.id === res.pack.id);
      if (created) applyPack(created);
      showToast('形象已导入');
    } catch (e) {
      const msg = e instanceof Error ? e.message : '导入失败';
      setMarketError(msg);
      showToast(msg);
    } finally {
      setMarketImporting('');
    }
  };

  const handleDelete = (pack: PetxPack) => {
    confirm({
      title: '删除形象',
      message: `确定删除「${pack.displayName}」吗？正在使用的形象会失效。`,
      confirmLabel: '删除',
      onConfirm: async () => {
        try {
          await deletePetxPack(pack.id);
          if (draft?.packId === pack.id) patch({ packId: null, packName: '', packEntry: '' });
          await reloadPacks();
        } catch (e) {
          showToast(`删除失败：${e instanceof Error ? e.message : '未知错误'}`);
        }
      },
    });
  };

  const previewSize = Math.min(
    Math.max(draft?.size || PET_SIZE_DEFAULT, PET_SIZE_MIN),
    previewBox,
  );

  const renderTab = () => {
    if (!draft) return null;

    if (tab === 'appearance' && !isPetx) {
      return (
        <Card style={{ padding: 14, gap: 8 }}>
          <Text style={{ fontSize: 14, fontWeight: '600' }}>Live2D 形象</Text>
          {/* 受控模式：改动只进草稿，点保存才生效 */}
          <Live2DAvatarSettings value={draft} onChange={patch} />
        </Card>
      );
    }

    if (tab === 'activity' && isPetx) {
      return (
        <Card style={{ padding: 14, gap: 12 }}>
          <Field label="活动" desc="控制桌宠是否自己在页面上走动、走多快、走多远" />

          <View style={{ gap: 6 }}>
            <Text variant="muted" style={{ fontSize: 11.5 }}>活动方式</Text>
            <Chips
              options={[
                { value: 'fixed', label: '固定在角落' },
                { value: 'free', label: '自主活动' },
                { value: 'mouse', label: '跟随鼠标' },
                { value: 'action', label: '向最后操作位置移动' },
              ]}
              value={draft.activityMode}
              onChange={(v) => patch({ activityMode: v as Live2DAvatarConfig['activityMode'] })}
            />
            <Text variant="muted" style={{ fontSize: 11 }}>
              自主活动会在卡片之间走动、跳跃，走到边缘会掉到下一层；跟随鼠标会在鼠标停下后朝鼠标位置移动；向最后操作位置移动会在每次点击/触摸后走向该位置
            </Text>
          </View>

          {(draft.activityMode === 'action' || draft.activityMode === 'mouse') && (
            <View style={{ gap: 6 }}>
              <Text variant="muted" style={{ fontSize: 11.5 }}>移动方式</Text>
              <Chips
                options={[
                  { value: 'step', label: '逐个跳跃' },
                  { value: 'teleport', label: '传送' },
                ]}
                value={draft.activityTravel}
                onChange={(v) => patch({ activityTravel: v as Live2DAvatarConfig['activityTravel'] })}
              />
              <Text variant="muted" style={{ fontSize: 11 }}>
                逐个跳跃会沿页面卡片逐层跳动到目标位置；传送会直接出现在目标所在平台
              </Text>
            </View>
          )}

          <Slider
            label="移动速度"
            value={draft.activitySpeed}
            min={0.2}
            max={3}
            step={0.05}
            onChange={(v) => patch({ activitySpeed: v })}
            format={(v) => `${v.toFixed(2)}×`}
          />
          <Slider
            label="行动频率"
            value={draft.activityFrequency}
            min={0.25}
            max={3}
            step={0.05}
            onChange={(v) => patch({ activityFrequency: v })}
            format={(v) => `${v.toFixed(2)}×`}
          />
          <Slider
            label="开始行动概率"
            value={draft.activityMoveChance}
            min={0}
            max={100}
            step={5}
            onChange={(v) => patch({ activityMoveChance: Math.round(v) })}
            format={(v) => `${Math.round(v)}%`}
          />
          <Text variant="muted" style={{ fontSize: 11 }}>
            每次发呆结束后，决定走动/跳跃/走出边缘的概率，越低越爱原地不动
          </Text>
          <Slider
            label="跳跃概率"
            value={draft.activityHopChance}
            min={0}
            max={100}
            step={5}
            onChange={(v) => patch({ activityHopChance: Math.round(v) })}
            format={(v) => `${Math.round(v)}%`}
          />
          <Text variant="muted" style={{ fontSize: 11 }}>
            行动时选择跳到附近其他卡片/组件的概率（含同层横向跳跃与向上跳）
          </Text>
          <Slider
            label="走出边缘概率"
            value={draft.activityStepOffChance}
            min={0}
            max={100}
            step={5}
            onChange={(v) => patch({ activityStepOffChance: Math.round(v) })}
            format={(v) => `${Math.round(v)}%`}
          />
          <Text variant="muted" style={{ fontSize: 11 }}>
            站在卡片等平台上时，走到边缘并迈出去掉到下一层的概率
          </Text>

          <View style={{ gap: 6 }}>
            <Text variant="muted" style={{ fontSize: 11.5 }}>活动范围</Text>
            <Chips
              options={[
                { value: 'bottom', label: '页面底部' },
                { value: 'screen', label: '整屏' },
              ]}
              value={draft.activityScope}
              onChange={(v) => patch({ activityScope: v as Live2DAvatarConfig['activityScope'] })}
            />
          </View>

          <View style={{ gap: 8, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 10 }}>
            <Text variant="muted" style={{ fontSize: 11.5 }}>角色台词 · 话量</Text>
            <Chips
              options={[
                { value: 'off', label: '静默（不主动说话）' },
                { value: 'low', label: '偶尔开口' },
                { value: 'medium', label: '正常' },
                { value: 'high', label: '话痨' },
              ]}
              value={draft.voiceVolume}
              onChange={(v) => patch({ voiceVolume: v as Live2DAvatarConfig['voiceVolume'] })}
            />
            <Text variant="muted" style={{ fontSize: 11.5, marginTop: 4 }}>语气</Text>
            <Chips
              options={[
                { value: '', label: '默认' },
                ...AI_PET_VOICE_TONES.map((tone) => ({ value: tone, label: tone })),
              ]}
              value={draft.voiceTone}
              onChange={(v) => patch({ voiceTone: v })}
            />
            <Text variant="muted" style={{ fontSize: 11 }}>
              选中后会提供给 AI 生成台词，并动态注入助手对话
            </Text>
            <LabeledInput
              label="角色台词（一行一条）"
              value={linesText}
              onChangeText={(v) => {
                setLinesText(v);
                patch({
                  interactionTexts: v
                    .split('\n')
                    .map((line) => line.trim())
                    .slice(0, AI_PET_INTERACTION_MAX_COUNT)
                    .map((line) => line.slice(0, 50)),
                });
              }}
              multiline
              placeholder={AI_PET_INTERACTION_DEFAULTS.join('\n')}
            />
            <Text variant="muted" style={{ fontSize: 11 }}>
              {draft.interactionTexts.length}/{AI_PET_INTERACTION_MAX_COUNT} 条 · 右键长按互动、落位、回复完成与待机时随机展示
            </Text>
            <LabeledInput
              label="AI 提示词（可选）"
              value={linePrompt}
              onChangeText={setLinePrompt}
              placeholder="补充要求，例如：多提到记账和省钱，句子俏皮一点"
            />
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <View style={{ flex: 1 }}>
                <Btn
                  title={generatingLines ? 'AI 生成中…' : 'AI 生成台词'}
                  variant="secondary"
                  loading={generatingLines}
                  onPress={() => void handleGenerateLines()}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Btn
                  title="恢复默认"
                  variant="secondary"
                  onPress={() => {
                    const texts = [...AI_PET_INTERACTION_DEFAULTS];
                    setLinesText(texts.join('\n'));
                    patch({ interactionTexts: texts });
                  }}
                />
              </View>
            </View>
            {lineError ? <Text style={{ fontSize: 11.5, color: colors.expense }}>{lineError}</Text> : null}
            <View style={{ gap: 6, marginTop: 4 }}>
              <Text variant="muted" style={{ fontSize: 11.5 }}>AI 语境台词</Text>
              <Chips
                options={[{ value: 'off', label: '关闭' }, { value: 'on', label: '开启' }]}
                value={draft.aiContextLines ? 'on' : 'off'}
                onChange={(v) => patch({ aiContextLines: v === 'on' })}
              />
              <Text variant="muted" style={{ fontSize: 11 }}>
                开启后，长按互动或移动落位时结合当前页面内容调 AI 生成贴合句；关闭后只用本地兜底台词
              </Text>
            </View>
          </View>
        </Card>
      );
    }

    if (tab === 'map') {
      const focusBinding = bindingOf(focusEvent);
      const focusLabel = PET_BIND_EVENT_LABEL[focusEvent];
      const modes = Object.keys(MOTION_BIND_MODE_LABEL) as MotionBindMode[];
      return (
        <>
          <Card style={{ padding: 14, gap: 12 }}>
            <View>
              <Text style={{ fontSize: 14, fontWeight: '600' }}>映射与试播</Text>
              <Text variant="muted" style={{ fontSize: 11.5, marginTop: 3, lineHeight: 16 }}>
                先选助手动作，再点「选择」挑角色动作；顶部可试播当前选中的动作
              </Text>
            </View>
            <Text variant="muted" style={{ fontSize: 11 }}>
              {isPetx
                ? `动作来自当前形象包${currentPack?.animations ? `（${motionOptions.length} 个）` : '（默认 9 行）'}`
                : modelMotions.length
                  ? `动作来自当前模型 JSON（${motionOptions.length} 个）`
                  : '未读取到模型动作列表，暂用常见动作组名'}
            </Text>

            {/* 试播控制 */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Pressable
                onPress={() => startPlayback(focusEvent)}
                style={{
                  flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4,
                  paddingVertical: 9, borderRadius: 10, borderWidth: 1,
                  borderColor: playing ? colors.primary : colors.border,
                }}
              >
                <Play size={13} color={playing ? colors.primary : colors.mutedForeground} />
                <Text style={{ fontSize: 12.5, color: playing ? colors.primary : colors.mutedForeground }}>播放</Text>
              </Pressable>
              <Pressable
                onPress={pausePlayback}
                style={{
                  flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4,
                  paddingVertical: 9, borderRadius: 10, borderWidth: 1,
                  borderColor: !playing ? colors.primary : colors.border,
                }}
              >
                <Pause size={13} color={!playing ? colors.primary : colors.mutedForeground} />
                <Text style={{ fontSize: 12.5, color: !playing ? colors.primary : colors.mutedForeground }}>暂停</Text>
              </Pressable>
              <Pressable
                onPress={() => replayPreview(focusEvent)}
                style={{
                  flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 4,
                  paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: colors.border,
                }}
              >
                <Repeat size={13} color={colors.mutedForeground} />
                <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>重播</Text>
              </Pressable>
            </View>
            <Text variant="muted" style={{ fontSize: 11 }}>
              当前试播：{focusLabel} · 已选 {focusBinding.motions.length} 个动作
            </Text>

            {/* 助手动作：单列卡片，模式横向滚动，避免窄屏挤压 */}
            <View style={{ gap: 8 }}>
              {PET_BIND_EVENTS.map((event) => {
                const binding = bindingOf(event);
                const focused = focusEvent === event;
                const summary =
                  binding.mode === 'none'
                    ? '不播放动作'
                    : binding.motions.length === 0
                      ? '未选择动作'
                      : binding.motions.map(motionLabel).join(' → ');
                return (
                  <View
                    key={event}
                    style={{
                      gap: 7, borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 9,
                      borderColor: focused ? colors.primary : colors.border,
                      backgroundColor: focused ? alpha(colors.primary, 0.05) : 'transparent',
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Pressable
                        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}
                        onPress={() => {
                          setFocusEvent(event);
                          setMotionPickerOpen(true);
                        }}
                      >
                        <Text style={{ fontSize: 13, fontWeight: focused ? '600' : '500' }} numberOfLines={1}>
                          {PET_BIND_EVENT_LABEL[event]}
                        </Text>
                        <Text variant="muted" style={{ flex: 1, fontSize: 11 }} numberOfLines={1}>
                          {summary}
                        </Text>
                        <Text style={{ fontSize: 11, color: colors.primary }}>选择</Text>
                      </Pressable>
                      <Pressable
                        hitSlop={8}
                        onPress={() => resetBinding(event)}
                        style={{ width: 26, height: 26, alignItems: 'center', justifyContent: 'center' }}
                      >
                        <RotateCcw size={13} color={colors.mutedForeground} />
                      </Pressable>
                    </View>
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ gap: 6 }}
                    >
                      {modes.map((mode) => {
                        const active = binding.mode === mode;
                        return (
                          <Pressable
                            key={mode}
                            hitSlop={4}
                            onPress={() => {
                              setFocusEvent(event);
                              setBindMode(event, mode);
                            }}
                            style={{
                              paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1,
                              borderColor: active ? colors.primary : colors.border,
                              backgroundColor: active ? alpha(colors.primary, 0.12) : 'transparent',
                            }}
                          >
                            <Text style={{ fontSize: 11.5, color: active ? colors.primary : colors.mutedForeground }}>
                              {MOTION_BIND_MODE_LABEL[mode]}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                  </View>
                );
              })}
            </View>
            <Text variant="muted" style={{ fontSize: 10.5, lineHeight: 15 }}>
              指定/无：点选动作会直接替换；顺序/随机/循环：可多选动作
            </Text>
          </Card>

          <FormSheet
            visible={motionPickerOpen}
            title={`选择动作 · ${focusLabel}`}
            onClose={() => setMotionPickerOpen(false)}
            onSave={() => setMotionPickerOpen(false)}
            saveLabel="完成"
            scrollBody
          >
            <Text variant="muted" style={{ fontSize: 11.5, marginBottom: 10 }}>
              点击加入或移出「{focusLabel}」，已选 {focusBinding.motions.length} 个
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingBottom: 4 }}>
              {motionOptions.map((motion) => {
                const active = focusBinding.motions.includes(motion.id);
                return (
                  <Pressable
                    key={motion.id}
                    onPress={() => addMotionToEvent(focusEvent, motion.id)}
                    style={{
                      paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, borderWidth: 1,
                      borderColor: active ? colors.primary : colors.border,
                      backgroundColor: active ? alpha(colors.primary, 0.12) : 'transparent',
                    }}
                  >
                    <Text style={{ fontSize: 12, color: active ? colors.primary : colors.mutedForeground }}>
                      {motion.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </FormSheet>
        </>
      );
    }

    return null;
  };

  return (
    <Screen keyboard>
      <View style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={{ paddingHorizontal: 14, paddingTop: insets.top + 14, paddingBottom: 120, gap: 14 }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* 头部 */}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Pressable hitSlop={8} onPress={() => router.back()} style={{ width: 32, height: 32, alignItems: 'center', justifyContent: 'center' }}>
              <ChevronLeft size={20} color={colors.foreground} />
            </Pressable>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 19, fontWeight: '700' }}>形象工作室</Text>
              <Text variant="muted" style={{ fontSize: 11.5 }}>实时预览，按类型调整；点保存后才应用</Text>
            </View>
          </View>

          {loading || !draft ? (
            <ActivityIndicator color={colors.primary} style={{ marginTop: 24 }} />
          ) : (
            <>
              <Chips
                options={[{ value: 'live2d', label: 'Live2D' }, { value: 'petx', label: '桌宠' }]}
                value={draft.kind}
                onChange={(v) => switchKind(v as 'live2d' | 'petx')}
              />

              {/* 预览 */}
              <Card style={{ padding: 14 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 13.5, fontWeight: '600' }}>实时预览</Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text variant="muted" style={{ fontSize: 11.5, maxWidth: 120 }} numberOfLines={1}>
                      {isPetx ? (currentPack?.displayName ?? '未选择形象') : (draft.modelName || '未选择模型')}
                    </Text>
                    <Pressable
                      onPress={() => setPreviewExpanded((v) => !v)}
                      style={{
                        flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4,
                        borderRadius: 8, borderWidth: 1, borderColor: colors.border,
                      }}
                    >
                      {previewExpanded
                        ? <Minimize2 size={12} color={colors.mutedForeground} />
                        : <Maximize2 size={12} color={colors.mutedForeground} />}
                      <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>
                        {previewExpanded ? '收起' : '放大'}
                      </Text>
                    </Pressable>
                  </View>
                </View>
                <View style={{ alignItems: 'center', justifyContent: 'center', height: previewBox + 20, marginTop: 8 }}>
                  {/* 渲染区域辅助虚线（居中） */}
                  <View
                    pointerEvents="none"
                    style={{
                      position: 'absolute', width: previewSize, height: previewSize, borderRadius: 10,
                      borderWidth: 1, borderStyle: 'dashed', borderColor: alpha(colors.primary, 0.5),
                    }}
                  />
                  <View style={{ width: previewSize, height: previewSize, alignItems: 'center', justifyContent: 'center' }}>
                    {isPetx ? (
                      previewState?.spriteUrl ? (
                        <PetXPet
                          key={`petx:${previewState.cacheKey}:${previewMotion ?? ''}:${playTick}`}
                          pet={previewState}
                          size={Math.round(Math.min(previewBox, previewSize * (draft.activityScale || 1)))}
                          active={playing}
                          state={ACTION_STATE[action]}
                          animation={previewMotion ?? undefined}
                          showGuides={showGuides}
                        />
                      ) : (
                        <Text variant="muted" style={{ fontSize: 12 }}>在「外观」里选择一个桌宠形象</Text>
                      )
                    ) : previewState?.active && (previewState.webUrl || previewState.staticUrl) ? (
                      <PetAvatar
                        pet={previewState}
                        size={previewSize}
                        active
                        paused={!playing}
                        state={ACTION_STATE[action]}
                      />
                    ) : (
                      <Text variant="muted" style={{ fontSize: 12 }}>在「外观」里选择一个可预览的 Live2D 模型</Text>
                    )}
                  </View>
                </View>
                {/* 渲染区域大小在「外观」里与缩放/位置一起调整；运动相关只对精灵图有意义 */}
                <Text variant="muted" style={{ fontSize: 11, textAlign: 'center' }}>
                  {[
                    isPetx
                      ? draft.activityMode === 'free'
                        ? '自主活动中，会在页面上散步'
                        : draft.activityMode === 'mouse' || draft.activityMode === 'action'
                          ? '会走向最近一次点击的位置'
                          : '固定在角落'
                      : '',
                    draft.size > previewBox ? `预览按 ${previewBox}dp 等比展示` : '',
                    !playing ? '预览已暂停' : '',
                  ].filter(Boolean).join(' · ')}
                </Text>
              </Card>

              {/* 页签 */}
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {tabs.map((item) => {
                  const active = tab === item.key;
                  return (
                    <Pressable
                      key={item.key}
                      onPress={() => setTab(item.key)}
                      style={{
                        paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                        borderColor: active ? colors.primary : colors.border,
                        backgroundColor: active ? alpha(colors.primary, 0.1) : 'transparent',
                      }}
                    >
                      <Text style={{ fontSize: 12.5, color: active ? colors.primary : colors.mutedForeground, fontWeight: active ? '600' : '400' }}>
                        {item.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>

              {renderTab()}

              {/* 外观（桌宠外观页签，字段/范围/步长与 Web 端一致） */}
              {isPetx && tab === 'appearance' && (
                <Card style={{ padding: 14, gap: 12 }}>
                  <View>
                    <Text style={{ fontSize: 14, fontWeight: '600' }}>外观</Text>
                    <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                      模型大小、播放节奏与裁切站位都在这里调整
                    </Text>
                  </View>
                  <Slider
                    label="模型大小"
                    value={draft.size}
                    min={PET_SIZE_MIN}
                    max={PET_SIZE_MAX}
                    step={4}
                    onChange={(v) => patch({ size: v })}
                    format={(v) => `${v}px`}
                  />
                  <Slider
                    label="帧间隔"
                    value={draft.frameInterval}
                    min={PET_FRAME_INTERVAL_MIN}
                    max={PET_FRAME_INTERVAL_MAX}
                    step={10}
                    onChange={(v) => patch({ frameInterval: v })}
                    format={(v) => `${v}ms`}
                  />
                  <Slider
                    label="角色大小"
                    value={draft.activityScale}
                    min={0.5}
                    max={2}
                    step={0.05}
                    onChange={(v) => patch({ activityScale: v })}
                    format={(v) => `${v.toFixed(2)}×`}
                  />
                  <Slider
                    label="贴边隐藏比例"
                    value={draft.tuckRatio}
                    min={0}
                    max={100}
                    step={1}
                    onChange={(v) => patch({ tuckRatio: Math.round(v) })}
                    format={(v) => `${Math.round(v)}%`}
                  />
                  <Slider
                    label="贴边倾斜角度"
                    value={draft.tuckAngle}
                    min={-90}
                    max={90}
                    step={1}
                    onChange={(v) => patch({ tuckAngle: Math.round(v) })}
                    format={(v) => `${Math.round(v)}°`}
                  />
                  <FieldRowLocal label="视线跟随（V2 桌宠）">
                    <Chips
                      options={[{ value: 'true', label: '开启' }, { value: 'false', label: '关闭' }]}
                      value={String(draft.lookDirection)}
                      onChange={(v) => patch({ lookDirection: v === 'true' })}
                    />
                  </FieldRowLocal>

                  <View style={{ gap: 10, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 10 }}>
                    <View>
                      <Text style={{ fontSize: 13, fontWeight: '600' }}>校准</Text>
                      <Text variant="muted" style={{ fontSize: 11, marginTop: 2 }}>
                        裁掉桌宠形象四周的空白与修正站位；单位是帧内的百分比（0~100），保存后同样生效
                      </Text>
                    </View>
                    <FieldRowLocal label="校准光圈">
                      <Chips
                        options={[{ value: 'true', label: '开启' }, { value: 'false', label: '关闭' }]}
                        value={String(showGuides)}
                        onChange={(v) => setShowGuides(v === 'true')}
                      />
                    </FieldRowLocal>
                    {CALIB_FIELDS.map((item) => (
                      <Slider
                        key={item.key}
                        label={item.label}
                        value={draft[item.key as CalibKey]}
                        min={item.min}
                        max={item.max}
                        step={1}
                        onChange={(v) => patch({ [item.key]: v } as Partial<Live2DAvatarConfig>)}
                        format={(v) => `${v > 0 ? '+' : ''}${v}%`}
                      />
                    ))}
                    <Btn
                      title="恢复默认"
                      variant="secondary"
                      onPress={() => patch({ calibLeft: 0, calibRight: 100, calibTop: 0, calibBottom: 100, calibFoot: 100, calibOffsetX: 0, calibOffsetY: 0 })}
                    />
                  </View>
                  <Text variant="muted" style={{ fontSize: 11 }}>
                    占比 / 长宽比 / 位置是 Live2D 形象的参数；桌宠形象用上面的校准调整
                  </Text>
                </Card>
              )}

              {/* 形象市场（独立页签：已安装形象 + 上传/导入 + 在线市场，与 Web 端一致） */}
              {isPetx && tab === 'market' && (
                <>
                  <Card style={{ padding: 14, gap: 10 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 14, fontWeight: '600' }}>形象市场</Text>
                        <Text variant="muted" style={{ fontSize: 11.5 }}>内置形象随应用发布；也可上传 zip 或从链接导入</Text>
                      </View>
                      <Btn
                        title={busy === 'upload' ? '上传中' : '上传 zip'}
                        variant="secondary"
                        onPress={pickAndUpload}
                        loading={busy === 'upload'}
                      />
                    </View>

                    <View style={{ gap: 8 }}>
                      {packs.map((pack) => {
                        const active = pack.id === draft.packId;
                        return (
                          <Pressable
                            key={pack.id}
                            onPress={() => applyPack(pack)}
                            style={{
                              flexDirection: 'row', alignItems: 'center', gap: 10, padding: 10, borderRadius: 12,
                              borderWidth: 1, borderColor: active ? colors.primary : colors.border,
                              backgroundColor: active ? alpha(colors.primary, 0.06) : 'transparent',
                            }}
                          >
                            <PackThumb pack={pack} />
                            <View style={{ flex: 1 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                <Text style={{ fontSize: 13, fontWeight: active ? '600' : '500' }} numberOfLines={1}>
                                  {pack.displayName}
                                </Text>
                                {active && <Check size={12} color={colors.primary} />}
                              </View>
                              <Text variant="muted" style={{ fontSize: 11 }} numberOfLines={1}>
                                {pack.source === 'builtin' ? '内置' : '已上传'} · V{pack.spriteVersionNumber}
                                {pack.description ? ` · ${pack.description}` : ''}
                              </Text>
                            </View>
                            {pack.source === 'uploaded' && (
                              <Pressable hitSlop={8} onPress={() => handleDelete(pack)} style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
                                <Trash2 size={14} color={colors.expense} />
                              </Pressable>
                            )}
                          </Pressable>
                        );
                      })}
                      {packs.length === 0 && (
                        <Text variant="muted" style={{ fontSize: 12, textAlign: 'center', paddingVertical: 12 }}>暂无可用形象</Text>
                      )}
                    </View>

                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <View style={{ flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 10 }}>
                        <TextInput
                          value={importUrl}
                          onChangeText={setImportUrl}
                          placeholder="zip 直链，或市场页面链接 / npx 命令"
                          placeholderTextColor={colors.mutedForeground}
                          style={{ height: 38, color: colors.foreground, fontSize: 12.5 }}
                          autoCapitalize="none"
                        />
                      </View>
                      <Pressable
                        onPress={handleImport}
                        disabled={!importUrl.trim() || busy === 'import'}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border, opacity: importUrl.trim() ? 1 : 0.5 }}
                      >
                        <Download size={13} color={colors.foreground} />
                        <Text style={{ fontSize: 12 }}>导入</Text>
                      </Pressable>
                    </View>
                  </Card>

                  {/* 在线市场：OpenPets / Codex Pets / Petdex，导入后统一成 8×9 / 8×11 包 */}
                  <Card style={{ padding: 14, gap: 10 }}>
                    <Text style={{ fontSize: 14, fontWeight: '600' }}>在线市场</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                      {MARKET_SOURCES.map((item) => {
                        const active = marketSource === item.id;
                        return (
                          <Pressable
                            key={item.id}
                            onPress={() => { setMarketQuery(''); setMarketSource(item.id); }}
                            style={{
                              paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999, borderWidth: 1,
                              borderColor: active ? colors.primary : colors.border,
                              backgroundColor: active ? alpha(colors.primary, 0.1) : 'transparent',
                            }}
                          >
                            <Text style={{ fontSize: 11.5, color: active ? colors.primary : colors.mutedForeground, fontWeight: active ? '600' : '400' }}>
                              {item.label}
                            </Text>
                          </Pressable>
                        );
                      })}
                    </ScrollView>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <View style={{ flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingHorizontal: 10 }}>
                        <TextInput
                          value={marketQuery}
                          onChangeText={setMarketQuery}
                          placeholder="搜索形象名称"
                          placeholderTextColor={colors.mutedForeground}
                          style={{ height: 38, color: colors.foreground, fontSize: 12.5 }}
                          autoCapitalize="none"
                          returnKeyType="search"
                          onSubmitEditing={() => void loadMarket(marketSource, marketQuery)}
                        />
                      </View>
                      <Btn
                        title={marketLoading ? '加载中…' : '搜索'}
                        variant="secondary"
                        onPress={() => void loadMarket(marketSource, marketQuery)}
                        loading={marketLoading}
                      />
                    </View>
                    <ErrorText msg={marketError} />
                    {!marketLoading && marketPets.length === 0 && !marketError && (
                      <Text variant="muted" style={{ fontSize: 11.5, textAlign: 'center', paddingVertical: 12 }}>
                        这个来源暂无可用形象，换个来源或关键词试试
                      </Text>
                    )}
                    {marketPets.length > 0 && (
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {marketPets.map((pet) => {
                          const key = `${pet.source}:${pet.id}`;
                          return (
                            <View key={key} style={{ width: '31%', borderRadius: 12, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
                              <View style={{ height: 86, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.muted }}>
                                <MarketThumb pet={pet} />
                              </View>
                              <View style={{ padding: 6, gap: 4 }}>
                                <Text style={{ fontSize: 11, fontWeight: '500' }} numberOfLines={1}>{pet.displayName}</Text>
                                {pet.author ? (
                                  <Text variant="muted" style={{ fontSize: 9.5 }} numberOfLines={1}>{pet.author}</Text>
                                ) : null}
                                <Pressable
                                  onPress={() => void handleMarketImport(pet)}
                                  disabled={!!marketImporting}
                                  style={{ paddingVertical: 5, borderRadius: 8, alignItems: 'center', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated }}
                                >
                                  {marketImporting === key ? (
                                    <ActivityIndicator size="small" color={colors.primary} />
                                  ) : (
                                    <Text style={{ fontSize: 11 }}>导入</Text>
                                  )}
                                </Pressable>
                              </View>
                            </View>
                          );
                        })}
                      </View>
                    )}
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Text variant="muted" style={{ fontSize: 11 }}>共 {marketTotal} 个形象</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Pressable
                          disabled={marketLoading || marketPage <= 1}
                          onPress={() => void loadMarket(marketSource, marketQuery, marketPage - 1)}
                          style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: colors.border, opacity: marketPage <= 1 ? 0.4 : 1 }}
                        >
                          <Text style={{ fontSize: 11 }}>上一页</Text>
                        </Pressable>
                        <Text variant="muted" style={{ fontSize: 11 }}>
                          {marketPage} / {Math.max(1, Math.ceil(marketTotal / MARKET_PAGE_SIZE))}
                        </Text>
                        <Pressable
                          disabled={marketLoading || marketPage >= Math.max(1, Math.ceil(marketTotal / MARKET_PAGE_SIZE))}
                          onPress={() => void loadMarket(marketSource, marketQuery, marketPage + 1)}
                          style={{ paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1, borderColor: colors.border, opacity: marketPage >= Math.max(1, Math.ceil(marketTotal / MARKET_PAGE_SIZE)) ? 0.4 : 1 }}
                        >
                          <Text style={{ fontSize: 11 }}>下一页</Text>
                        </Pressable>
                      </View>
                    </View>
                  </Card>
                </>
              )}

              <ErrorText msg={error} />
            </>
          )}
        </ScrollView>

        {/* 底部保存栏：只有点保存才写回账号配置 */}
        {draft && (
          <View
            style={{
              position: 'absolute', left: 0, right: 0, bottom: 0,
              borderTopWidth: 1, borderTopColor: colors.hairline,
              backgroundColor: colors.background,
              paddingHorizontal: 14, paddingTop: 10, paddingBottom: Math.max(insets.bottom, 12),
            }}
          >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Text variant="muted" style={{ fontSize: 11.5, flex: 1 }}>
                {dirty ? '预览中的调整尚未保存' : '配置已保存'}
              </Text>
              <Btn title="撤销" variant="secondary" onPress={handleRevert} disabled={!dirty || saving} />
              <Btn title={saving ? '保存中' : '保存调整'} onPress={handleSave} disabled={!dirty || saving} loading={saving} />
            </View>
          </View>
        )}
      </View>
    </Screen>
  );
}

/** 页面层 ConfirmProvider：工作室内的删除确认共用唯一 ConfirmSheet */
export default function AvatarStudioScreen() {
  return (
    <ConfirmProvider>
      <AvatarStudioContent />
    </ConfirmProvider>
  );
}

/** 左右布局的一行：标题 + 右侧控件 */
function FieldRowLocal({ label, children }: { label: string; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <Text style={{ flex: 1, fontSize: 13.5, fontWeight: '500', color: colors.foreground }}>{label}</Text>
      {children}
    </View>
  );
}
