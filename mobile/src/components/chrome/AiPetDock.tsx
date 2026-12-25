/* eslint-disable react-hooks/immutability -- Reanimated 的 shared value 必须在手势 worklet 里直接赋值 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import { usePathname } from 'expo-router';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation, Easing, runOnJS, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming,
} from 'react-native-reanimated';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Bell, Brain, Check, Loader2, Sparkles, Wrench } from 'lucide-react-native';
import Svg, { Defs, Ellipse, RadialGradient, Stop } from 'react-native-svg';
import { PetAvatar } from '@/components/chat/PetAvatar';
import type { PetFitBox } from '@/components/chat/Live2DPet';
import type { PetState } from '@/lib/pet-animations';
import { Text } from '@/components/ui/Text';
import { useLive2DAvatar } from '@/hooks/useLive2DAvatar';
import { useAIAvailability } from '@/hooks/useAIAvailability';
import { subscribeTouchPoint } from '@/lib/last-touch';
import { useAuth } from '@/stores/auth';
import { alpha, haptics, useTheme } from '@/theme';
import { useChatStore, type MessageBlock } from '@/stores/chat';
import {
  AI_PET_INTERACTION_DEFAULTS, generateAvatarLines,
  type AvatarLineContext,
} from '@/services/live2d';
import { useUIShell } from './chrome';

/** 位置本地存储键(单位 dp;x/y 为 -1 表示还没拖过,使用默认右下角) */
const POS_KEY = 'ai-pet-pos';
/** 距屏幕左/右边缘小于该值即判定为「贴边」 */
const EDGE = 16;
/** 贴边隐藏的默认比例与角度（配置未下发时兜底） */
const DEFAULT_TUCK_RATIO = 0.66;
const DEFAULT_TUCK_ANGLE = 24;
/** 位置动画时长 */
const MOVE_MS = 180;
/** 传送动画各阶段时长（ms）：整体放慢，出场后接落地缓冲 */
const TELEPORT_IN_MS = 560;
const TELEPORT_OUT_MS = 680;
const TELEPORT_LAND_MS = 480;
const TELEPORT_PORTAL_MS = 320;
/** 回复结束后气泡继续停留的时间(展示最终正文) */
const LINGER_MS = 6000;
/** 气泡宽度(窄屏会按屏幕宽度收窄):移动端只作提示,不抢内容,控制在 200dp 内 */
const BUBBLE_W = 200;
/** 气泡与桌宠的垂直间距 */
const BUBBLE_GAP = 6;
/** 气泡水平方向的内缩比例:画布四周有透明留白,按画布边缘对齐还得再往里收一点才贴合人物 */
const BUBBLE_SIDE_INSET = 0.1;
/** 气泡正文最多 2 行,避免大面积遮挡页面 */
const BUBBLE_LINES = 2;
/** 角色短句气泡停留时长 */
const SPEECH_MS = 4000;

/** 话量（说话频率）对应的主动开口节奏（与 Web 端一致） */
const VOICE_RATE_PROFILES = {
  low: { landingChance: 0.2, landingCooldownMs: 45000, doneChance: 0.4, idleMinMs: 60000, idleMaxMs: 120000 },
  medium: { landingChance: 0.5, landingCooldownMs: 20000, doneChance: 0.7, idleMinMs: 30000, idleMaxMs: 60000 },
  high: { landingChance: 0.85, landingCooldownMs: 8000, doneChance: 1, idleMinMs: 12000, idleMaxMs: 25000 },
} as const;

/** 页面路径 → 语境标题（移动端没有 DOM 卡片扫描，用当前页面作为语境） */
const SCREEN_TITLES: Record<string, string> = {
  '/': '首页',
  '/records': '流水',
  '/stats': '统计',
  '/budget': '预算',
  '/calendar': '日历',
  '/accounts': '账户',
  '/books': '账本',
  '/recurring': '周期记账',
  '/settings': '设置',
  '/theme': '主题',
};

function screenTitleOf(pathname: string): string {
  if (SCREEN_TITLES[pathname]) return SCREEN_TITLES[pathname];
  const tail = pathname.split('/').filter(Boolean).pop();
  return tail ? decodeURIComponent(tail) : '首页';
}

function pickRoleLine(lines: string[]): string {
  const list = lines.length > 0 ? lines : AI_PET_INTERACTION_DEFAULTS;
  return list[Math.floor(Math.random() * list.length)] ?? '';
}

function pickLocalSurfaceLine(title: string, scene: 'landing' | 'interact'): string {
  if (!title) return '';
  return scene === 'landing' ? `我来到${title}这里啦` : `我在${title}这里，需要帮忙吗？`;
}

function clamp(v: number, min: number, max: number) {
  return Math.min(Math.max(v, min), Math.max(min, max));
}

// 手势回调是 UI 线程的 worklet:里面不能调用本文件的普通函数(会被当作 Remote Function
// 同步调用而崩 native),所以钳制逻辑在 worklet 内直接用 Math 写,这里只给 JS 侧用。

/** 气泡/角标的状态:待确认 > 执行工具 > 思考 > 回复 > 结束 */
type BubbleKind = 'confirming' | 'tool' | 'thinking' | 'text' | 'done' | 'idle';

type TeleportDir = 'left' | 'right' | 'up' | 'down';

/** 传送门：黑色椭圆（模拟视线角度的透视变形），x/y 为中心点（dp） */
interface PortalState {
  dir: TeleportDir;
  x: number;
  y: number;
  w: number;
  h: number;
}

const KIND_META: Record<BubbleKind, { icon: typeof Bell; label: string; color: string }> = {
  confirming: { icon: Bell, label: '等待确认', color: '#d97706' },
  tool: { icon: Wrench, label: '正在执行', color: '#2563eb' },
  thinking: { icon: Brain, label: '思考中', color: '#7c3aed' },
  text: { icon: Sparkles, label: '回复中', color: '#059669' },
  done: { icon: Check, label: '回复完成', color: '#059669' },
  idle: { icon: Loader2, label: '处理中', color: '#6b7280' },
};

/** 工具仍处于「进行中」的状态(含等待用户确认) */
const ACTIVE_TOOL_STATUS: string[] = ['pending', 'running', 'confirming', 'suggesting', 'switching'];

type ChatState = ReturnType<typeof useChatStore.getState>;

function currentSession(s: ChatState) {
  return s.currentSessionId ? s.sessionCache[s.currentSessionId] ?? null : null;
}

/** 正在流式输出的那条消息(没有则取最后一条)的 blocks */
function streamBlocks(s: ChatState): MessageBlock[] {
  const data = currentSession(s);
  if (!data?.allMessages.length) return [];
  const msg = data.streamingMessageId
    ? data.allMessages.find((m) => m.id === data.streamingMessageId)
    : data.allMessages[data.allMessages.length - 1];
  return msg?.blocks ?? [];
}

/** 去掉 Markdown 标记:气泡只有 3 行,不适合完整渲染 */
function plainText(input: string): string {
  return input
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/^\s*\d+\.\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\n+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function tail(text: string, max: number) {
  return text.length > max ? `…${text.slice(-max)}` : text;
}

/** 回复结束后的最终正文(用于气泡延迟展示) */
function finalReplyText(): string {
  const data = currentSession(useChatStore.getState());
  const msg = data?.allMessages[data.allMessages.length - 1];
  const blocks = msg?.blocks ?? [];
  const text = [...blocks].reverse().find((b) => b.type === 'text' && b.content.trim());
  return text?.type === 'text' ? tail(plainText(text.content), 180) : '';
}

/**
 * 全局常驻的 AI 桌宠(移动端版 Web 端 AssistantDock 的「桌宠形态」)。
 *
 * · 形象来自服务器上 Web 端保存的配置(useLive2DAvatar),未启用时整块不渲染;
 * · 可拖到屏幕任意位置并记住位置;松手时靠近左右边缘会收起一部分并向内倾斜;
 * · 点击打开全屏 AI 助手,长按播放一次随机动作;
 * · 回复中在桌宠旁显示流式正文气泡,右上角显示待确认 / 回复中 / 完成角标;
 * · 助手/记一笔/抽屉等覆盖层打开、以及 App 切到后台时暂停渲染(省电)。
 */
export function AiPetDock() {
  const { colors, palette } = useTheme();
  const { aiOpen, recordOpen, sidebarOpen, ledgerOpen, openAI } = useUIShell();
  const pet = useLive2DAvatar();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  /** 用容器自身实测高度定位底栏：部分 Android 机型 window height 与根容器高度不一致（状态栏/导航栏），会导致桌宠偏高 */
  const [containerHeight, setContainerHeight] = useState(0);
  const layoutHeight = containerHeight || height;
  /** 与 MobileTabBar 对齐：底部留白 + 胶囊高度 64，得到悬浮菜单上沿 */
  const tabBarBottomGap = Math.max(insets.bottom, 10);
  const tabBarTop = layoutHeight - tabBarBottomGap - 64;

  const size = pet.size;
  /** 贴边隐藏比例与倾斜角度（与 Web 端配置共用） */
  const tuckOut = Math.min(
    1,
    Math.max(0, (typeof pet.tuckRatio === 'number' ? pet.tuckRatio : DEFAULT_TUCK_RATIO * 100) / 100),
  );
  const tuckIn = 1 - tuckOut;
  // 左右边界始终让头部朝屏幕内侧倾斜；取绝对值并随左右镜像，避免头藏进屏幕外
  const tiltDeg = Math.abs(
    Math.min(90, Math.max(-90, typeof pet.tuckAngle === 'number' ? pet.tuckAngle : DEFAULT_TUCK_ANGLE)),
  );
  /** 首次渲染先落在默认位置(右下角、底部导航上方),读到本地记录后再调整 */
  const initialSize = size || 120;
  const x = useSharedValue(width - initialSize - 14);
  const y = useSharedValue(tabBarTop - initialSize);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  /** 贴边倾斜角度:拖动时归零,松手贴近边缘时向内倾斜 */
  const tilt = useSharedValue(0);
  /** 传送动画：角色缩放/透明度与传送门的缩放/透明度 */
  const fxScale = useSharedValue(1);
  const fxOpacity = useSharedValue(1);
  const portalScale = useSharedValue(0);
  const portalOpacity = useSharedValue(0);
  /** 传送出场落地缓冲：落地方向的压扁/回弹 */
  const landScaleX = useSharedValue(1);
  const landScaleY = useSharedValue(1);
  /** 当前显示的传送门 */
  const [portal, setPortal] = useState<PortalState | null>(null);
  /** 最近一次落位(拖完/尺寸变化后),旋转屏幕等尺寸变化时以它为基准重新钳制 */
  const posRef = useRef<{ x: number; y: number } | null>(null);
  const [stored, setStored] = useState<{ x: number; y: number } | null>(null);
  /** JS 侧镜像的落位坐标:气泡不跟着旋转,需要独立定位 */
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  /** 是否处于贴边收起态(收起时角标要翻到仍可见的一侧) */
  const [tucked, setTucked] = useState(false);
  /** 页面量出的人物可见范围:角标/气泡按它贴合人物,而不是按带透明留白的画布四角 */
  const [petBox, setPetBox] = useState<PetFitBox | null>(null);
  /** 最新角色可视尺寸（同步到 ref，供传送动画闭包读取） */
  const petBoxRef = useRef<PetFitBox | null>(null);
  /** 长按互动:每次 +1,由形象组件播放一次互动动作 */
  const [motionTick, setMotionTick] = useState(0);
  /** 自主活动的行走方向(精灵图据此播行走动作) */
  const [moveDir, setMoveDir] = useState<'left' | 'right' | null>(null);
  /** 用户正在拖动:暂停自主活动,避免和手指抢位置 */
  const [dragging, setDragging] = useState(false);
  /** 角色短句气泡文本 */
  const [speech, setSpeech] = useState<string | null>(null);
  /** 自主移动跳跃中（播放跳跃动作） */
  const [airborne, setAirborne] = useState(false);
  const pathname = usePathname() || '/';
  const { user } = useAuth();
  const userId = user?.id ?? '';
  /** AI 助手总开关关闭时整块不渲染（即使形象本身已启用） */
  const ai = useAIAvailability(pathname);

  // 覆盖层打开时藏起来(仍保持挂载,避免 WebView 反复重建模型)
  const hidden = aiOpen || recordOpen || sidebarOpen || ledgerOpen;
  const petRef = useRef(pet);
  const pathnameRef = useRef(pathname);
  const userIdRef = useRef(userId);
  const isStreamingRef = useRef(false);
  const speechTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastSpeakAtRef = useRef(0);
  /** 语境台词缓存：账号 + 形象 + 语气 + 页面 + 场景（与 Web 端一致） */
  const surfaceCacheRef = useRef<Map<string, { lines: string[]; cursor: number }>>(new Map());
  const surfacePendingRef = useRef<Map<string, Promise<string[]>>>(new Map());
  const surfaceSeqRef = useRef(0);
  const lastLandingBubbleAtRef = useRef(0);
  useEffect(() => {
    petRef.current = pet;
    pathnameRef.current = pathname;
    userIdRef.current = userId;
  }, [pet, pathname, userId]);

  // ── 流式状态:与 Web 端 AssistantDock 同一套判定 ──
  const isStreaming = useChatStore(
    (s) => !!currentSession(s)?.isStreaming,
  );
  /** 待确认:最后一条助手消息里有 confirming 状态的工具调用(此时流式已停,不能只看 isStreaming) */
  const hasConfirming = useChatStore((s) => {
    const data = currentSession(s);
    if (!data?.allMessages.length) return false;
    const last = [...data.allMessages].reverse().find((m) => m.role === 'assistant');
    return !!last?.blocks.some((b) => b.type === 'tool-call' && b.status === 'confirming');
  });
  /** 当前动作:工具/思考/正文,决定气泡标题与角标颜色 */
  const bubbleKind = useChatStore<BubbleKind>((s) => {
    if (!currentSession(s)?.isStreaming) return 'idle';
    const blocks = streamBlocks(s);
    const tools = blocks.filter(
      (b): b is Extract<MessageBlock, { type: 'tool-call' }> =>
        b.type === 'tool-call' && ACTIVE_TOOL_STATUS.includes(b.status),
    );
    const tool = tools[tools.length - 1];
    if (tool) return tool.status === 'confirming' ? 'confirming' : 'tool';
    const last = blocks[blocks.length - 1];
    if (last?.type === 'thinking') return 'thinking';
    if (last?.type === 'text' && last.content.trim()) return 'text';
    return 'idle';
  });
  /** 气泡正文:优先取进行中的工具名,否则取最后一块的正文尾巴 */
  const streamPreview = useChatStore((s) => {
    if (!currentSession(s)?.isStreaming) return '';
    const blocks = streamBlocks(s);
    const tools = blocks.filter(
      (b): b is Extract<MessageBlock, { type: 'tool-call' }> =>
        b.type === 'tool-call' && ACTIVE_TOOL_STATUS.includes(b.status),
    );
    const tool = tools[tools.length - 1];
    if (tool) return tool.toolName || '工具调用';
    const last = blocks[blocks.length - 1];
    if (last?.type === 'thinking') return tail(plainText(last.content), 110);
    if (last?.type === 'text') return tail(plainText(last.content), 180);
    return '正在准备…';
  });

  /** 回复结束后气泡延迟停留几秒,展示最终正文 */
  const [lingerText, setLingerText] = useState('');
  const lastPreviewRef = useRef('');
  const wasStreamingRef = useRef(false);
  useEffect(() => {
    if (isStreaming && streamPreview) lastPreviewRef.current = streamPreview;
  }, [isStreaming, streamPreview]);
  useEffect(() => {
    if (isStreaming) {
      wasStreamingRef.current = true;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLingerText('');
      setInterruptedVisible(false);
      return;
    }
    if (!wasStreamingRef.current) return;
    wasStreamingRef.current = false;
    const text = finalReplyText() || lastPreviewRef.current;
    if (!text) {
      // 没有最终正文（用户点了停止）：播一次「用户打断」
      setInterruptedVisible(true);
      const stopTimer = setTimeout(() => setInterruptedVisible(false), 5000);
      return () => clearTimeout(stopTimer);
    }
    setLingerText(text);
    const timer = setTimeout(() => setLingerText(''), LINGER_MS);
    return () => clearTimeout(timer);
  }, [isStreaming]);

  useEffect(() => {
    isStreamingRef.current = isStreaming;
  }, [isStreaming]);

  /** 弹出一句角色短句（互动、落位、回复完成、待机共用） */
  const speakLine = useCallback((line: string) => {
    const text = line.replace(/[「」]/g, '').trim();
    if (!text) return;
    setSpeech(text);
    setLingerText('');
    lastSpeakAtRef.current = Date.now();
    if (speechTimerRef.current) clearTimeout(speechTimerRef.current);
    speechTimerRef.current = setTimeout(() => setSpeech(null), SPEECH_MS);
  }, []);
  useEffect(() => () => {
    if (speechTimerRef.current) clearTimeout(speechTimerRef.current);
  }, []);

  type SurfaceInfo = { kind: string; title: string; summary: string };
  /** 语境台词缓存 key：账号 + 角色 + 语气 + 当前页面 + 场景 */
  const surfaceKeyOf = useCallback((surface: SurfaceInfo, scene: 'landing' | 'interact') => {
    const current = petRef.current;
    return [
      userIdRef.current, current.avatarKey, scene, pathnameRef.current,
      surface.kind, surface.title, surface.summary,
    ].join('|');
  }, []);

  const takeCachedSurfaceLine = useCallback((surface: SurfaceInfo, scene: 'landing' | 'interact') => {
    const current = petRef.current;
    if (!current.aiContextLines) return null;
    const entry = surfaceCacheRef.current.get(surfaceKeyOf(surface, scene));
    if (!entry || entry.cursor >= entry.lines.length) return null;
    return entry.lines[entry.cursor++] ?? null;
  }, [surfaceKeyOf]);

  const requestSurfaceLines = useCallback((surface: SurfaceInfo, scene: 'landing' | 'interact') => {
    const current = petRef.current;
    if (!current.aiContextLines || !surface.title) return Promise.resolve([] as string[]);
    const key = surfaceKeyOf(surface, scene);
    const existing = surfaceCacheRef.current.get(key);
    if (existing && existing.cursor < existing.lines.length) {
      return Promise.resolve(existing.lines.slice(existing.cursor));
    }
    const pending = surfacePendingRef.current.get(key);
    if (pending) return pending;
    const context: AvatarLineContext = {
      kind: surface.kind,
      title: surface.title,
      summary: surface.summary,
      scene,
    };
    const task = generateAvatarLines({
      name: current.avatarName || '桌宠',
      kind: current.kind,
      tone: current.voiceTone || undefined,
      count: 3,
      context,
    })
      .then((res) => {
        const lines = res.lines.map((line) => line.trim()).filter(Boolean).slice(0, 3);
        if (lines.length > 0) {
          if (surfaceCacheRef.current.size >= 80) {
            const oldest = surfaceCacheRef.current.keys().next().value;
            if (oldest) surfaceCacheRef.current.delete(oldest);
          }
          surfaceCacheRef.current.set(key, { lines, cursor: 0 });
        }
        return lines;
      })
      .catch(() => [] as string[])
      .finally(() => {
        surfacePendingRef.current.delete(key);
      });
    surfacePendingRef.current.set(key, task);
    return task;
  }, [surfaceKeyOf]);

  /** 结合当前页面与角色台词触发一句气泡；开启 AI 语境台词时异步替换为 AI 台词 */
  const speakForSurface = useCallback((
    surface: SurfaceInfo,
    scene: 'landing' | 'interact',
  ) => {
    const current = petRef.current;
    if (current.voiceVolume === 'off') return;
    const cached = takeCachedSurfaceLine(surface, scene);
    const local =
      cached ??
      ((current.aiContextLines ? pickLocalSurfaceLine(surface.title, scene) : '') ||
        pickRoleLine(current.interactionTexts));
    if (!local) return;
    const seq = ++surfaceSeqRef.current;
    speakLine(local);
    if (cached || !current.aiContextLines || !surface.title) return;
    void requestSurfaceLines(surface, scene).then((lines) => {
      if (seq !== surfaceSeqRef.current) return;
      const latest = petRef.current;
      if (latest.voiceVolume === 'off' || !latest.aiContextLines || isStreamingRef.current) return;
      const line = takeCachedSurfaceLine(surface, scene) ?? lines[0] ?? '';
      if (line) speakLine(line);
    });
  }, [requestSurfaceLines, speakLine, takeCachedSurfaceLine]);

  /** 自主移动到目标位置后按话量概率冒一句（移动端以当前页面作为落地语境） */
  const triggerLanding = useCallback(() => {
    const current = petRef.current;
    if (current.voiceVolume === 'off' || isStreamingRef.current) return;
    const profile = VOICE_RATE_PROFILES[current.voiceVolume];
    if (!profile) return;
    const now = Date.now();
    if (now - lastLandingBubbleAtRef.current < profile.landingCooldownMs) return;
    if (Math.random() >= profile.landingChance) return;
    lastLandingBubbleAtRef.current = now;
    speakForSurface(
      { kind: 'card', title: screenTitleOf(pathnameRef.current), summary: '' },
      'landing',
    );
  }, [speakForSurface]);

  /** 回复完成后按话量概率冒一句角色短句 */
  const doneLineRef = useRef('');
  useEffect(() => {
    if (!lingerText || isStreaming) return;
    if (doneLineRef.current === lingerText) return;
    doneLineRef.current = lingerText;
    const current = petRef.current;
    const profile = current.voiceVolume === 'off' ? null : VOICE_RATE_PROFILES[current.voiceVolume];
    if (!profile) return;
    if (Math.random() >= profile.doneChance) return;
    speakLine(pickRoleLine(current.interactionTexts));
  }, [lingerText, isStreaming, speakLine]);

  /** 待机时按话量节奏自言自语（流式输出/隐藏/拖动时不打扰） */
  useEffect(() => {
    if (!pet.active || hidden) return;
    const profile = pet.voiceVolume === 'off' ? null : VOICE_RATE_PROFILES[pet.voiceVolume];
    if (!profile) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const delay = profile.idleMinMs + Math.random() * (profile.idleMaxMs - profile.idleMinMs);
      timer = setTimeout(() => {
        const current = petRef.current;
        const currentProfile = current.voiceVolume === 'off' ? null : VOICE_RATE_PROFILES[current.voiceVolume];
        if (
          currentProfile &&
          !isStreamingRef.current &&
          Date.now() - lastSpeakAtRef.current >= currentProfile.idleMinMs
        ) {
          speakLine(pickRoleLine(current.interactionTexts));
        }
        schedule();
      }, delay);
    };
    schedule();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [pet.active, pet.voiceVolume, hidden, speakLine]);

  /** 会话出错：桌宠播一次「出错」，几秒后回到待机 */
  const sessionError = useChatStore((s) => s.error);
  const [errorVisible, setErrorVisible] = useState(false);
  /** 用户打断：流式结束后没有正文时短暂播放 */
  const [interruptedVisible, setInterruptedVisible] = useState(false);
  /** 打开 AI 面板后打招呼 */
  const [greetVisible, setGreetVisible] = useState(false);
  useEffect(() => {
    if (!sessionError) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setErrorVisible(true);
    const timer = setTimeout(() => setErrorVisible(false), 8000);
    return () => clearTimeout(timer);
  }, [sessionError]);
  useEffect(() => {
    if (!aiOpen) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setGreetVisible(true);
    const timer = setTimeout(() => setGreetVisible(false), 2500);
    return () => clearTimeout(timer);
  }, [aiOpen]);

  /** 回复中角标里的转圈 */
  const spin = useSharedValue(0);
  useEffect(() => {
    if (isStreaming) {
      spin.value = withRepeat(withTiming(360, { duration: 900, easing: Easing.linear }), -1, false);
    } else {
      cancelAnimation(spin);
      spin.value = 0;
    }
  }, [isStreaming, spin]);
  const spinStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${spin.value}deg` }] }));

  useEffect(() => {
    AsyncStorage.getItem(POS_KEY)
      .then((raw) => {
        const parsed = raw ? (JSON.parse(raw) as { x?: number; y?: number }) : null;
        setStored(
          typeof parsed?.x === 'number' && typeof parsed?.y === 'number'
            ? { x: parsed.x, y: parsed.y }
            : { x: -1, y: -1 },
        );
      })
      .catch(() => setStored({ x: -1, y: -1 }));
  }, []);

  // 落位:本地记录 > 默认右下角;形象尺寸/屏幕尺寸变化(切模型、旋转)时按新边界重新钳制
  useEffect(() => {
    if (!pet.active || size <= 0) return;
    const base = posRef.current ?? (stored && stored.x >= 0
      ? stored
      : { x: width - size - 14, y: tabBarTop - size });
    const nx = clamp(base.x, -size * tuckOut, width - size * tuckIn);
    /** 底部活动模式：桌宠始终站在底部悬浮菜单上沿，不沿用更高的旧位置 */
    const forceBottom =
      pet.kind === 'petx' &&
      pet.activityMode !== 'fixed' &&
      pet.activityScope === 'bottom';
    const ny = forceBottom
      ? Math.max(insets.top + 8, tabBarTop - size)
      : clamp(base.y, insets.top + 8, layoutHeight - size - 8);
    posRef.current = { x: nx, y: ny };
    x.value = nx;
    y.value = ny;
    // 恢复成贴边状态时也要带上倾斜
    tilt.value = nx <= -size * tuckOut + 0.5 ? tiltDeg : nx >= width - size * tuckIn - 0.5 ? -tiltDeg : 0;
    setAnchor({ x: nx, y: ny });
    setTucked(nx <= -size * tuckOut + 0.5 || nx >= width - size * tuckIn - 0.5);
  }, [
    pet.active, pet.kind, pet.activityMode, pet.activityScope,
    stored, size, width, layoutHeight, tabBarTop, insets.top, insets.bottom, x, y, tilt, tuckOut, tuckIn, tiltDeg,
  ]);

  // ── 自主活动：精灵图在页面上散步（撞边折返、按速度计时、行走/跳跃时播对应动作） ──
  useEffect(() => {
    const canWander = pet.kind === 'petx' && pet.activityMode === 'free' && !hidden && !dragging && size > 0;
    if (!canWander) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMoveDir(null);
      setAirborne(false);
      return;
    }
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** 底部模式沿底部悬浮菜单上沿水平移动；整屏模式在页面内随机 */
    const margin = pet.activityScope === 'bottom' ? 14 : 8;
    const minX = margin;
    const maxX = Math.max(minX, width - size - margin);
    const bottomY = tabBarTop - size;
    const minY = insets.top + 60;
    const frequency = pet.activityFrequency || 1;
    const moveChance = Math.min(1, Math.max(0, (typeof pet.activityMoveChance === 'number' ? pet.activityMoveChance : 90) / 100));
    const hopChance = Math.min(1, Math.max(0, (typeof pet.activityHopChance === 'number' ? pet.activityHopChance : 45) / 100));
    const stepOffChance = Math.min(1, Math.max(0, (typeof pet.activityStepOffChance === 'number' ? pet.activityStepOffChance : 25) / 100));
    const step = () => {
      if (!alive) return;
      // 按「开始行动概率」决定这次动不动；不动就继续原地待着
      if (Math.random() >= moveChance) {
        timer = setTimeout(step, (700 + Math.random() * 1800) / frequency);
        return;
      }
      const targetX = minX + Math.random() * Math.max(1, maxX - minX);
      let targetY: number;
      if (pet.activityScope === 'screen') {
        // 走出边缘：向更低位置掉落一段；否则在整屏可用高度内随机
        targetY = Math.random() < stepOffChance
          ? Math.min(bottomY, Math.max(minY, y.value + size * 0.3 + Math.random() * Math.max(1, bottomY - Math.min(bottomY, y.value + size * 0.3))))
          : minY + Math.random() * Math.max(1, bottomY - minY);
      } else {
        // 底部模式：只沿悬浮菜单上沿移动，落点始终固定在这一高度
        targetY = bottomY;
      }
      const distance = Math.abs(targetX - x.value) + Math.abs(targetY - y.value);
      // 每秒约 70dp × 速度倍率，限定在 0.45s ~ 6s，避免瞬移或走太久
      const duration = Math.min(6000, Math.max(450, (distance / (70 * pet.activitySpeed)) * 1000));
      const hop = Math.random() < hopChance;
      const landingY = pet.activityScope === 'bottom' ? bottomY : targetY;
      setMoveDir(targetX >= x.value ? 'right' : 'left');
      setAirborne(hop);
      x.value = withTiming(targetX, { duration, easing: Easing.inOut(Easing.quad) });
      if (hop) {
        // 抛物线跳跃：前半段抬升，后半段落回固定落点（底部模式落点不高于悬浮菜单）
        const peak = Math.max(minY, Math.min(y.value, landingY) - Math.min(36, size * 0.25));
        y.value = withSequence(
          withTiming(peak, { duration: duration / 2, easing: Easing.out(Easing.quad) }),
          withTiming(landingY, { duration: duration / 2, easing: Easing.in(Easing.quad) }),
        );
      } else {
        y.value = withTiming(targetY, { duration, easing: Easing.inOut(Easing.quad) });
      }
      timer = setTimeout(() => {
        if (!alive) return;
        setMoveDir(null);
        setAirborne(false);
        // 第一次活动离开贴边后恢复水平，不再保持贴边倾斜
        tilt.value = withTiming(0, { duration: MOVE_MS });
        posRef.current = { x: targetX, y: landingY };
        setAnchor({ x: targetX, y: landingY });
        setTucked(targetX <= -size * tuckOut + 0.5 || targetX >= width - size * tuckIn - 0.5);
        triggerLanding();
        // 停一会儿再走下一步，看起来像在“发呆”
        timer = setTimeout(step, (700 + Math.random() * 1800) / frequency);
      }, duration);
    };
    timer = setTimeout(step, 1200 / frequency);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      setMoveDir(null);
      setAirborne(false);
    };
  }, [
    pet.kind, pet.activityMode, pet.activitySpeed, pet.activityScope, pet.activityFrequency,
    pet.activityMoveChance, pet.activityHopChance, pet.activityStepOffChance, pet.size,
    hidden, dragging, width, layoutHeight, tabBarTop, size, insets.top, insets.bottom,
    x, y, tilt, tuckOut, tuckIn, triggerLanding,
  ]);

  const persist = useCallback((px: number, py: number) => {
    AsyncStorage.setItem(POS_KEY, JSON.stringify({ x: px, y: py })).catch(() => {});
  }, []);

  /** 落位后同步 JS 侧状态(气泡定位 + 贴边标记)并持久化 */
  const commitPos = useCallback((px: number, py: number) => {
    setAnchor({ x: px, y: py });
    setTucked(px <= -size * tuckOut + 0.5 || px >= width - size * tuckIn - 0.5);
    persist(px, py);
  }, [persist, size, width, tuckOut, tuckIn]);

  // ── 向最后操作位置移动：每次点击/触摸屏幕后走向该位置（Web 端「跟随鼠标」在移动端按触摸位置处理） ──
  useEffect(() => {
    const isTargetMode =
      pet.kind === 'petx' && (pet.activityMode === 'action' || pet.activityMode === 'mouse');
    if (!isTargetMode || hidden || dragging || size <= 0) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let teleporting = false;
    const later = (fn: () => void, ms: number) => {
      const id = setTimeout(() => {
        if (alive) fn();
      }, ms);
      timers.push(id);
    };
    const margin = pet.activityScope === 'bottom' ? 14 : 8;
    const minX = margin;
    const maxX = Math.max(minX, width - size - margin);
    const bottomY = tabBarTop - size;
    const minY = Math.min(insets.top + 60, bottomY);
    const maxY = Math.max(insets.top + 60, bottomY);
    /** 上一次触发移动的触摸点：移动不超过屏幕对角线 10% 不触发跟随/传送 */
    let lastMovePoint: { x: number; y: number } | null = null;
    const followMinDistance = Math.hypot(width, layoutHeight) * 0.1;
    const unsubscribe = subscribeTouchPoint((point) => {
      // 助手流式输出期间不跟随触摸位置
      if (!alive || teleporting || isStreamingRef.current) return;
      const current = posRef.current ?? { x: x.value, y: y.value };
      // 点在桌宠自己身上（点击打开助手/拖动）不触发移动
      if (
        point.x >= current.x && point.x <= current.x + size &&
        point.y >= current.y && point.y <= current.y + size
      ) {
        return;
      }
      const base = lastMovePoint ?? { x: current.x + size / 2, y: current.y + size / 2 };
      if (Math.hypot(point.x - base.x, point.y - base.y) < followMinDistance) return;
      lastMovePoint = { x: point.x, y: point.y };
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      cancelAnimation(x);
      cancelAnimation(y);
      const targetX = clamp(point.x - size / 2, minX, maxX);
      const targetY =
        pet.activityScope === 'bottom'
          ? bottomY
          : clamp(point.y - size, minY, maxY);
      const landingY = targetY;
      if (pet.activityTravel === 'teleport') {
        // 传送：黑色椭圆传送门；入口在角色前进方向一侧，出口在目标反方向一侧（运动方向统一）
        cancelAnimation(tilt);
        tilt.value = withTiming(0, { duration: 160 });
        const startCx = x.value + size / 2;
        const startCy = y.value + size / 2;
        const destCx = targetX + size / 2;
        const destCy = landingY + size / 2;
        const dx = destCx - startCx;
        const dy = destCy - startCy;
        const dir: TeleportDir =
          Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down');
        const horizontal = dir === 'left' || dir === 'right';
        // 保持椭圆形状并再压扁 30%，只缩放长边：
        // 左右传送竖椭圆长边（高）适配角色高度，上下传送横椭圆长边（宽）适配角色宽度
        const fitted = petBoxRef.current;
        const charW = fitted?.width ?? size;
        const charH = fitted?.height ?? size * (208 / 192);
        const shortLongRatio = (0.44 / 0.84) * 0.7 * 0.5;
        const portalLong = (horizontal ? charH : charW) * 1.06;
        const portalW = Math.round(horizontal ? portalLong * shortLongRatio : portalLong);
        const portalH = Math.round(horizontal ? portalLong : portalLong * shortLongRatio);
        const jumpDist = horizontal ? charW * 0.5 + portalW * 0.3 : charH * 0.5 + portalH * 0.3;
        const moveX = dir === 'left' ? -1 : dir === 'right' ? 1 : 0;
        const moveY = dir === 'up' ? -1 : dir === 'down' ? 1 : 0;
        const clampPortal = (px: number, py: number) => ({
          x: clamp(px, portalW / 2 + 4, width - portalW / 2 - 4),
          y: clamp(py, portalH / 2 + 4, layoutHeight - portalH / 2 - 4),
        });
        const enterPortal = clampPortal(startCx + moveX * jumpDist, startCy + moveY * jumpDist);
        const exitPortal = clampPortal(destCx - moveX * jumpDist, destCy - moveY * jumpDist);

        teleporting = true;
        // 左右进出播行走动作，上下进出播跳跃动作
        if (horizontal) {
          setMoveDir(dir === 'left' ? 'left' : 'right');
          setAirborne(false);
        } else {
          setMoveDir(null);
          setAirborne(true);
        }
        // 阶段 1：入口传送门打开，角色慢→快加速钻进去并缩小消失
        setPortal({ dir, x: enterPortal.x, y: enterPortal.y, w: portalW, h: portalH });
        portalScale.value = 0.15;
        portalOpacity.value = 0;
        portalScale.value = withTiming(1, { duration: TELEPORT_PORTAL_MS, easing: Easing.out(Easing.quad) });
        portalOpacity.value = withTiming(1, { duration: TELEPORT_PORTAL_MS });
        x.value = withTiming(enterPortal.x - size / 2, { duration: TELEPORT_IN_MS, easing: Easing.in(Easing.quad) });
        y.value = withTiming(enterPortal.y - size / 2, { duration: TELEPORT_IN_MS, easing: Easing.in(Easing.quad) });
        fxScale.value = withTiming(0.12, { duration: TELEPORT_IN_MS, easing: Easing.in(Easing.quad) });
        fxOpacity.value = withTiming(0, { duration: TELEPORT_IN_MS - 40 });

        later(() => {
          // 阶段 2：落位到出口传送门，角色快→慢减速跳出并放大恢复
          x.value = exitPortal.x - size / 2;
          y.value = exitPortal.y - size / 2;
          fxScale.value = 0.12;
          fxOpacity.value = 0;
          if (horizontal) {
            setMoveDir(dir === 'left' ? 'left' : 'right');
            setAirborne(false);
          } else {
            setMoveDir(null);
            setAirborne(true);
          }
          setPortal({ dir, x: exitPortal.x, y: exitPortal.y, w: portalW, h: portalH });
          portalScale.value = 0.15;
          portalOpacity.value = 0;
          portalScale.value = withTiming(1, { duration: TELEPORT_PORTAL_MS, easing: Easing.out(Easing.quad) });
          portalOpacity.value = withTiming(1, { duration: TELEPORT_PORTAL_MS });
          x.value = withTiming(targetX, { duration: TELEPORT_OUT_MS, easing: Easing.out(Easing.cubic) });
          y.value = withTiming(landingY, { duration: TELEPORT_OUT_MS, easing: Easing.out(Easing.cubic) });
          fxScale.value = withTiming(1, { duration: TELEPORT_OUT_MS, easing: Easing.out(Easing.cubic) });
          fxOpacity.value = withTiming(1, { duration: TELEPORT_OUT_MS - 80, easing: Easing.out(Easing.quad) });
          later(() => {
            // 阶段 3：落地缓冲（压扁→回弹→稳定），传送门同时合上
            setMoveDir(null);
            setAirborne(false);
            landScaleX.value = withSequence(
              withTiming(1.12, { duration: 130, easing: Easing.out(Easing.quad) }),
              withTiming(0.94, { duration: 150, easing: Easing.inOut(Easing.quad) }),
              withTiming(1.04, { duration: 100, easing: Easing.inOut(Easing.quad) }),
              withTiming(0.985, { duration: 50, easing: Easing.inOut(Easing.quad) }),
              withTiming(1, { duration: 50, easing: Easing.inOut(Easing.quad) }),
            );
            landScaleY.value = withSequence(
              withTiming(0.82, { duration: 130, easing: Easing.out(Easing.quad) }),
              withTiming(1.08, { duration: 150, easing: Easing.inOut(Easing.quad) }),
              withTiming(0.96, { duration: 100, easing: Easing.inOut(Easing.quad) }),
              withTiming(1.015, { duration: 50, easing: Easing.inOut(Easing.quad) }),
              withTiming(1, { duration: 50, easing: Easing.inOut(Easing.quad) }),
            );
            portalScale.value = withTiming(0.15, { duration: TELEPORT_PORTAL_MS, easing: Easing.in(Easing.quad) });
            portalOpacity.value = withTiming(0, { duration: TELEPORT_PORTAL_MS, easing: Easing.in(Easing.quad) });
            posRef.current = { x: targetX, y: landingY };
            commitPos(targetX, landingY);
            triggerLanding();
            later(() => {
              portalScale.value = 0;
              portalOpacity.value = 0;
              fxScale.value = 1;
              fxOpacity.value = 1;
              landScaleX.value = 1;
              landScaleY.value = 1;
              teleporting = false;
              setPortal(null);
            }, Math.max(TELEPORT_LAND_MS, TELEPORT_PORTAL_MS) + 20);
          }, TELEPORT_OUT_MS);
        }, TELEPORT_IN_MS);
        return;
      }
      // 逐个跳跃：跳向目标位置（抛物线）
      const distance = Math.abs(targetX - x.value) + Math.abs(targetY - y.value);
      const duration = Math.min(6000, Math.max(450, (distance / (70 * pet.activitySpeed)) * 1000));
      setMoveDir(targetX >= x.value ? 'right' : 'left');
      setAirborne(distance > 12);
      x.value = withTiming(targetX, { duration, easing: Easing.inOut(Easing.quad) });
      if (distance > 12) {
        const peak = Math.max(insets.top + 8, Math.min(y.value, landingY) - Math.min(36, size * 0.25));
        y.value = withSequence(
          withTiming(peak, { duration: duration / 2, easing: Easing.out(Easing.quad) }),
          withTiming(landingY, { duration: duration / 2, easing: Easing.in(Easing.quad) }),
        );
      } else {
        y.value = withTiming(landingY, { duration, easing: Easing.inOut(Easing.quad) });
      }
      timer = setTimeout(() => {
        if (!alive) return;
        setMoveDir(null);
        setAirborne(false);
        tilt.value = withTiming(0, { duration: MOVE_MS });
        posRef.current = { x: targetX, y: landingY };
        commitPos(targetX, landingY);
        triggerLanding();
      }, duration);
    });
    return () => {
      alive = false;
      unsubscribe();
      if (timer) clearTimeout(timer);
      timers.forEach((id) => clearTimeout(id));
      cancelAnimation(fxScale);
      cancelAnimation(fxOpacity);
      cancelAnimation(portalScale);
      cancelAnimation(portalOpacity);
      cancelAnimation(landScaleX);
      cancelAnimation(landScaleY);
      fxScale.value = 1;
      fxOpacity.value = 1;
      portalScale.value = 0;
      portalOpacity.value = 0;
      landScaleX.value = 1;
      landScaleY.value = 1;
      setPortal(null);
      setMoveDir(null);
      setAirborne(false);
    };
  }, [
    pet.kind, pet.activityMode, pet.activityTravel, pet.activitySpeed, pet.activityScope, pet.size,
    hidden, dragging, width, layoutHeight, tabBarTop, size, insets.top, insets.bottom,
    x, y, tilt, fxScale, fxOpacity, portalScale, portalOpacity, landScaleX, landScaleY,
    commitPos, triggerLanding,
  ]);

  const handleOpen = useCallback(() => {
    haptics.tap();
    openAI();
  }, [openAI]);

  const handleInteract = useCallback(() => {
    haptics.tap();
    setMotionTick((v) => v + 1);
    const current = petRef.current;
    if (current.voiceVolume === 'off') return;
    speakForSurface(
      { kind: 'card', title: screenTitleOf(pathnameRef.current), summary: '' },
      'interact',
    );
  }, [speakForSurface]);

  /** 形象量出可见范围后回传:换模型/换尺寸时先清空,避免沿用旧形象的框 */
  const handleFit = useCallback((box: PetFitBox) => {
    petBoxRef.current = box;
    setPetBox(box);
  }, []);
  useEffect(() => {
    petBoxRef.current = null;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPetBox(null);
  }, [pet.webUrl, pet.spriteUrl, size]);

  const pan = Gesture.Pan()
    .minDistance(4)
    .onStart(() => {
      startX.value = x.value;
      startY.value = y.value;
      // 拖动过程中先摆正,松手再按落位决定是否倾斜
      tilt.value = withTiming(0, { duration: 120 });
      runOnJS(setDragging)(true);
    })
    .onUpdate((e) => {
      x.value = startX.value + e.translationX;
      y.value = startY.value + e.translationY;
    })
    .onEnd(() => {
      const minX = -size * tuckOut;
      const maxX = width - size * tuckIn;
      const minY = insets.top + 8;
      const maxY = layoutHeight - size - 8;
      let nx = Math.min(Math.max(x.value, minX), Math.max(minX, maxX));
      const ny = Math.min(Math.max(y.value, minY), Math.max(minY, maxY));
      // 靠近左右边缘:贴边收起(只留一部分在屏幕内)并向内倾斜
      if (nx < EDGE) nx = minX;
      else if (nx > width - size - EDGE) nx = maxX;
      const nextTilt = nx <= minX + 0.5 ? tiltDeg : nx >= maxX - 0.5 ? -tiltDeg : 0;
      x.value = withTiming(nx, { duration: MOVE_MS });
      y.value = withTiming(ny, { duration: MOVE_MS });
      tilt.value = withTiming(nextTilt, { duration: MOVE_MS });
      runOnJS(commitPos)(nx, ny);
      runOnJS(setDragging)(false);
    });

  const tap = Gesture.Tap().onEnd((_e, success) => {
    if (success) runOnJS(handleOpen)();
  });

  const longPress = Gesture.LongPress()
    .minDuration(400)
    // eslint-disable-next-line react-hooks/refs
    .onStart(() => {
      runOnJS(handleInteract)();
    });

  const gesture = Gesture.Race(longPress, pan, tap);

  const petStyle = useAnimatedStyle(() => {
    // 角色大小倍率只作用于精灵图（Live2D 有自己的占比参数）；传送时再叠加缩放与落地缓冲
    const baseScale = (pet.kind === 'petx' ? pet.activityScale : 1) * fxScale.value;
    return {
      // 边界钳制放在 UI 线程:旋转/拖动到屏幕外也不会跑丢
      opacity: hidden ? 0 : fxOpacity.value,
      transform: [
        { translateX: Math.min(Math.max(x.value, -size * tuckOut), width - size * tuckIn) },
        { translateY: Math.min(Math.max(y.value, insets.top + 8), layoutHeight - size - 8) },
        { rotate: `${tilt.value}deg` },
        { scaleX: baseScale * landScaleX.value },
        { scaleY: baseScale * landScaleY.value },
      ],
    };
  });
  /** 角标挂在会倾斜的容器里,自身反向转回来保持水平 */
  const badgeTiltStyle = useAnimatedStyle(() => ({ transform: [{ rotate: `${-tilt.value}deg` }] }));
  /** 传送门缩放/透明度动画 */
  const portalStyle = useAnimatedStyle(() => ({
    transform: [{ scale: portalScale.value }],
    opacity: portalOpacity.value,
  }));

  // ── 气泡 / 角标 ──
  const bubbleVisible = !hidden && (isStreaming ? !!streamPreview : (!!speech || !!lingerText));
  const bubbleText = isStreaming ? streamPreview : (speech || lingerText);
  const bubbleMeta = isStreaming
    ? KIND_META[bubbleKind]
    : speech
      ? { icon: Sparkles, label: pet.avatarName || '桌宠', color: colors.primary }
      : KIND_META.done;
  const BubbleIcon = bubbleMeta.icon;

  /** 角标:待确认 > 回复中 > 刚回复完(几秒后消失) */
  const badge: 'confirming' | 'streaming' | 'done' | null = hasConfirming
    ? 'confirming'
    : isStreaming
      ? 'streaming'
      : lingerText
        ? 'done'
        : null;
  const badgeColor = badge === 'confirming' ? '#f59e0b' : badge === 'streaming' ? colors.primary : '#10b981';
  /** 形象动作：待确认 > 思考/工具/回复中 > 出错 > 拖动 > 打招呼 > 打断 > 完成 > 待机 */
  const petState: PetState = hasConfirming
    ? 'confirming'
    : isStreaming
      ? bubbleKind === 'tool' ? 'tool' : bubbleKind === 'thinking' ? 'thinking' : 'streaming'
      : errorVisible
        ? 'error'
        : dragging
          ? 'drag'
          : greetVisible
            ? 'greet'
            : interruptedVisible
              ? 'interrupted'
              : lingerText
                ? 'done'
                : 'idle';

  // AI 助手已关闭、形象未启用、或既没有可动模型 / 静态兜底 / 精灵图时不做透明占位
  if (!ai.enabled || !pet.active || (!pet.webUrl && !pet.staticUrl && !pet.spriteUrl)) return null;

  /** 桌宠中心在屏幕左半边 → 气泡/角标放在它右侧;反之放左侧(永远朝屏幕内) */
  const sideLeft = (anchor?.x ?? 0) + size / 2 < width / 2;
  /**
   * 角标默认挂右上角;桌宠贴右边收起时露在屏幕内的是左半边,
   * 角标要跟着翻到左上角,否则会挂在屏幕外。
   */
  const badgeOnLeft = tucked && !sideLeft;

  /** 人物的左右边界:优先用形象量出来的可见范围,没量到就按画布内缩估算 */
  const boxLeft = petBox ? (petBox.x ?? Math.max(0, (size - petBox.width) / 2)) : size * BUBBLE_SIDE_INSET;
  const boxTop = petBox ? (petBox.y ?? 0) : 0;
  const bodyLeft = boxLeft;
  const bodyRight = petBox ? boxLeft + petBox.width : size * (1 - BUBBLE_SIDE_INSET);
  const bodyTop = boxTop;
  const bodyBottom = petBox ? boxTop + petBox.height : size;

  /** 角标贴人物头肩外侧(量到可见范围时),左右两侧对称只外扩 6dp */
  const badgeStyle = {
    top: Math.max(-2, bodyTop - 4),
    left: Math.max(-2, badgeOnLeft ? bodyLeft - 6 : bodyRight - 14),
  };

  /**
   * 气泡定位:上方空间够就放上面,水平方向对齐人物的外缘(不是画布边缘),
   * 这样气泡与人物贴得近,不会隔出一大段空白。
   */
  const bubbleW = Math.min(BUBBLE_W, width - 32);
  const above = (anchor?.y ?? 0) + bodyTop > 120;
  const bubbleStyle = anchor && {
    width: bubbleW,
    ...(above
      ? { bottom: layoutHeight - (anchor.y + bodyTop) + BUBBLE_GAP }
      : { top: anchor.y + bodyBottom + BUBBLE_GAP }),
    left: clamp(
      sideLeft
        ? anchor.x + bodyLeft
        : anchor.x + bodyRight - bubbleW,
      12,
      width - bubbleW - 12,
    ),
  };

  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="box-none"
      onLayout={(e) => {
        const h = Math.round(e.nativeEvent.layout.height);
        if (h > 0 && h !== containerHeight) setContainerHeight(h);
      }}
    >
      {/* 流式回复气泡:独立于桌宠定位,不跟着贴边倾斜一起转 */}
      {bubbleVisible && bubbleStyle && (
        <View
          pointerEvents="none"
          style={[
            styles.bubble,
            bubbleStyle,
            { backgroundColor: colors.card, borderColor: colors.border },
            palette.mode === 'dark' ? styles.bubbleShadowDark : styles.bubbleShadowLight,
          ]}
        >
          <View style={[styles.bubbleHeader, { backgroundColor: alpha(bubbleMeta.color, 0.12) }]}>
            <BubbleIcon size={10} color={bubbleMeta.color} />
            <Text style={{ fontSize: 9.5, fontWeight: '600', color: bubbleMeta.color }}>
              {bubbleMeta.label}
            </Text>
          </View>
          <Text
            numberOfLines={BUBBLE_LINES}
            style={{ fontSize: 11, lineHeight: 15, color: colors.foreground, paddingHorizontal: 8, paddingVertical: 6 }}
          >
            {bubbleText}
          </Text>
        </View>
      )}

      <GestureDetector gesture={gesture}>
        <Animated.View
          pointerEvents={hidden ? 'none' : 'auto'}
          style={[
            styles.host,
            // 倾斜支点放在身体下部:贴边时头肩向内探,和 Web 端一致
            { width: size, height: size, opacity: hidden ? 0 : 1, transformOrigin: '50% 85%' },
            petStyle,
          ]}
          accessible={!hidden}
          accessibilityRole="button"
          accessibilityLabel="打开 AI 助手（可拖动）"
        >
          <PetAvatar
            pet={pet}
            size={size}
            active={!hidden}
            paused={hidden}
            state={petState}
            motionTick={motionTick}
            moveDirection={moveDir}
            animation={airborne ? 'jumping' : undefined}
            onFit={handleFit}
          />

          {/* 状态角标:贴边收起时翻到仍然可见的一侧,位置贴着人物头肩 */}
          {!!badge && (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.badge,
                badgeStyle,
                { backgroundColor: badgeColor, borderColor: colors.background },
                badgeTiltStyle,
              ]}
            >
              {badge === 'confirming' ? (
                <Bell size={11} color="#ffffff" />
              ) : badge === 'streaming' ? (
                <Animated.View style={spinStyle}>
                  <Loader2 size={11} color="#ffffff" />
                </Animated.View>
              ) : (
                <Check size={11} color="#ffffff" />
              )}
            </Animated.View>
          )}
        </Animated.View>
      </GestureDetector>

      {/* 传送门：黑色椭圆（模拟视线角度透视变形），画在角色上层形成“钻入/钻出”的遮挡 */}
      {portal && (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.portal,
            {
              width: portal.w,
              height: portal.h,
              left: portal.x - portal.w / 2,
              top: portal.y - portal.h / 2,
            },
            portalStyle,
          ]}
        >
          {/* 用椭圆路径 + 径向渐变画真实椭圆（圆角矩形在宽高不等时只会变成胶囊形，不是椭圆） */}
          <Svg width="100%" height="100%" viewBox={`0 0 ${portal.w} ${portal.h}`}>
            <Defs>
              <RadialGradient id="petPortalGrad" cx="50%" cy="50%" rx="50%" ry="50%">
                <Stop offset="0%" stopColor="#000000" stopOpacity={1} />
                <Stop offset="58%" stopColor="#000000" stopOpacity={1} />
                <Stop offset="82%" stopColor="#14141c" stopOpacity={1} />
                <Stop offset="100%" stopColor="#2a2a38" stopOpacity={1} />
              </RadialGradient>
            </Defs>
            <Ellipse
              cx={portal.w / 2}
              cy={portal.h / 2}
              rx={Math.max(0.5, portal.w / 2 - 0.5)}
              ry={Math.max(0.5, portal.h / 2 - 0.5)}
              fill="url(#petPortalGrad)"
              stroke="rgba(255,255,255,0.18)"
              strokeWidth={1}
            />
          </Svg>
        </Animated.View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: 0,
    top: 0,
  },
  portal: {
    position: 'absolute',
    zIndex: 30,
  },
  badge: {
    position: 'absolute',
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bubble: {
    position: 'absolute',
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  bubbleHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
  },
  bubbleShadowLight: {
    shadowColor: '#0f172a',
    shadowOpacity: 0.1,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  bubbleShadowDark: {
    shadowColor: '#000000',
    shadowOpacity: 0.4,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
});
