import { useEffect, useMemo, useRef, useState } from 'react';
import { buildImportMessage, parseImportMessage, IMPORT_AI_SOURCES, IMPORT_SOURCE_LABELS, isAwaitingUserAction } from '@homibook/core';
import { ActivityIndicator, BackHandler, FlatList, Image, Keyboard, NativeScrollEvent, NativeSyntheticEvent, Platform, Pressable, SectionList, StyleSheet, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Markdown from 'react-native-markdown-display';
import { AlertTriangle, ArrowDown, Bot, Camera, Check, ChevronDown, Copy, FileText, FileUp, Globe, ImagePlus, List, Mic, MoreHorizontal, Pencil, Plus, RefreshCw, Send, Settings, Shirt, Sparkles, StopCircle, Trash2, X } from 'lucide-react-native';
import * as Clipboard from 'expo-clipboard';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { useTheme, alpha, haptics } from '@/theme';
import { Text } from '@/components/ui/Text';
import { LoadingState } from '@/components/ui/LoadingState';
import { useAppearProgress } from '@/components/ui/useAppearAnimation';
import { FormSheet } from '@/components/chrome/FormSheet';
import { ConfirmSheet } from '@/components/chrome/ConfirmSheet';
import { showToast } from '@/components/chrome/Toast';
import { ImageLightbox, isImageUrl } from '@/components/ui/AttachmentViewer';
import { GREETING_ID, setStreamPaused, useChatStore, useSessionView, type ChatSession } from '@/stores/chat';
import { useUIShell } from '@/components/chrome/chrome';
import { uploadImage, loadToolNames } from '@/services/chat';
import { isBillFile, uploadImportFile } from '@/services/import';
import { DownloadModeSheet } from '@/components/chrome/DownloadModeSheet';
import { downloadAttachment, resolveRemoteUrl, type DownloadMode } from '@/services/http';
import { useAssistantProfile } from '@/hooks/useAssistantProfile';
import { useVoiceInput } from '@/hooks/useVoiceInput';
import { useVoiceEnabled } from '@/hooks/useVoiceEnabled';
import { useLive2DAvatar } from '@/hooks/useLive2DAvatar';
import { PetAvatar } from './PetAvatar';
import type { Message, MessageBlock, ChatInjection } from '@homibook/core';




// 拆分出的子组件(工具卡/导入预览卡)
import { ToolCard, ImageReadHint } from './ToolCard';
import { ImportFileCard } from './ImportPreviewCard';
import { NestedSquares } from './NestedSquares';
import { ChatReasoning } from './ChatReasoning';
import { Collapse } from '@/components/ui/Collapse';
import { VoiceLevelBars } from './VoiceLevelBars';
import { AnimatedPressable } from '@/components/AnimatedPressable';

// AI 财务助手聊天主体(可嵌入:AI 弹窗 / 记一笔弹窗 AI tab)
// 复刻 web 端 ChatWindow 能力:流式/Markdown/思考块/工具卡(确认·补充信息·切换账本)/小票上传/账单导入/联网搜索/重发
// 根布局为普通 View flex:1 三段式(会话工具行/消息列表/输入区),由宿主提供弹窗与键盘避让容器

function timeAgo(iso: string): string {
  const ts = new Date(iso).getTime();
  if (!ts || isNaN(ts)) return '-';
  const diff = Date.now() - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

/**
 * 消息是否有可渲染内容 —— 空文本块不计入。
 * 与 web `MessageBubble` 的口径一致:那里对每个 block 单独渲染气泡,空 text 块 `return null`;
 * 移动端的气泡是包住所有 block 的外层容器,所以必须在外面判断,否则纯附件消息会留下一个空气泡。
 */
function hasRenderableBlocks(message: Message): boolean {
  return message.blocks.some((b) => (b.type === 'text' ? !!b.content.trim() : true));
}

/** 取消息的全部文本内容(与 web MessageBubble.getMessageText 同口径) */
function getMessageText(message: Message): string {
  return message.blocks
    .filter((b): b is Extract<MessageBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.content)
    .join('\n');
}

/** 空状态里模型（替换默认 Bot 头像）的展示尺寸 */
const PET_HERO_SIZE = 120;
/** 有对话后模型放在列表顶部右侧的展示尺寸（比空状态小，减少占用） */
const PET_CHAT_SIZE = 84;

// onClose:宿主为独立弹窗时提供关闭按钮(渲染在工具行右侧);嵌入 RecordModal 等容器时不传
// shareIntake:仅全局 AI 弹窗传 true —— 系统分享带入的草稿只由该实例消费
// (记一笔的 AI 实例可能同时处于挂载状态,不参与消费以免把待发图片截走)
export function AIAssistant({ onClose, shareIntake, hideChatPet }: { onClose?: () => void; shareIntake?: boolean; hideChatPet?: boolean }) {
  const { colors } = useTheme();
  const router = useRouter();
  const { currentLedger, pendingShare, consumePendingShare, closeAI, closeRecord } = useUIShell();
  const bookId = currentLedger.id;

  const [input, setInput] = useState('');
  // 联网开关放在 chat store:发送与确认后续写(/confirm)两条请求都要带同一状态
  const webSearchEnabled = useChatStore((s) => s.webSearchEnabled);
  const setWebSearchEnabled = useChatStore((s) => s.setWebSearchEnabled);
  /** 编辑态:非 null 表示正在编辑这条用户消息(复用下方输入框,发送后重新发送并移除该消息及之后的全部消息) */
  const [editingMsg, setEditingMsg] = useState<Message | null>(null);
  const inputRef = useRef<TextInput>(null);
  // 语音记账：录音转写后填入输入框（可编辑），用户确认发送后走现有自然语言记账链路
  const voiceEnabled = useVoiceEnabled();
  const voice = useVoiceInput({
    onText: (text) => {
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text));
      requestAnimationFrame(() => inputRef.current?.focus());
    },
  });
  // 进入语音输入（长按输入框 / 点击麦克风）时收起键盘与聚焦，避免输入框长按的系统菜单遮挡
  useEffect(() => {
    if (voice.status === 'idle') return;
    inputRef.current?.blur();
    Keyboard.dismiss();
  }, [voice.status]);
  const voiceCancelling = voice.status === 'recording' && voice.cancelHint;
  const voiceAccent = voiceCancelling ? colors.expense : colors.primary;
  const voiceElapsedText = `${Math.floor(voice.elapsed / 60)}:${String(voice.elapsed % 60).padStart(2, '0')}`;
  const voiceStatusLabel = voice.status === 'preparing'
    ? '正在准备…'
    : voice.status === 'transcribing'
      ? '正在识别语音…'
      : voiceCancelling
        ? '松开取消'
        : '正在聆听';
  const voiceSubHint = voice.status === 'preparing'
    ? '正在开启麦克风'
    : voice.status === 'transcribing'
      ? '结果将自动填入输入框'
      : voiceCancelling
        ? '松手不会上传'
        : '';
  // 语音覆盖层入场(共享值驱动,避免使用 entering)
  const voiceAppear = useAppearProgress({ active: voice.status !== 'idle', duration: 180 });
  const voiceOverlayAnim = useAnimatedStyle(() => ({
    opacity: voiceAppear.value,
    transform: [{ translateY: (1 - voiceAppear.value) * 6 }],
  }));
  const [pendingImages, setPendingImages] = useState<{ id: string; uri: string; fullUrl: string; originalFilename: string }[]>([]);
  const [sessionListOpen, setSessionListOpen] = useState(false);
  /** 顶部「更多」菜单(形象设置 / 助手设置) */
  const [moreOpen, setMoreOpen] = useState(false);
  /** 刚复制过的消息 id，用于把「复制」短暂切成「已复制」 */
  const [copiedId, setCopiedId] = useState<string | null>(null);
  /** 待确认删除的会话:抽屉里的删除是危险操作,先弹确认再执行 */
  const [sessionToDelete, setSessionToDelete] = useState<ChatSession | null>(null);
  // 会话列表抽屉入场(共享值驱动,替代 entering —— 见 useAppearAnimation.ts 顶部说明)
  const drawerAppear = useAppearProgress({ active: sessionListOpen });
  const drawerAnim = useAnimatedStyle(() => ({
    opacity: drawerAppear.value,
    transform: [{ translateX: -(1 - drawerAppear.value) * 48 }],
  }));
  const insets = useSafeAreaInsets();
  // 导入弹窗(自定义来源选择,对齐 web DropdownMenu 的支付宝/微信/京东三选项)
  const [importSheetOpen, setImportSheetOpen] = useState(false);
  // 全屏图片预览(待发缩略图 / 消息附件图共用)
  const [lightbox, setLightbox] = useState<{ images: string[]; index: number } | null>(null);
  const listRef = useRef<FlatList>(null);
  // 列表是否接近底部:仅接近底部时自动跟随滚动,用户上翻(查看历史/批量确认工具卡)时内容变化不再强制滚到底
  const isAtBottomRef = useRef(true);
  // 是否贴底(state 版,用于控制「回到底部」按钮显隐)
  const [atBottom, setAtBottom] = useState(true);
  // 刚打开/切换会话:后续几批消息到达都要重新贴底,直到用户自己上翻
  const forceBottomRef = useRef(true);
  /** 切会话时内容区的滑入/淡入(初始 1 = 正常显示,切会话时从 0.3/12px 动画到 1/0) */
  const enterOpacity = useSharedValue(1);
  const enterY = useSharedValue(0);
  const sessionEnterStyle = useAnimatedStyle(() => ({
    opacity: enterOpacity.value,
    transform: [{ translateY: enterY.value }],
  }));
  // 手指是否按在列表上:按住期间绝不程序化滚动 —— Android 原生 ScrollView 在滚动时会抢走触摸响应,
  // 使按下的卡片/按钮收不到 onPress。文本增量已由 setStreamPaused 冻结,但工具卡等结构性事件
  // 仍会即时改变布局,故保留这层保护。
  const userTouchingRef = useRef(false);

  const {
    sessions, sessionsLoading, currentSessionId,
    loadSessions, openSession, newSession, deleteSession,
    sendMessage, truncateMessagesFrom, stopStreaming,
  } = useChatStore();
  // 当前会话消息（单条线性链）
  const { messages, loading: messagesLoading } = useSessionView();
  // 助手名称、自定义招呼语与快捷短语(与 Web 端共用后端配置)
  const { name: assistantName, greeting: greetingText, quickPrompts } = useAssistantProfile();
  // Live2D 形象:沿用 Web 端配置,运行库由部署者服务器提供(移动端不支持上传)
  const live2dPet = useLive2DAvatar();
  // greeting 是本地锚点,不算「有对话」:只有真实消息才把桌宠收到左上角
  const hasConversation = messages.some((m) => m.id !== GREETING_ID);

  /** greeting 是本地锚点消息(不入库)，渲染时按当前配置实时替换文案 */
  const displayMessages = useMemo(
    () =>
      messages.map((m) =>
        m.id === GREETING_ID
          ? { ...m, blocks: [{ id: 'greeting-text', type: 'text' as const, content: greetingText }] }
          : m,
      ),
    [messages, greetingText],
  );

  // 当前会话(标题栏展示)
  const currentSession = sessions.find((s) => s.id === currentSessionId);
  /** 「今天」的日期键:在打开抽屉的事件里取一次(渲染期间读时钟会触发 react-hooks/purity) */
  const [todayKey, setTodayKey] = useState('');
  /** 会话按「今天/昨天/日期」分组(与 web 端会话列表口径一致,长列表更好扫读) */
  const sessionGroups = useMemo(() => {
    const groups: { title: string; data: ChatSession[] }[] = [];
    const yesterdayKey = todayKey ? new Date(new Date(todayKey).getTime() - 86400000).toDateString() : '';
    for (const s of sessions) {
      const d = new Date(s.updatedAt).toDateString();
      const title = d === todayKey ? '今天' : d === yesterdayKey ? '昨天' : new Date(s.updatedAt).toLocaleDateString('zh-CN');
      const last = groups[groups.length - 1];
      if (last && last.title === title) last.data.push(s);
      else groups.push({ title, data: [s] });
    }
    return groups;
  }, [sessions, todayKey]);
  // 服务端返回的附件/图片 url 多为相对路径,统一转完整地址(含 host 校准,见 http.resolveRemoteUrl)
  const isStreaming = useChatStore((s) => s.sessionCache[s.currentSessionId ?? '']?.isStreaming ?? false);

  // 回复中的「停止」按钮:呼吸光晕 + 图标脉冲(一轮约 1.6s,与 web 端节奏一致)
  const stopPulse = useSharedValue(0);
  useEffect(() => {
    if (isStreaming) {
      stopPulse.value = withRepeat(
        withTiming(1, { duration: 800, easing: Easing.inOut(Easing.ease) }),
        -1,
        true,
      );
    } else {
      cancelAnimation(stopPulse);
      stopPulse.value = withTiming(0, { duration: 160 });
    }
    return () => cancelAnimation(stopPulse);
  }, [isStreaming, stopPulse]);

  // worklet(useAnimatedStyle)运行在 UI 线程,不能调用 alpha 这类普通 JS 函数 —— 颜色先在 JS 线程算好
  const stopColor = colors.destructive;
  const stopBorderColor = alpha(stopColor, 0.5);
  const stopGlowColor = alpha(stopColor, 0.14);

  // 与 web `.stop-btn-streaming` 对齐:透明底 + 内发光呼吸(用内部遮罩模拟 inset shadow),无外阴影
  const stopGlowAnim = useAnimatedStyle(() => ({
    opacity: 0.15 + stopPulse.value * 0.6,
  }));
  /** 图标收缩脉冲(与 web 的 stop-icon-pulse 一致) */
  const stopIconAnim = useAnimatedStyle(() => ({
    transform: [{ scale: 1 - stopPulse.value * 0.18 }],
  }));

  /** 用户发送的消息(按列表顺序):右侧导航条据此渲染缩略标记,拖动时用 text 做气泡预览 */
  const navItems = useMemo(() => {
    const items: { id: string; index: number; text: string }[] = [];
    messages.forEach((m, index) => {
      if (m.role !== 'user') return;
      items.push({
        id: m.id,
        index,
        text: getMessageText(m).trim() || (m.attachments?.length ? '（图片/附件）' : '（空消息）'),
      });
    });
    return items;
  }, [messages]);

  useEffect(() => {
    loadSessions();
    // 工具显示名称缓存(对齐 web loadToolNames)
    loadToolNames();
  }, [loadSessions]);

  // Android 返回键:会话抽屉打开时先关抽屉,而不是直接把整个 AI 弹窗关掉
  useEffect(() => {
    if (!sessionListOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      setSessionListOpen(false);
      return true;
    });
    return () => sub.remove();
  }, [sessionListOpen]);

  // 系统分享带入的聊天草稿:并入待发附件/输入框后清空(含登录后补传的暂存图片)
  useEffect(() => {
    if (!shareIntake || !pendingShare) return;
    if (pendingShare.attachments.length > 0) {
      setPendingImages((p) => [...p, ...pendingShare.attachments]);
    }
    const shareText = pendingShare.text;
    if (shareText) setInput((prev) => (prev ? `${prev} ${shareText}` : shareText));
    consumePendingShare();
  }, [shareIntake, pendingShare, consumePendingShare]);

  // 切换会话:恢复自动跟随,并在新会话内容加载后落到底部(打开会话应看到最新消息,而不是顶部)
  useEffect(() => {
    isAtBottomRef.current = true;
    forceBottomRef.current = true;
    // 放到下一帧,避免在 effect 体内同步 setState(react-hooks/set-state-in-effect)
    const raf = requestAnimationFrame(() => setAtBottom(true));
    return () => cancelAnimationFrame(raf);
  }, [currentSessionId]);

  // 切换会话 / 历史加载完成:内容区滑入 + 淡入。
  // 用 0.3 而不是 0 起步 —— 切会话的数据替换在同一帧完成,完全透明会闪一下白
  useEffect(() => {
    if (messagesLoading) return;
    enterOpacity.set(0.3);
    enterY.set(12);
    enterOpacity.set(withTiming(1, { duration: 220 }));
    enterY.set(withTiming(0, { duration: 220 }));
  }, [currentSessionId, messagesLoading, enterOpacity, enterY]);

  // 消息到达(首屏 / 切会话分批加载):贴底。用延时而非立即 scrollToEnd —— 首次渲染时内容高度还没测量完
  useEffect(() => {
    if (messagesLoading || !forceBottomRef.current) return;
    const timer = setTimeout(() => {
      if (!forceBottomRef.current) return;
      listRef.current?.scrollToEnd({ animated: false });
    }, 60);
    return () => clearTimeout(timer);
  }, [messagesLoading, messages.length, currentSessionId]);

  // 滚动位置跟踪:判断用户是否处于底部附近(留 80px 容差)
  const handleScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const near = contentOffset.y + layoutMeasurement.height >= contentSize.height - 80;
    isAtBottomRef.current = near;
    // 用户主动上翻后不再强行贴底
    if (!near) forceBottomRef.current = false;
    setAtBottom(near);
  };

  // ── 右侧消息导航:按用户发送的消息快速跳转 ──
  /** 拖动中选中的用户消息序号(对应 navItems);null = 未拖动 */
  const [navActive, setNavActive] = useState<number | null>(null);
  /** 导航条实测高度(用于把手指 y 换算成消息序号) */
  const [navBarH, setNavBarH] = useState(0);
  /** 消息区高度(气泡跟随时的边界限制) */
  const [listH, setListH] = useState(0);
  const navActiveRef = useRef<number | null>(null);
  /** 拖动位置的 shared value:气泡用动画驱动跟随,不触发 React 重渲染 */
  const navY = useSharedValue(0);
  const navBubbleStyle = useAnimatedStyle(() => {
    // navY 是「内层标记区」内的坐标,而内层在列表里垂直居中 —— 必须补上这段偏移,
    // 否则气泡会整体高出半个列表(手指在中部、气泡跑到顶部)
    const barTop = Math.max(0, (listH - navBarH) / 2);
    return { top: Math.max(8, Math.min(barTop + navY.value - 24, Math.max(8, listH - 80))) };
  });

  /**
   * 导航条上下内边距:标记视觉上紧凑居中,但触摸区要留够 ——
   * 纯标记高度只有几条横线,手指很难点中,所以用内边距把响应区撑大
   */
  const NAV_PAD_Y = 22;
  /**
   * 标记间距:消息少时放宽(每条更好停准),消息多时收紧(整条轨道不超出可视区)。
   * 每条消息的可选高度 ≈ 标记高 + 间距,取值 12 时约 15px,手指够用。
   */
  const navGap = navItems.length <= 10 ? 12 : navItems.length <= 18 ? 9 : 6;

  /** 导航条在窗口中的顶部坐标(用 pageY 换算相对位置) */
  const navBarRef = useRef<View>(null);
  const navTopRef = useRef(0);
  /**
   * 为什么不用 locationY:Android 上 responder 被滚动容器抢走、重新 grant 时
   * locationY 可能归零 —— 表现就是「一直往下滑却跳回第一条」。pageY 是屏幕坐标,不受影响。
   */
  const measureNavBar = () => {
    navBarRef.current?.measureInWindow((_x, y) => {
      if (y > 0) navTopRef.current = y;
    });
  };

  /** 屏幕坐标 pageY → 最近的用户消息序号;布局未就绪返回 null(不能当成第 0 条) */
  const navIndexAt = (pageY: number): number | null => {
    if (navItems.length === 0 || navBarH <= 0) return null;
    const y = pageY - navTopRef.current;
    const usable = Math.max(1, navBarH - NAV_PAD_Y * 2);
    const ratio = Math.min(1, Math.max(0, (y - NAV_PAD_Y) / usable));
    return Math.round(ratio * (navItems.length - 1));
  };

  const handleNavTouch = (pageY: number) => {
    const k = navIndexAt(pageY);
    if (k === null) return;
    // 气泡位置每帧都要跟手:走 shared value(UI 线程),不做 setState
    navY.set(pageY - navTopRef.current);
    // 只有跨到另一条消息才 setState:拖动过程中每帧重渲染整个消息列表会明显掉帧
    if (navActiveRef.current === k) return;
    navActiveRef.current = k;
    setNavActive(k);
  };

  /** 松手才真正跳转(拖动过程中只预览内容,避免列表来回抖) */
  const handleNavRelease = () => {
    const k = navActiveRef.current;
    navActiveRef.current = null;
    setNavActive(null);
    if (k === null) return;
    const item = navItems[k];
    if (!item) return;
    // 跳过去后不要让「贴底」逻辑把人拉回底部
    forceBottomRef.current = false;
    isAtBottomRef.current = false;
    setAtBottom(false);
    // 平滑滑动到目标消息(原先瞬时跳转,看不出「切换」的过程)
    listRef.current?.scrollToIndex({ index: item.index, animated: true, viewPosition: 0 });
  };

  // 内容尺寸变化(含流式增量)时跟随到底部;用户已上翻、或手指正按在列表上时不打扰
  const handleContentSizeChange = () => {
    if (userTouchingRef.current || !isAtBottomRef.current) return;
    // 流式增量用瞬时滚动:持续运行的滚动动画会反复抢占手势,吞掉下游点击
    listRef.current?.scrollToEnd({ animated: !isStreaming });
  };

  // 手指按住消息列表:暂停流式增量刷新(布局彻底停止变化 → 按压不会被 ACTION_CANCEL 吞掉),
  // 同时禁止程序化滚动;松手恢复并补刷一次。见 stores/chat.ts「流式增量刷新调度」
  const handleListTouchStart = () => {
    userTouchingRef.current = true;
    setStreamPaused(true);
  };
  const handleListTouchEnd = () => {
    userTouchingRef.current = false;
    setStreamPaused(false);
  };
  // 输入区工具行同理会吞按压:按住期间暂停刷新,否则「停止/联网/图片/附件」点了没反应
  const handleComposerTouchStart = () => setStreamPaused(true);
  const handleComposerTouchEnd = () => setStreamPaused(false);

  // 发送指定文本(输入框发送与快捷指令直发共用)。
  // preset 是在别处上传好的附件(账单导入入口:文件先落成一个附件,再把 attachmentId 交给 AI)
  const sendText = (msg: string, preset?: { id: string; url: string; originalFilename: string }[]) => {
    const hasPendingImages = pendingImages.length > 0;
    const hasPreset = !!preset?.length;
    if ((!msg && !hasPendingImages && !hasPreset) || isStreaming || !bookId) return;
    haptics.tap();
    // 待发附件快照:ids 给后端,完整信息给本地回显
    const pending = [...pendingImages];
    setPendingImages([]);
    const attachmentIds = [...pending.map((p) => p.id), ...(preset ?? []).map((p) => p.id)];
    const localAttachments = hasPendingImages || hasPreset
      ? [...pending.map((p) => ({ id: p.id, url: p.fullUrl, originalFilename: p.originalFilename })), ...(preset ?? [])]
      : undefined;
    if (!currentSessionId) {
      newSession(bookId).then((s) => {
        if (s) sendMessage(bookId, msg, undefined, attachmentIds.length ? attachmentIds : undefined, webSearchEnabled, localAttachments);
      });
      return;
    }
    sendMessage(bookId, msg, undefined, attachmentIds.length ? attachmentIds : undefined, webSearchEnabled, localAttachments);
  };

  /**
   * 点击自己的文本消息 ⇒ 用**下方已有输入框**进入编辑态。
   * 与 web 一致:只对「含文本的用户消息」开放;流式中不可编辑(内容还在变)。
   */
  const beginEdit = (item: Message) => {
    if (isStreaming) return;
    const text = getMessageText(item);
    if (!text.trim()) return;
    setPendingImages([]); // 编辑的是既有消息,待发附件先清掉,避免混入
    setEditingMsg(item);
    setInput(text);
    haptics.tap();
    inputRef.current?.focus();
  };

  const cancelEdit = () => {
    setEditingMsg(null);
    setInput('');
  };

  /**
   * 编辑重发：移除被编辑的用户消息及其后的全部消息，重新发送新内容；
   * 附件沿用原消息（改完文字不丢图/文件）。
   */
  const submitEdit = () => {
    const target = editingMsg;
    const newText = input.trim();
    if (!target || !newText || !bookId) return;
    const msg = messages.find((m) => m.id === target.id);
    if (!msg) return;
    const attachments = msg.attachments;
    setEditingMsg(null);
    setInput('');
    haptics.tap();
    truncateMessagesFrom(msg.id);
    sendMessage(bookId, newText, msg.dbId, attachments?.map((a) => a.id), webSearchEnabled, attachments);
  };

  const handleSend = () => {
    // 编辑态下发送 = 提交编辑并重新发送
    if (editingMsg) { submitEdit(); return; }
    const msg = input.trim();
    if (!msg && pendingImages.length === 0) return;
    setInput('');
    sendText(msg);
  };

  /** 复制消息纯文本内容（传入 override 时可复制整批回复），短暂反馈「已复制」 */
  const handleCopyMessage = async (item: Message, textOverride?: string) => {
    const text = (textOverride ?? getMessageText(item)).trim();
    if (!text) return;
    await Clipboard.setStringAsync(text);
    haptics.tap();
    setCopiedId(item.id);
    setTimeout(() => setCopiedId((cur) => (cur === item.id ? null : cur)), 1600);
  };

  /** 选择并上传附件:不限类型(与 web 端回形针一致);图片按缩略图渲染,其余显示为文件条。
   *  csv/excel 在这里只作普通附件 —— 要导入账单走「导入账单」入口,不在这里识别来源。 */
  const handlePickFile = async () => {
    try {
      const DocumentPicker = await import('expo-document-picker');
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: true,
      });
      if (result.canceled || !result.assets?.length) return;
      // 可选多个(与 web input multiple 一致),逐个上传后一起进入待发送列表
      for (const asset of result.assets) {
        const fileName = asset.name || 'attachment';
        // 直接上传选择器返回的文件(File.upload 原生 IO 可读;复制到原名文件会触发权限限制)
        // 注:后端 originalFilename 取 multipart filename(cache 随机 id + 原扩展名),本地回显用选择器原名
        const up = await uploadImage(asset.uri, fileName, asset.mimeType || 'application/octet-stream');
        setPendingImages((p) => [...p, { id: up.id, uri: resolveRemoteUrl(up.fullUrl || up.url), fullUrl: up.fullUrl || up.url, originalFilename: fileName }]);
      }
    } catch (e: any) {
      showToast(`上传失败: ${e?.message || '未知错误'}`);
    }
  };

  /** 拍照上传:与 handlePickFile 同链路,来源为相机(图片记账/小票识别场景) */
  const handleCamera = async () => {
    try {
      const ImagePicker = await import('expo-image-picker');
      const perm = await ImagePicker.requestCameraPermissionsAsync();
      if (!perm.granted) { showToast('需要相机权限'); return; }
      const result = await ImagePicker.launchCameraAsync({ quality: 0.8 });
      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      const fileName = asset.fileName || `camera-${Date.now()}.jpg`;
      const up = await uploadImage(asset.uri, fileName, asset.mimeType || 'image/jpeg');
      setPendingImages((p) => [...p, { id: up.id, uri: resolveRemoteUrl(up.fullUrl || up.url), fullUrl: up.fullUrl || up.url, originalFilename: fileName }]);
    } catch (e: any) {
      showToast(`上传失败: ${e?.message || '未知错误'}`);
    }
  };

  // 下载非图片附件:先弹保存方式选择(保存到设备/系统分享)
  const [dlTarget, setDlTarget] = useState<{ path: string; name: string } | null>(null);
  const handleDownloadAttachment = (url: string, name: string) => setDlTarget({ path: url, name });
  const runDownload = async (mode: DownloadMode) => {
    const t = dlTarget;
    if (!t) return;
    setDlTarget(null);
    try {
      await downloadAttachment(t.path, t.name, mode);
    } catch (e: any) {
      showToast(`下载失败: ${e?.message || '未知错误'}`);
    }
  };

  // 账单导入(csv/excel):选来源 → 上传成附件 → 发送「请导入XX账单文件」+ 该附件(与 web 端一致)。
  // 消息里不带任何 id:模型从附件清单(attachmentId + 文件名)取 id 调 preview_import 引导预览/确认。
  // 来源标签统一来自 core IMPORT_SOURCE_LABELS

  const handleImport = async (source: string) => {
    setImportSheetOpen(false);
    try {
      const DocumentPicker = await import('expo-document-picker');
      // 不按 MIME 过滤(说明见 services/import.ts:isBillFile):Android SAF 对 CSV 报的 MIME
      // 不统一,只声明 'text/csv' 会让 CSV 在系统选择器里不可见。放开后按扩展名校验。
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: false,
        type: '*/*',
      });
      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      const fileName = asset.name || '账单.csv';
      if (!isBillFile(fileName)) {
        showToast('请选择 CSV / XLS / XLSX / PDF 格式的账单文件');
        return;
      }
      const up = await uploadImportFile(asset.uri, fileName);
      if (!up?.attachmentId) throw new Error('服务端未返回附件标识');
      // 账单文件就是一个附件:连同 attachmentId 一起发出,AI 从附件清单取 id 调 preview_import
      sendText(buildImportMessage({ source }), [{ id: up.attachmentId, url: up.url, originalFilename: up.filename }]);
    } catch (e: any) {
      showToast(`导入失败: ${e?.message || '未知错误'}`);
    }
  };

  // 从某个用户发送节点重新发送（内容不变）：移除该节点及其后的全部消息
  const handleResendUser = (userMsg: Message) => {
    if (!bookId || isStreaming) return;
    const text = getMessageText(userMsg);
    const attachments = userMsg.attachments;
    if (!text && !attachments?.length) return;
    haptics.tap();
    truncateMessagesFrom(userMsg.id);
    sendMessage(bookId, text, userMsg.dbId, attachments?.map((a) => a.id), webSearchEnabled, attachments);
  };

  // 重试助手回复：回到上一次用户发送的节点重新发送，并移除该节点之后的整批回复
  // （确认工具中断产生的多条 assistant 消息属于同一批，需要一起重试）
  const handleRetry = (assistantMsgId: string) => {
    if (!bookId || isStreaming) return;
    const idx = messages.findIndex((m) => m.id === assistantMsgId);
    if (idx <= 0) return;
    let userIdx = idx - 1;
    while (userIdx >= 0 && messages[userIdx].role !== 'user') userIdx -= 1;
    if (userIdx < 0) return;
    const prev = messages[userIdx];
    const text = prev.blocks.filter((b) => b.type === 'text').map((b) => b.content).join('\n');
    const attachments = prev.attachments;
    if (!text && !attachments?.length) return;
    truncateMessagesFrom(prev.id);
    sendMessage(bookId, text, prev.dbId, attachments?.map((a) => a.id), webSearchEnabled, attachments);
  };

  /** 打开会话抽屉:顺手记下「今天」用于分组标题(见 todayKey 注释) */
  const openSessionList = () => {
    setTodayKey(new Date().toDateString());
    setSessionListOpen(true);
  };

  /**
   * 右滑拉出会话列表(全局 AI 弹窗与记一笔 AI tab 共用):
   * 弹窗在独立覆盖层/Modal 里,拿不到根布局的页面级手势,这里单独挂一份。
   * activeOffsetX 区间为「不激活的死区」,右边界=阈值 → 只响应向右位移;
   * 纵向超过容差即失败,把滚动让给消息列表。
   */
  const sessionSwipe = Gesture.Pan()
    .enabled(!sessionListOpen)
    .activeOffsetX([-10000, 28])
    .failOffsetY([-24, 24])
    .runOnJS(true)
    .onStart(() => {
      openSessionList();
      haptics.tap();
    });

  /** 左滑关闭会话列表(与右滑拉出对称;死区左边界=-阈值 → 只响应向左位移) */
  const sessionCloseSwipe = Gesture.Pan()
    .enabled(sessionListOpen)
    .activeOffsetX([-28, 10000])
    .failOffsetY([-24, 24])
    .runOnJS(true)
    .onStart(() => {
      setSessionListOpen(false);
      haptics.tap();
    });

  // 会话抽屉操作(左侧抽屉:AI 弹窗与记一笔 AI tab 共用同一份实现)
  const handleCreateSession = () => {
    if (!bookId) return;
    newSession(bookId);
    setSessionListOpen(false);
    haptics.tap();
  };
  const handleSelectSession = (id: string) => {
    openSession(id);
    setSessionListOpen(false);
    haptics.tap();
  };
  /**
   * 确认后删除。不加乐观 toast:store 的 deleteSession 失败时是静默忽略的,
   * 一句「已删除」会和「行还在列表里」自相矛盾;行消失 / 当前会话回到空态本身就是反馈。
   */
  const confirmDeleteSession = () => {
    const target = sessionToDelete;
    setSessionToDelete(null);
    if (!target) return;
    deleteSession(target.id);
    haptics.warn();
  };

  const renderBlock = (block: MessageBlock, isUser = false, isLatest = true, isStreamingBlock = false) => {
    switch (block.type) {
      case 'thinking':
        return <ChatReasoning key={block.id} isStreaming={isStreamingBlock}>{block.content}</ChatReasoning>;
      case 'text': {
        if (!block.content.trim()) return null;
        // 导入消息:fileId/source/文件名 元数据行渲染为文件卡片,仅保留描述文本
        if (isUser) {
          const meta = parseImportMessage(block.content);
          if (meta) {
            return (
              <View key={block.id} style={{ gap: 6 }}>
                {meta.desc ? <MarkdownBody content={meta.desc} inverted /> : null}
                <ImportFileCard fileName={meta.fileName} source={meta.source} />
              </View>
            );
          }
        }
        return <MarkdownBody key={block.id} content={block.content} inverted={isUser} />;
      }
      case 'tool-call':
        // 读图工具只给一行轻量进度(它不落库,历史里不会出现),不渲染完整工具卡
        // view_image 的「请求看原图」没有视觉产出(只有 requestImage 标记),卡片无信息量
        if (block.toolName === 'view_image' && (block.result as any)?.data?.requestImage === true) {
          return null;
        }
        return block.toolName === 'save_image_content'
          ? <ImageReadHint key={block.id} status={block.status} />
          : <ToolCard key={block.id} toolCall={block} bookId={bookId} stale={!isLatest} />;
      default:
        return null;
    }
  };

  // 用户气泡基础样式(对齐 web MessageBubble:rounded-2xl + 角部差异化)
  const userBubbleStyle = {
    borderRadius: 16,
    paddingHorizontal: 13,
    paddingVertical: 7,
  } as const;
  /** 消息下方轻量文字操作按钮(无底色、无边框) */
  const actionBtn = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 3,
    paddingVertical: 4,
    paddingHorizontal: 4,
  };
  // 用户消息头像(助手 / agent 头像已隐藏,只保留用户这一侧)
  const userAvatar = (
    <View style={{
      width: 28, height: 28, borderRadius: 9, alignItems: 'center', justifyContent: 'center',
      backgroundColor: colors.primary,
    }}>
      <Text style={{ fontSize: 11, fontWeight: '700', color: '#fff' }}>我</Text>
    </View>
  );
  /** 复制按钮内容(点击后短暂显示「已复制」) */
  const copyAction = (item: Message, textOverride?: string) => (
    <Pressable hitSlop={6} onPress={() => handleCopyMessage(item, textOverride)} style={actionBtn}>
      {copiedId === item.id
        ? <Check size={12} color={colors.mutedForeground} />
        : <Copy size={12} color={colors.mutedForeground} />}
      <Text style={{ fontSize: 11, color: colors.mutedForeground }}>{copiedId === item.id ? '已复制' : '复制'}</Text>
    </Pressable>
  );

  /**
   * 取助手消息所在整批回复（上一次用户发送之后、下一条用户消息之前）的纯文本，
   * 用于「复制」复制整个回复而不是被确认工具打断的其中一段。
   */
  const getAssistantBatchCopyText = (assistantMsgIndex: number) => {
    let start = assistantMsgIndex;
    while (start > 0 && messages[start - 1].role !== 'user') start -= 1;
    let end = assistantMsgIndex;
    while (end + 1 < messages.length && messages[end + 1].role !== 'user') end += 1;
    return messages
      .slice(start, end + 1)
      .filter((m) => m.role === 'assistant')
      .map((m) => getMessageText(m))
      .filter(Boolean)
      .join('\n\n');
  };

  /** 助手消息按「连续思考/工具调用」分组，组内多于一项时用左侧竖线串联成过程轨道 */
  const renderAssistantBlocks = (item: Message, isLatest: boolean) => {
    const groups: Array<{ key: string; process: boolean; items: Array<{ block: MessageBlock; index: number }> }> = [];
    item.blocks.forEach((block, index) => {
      const isProcess = block.type === 'thinking' || block.type === 'tool-call';
      const last = groups[groups.length - 1];
      if (isProcess && last?.process) {
        last.items.push({ block, index });
      } else {
        groups.push({ key: block.id, process: isProcess, items: [{ block, index }] });
      }
    });
    return groups.map((group) => {
      const nodes = group.items
        .map(({ block, index }) => renderBlock(block, false, isLatest, item.isStreaming && index === item.blocks.length - 1))
        .filter(Boolean);
      if (nodes.length === 0) return null;
      if (group.process && nodes.length > 1) {
        return (
          <View key={group.key} style={{ borderLeftWidth: 1.5, borderLeftColor: colors.hairline, paddingLeft: 10, gap: 6 }}>
            {nodes}
          </View>
        );
      }
      return <View key={group.key} style={{ gap: 6 }}>{nodes}</View>;
    });
  };

  const renderMessage = ({ item, index }: { item: Message; index: number }) => {
    const isUser = item.role === 'user';
    // 角色切换才画分隔线；确认工具中断产生的同批 assistant 消息之间不再画线
    const showTurnDivider = index > 0 && messages[index - 1]?.role !== item.role;
    const turnDivider = showTurnDivider ? (
      <View style={{ height: StyleSheet.hairlineWidth, backgroundColor: alpha(colors.mutedForeground, 0.32), marginBottom: 12 }} />
    ) : null;
    const itemBottom = index < messages.length - 1 ? 12 : 0;

    if (isUser) {
      return (
        <View style={{ marginBottom: itemBottom }}>
        {turnDivider}
        <View style={{ flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'flex-start', gap: 8 }}>
          {/* 列:气泡在上、附件在气泡**下方**(与 web MessageBubble 一致,不再塞进气泡内) */}
          <View style={{ flex: 1, alignItems: 'flex-end', gap: 6 }}>
            {/* 用户气泡:主色,右上角收窄(web: rounded-2xl rounded-tr-md)。
                点击气泡本体 ⇒ 用下方输入框进入编辑态;附件区留在可点区域之外,不受影响。
                纯附件消息(无文本)不渲染气泡本体 —— 与 web MessageBubble 跳过空文本块同口径 */}
            {hasRenderableBlocks(item) && (
              <Pressable
                onPress={() => beginEdit(item)}
                disabled={isStreaming}
                style={[userBubbleStyle, { backgroundColor: colors.primary, borderTopRightRadius: 5 }]}
              >
                <View style={{ gap: 6 }}>
                  {item.blocks.map((b) => renderBlock(b, true))}
                </View>
              </Pressable>
            )}
            {item.attachments && item.attachments.length > 0 && (
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, justifyContent: 'flex-end' }}>
                {(() => {
                  const atts = item.attachments!;
                  const imgAtts = atts.filter((x) => isImageUrl(x.url));
                  const imgUrls = imgAtts.map((x) => resolveRemoteUrl(x.url));
                  return atts.map((a) => {
                    // 非图片附件:文件条(对齐 web:边框 + 卡片底 + 图标方块 + 文件名 + 「附件」),点击下载
                    if (!isImageUrl(a.url)) {
                      return (
                        <Pressable
                          key={a.id}
                          onPress={() => handleDownloadAttachment(a.url, a.originalFilename)}
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: 220, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, paddingHorizontal: 10, paddingVertical: 8 }}
                        >
                          <View style={{ width: 28, height: 28, borderRadius: 6, backgroundColor: colors.muted, alignItems: 'center', justifyContent: 'center' }}>
                            <FileText size={15} color={colors.mutedForeground} />
                          </View>
                          <View style={{ flexShrink: 1, minWidth: 0 }}>
                            <Text numberOfLines={1} style={{ fontSize: 12, color: colors.foreground }}>{a.originalFilename}</Text>
                            <Text style={{ fontSize: 10, color: colors.mutedForeground, marginTop: 1 }}>附件</Text>
                          </View>
                        </Pressable>
                      );
                    }
                    // 图片附件:缩略图(web w-20),点击进全屏预览(仅在图片集合内翻页)
                    const idx = imgAtts.findIndex((x) => x.id === a.id);
                    return (
                      <Pressable key={a.id} onPress={() => setLightbox({ images: imgUrls, index: idx })}>
                        <Image source={{ uri: resolveRemoteUrl(a.url) }} style={{ width: 80, height: 80, borderRadius: 8, borderWidth: 1, borderColor: colors.border }} />
                      </Pressable>
                    );
                  });
                })()}
              </View>
            )}
            {(item.injections?.length || (!isStreaming && item.id !== GREETING_ID)) && (
              <View style={{ alignSelf: 'stretch', marginTop: 2, gap: 4 }}>
                {/* 本轮注入的上下文(日期/记忆/技能/附件清单):折叠展示,不属于对话正文 */}
                {item.injections?.map((injection) => (
                  <InjectChip key={injection.id} injection={injection} />
                ))}
                {!isStreaming && item.id !== GREETING_ID && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 10, paddingVertical: 2 }}>
                    {!!getMessageText(item).trim() && copyAction(item)}
                    <Pressable hitSlop={6} onPress={() => handleResendUser(item)} style={actionBtn}>
                      <RefreshCw size={12} color={colors.mutedForeground} />
                      <Text style={{ fontSize: 11, color: colors.mutedForeground }}>重新发送</Text>
                    </Pressable>
                  </View>
                )}
              </View>
            )}
          </View>
          {userAvatar}
        </View>
        </View>
      );
    }

    const isEmptyStreaming = item.isStreaming && !item.blocks.some((b) => (b.type === 'text' && b.content.trim()) || b.type === 'tool-call' || (b.type === 'thinking' && b.content));
    const isLatest = messages[messages.length - 1]?.id === item.id;
    const hasText = !!getMessageText(item).trim();
    // 操作按钮只在整批回复结束时出现：下一条是用户消息（或没有下一条），
    // 且当前没有等待用户确认的工具调用（确认中断后还会续写同一批回复）
    const nextMsg = messages[index + 1];
    const awaitingAction = item.blocks.some((b) => b.type === 'tool-call' && isAwaitingUserAction(b));
    const isBatchTail = !nextMsg || nextMsg.role === 'user';
    const showActions = isBatchTail && !awaitingAction;
    const batchCopyText = showActions ? getAssistantBatchCopyText(index) : undefined;
    return (
      <View style={{ marginBottom: itemBottom }}>
        {turnDivider}
        {/* 助手消息无气泡：思考/工具/正文直接铺在卡片底色上，窄屏给足宽度 */}
        <View style={{ gap: 6 }}>
          {isEmptyStreaming ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 2 }}>
              <NestedSquares size={20} color={colors.mutedForeground} />
              <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>思考中...</Text>
            </View>
          ) : hasRenderableBlocks(item) ? (
            <View style={{ gap: 8 }}>{renderAssistantBlocks(item, isLatest)}</View>
          ) : null}
        </View>
        {/* 端内提示(流中断 / 输出截断):独立于正文,不影响复制内容 */}
        {item.notice && (
          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 5, marginTop: 4 }}>
            <AlertTriangle
              size={13}
              color={item.notice.kind === 'error' ? colors.expense : colors.mutedForeground}
              style={{ marginTop: 2 }}
            />
            <Text style={{ flex: 1, fontSize: 11.5, lineHeight: 17, color: item.notice.kind === 'error' ? colors.expense : colors.mutedForeground }}>
              {item.notice.text}
            </Text>
          </View>
        )}
        {/* 次要信息行:Token 消耗 + 复制 / 重试(流式结束后且整批回复结束时才显示) */}
        {!item.isStreaming && showActions && (item.usage || item.blocks.some((b) => b.type === 'text')) ? (
          <View style={{ marginTop: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 4, minHeight: 22 }}>
              <UsageBadge usage={item.usage} />
              <View style={{ flex: 1, minWidth: 8 }} />
              {hasText && copyAction(item, batchCopyText)}
              <Pressable hitSlop={6} onPress={() => handleRetry(item.id)} style={actionBtn}>
                <RefreshCw size={12} color={colors.mutedForeground} />
                <Text style={{ fontSize: 11, color: colors.mutedForeground }}>重试</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </View>
    );
  };

  // 顶部工具行按钮(对齐 web outline 风格:透明底 + 细边框)
  const iconBtn = {
    width: 32, height: 32, borderRadius: 9, alignItems: 'center' as const, justifyContent: 'center' as const,
    borderWidth: 1, borderColor: colors.border, backgroundColor: 'transparent',
  };
  // 输入区工具按钮
  const composerBtn = { padding: 3, borderRadius: 8 };

  return (
    <GestureDetector gesture={sessionSwipe}>
      <View style={{ flex: 1 }}>
        {/* 底色由宿主提供(全局 AI 弹窗 / 记一笔弹窗均为 card 白面),保持整体一色不割裂;右滑可拉出会话列表 */}
      {/* 会话工具行:菜单按钮 + 当前会话标题 + 新建 + 更多(形象/助手设置) + 关闭 */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
        <Pressable onPress={openSessionList} style={iconBtn} accessibilityLabel="会话列表">
          <List size={16} color={colors.foreground} />
        </Pressable>
        <Text numberOfLines={1} style={{ flex: 1, fontSize: 15, fontWeight: '600' }}>{currentSession?.title ?? assistantName}</Text>
        <Pressable onPress={handleCreateSession} style={iconBtn} accessibilityLabel="新建会话">
          <Plus size={16} color={colors.foreground} />
        </Pressable>
        <Pressable
          onPress={() => { haptics.tap(); setMoreOpen(true); }}
          style={iconBtn}
          accessibilityLabel="更多"
        >
          <MoreHorizontal size={16} color={colors.foreground} />
        </Pressable>
        {onClose && (
          <Pressable onPress={onClose} style={iconBtn} accessibilityLabel="关闭">
            <X size={16} color={colors.foreground} />
          </Pressable>
        )}
      </View>

      {/* 消息列表 */}
      <Animated.View style={[{ flex: 1, position: 'relative' }, sessionEnterStyle]} onLayout={(e) => setListH(e.nativeEvent.layout.height)}>
      {/* 正文区底色比两侧留白略深一点，帮助识别聊天内容边界 */}
      <View pointerEvents="none" style={{ position: 'absolute', top: 0, bottom: 0, left: 16, right: 16, backgroundColor: alpha(colors.foreground, 0.02) }} />
      <FlatList
        ref={listRef}
        style={{ flex: 1 }}
        data={displayMessages}
        keyExtractor={(m) => m.id}
        renderItem={renderMessage}
        // 对话开始后把形象放在列表顶部右侧独立一行，随列表滚动，不遮挡任何消息
        ListHeaderComponent={live2dPet.active && hasConversation && !hideChatPet ? (
          <View style={{ alignItems: 'flex-end', marginBottom: 4 }}>
            <PetAvatar pet={live2dPet} size={PET_CHAT_SIZE} active />
          </View>
        ) : null}
        contentContainerStyle={{ paddingHorizontal: 32, paddingVertical: 14 }}
        onContentSizeChange={handleContentSizeChange}
        onScroll={handleScroll}
        scrollEventThrottle={100}
        // 按压期间暂停自动滚动与流式刷新(见 handleListTouchStart 注释),否则工具卡/思考卡展开会被滚动手势吞掉。
        // 拖拽/惯性滚动结束时兜底复位,避免手指移出列表导致标记卡住、后续不再自动跟随
        onTouchStart={handleListTouchStart}
        onTouchEnd={handleListTouchEnd}
        onTouchCancel={handleListTouchEnd}
        onScrollEndDrag={handleListTouchEnd}
        onMomentumScrollEnd={handleListTouchEnd}
        // scrollToIndex 只能定位已渲染的行:先按平均高度估算一条落点,等目标行渲染后再精确对齐。
        // 平均高度拿不到(为 0)时必须用兜底值 —— 否则 offset=0 会先闪回第一条,再往下滚
        onScrollToIndexFailed={(info) => {
          const avg = info.averageItemLength > 0 ? info.averageItemLength : 80;
          listRef.current?.scrollToOffset({ offset: avg * info.index, animated: true });
          setTimeout(() => {
            listRef.current?.scrollToIndex({ index: info.index, animated: true, viewPosition: 0 });
          }, 180);
        }}
        ListEmptyComponent={
          messagesLoading ? (
            <LoadingState paddingVertical={80} text="正在加载聊天记录..." />
          ) : (
          <View style={{ alignItems: 'center', paddingTop: 34, paddingBottom: 24, gap: 8 }}>
            {/* 有形象（Live2D / PetX）时直接用它替代默认 Bot 头像 */}
            {live2dPet.active ? (
              <PetAvatar pet={live2dPet} size={PET_HERO_SIZE} active />
            ) : (
              <View style={{ width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.1) }}>
                <Bot size={28} color={colors.primary} />
              </View>
            )}
            <Text style={{ fontSize: 17, fontWeight: '700', marginTop: 4, textAlign: 'center', lineHeight: 24 }}>{greetingText}</Text>
            {/* 快捷指令:可在 Web 端「助手个性化」里配置,点击直接发送 */}
            <View style={{ alignSelf: 'stretch', paddingHorizontal: 20, marginTop: 14, gap: 9 }}>
              {quickPrompts.map((p) => (
                <Pressable
                  key={p}
                  onPress={() => sendText(p)}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: alpha(colors.primary, 0.14), backgroundColor: alpha(colors.primary, 0.04) }}
                >
                  <Sparkles size={15} color={colors.primary} />
                  <Text style={{ flex: 1, fontSize: 13.5, color: colors.foreground }}>{p}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          )
        }
      />
      {/* 右侧消息导航:每条「用户发送」的消息一个缩略标记(紧凑居中,不再按整条轨道均分),按住上下滑动定位 */}
      {navItems.length >= 2 && (
        <View
          pointerEvents="box-none"
          style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: 44, justifyContent: 'center', alignItems: 'flex-end', zIndex: 20 }}
        >
          <View
            ref={navBarRef}
            onLayout={(e) => { setNavBarH(e.nativeEvent.layout.height); measureNavBar(); }}
            onStartShouldSetResponder={() => true}
            onMoveShouldSetResponder={() => true}
            onResponderGrant={(e) => handleNavTouch(e.nativeEvent.pageY)}
            onResponderMove={(e) => handleNavTouch(e.nativeEvent.pageY)}
            onResponderRelease={handleNavRelease}
            onResponderTerminate={handleNavRelease}
            // 同向再放宽一圈,避免贴着边缘按不准
            hitSlop={{ top: 16, bottom: 16, left: 12, right: 4 }}
            style={{ paddingVertical: NAV_PAD_Y, paddingLeft: 26, paddingRight: 6, gap: navGap, alignItems: 'flex-end' }}
          >
            {navItems.map((it, k) => (
              <View
                key={it.id}
                style={{
                  width: navActive === k ? 14 : 8,
                  height: navActive === k ? 4 : 3,
                  borderRadius: 2,
                  backgroundColor: navActive === k ? colors.primary : alpha(colors.foreground, 0.28),
                }}
              />
            ))}
          </View>
        </View>
      )}
      {/* 拖动中的内容气泡:跟随手指位置(shared value 驱动,不触发列表重渲染),展示该条发送的消息内容 */}
      {navActive !== null && navItems[navActive] && (
        <Animated.View
          pointerEvents="none"
          style={[
            {
              position: 'absolute', right: 64, zIndex: 21,
              maxWidth: '72%', paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12,
              backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border,
              shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 4,
            },
            navBubbleStyle,
          ]}
        >
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.foreground }} numberOfLines={3}>
            {navItems[navActive].text}
          </Text>
        </Animated.View>
      )}
      {/* 上翻阅读历史时出现:一键回到最新消息 */}
      {!atBottom && (
        <Pressable
          onPress={() => {
            isAtBottomRef.current = true;
            forceBottomRef.current = true;
            setAtBottom(true);
            listRef.current?.scrollToEnd({ animated: true });
          }}
          hitSlop={6}
          style={{
            position: 'absolute', right: 16, bottom: 14, zIndex: 30,
            flexDirection: 'row', alignItems: 'center', gap: 4,
            paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999,
            borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card,
          }}
        >
          <ArrowDown size={13} color={colors.mutedForeground} />
          <Text style={{ fontSize: 12, color: colors.mutedForeground }}>回到底部</Text>
        </Pressable>
      )}
      </Animated.View>

      {/* 输入区(仿网页组合式输入框:文本框在上,工具行在下,发送靠右) */}
      <View style={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: 8, borderTopWidth: 1, borderTopColor: colors.hairline }}>
        {/* 编辑态提示:发送后重新发送并移除后续消息，并提供取消 */}
        {editingMsg && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingBottom: 6 }}>
            <Pencil size={12} color={colors.primary} />
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 11.5, color: colors.primary }}>正在编辑消息 · 发送后重新发送并移除该消息之后的内容</Text>
            <Pressable hitSlop={8} onPress={cancelEdit} style={composerBtn}>
              <X size={14} color={colors.mutedForeground} />
            </Pressable>
          </View>
        )}
        {pendingImages.length > 0 && (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingBottom: 8 }}>
            {(() => {
              const imgUrls = pendingImages.filter((x) => isImageUrl(x.uri)).map((x) => x.uri);
              return pendingImages.map((img) => (
                <View key={img.id}>
                  {isImageUrl(img.uri) ? (
                    <Pressable onPress={() => setLightbox({ images: imgUrls, index: imgUrls.indexOf(img.uri) })}>
                      <Image source={{ uri: img.uri }} style={{ width: 54, height: 54, borderRadius: 8 }} />
                    </Pressable>
                  ) : (
                    <View style={{ width: 54, height: 54, borderRadius: 8, backgroundColor: colors.muted, alignItems: 'center', justifyContent: 'center', gap: 2, paddingHorizontal: 3 }}>
                      <FileText size={16} color={colors.mutedForeground} />
                      <Text numberOfLines={1} style={{ fontSize: 8, color: colors.mutedForeground, maxWidth: '100%' }}>{img.originalFilename}</Text>
                    </View>
                  )}
                  <Pressable
                    onPress={() => setPendingImages((p) => p.filter((x) => x.id !== img.id))}
                    hitSlop={6}
                    style={{ position: 'absolute', top: 0, right: 0, width: 20, height: 20, borderRadius: 8, borderTopRightRadius: 8, borderBottomLeftRadius: 8, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center' }}
                  >
                    <X size={12} color="#fff" />
                  </Pressable>
                </View>
              ));
            })()}
          </View>
        )}
        <View style={{ position: 'relative', borderRadius: 20, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, overflow: 'hidden' }}>
          {/* 原输入框内容（语音输入时透明隐藏，保持挂载/占位，避免打断正在进行的触摸序列） */}
          <View style={{ opacity: voice.status === 'idle' ? 1 : 0, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 7 }}>
            {/* 文本输入区：长按进入语音输入（松手结束并上传，上滑取消） */}
            <View
              style={{ position: 'relative', justifyContent: 'center' }}
              onTouchStart={(e) => {
                if (!isStreaming && voiceEnabled) voice.pressStart(e.nativeEvent.pageY);
              }}
              onTouchMove={(e) => voice.pressMove(e.nativeEvent.pageY)}
              onTouchEnd={() => voice.pressEnd()}
              onTouchCancel={() => voice.pressCancel()}
            >
              <TextInput
                ref={inputRef}
                value={input}
                onChangeText={setInput}
                placeholder={
                  editingMsg
                    ? '修改后重新发送(移除后续消息)…'
                    : voiceEnabled
                      ? '输入消息…（长按语音转文字）'
                      : '输入消息…'
                }
                placeholderTextColor={colors.mutedForeground}
                style={{ minHeight: 34, maxHeight: 108, color: colors.foreground, fontSize: 14, lineHeight: 19, paddingHorizontal: 2, paddingVertical: 4 }}
                multiline
              />
            </View>
            <View
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 }}
              onTouchStart={handleComposerTouchStart}
              onTouchEnd={handleComposerTouchEnd}
              onTouchCancel={handleComposerTouchEnd}
            >
            <Pressable hitSlop={8} onPress={handlePickFile} style={composerBtn}>
              <ImagePlus size={17} color={colors.mutedForeground} />
            </Pressable>
            <Pressable hitSlop={8} onPress={handleCamera} style={composerBtn}>
              <Camera size={17} color={colors.mutedForeground} />
            </Pressable>
            <Pressable hitSlop={8} onPress={() => setImportSheetOpen(true)} style={composerBtn}>
              <FileUp size={17} color={colors.mutedForeground} />
            </Pressable>
            {/* 联网搜索开关(激活态胶囊) */}
            <Pressable
              hitSlop={6}
              onPress={() => setWebSearchEnabled(!webSearchEnabled)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 999, backgroundColor: webSearchEnabled ? alpha(colors.primary, 0.14) : 'transparent' }}
            >
              <Globe size={15} color={webSearchEnabled ? colors.primary : colors.mutedForeground} />
              <Text style={{ fontSize: 11.5, color: webSearchEnabled ? colors.primary : colors.mutedForeground, fontWeight: webSearchEnabled ? '600' : '400' }}>联网</Text>
            </Pressable>
            <View style={{ flex: 1 }} />
            {!isStreaming && voiceEnabled && (
              <Pressable
                hitSlop={8}
                onPress={() => {
                  if (voice.status === 'idle') inputRef.current?.blur();
                  voice.toggle();
                }}
                disabled={voice.status === 'transcribing' || voice.status === 'preparing'}
                accessibilityLabel="语音记账"
                style={[
                  composerBtn,
                  {
                    flexDirection: 'row', alignItems: 'center', gap: 4, borderRadius: 999, padding: 5,
                    backgroundColor: voice.status === 'recording' ? alpha(colors.expense, 0.10) : alpha(colors.primary, 0.08),
                  },
                ]}
              >
                {voice.status === 'transcribing' || voice.status === 'preparing' ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Mic size={17} color={voice.status === 'recording' ? colors.expense : colors.primary} />
                )}
              </Pressable>
            )}
            {isStreaming ? (
              // 停止按钮:与 web 一致 —— 透明底 + 红描边/文字 + 内发光呼吸 + 图标脉冲
              <Pressable
                onPress={() => stopStreaming()}
                hitSlop={6}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, height: 32, borderRadius: 999, borderWidth: 1, borderColor: stopBorderColor, overflow: 'hidden' }}
              >
                {/* 内发光层:模拟 web 的 inset shadow,只呼吸透明度 */}
                <Animated.View
                  pointerEvents="none"
                  style={[{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: stopGlowColor }, stopGlowAnim]}
                />
                <Animated.View style={stopIconAnim}>
                  <StopCircle size={15} color={stopColor} />
                </Animated.View>
                <Text style={{ fontSize: 12, color: stopColor, fontWeight: '500' }}>停止</Text>
              </Pressable>
            ) : (
              <Pressable
                onPress={handleSend}
                disabled={!input.trim() && pendingImages.length === 0}
                style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', opacity: (input.trim() || pendingImages.length > 0) ? 1 : 0.35 }}
              >
                <Send size={16} color="#fff" />
              </Pressable>
            )}
            </View>
          </View>
          {/* 语音输入时：不透明覆盖整块输入框，居中展示随音量实时跳动的音量条与操作 */}
          {voice.status !== 'idle' && (
            <Animated.View
              style={[
                StyleSheet.absoluteFill,
                { backgroundColor: colors.elevated, borderRadius: 20, overflow: 'hidden' },
                voiceOverlayAnim,
              ]}
            >
              {/* 顶部柔光底纹（覆盖层本身不透明，原输入框不可见） */}
              <LinearGradient
                pointerEvents="none"
                colors={
                  voiceCancelling
                    ? [alpha(colors.expense, 0.18), 'transparent']
                    : [alpha(colors.primary, 0.16), 'transparent']
                }
                start={{ x: 0.5, y: 0 }}
                end={{ x: 0.5, y: 1 }}
                style={StyleSheet.absoluteFill}
              />
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 6, paddingHorizontal: 12 }}>
                {/* 波形 + 右侧操作按钮 */}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, width: '100%' }}>
                  <View
                    style={{
                      flex: 1, height: 40, paddingHorizontal: 10, borderRadius: 999,
                      alignItems: 'center', justifyContent: 'center',
                      borderWidth: 1,
                      borderColor: alpha(voiceAccent, 0.18),
                      backgroundColor: alpha(voiceAccent, 0.06),
                    }}
                  >
                    <VoiceLevelBars
                      bars={31}
                      height={26}
                      barWidth={3}
                      gap={2.5}
                      speed={1.2}
                      color={voiceAccent}
                      getLevel={voice.getLevel}
                    />
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    {voice.status !== 'transcribing' && (
                      <AnimatedPressable
                        onPress={voice.cancel}
                        hitSlop={8}
                        scale={0.84}
                        accessibilityRole="button"
                        accessibilityLabel="取消语音输入"
                        style={{
                          width: 32, height: 32, borderRadius: 16, borderWidth: 1,
                          borderColor: voiceCancelling ? alpha(colors.expense, 0.45) : colors.border,
                          backgroundColor: alpha(colors.foreground, 0.03),
                          alignItems: 'center', justifyContent: 'center',
                        }}
                      >
                        <X size={14} color={voiceCancelling ? colors.expense : colors.mutedForeground} />
                      </AnimatedPressable>
                    )}
                    {voice.status === 'recording' ? (
                      <AnimatedPressable
                        onPress={voice.toggle}
                        hitSlop={8}
                        scale={0.84}
                        accessibilityRole="button"
                        accessibilityLabel="完成并识别"
                        style={{
                          width: 32, height: 32, borderRadius: 16,
                          backgroundColor: colors.primary,
                          alignItems: 'center', justifyContent: 'center',
                        }}
                      >
                        <Check size={15} color={colors.primaryForeground} strokeWidth={3} />
                      </AnimatedPressable>
                    ) : (
                      <View
                        style={{
                          width: 32, height: 32, borderRadius: 16,
                          backgroundColor: alpha(colors.primary, 0.10),
                          alignItems: 'center', justifyContent: 'center',
                        }}
                      >
                        <ActivityIndicator size="small" color={colors.primary} />
                      </View>
                    )}
                  </View>
                </View>
                {/* 状态 + 提示 */}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: voiceAccent }} />
                  <Text style={{ fontSize: 11.5, fontWeight: '600', color: voiceAccent }}>{voiceStatusLabel}</Text>
                  {voice.status === 'recording' && !voiceCancelling && (
                    <>
                      <Text style={{ fontSize: 11, color: colors.mutedForeground, fontVariant: ['tabular-nums'] }}>{voiceElapsedText}</Text>
                      <Text style={{ fontSize: 11, color: colors.mutedForeground }}>· 松开结束 · 上滑取消</Text>
                    </>
                  )}
                  {voiceSubHint ? (
                    <Text style={{ fontSize: 11, color: colors.mutedForeground }}>{voiceSubHint}</Text>
                  ) : null}
                </View>
              </View>
            </Animated.View>
          )}
        </View>
      </View>

      {/* 会话列表:占满整个 AI 面板的抽屉(无遮罩 —— 它本身就是一页会话列表;X / 返回键 / 左滑 / 选中会话即关闭) */}
      {sessionListOpen && (
        <GestureDetector gesture={sessionCloseSwipe}>
        <Animated.View
          style={[{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0, backgroundColor: colors.card }, drawerAnim]}
        >
          {/* 头部:标题 + 会话数 + 新建 + 关闭 */}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
            <Text style={{ flex: 1, fontSize: 17, fontWeight: '700' }}>会话</Text>
            {sessions.length > 0 && (
              <Text variant="muted" style={{ fontSize: 12, marginRight: 2 }}>{sessions.length} 个</Text>
            )}
            <Pressable
              onPress={handleCreateSession}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: alpha(colors.primary, 0.35), backgroundColor: alpha(colors.primary, 0.08) }}
            >
              <Plus size={14} color={colors.primary} />
              <Text style={{ fontSize: 12, color: colors.primary, fontWeight: '600' }}>新建</Text>
            </Pressable>
            <Pressable onPress={() => setSessionListOpen(false)} style={iconBtn}>
              <X size={16} color={colors.foreground} />
            </Pressable>
          </View>

          {sessionsLoading && sessions.length === 0 ? (
            <LoadingState paddingVertical={48} text="正在加载会话..." />
          ) : (
            <SectionList
              sections={sessionGroups}
              keyExtractor={(s) => s.id}
              stickySectionHeadersEnabled={false}
              contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
              showsVerticalScrollIndicator={false}
              // 按「今天/昨天/日期」分组:与 web 端会话列表口径一致,长列表更好扫读
              renderSectionHeader={({ section }) => (
                <Text style={{ fontSize: 11, fontWeight: '600', color: colors.mutedForeground, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4 }}>
                  {section.title}
                </Text>
              )}
              ItemSeparatorComponent={() => <View style={{ height: 1, marginLeft: 16, backgroundColor: colors.hairline }} />}
              ListEmptyComponent={<Text variant="muted" style={{ textAlign: 'center', paddingVertical: 28, fontSize: 13 }}>暂无会话</Text>}
              renderItem={({ item: s }) => {
                const active = s.id === currentSessionId;
                return (
                  <Pressable
                    onPress={() => handleSelectSession(s.id)}
                    style={{
                      flexDirection: 'row', alignItems: 'center', gap: 10,
                      paddingVertical: 13, paddingLeft: 16, paddingRight: 10,
                      // 当前会话:浅主色底 + 左侧主色竖条(比整块卡片更轻,长列表更清爽)
                      backgroundColor: active ? alpha(colors.primary, 0.07) : 'transparent',
                      borderLeftWidth: 3, borderLeftColor: active ? colors.primary : 'transparent',
                    }}
                  >
                    <View style={{ flex: 1 }}>
                      <Text numberOfLines={1} style={{ fontSize: 14.5, fontWeight: active ? '600' : '400', color: active ? colors.primary : colors.foreground }}>
                        {s.title || '新会话'}
                      </Text>
                      <Text style={{ fontSize: 11, color: colors.mutedForeground, marginTop: 3 }}>{timeAgo(s.updatedAt)}</Text>
                    </View>
                    <Pressable
                      hitSlop={8}
                      onPress={() => { haptics.tap(); setSessionToDelete(s); }}
                      style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }}
                    >
                      <Trash2 size={15} color={colors.mutedForeground} />
                    </Pressable>
                  </Pressable>
                );
              }}
            />
          )}
        </Animated.View>
        </GestureDetector>
      )}

      {/* 更多菜单:形象设置 / 助手设置(从顶部工具行收起,给标题留出空间) */}
      <FormSheet visible={moreOpen} title="更多" onClose={() => setMoreOpen(false)}>
        <View style={{ gap: 8 }}>
          {[
            {
              key: 'avatar',
              label: 'AI 形象设置',
              desc: 'Live2D / 像素形象与互动',
              icon: Shirt,
              onPress: () => router.push('/server-settings?section=ai-avatar'),
            },
            {
              key: 'assistant',
              label: 'AI 助手设置',
              desc: '模型、工具与助手个性化',
              icon: Settings,
              onPress: () => router.push('/settings?section=ai-assistant'),
            },
          ].map((row) => (
            <Pressable
              key={row.key}
              onPress={() => {
                haptics.tap();
                setMoreOpen(false);
                closeAI();
                closeRecord();
                row.onPress();
              }}
              style={{
                flexDirection: 'row', alignItems: 'center', gap: 12,
                paddingVertical: 12, paddingHorizontal: 12, borderRadius: 12,
                backgroundColor: colors.muted,
              }}
            >
              <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: alpha(colors.primary, 0.12), alignItems: 'center', justifyContent: 'center' }}>
                <row.icon size={17} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }}>{row.label}</Text>
                <Text style={{ fontSize: 11, color: colors.mutedForeground, marginTop: 1 }}>{row.desc}</Text>
              </View>
              <ChevronDown size={15} color={colors.mutedForeground} style={{ transform: [{ rotate: '-90deg' }] }} />
            </Pressable>
          ))}
        </View>
      </FormSheet>

      {/* 导入弹窗:自定义来源选择(对齐 web DropdownMenu),选择后打开系统文件选择器 */}
      <FormSheet visible={importSheetOpen} title="导入账单" onClose={() => setImportSheetOpen(false)}>
        <Text style={{ fontSize: 12, color: colors.mutedForeground, marginBottom: 12 }}>
          选择账单来源，其他文件支持 CSV / Excel / PDF（PDF 需为文字层表格）
        </Text>
        <View style={{ gap: 8 }}>
          {IMPORT_AI_SOURCES.map((src) => {
            const badge: Record<string, { bg: string; ch: string }> = {
              alipay: { bg: '#1677ff', ch: '支' },
              wechat: { bg: '#07c160', ch: '微' },
              jd: { bg: '#e1251b', ch: '京' },
              csv: { bg: '#6366f1', ch: '表' },
            };
            const b = badge[src];
            return (
              <Pressable
                key={src}
                onPress={() => handleImport(src)}
                style={{
                  flexDirection: 'row', alignItems: 'center', gap: 12,
                  paddingVertical: 12, paddingHorizontal: 12, borderRadius: 12,
                  backgroundColor: colors.muted,
                }}
              >
                <View style={{ width: 34, height: 34, borderRadius: 10, backgroundColor: b.bg, alignItems: 'center', justifyContent: 'center' }}>
                  <Text style={{ fontSize: 15, fontWeight: '700', color: '#fff' }}>{b.ch}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }}>{IMPORT_SOURCE_LABELS[src]}账单</Text>
                  <Text style={{ fontSize: 11, color: colors.mutedForeground, marginTop: 1 }}>{src === 'csv' ? '任意 CSV / Excel / 文字层 PDF 表格，由助手自动识别字段对应' : '导入对应平台导出的账单明细'}</Text>
                </View>
                <ChevronDown size={15} color={colors.mutedForeground} style={{ transform: [{ rotate: '-90deg' }] }} />
              </Pressable>
            );
          })}
        </View>
      </FormSheet>

      {/* 全屏图片预览(待发缩略图 / 消息附件图) */}
      {lightbox && (
        <ImageLightbox images={lightbox.images} initialIndex={lightbox.index} onClose={() => setLightbox(null)} />
      )}

      {/* 非图片附件保存方式选择(保存到设备/系统分享) */}
      <DownloadModeSheet visible={!!dlTarget} title="保存附件" onMode={runDownload} onClose={() => setDlTarget(null)} />

      {/* 删除会话二次确认(聊天记录不可恢复;放在最后,确保盖在会话抽屉之上) */}
      <ConfirmSheet
        visible={!!sessionToDelete}
        title="删除会话"
        message={`确定删除「${sessionToDelete?.title || '新会话'}」吗？该会话的聊天记录会一并删除，且不可恢复。`}
        onConfirm={confirmDeleteSession}
        onClose={() => setSessionToDelete(null)}
      />
    </View>
    </GestureDetector>
  );
}

// ── Markdown 渲染(react-native-markdown-display) ──
// inverted=true 时渲染于主色用户气泡内,正文用反色(web: text-primary-foreground)
function MarkdownBody({ content, inverted = false }: { content: string; inverted?: boolean }) {
  const { colors } = useTheme();
  const fg = inverted ? (colors.primaryForeground || '#fff') : colors.foreground;
  const bodyStyle = {
    body: { fontSize: 14, lineHeight: 21, color: fg },
    paragraph: { marginVertical: inverted ? 0 : 2 },
    heading1: { color: fg, fontSize: 20, fontWeight: '700' as const, marginVertical: 6 },
    heading2: { color: fg, fontSize: 17, fontWeight: '700' as const, marginVertical: 5 },
    heading3: { color: fg, fontSize: 15, fontWeight: '700' as const, marginVertical: 4 },
    heading4: { color: fg, fontSize: 14, fontWeight: '700' as const, marginVertical: 3 },
    heading5: { color: fg, fontSize: 14, fontWeight: '600' as const, marginVertical: 3 },
    heading6: { color: fg, fontSize: 14, fontWeight: '600' as const, marginVertical: 3 },
    strong: { fontWeight: '700' as const, color: fg },
    em: { fontStyle: 'italic' as const },
    s: { textDecorationLine: 'line-through' as const },
    link: { color: colors.primary, textDecorationLine: 'underline' as const },
    code_inline: { fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }), backgroundColor: inverted ? 'rgba(255,255,255,0.2)' : alpha(colors.primary, 0.1), color: inverted ? fg : colors.primary, paddingHorizontal: 3, borderRadius: 3 },
    code_block: { backgroundColor: inverted ? 'rgba(255,255,255,0.12)' : alpha(colors.foreground, 0.06), padding: 10, borderRadius: 6 },
    fence: { backgroundColor: inverted ? 'rgba(255,255,255,0.12)' : alpha(colors.foreground, 0.06), padding: 10, borderRadius: 6 },
    blockquote: {
      backgroundColor: inverted ? 'rgba(255,255,255,0.12)' : alpha(colors.primary, 0.1),
      borderColor: colors.border,
      borderLeftWidth: 3,
      borderLeftColor: colors.primary,
      marginLeft: 0,
      marginVertical: 4,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 4,
    },
    bullet_list_icon: { color: fg },
    ordered_list_icon: { color: fg },
    hr: { backgroundColor: colors.hairline, height: 1, marginVertical: 8 },
  } as any;
  return <Markdown style={bodyStyle}>{content}</Markdown>;
}

// ── Token 消耗展示(含前缀缓存命中率) ──
function UsageBadge({ usage }: { usage?: { inputTokens: number; outputTokens: number; totalTokens: number; cachedInputTokens?: number } }) {
  const { colors } = useTheme();
  if (!usage || usage.totalTokens == null) return null;
  const cached = usage.cachedInputTokens ?? 0;
  const rate = cached > 0 ? Math.round((cached / Math.max(usage.inputTokens, 1)) * 100) : 0;
  return (
    <Text style={{ fontSize: 10, color: colors.mutedForeground }}>
      共 {usage.totalTokens} tokens{cached > 0 ? ` · 缓存命中 ${rate}%` : ''}
    </Text>
  );
}

// ── 本轮上下文注入提示(折叠):日期/记忆/技能/附件清单 ──
function InjectChip({ injection }: { injection: ChatInjection }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const { date, memories, skills, hasAttachments, raw } = injection.summary;
  const parts = [
    date ? `日期 ${date}` : '',
    memories.length > 0 ? `${memories.length} 条记忆` : '',
    skills.length > 0 ? skills.join('、') : '',
    hasAttachments ? '附件清单' : '',
  ].filter(Boolean);
  if (parts.length === 0) return null;

  return (
    <View style={{ marginTop: 2 }}>
      <Pressable
        hitSlop={6}
        onPress={() => setOpen((v) => !v)}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 3 }}
      >
        <Sparkles size={12} color={colors.mutedForeground} />
        {/* 注意:这里**不能**用 flex:1 —— 该行宽度按内容收缩(flexBasis 0 会被压成 0 宽),
            文案会整段消失(只剩图标和箭头)。用 flexShrink 让文案取内容宽度,过长才截断,
            与思考过程标题的写法一致 */}
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 11, color: colors.mutedForeground, fontWeight: '500' }}>
          本轮注入:{parts.join(' · ')}
        </Text>
        <ChevronDown size={12} color={colors.mutedForeground} style={{ marginLeft: 'auto', transform: [{ rotate: open ? '180deg' : '0deg' }] }} />
      </Pressable>
      <Collapse open={open}>
        <View style={{ paddingLeft: 17, paddingTop: 4, gap: 6 }}>
          {date ? <Text style={{ fontSize: 11, color: colors.mutedForeground }}>日期:{date}</Text> : null}
          {memories.length > 0 ? (
            <View style={{ gap: 2 }}>
              <Text style={{ fontSize: 11, color: colors.mutedForeground, fontWeight: '600' }}>记忆</Text>
              {memories.map((m, i) => (
                <Text key={i} style={{ fontSize: 11, color: colors.mutedForeground, lineHeight: 16 }}>· {m}</Text>
              ))}
            </View>
          ) : null}
          {skills.length > 0 ? (
            <View style={{ gap: 2 }}>
              <Text style={{ fontSize: 11, color: colors.mutedForeground, fontWeight: '600' }}>技能</Text>
              {skills.map((s, i) => (
                <Text key={i} style={{ fontSize: 11, color: colors.mutedForeground, lineHeight: 16 }}>· {s}</Text>
              ))}
            </View>
          ) : null}
          {hasAttachments ? <Text style={{ fontSize: 11, color: colors.mutedForeground }}>含附件清单(attachmentId / 文件名)</Text> : null}
          <Text style={{ fontSize: 10, color: colors.mutedForeground, lineHeight: 15 }}>{raw}</Text>
        </View>
      </Collapse>
    </View>
  );
}

