import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bell, Bot, Brain, Check, ChevronDown, ChevronUp, Loader2, Maximize2, MessageCircle, Minimize2, Shirt, Sparkles, Wrench, X } from 'lucide-react'
import { ChatWindow } from './ChatWindow'
import { useChatStore } from '@/stores/chat'
import { useAuthStore } from '@/stores/auth'
import {
  useAiAvatarConfig,
  updateAiAvatarConfig,
  AI_PET_SIZE_DEFAULT,
  AI_PET_INTERACTION_DEFAULTS,
  type AiAvatarConfig,
} from '@/stores/ai-avatar'
import { live2dApi, type Live2DModelInfo, type Live2DVariant } from '@/api/live2d'
import { useAssistantName } from '@/stores/assistant-profile'
import { usePetEditorStore } from '@/stores/pet-editor'
import { usePetSnapshot } from '@/stores/pet-snapshot'
import { useIsMobile } from '@/hooks/use-mobile'
import { cn } from '@/lib/utils'
import { coreKindForModel, ensureLive2DCore, useLive2DCoreStatus } from '@/lib/live2d-core'
import { loadBuiltinModels } from '@/lib/live2d-builtin'
import {
  createWalker, floorPlatforms, resolveTargetPosition, resyncWalker, scanPetPlatforms, stepWalker,
  teleportWalker, type PetTarget,
} from '@/lib/pet-platformer'
import * as React from "react";
import { Suspense } from 'react'
import { PetAvatar } from './PetAvatar'
import { usePetxPack, type PetxPack } from '@/stores/petx-packs'

/** 稳定空数组：避免 variants 兜底值每次渲染都变，导致换装回调反复重建 */
const EMPTY_VARIANTS: Live2DVariant[] = []

/**
 * 话量（说话频率）对应的主动开口节奏：
 *   landingChance / landingCooldownMs —— 落到卡片等元素上时主动冒一句的概率与最小间隔
 *   doneChance —— 回复完成后冒一句的概率
 *   idleMinMs ~ idleMaxMs —— 待机时自言自语的时间间隔
 */
const VOICE_RATE_PROFILES = {
  low: { landingChance: 0.2, landingCooldownMs: 45000, doneChance: 0.4, idleMinMs: 60000, idleMaxMs: 120000 },
  medium: { landingChance: 0.5, landingCooldownMs: 20000, doneChance: 0.7, idleMinMs: 30000, idleMaxMs: 60000 },
  high: { landingChance: 0.85, landingCooldownMs: 8000, doneChance: 1, idleMinMs: 12000, idleMaxMs: 25000 },
} as const

type VoiceRate = 'off' | 'low' | 'medium' | 'high'

function voiceRateProfile(rate: VoiceRate) {
  return rate === 'off' ? null : VOICE_RATE_PROFILES[rate]
}

interface PetCardInfo {
  kind: string
  title: string
  summary: string
}

type TeleportDir = 'left' | 'right' | 'up' | 'down'

/** 传送动画各阶段时长（ms）：整体放慢，出场后接落地缓冲 */
const TELEPORT_IN_MS = 560
const TELEPORT_OUT_MS = 680
const TELEPORT_LAND_MS = 480
const TELEPORT_PORTAL_MS = 320
/** 进入慢→快（ease-in），出来快→慢（ease-out） */
const TELEPORT_IN_EASE = 'cubic-bezier(0.5, 0, 1, 1)'
const TELEPORT_OUT_EASE = 'cubic-bezier(0, 0, 0.25, 1)'
/** 传送门保持椭圆形状：在原比例上累计压扁 30% + 50% */
const PORTAL_SHORT_LONG_RATIO = (0.44 / 0.84) * 0.7 * 0.5
/** 鼠标/触摸移动距离小于页面尺寸（对角线）该比例时不触发跟随/传送 */
const FOLLOW_MIN_DISTANCE_RATIO = 0.1

/** 传送动画状态：黑色椭圆传送门 + 角色跳入/跳出 + 出场落地缓冲 */
interface TeleportFx {
  dir: TeleportDir
  phase: 'enter' | 'exit' | 'land'
  /** 传送门中心（视口坐标） */
  portalX: number
  portalY: number
  portalW: number
  portalH: number
  portalScale: number
  portalOpacity: number
  /** 角色内层位移/缩放/透明度 */
  petX: number
  petY: number
  petScale: number
  petOpacity: number
  /** 是否已进入过渡终态（true 时启用 CSS transition） */
  active: boolean
}

type SurfaceScene = 'landing' | 'interact'

/** 语境台词缓存上限：避免长时间挂在页面上堆积太多条目 */
const SURFACE_LINE_CACHE_MAX = 80

/** 语境台词缓存 key：角色 + 语气 + 当前元素 + 场景 */
function surfaceLineCacheKey(
  current: AiAvatarConfig,
  pack: PetxPack | null,
  surface: PetCardInfo,
  scene: SurfaceScene,
): string {
  const identity =
    current.kind === 'petx'
      ? `petx:${current.packId ?? ''}:${current.packName || pack?.displayName || ''}`
      : `live2d:${current.modelId ?? ''}:${current.modelName || ''}`
  return [identity, current.voiceTone || '', scene, surface.kind, surface.title, surface.summary].join('|')
}

/**
 * 结合当前所站页面元素（卡片 / 列表行 / 按钮 / 图表）的标题与摘要，生成兜底台词。
 * 角色形象 / 具体内容相关的台词优先由 AI 生成（见 requestSurfaceLines），这里在 AI 返回前或未配置 AI 时使用。
 */
function pickSurfaceLine(surface: PetCardInfo, roleLines: string[], mode: SurfaceScene): string | null {
  const title = surface.title.trim()
  if (!title) return null
  const summary = surface.summary.trim()
  const shortSummary = summary.length > 36 ? `${summary.slice(0, 36)}…` : summary
  const lines: string[] = []
  if (mode === 'landing') {
    if (surface.kind === 'button') {
      lines.push(`我站到${title}按钮上啦～`)
      lines.push(`${title}这个按钮看着就想按`)
      lines.push(`踩在${title}上，需要我帮你按吗？`)
    } else if (surface.kind === 'row') {
      lines.push(`我跳到${title}这一行啦～`)
      lines.push(`这条记录${title}我记下啦`)
      if (shortSummary) lines.push(`${title}：${shortSummary}`)
    } else if (surface.kind === 'chart') {
      lines.push(`我爬到${title}上啦～`)
      lines.push(`${title}看着挺有意思`)
      lines.push(`要我帮你看看${title}吗？`)
    } else {
      lines.push(`我跳到${title}上啦～`)
      lines.push(`${title}这边站着挺舒服`)
      lines.push(`我在${title}这儿待一会儿～`)
      if (shortSummary) lines.push(`${title}：${shortSummary}`)
    }
  } else {
    const role = roleLines.length > 0 ? roleLines[Math.floor(Math.random() * roleLines.length)] : ''
    if (surface.kind === 'button') {
      lines.push(`${title}这个按钮要我帮你按吗？`)
      lines.push(`我正踩在${title}按钮上呢～`)
      lines.push(`我帮你盯着${title}按钮呢～`)
      if (role) lines.push(`在${title}这儿，${role}`)
    } else if (surface.kind === 'row') {
      lines.push(`这条${title}要再核对一下吗？`)
      lines.push(`我正守着${title}这条记录～`)
      if (role) lines.push(`在${title}这儿，${role}`)
      if (shortSummary) lines.push(`${title}：${shortSummary}`)
    } else if (surface.kind === 'chart') {
      lines.push(`${title}这里的数据看起来不错～`)
      lines.push(`要我帮你分析${title}吗？`)
      if (role) lines.push(`看着${title}，${role}`)
    } else {
      if (role) lines.push(`在${title}这里，${role}`)
      lines.push(`${title}这里需要我帮什么吗？`)
      lines.push(`我正守在${title}旁边～`)
      if (shortSummary) lines.push(`${title}：${shortSummary}`)
    }
  }
  return lines[Math.floor(Math.random() * lines.length)] ?? null
}

/**
 * 全局 AI 浮窗入口:右下角浮动按钮唤起可拖拽/可最大化的聊天窗。
 *
 * 关键约束:
 *   · 会话状态跨页保留 —— 组件挂在 MainLayout,切页不重建
 *   · 流式回复不中断 —— 关闭/最小化只隐藏(display:none),不卸载 ChatWindow
 *   · 位置与最大化状态存 localStorage,刷新后保持
 */

const STORAGE_KEY = 'ai-dock-prefs'
/** 「不再提示」Live2D 运行库安装指引：记录在浏览器本地，跨会话生效 */
const CORE_HINT_MUTED_KEY = 'ai-live2d-core-hint-muted'
const DOCK_W = 720
const DOCK_H = 760
const MARGIN = 16
/** 底部留白:避开首页右下角的控制台按钮(44px + 24px 边距)与 Toast */
const BOTTOM_SAFE = 152

/**
 * 当前可见视口尺寸。
 *
 * 移动浏览器的布局视口(innerWidth/innerHeight、vh)比真正能看见的区域大:
 * 底部地址栏/工具栏会盖住一截,键盘弹出又会再压掉一截。
 * 用 visualViewport 才拿到真实可见高度,窗口高度按它算才不会顶出屏幕。
 */
function readViewportSize() {
  if (typeof window === 'undefined') return { width: 0, height: 0 }
  const vv = window.visualViewport
  return {
    width: Math.round(vv?.width ?? window.innerWidth),
    height: Math.round(vv?.height ?? window.innerHeight),
  }
}

/** 订阅可见视口变化(旋转屏幕、地址栏收起、键盘弹出) */
function useViewportSize() {
  const [size, setSize] = useState(readViewportSize)
  useEffect(() => {
    const update = () => setSize(readViewportSize())
    window.addEventListener('resize', update)
    window.visualViewport?.addEventListener('resize', update)
    return () => {
      window.removeEventListener('resize', update)
      window.visualViewport?.removeEventListener('resize', update)
    }
  }, [])
  return size
}

/**
 * 去掉 Markdown 标记,只留可读文本。
 *
 * 气泡是 3 行预览,不适合完整渲染 Markdown(标题/表格/列表会把高度撑乱),
 * 但直接把原始 `**` `##` 铺出来更难看,所以做一次轻量清洗。
 */
function stripMarkdown(input: string): string {
  return input
    .replace(/```[\s\S]*?```/g, ' ')          // 代码块
    .replace(/`([^`]+)`/g, '$1')              // 行内代码
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')    // 图片
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')  // 链接保留文字
    .replace(/^#{1,6}\s+/gm, '')              // 标题
    .replace(/^\s*[-*+]\s+/gm, '')            // 无序列表
    .replace(/^\s*\d+\.\s+/gm, '')            // 有序列表
    .replace(/^\s*>\s?/gm, '')                // 引用
    .replace(/\*\*([^*]+)\*\*/g, '$1')        // 粗体
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')            // 斜体
    .replace(/(^|[^a-zA-Z0-9])_([^_]+)_/g, '$1$2')
    .replace(/~~([^~]+)~~/g, '$1')            // 删除线
    .replace(/\n+/g, ' ')                     // 换行折成空格,预览更连贯
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** 回复结束后取最后一条助手消息的正文，用于气泡延迟展示 */
function readFinalReplyPreview(): string {
  const s = useChatStore.getState()
  const data = s.currentSessionId ? s.sessionCache[s.currentSessionId] : null
  if (!data) return ''
  const msg = data.streamingMessageId
    ? data.allMessages.find((m) => m.id === data.streamingMessageId)
    : data.allMessages[data.allMessages.length - 1]
  const blocks = (msg?.blocks ?? []) as Array<Record<string, unknown>>
  const textBlock = [...blocks].reverse().find(
    (b) => b.type === 'text' && String(b.content ?? '').trim(),
  )
  const text = stripMarkdown(String(textBlock?.content ?? ''))
  return text.length > 220 ? `…${text.slice(-220)}` : text
}

/** 气泡各状态的外观:图标 + 文案 + 配色(标签栏用) */
const KIND_META = {
  confirming: { icon: Bell, label: '等待确认', cls: 'text-amber-600 dark:text-amber-400', bg: 'bg-amber-500/10' },
  tool: { icon: Wrench, label: '正在执行', cls: 'text-primary', bg: 'bg-primary/5' },
  thinking: { icon: Brain, label: '思考中', cls: 'text-violet-500 dark:text-violet-400', bg: 'bg-violet-500/10' },
  text: { icon: Sparkles, label: '回复中', cls: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-500/10' },
  done: { icon: Check, label: '回复完成', cls: 'text-emerald-600 dark:text-emerald-400', bg: 'bg-emerald-500/10' },
  interact: { icon: MessageCircle, label: '互动', cls: 'text-sky-600 dark:text-sky-400', bg: 'bg-sky-500/10' },
  idle: { icon: Bot, label: '处理中', cls: 'text-muted-foreground', bg: 'bg-muted/40' },
} as const

interface DockPrefs {
  /** 浮窗左上角坐标;-1 表示尚未拖动过,默认停右下角 */
  x: number
  y: number
  /** 浮动按钮坐标;-1 表示尚未拖动过,默认右下角 */
  btnX: number
  btnY: number
  maximized: boolean
}

function loadPrefs(): DockPrefs {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const p = JSON.parse(raw) as Partial<DockPrefs>
      return {
        x: typeof p.x === 'number' ? p.x : -1,
        y: typeof p.y === 'number' ? p.y : -1,
        btnX: typeof p.btnX === 'number' ? p.btnX : -1,
        btnY: typeof p.btnY === 'number' ? p.btnY : -1,
        maximized: !!p.maximized,
      }
    }
  } catch {
    /* 存储不可用(隐私模式)时按默认处理 */
  }
  return { x: -1, y: -1, btnX: -1, btnY: -1, maximized: false }
}

export function AssistantDock() {
  const [open, setOpen] = useState(false)
  /** 首次打开后才挂载 ChatWindow:避免每个页面一进来就拉会话列表 */
  const [mounted, setMounted] = useState(false)
  /**
   * 缓存聊天面板元素:父组件因拖动按钮/开关浮窗而重渲染时,
   * 这个元素引用不变,React 会跳过整棵 ChatWindow 子树的重算
   * (否则拖按钮时消息列表 + markdown 也会跟着重渲染)。
   */
  const chatBody = useMemo(() => <ChatWindow dock onNavigate={() => setOpen(false)} />, [])
  const [prefs, setPrefs] = useState<DockPrefs>(() => loadPrefs())
  const isMobile = useIsMobile()
  const viewport = useViewportSize()
  const [dragging, setDragging] = useState(false)
  /** 窗口拖拽中的实时位移：让附着在窗口左上角的桌宠跟着一起移动 */
  const [panelShift, setPanelShift] = useState({ dx: 0, dy: 0 })
  const panelRef = useRef<HTMLDivElement>(null)

  const isStreaming = useChatStore((s) =>
    s.currentSessionId ? !!s.sessionCache[s.currentSessionId]?.isStreaming : false,
  )

  /** 桌宠配置按账号读取；未启用或没有模型时继续用原来的 Bot 按钮 */
  const userId = useAuthStore((s) => s.user?.id ?? null)
  /** 运行库安装到服务器，只有管理员能操作 */
  const isAdmin = useAuthStore((s) => s.user?.role === 'ADMIN')
  const avatar = useAiAvatarConfig()
  const assistantName = useAssistantName()
  const petEditing = usePetEditorStore((s) => s.editing)
  const coreStatus = useLive2DCoreStatus()
  const requiredCore = coreKindForModel(avatar.version, avatar.entry)
  const coreReady = requiredCore === 'cubism2' ? coreStatus.cubism2 : coreStatus.cubism4
  /** 形象类型：petx = 精灵图（@petx），不需要运行库；live2d = PIXI 模型 */
  const isPetx = avatar.kind === 'petx'
  const petxPack = usePetxPack(isPetx ? avatar.packId : null)
  const petConfigured = isPetx
    ? !!(userId && avatar.enabled && petxPack)
    : !!(userId && avatar.enabled && avatar.modelId && avatar.entry)
  /** 缺少运行库时桌宠降级为 Bot 图标，不尝试加载模型 */
  const petEnabled = isPetx ? petConfigured : petConfigured && coreReady
  const coreMissing = !isPetx && petConfigured && !coreReady
  /** 确认 = 本次关闭；不再提示 = 写入本地，之后不再出现 */
  const [coreHintDismissed, setCoreHintDismissed] = useState(() => {
    try {
      return localStorage.getItem(CORE_HINT_MUTED_KEY) === '1'
    } catch {
      return false
    }
  })
  const muteCoreHint = () => {
    try {
      localStorage.setItem(CORE_HINT_MUTED_KEY, '1')
    } catch {
      /* 隐私模式下写入失败时只关闭本次提示 */
    }
    setCoreHintDismissed(true)
  }
  /** 缺少运行库时的静态形象：运行时截图优先，内置模型回退到打包的 preview.png */
  const petSnapshot = usePetSnapshot()
  /** 记录加载失败的静态图地址，换模型后自动重试，无需额外重置 */
  const [failedStaticSrc, setFailedStaticSrc] = useState('')
  const staticPetSrc =
    !isPetx && petConfigured && !coreReady && petSnapshot && petSnapshot !== failedStaticSrc
      ? petSnapshot
      : null
  // 已配置桌宠时主动加载运行库；
  // 加载成功后 coreStatus 会自动更新，桌宠从静态图切换为可动模型
  useEffect(() => {
    if (!petConfigured || isPetx) return
    void ensureLive2DCore(requiredCore)
  }, [petConfigured, isPetx, requiredCore])
  /** 桌宠尺寸可在设置里调；未启用、也没有静态形象时沿用原来的 56px 圆形按钮 */
  const configuredPetSize = Math.min(
    // 精灵图可以按「角色大小」再缩放一档（Live2D 有自己的模型占比参数）
    Math.round((avatar.size || AI_PET_SIZE_DEFAULT) * (isPetx ? avatar.activityScale || 1 : 1)),
    Math.max(56, window.innerWidth - MARGIN * 2),
    Math.max(56, window.innerHeight - MARGIN * 2),
  )
  const btnSize = petEnabled || staticPetSrc ? configuredPetSize : 56

  /** 当前流式消息的 blocks(工具/思考/正文都从这里取,字段是 content) */
  const readStreamBlocks = useCallback((): Array<Record<string, unknown>> => {
    const s = useChatStore.getState()
    const data = s.currentSessionId ? s.sessionCache[s.currentSessionId] : null
    if (!data) return []
    const msg = data.streamingMessageId
      ? data.allMessages.find((m) => m.id === data.streamingMessageId)
      : data.allMessages[data.allMessages.length - 1]
    return (msg?.blocks ?? []) as Array<Record<string, unknown>>
  }, [])

  /** 气泡状态:confirming(等确认) > tool(执行中) > thinking > text > idle */
  const streamKind = useChatStore((s) => {
    const data = s.currentSessionId ? s.sessionCache[s.currentSessionId] : null
    if (!data?.isStreaming) return 'idle'
    const msg = data.streamingMessageId
      ? data.allMessages.find((m) => m.id === data.streamingMessageId)
      : data.allMessages[data.allMessages.length - 1]
    const blocks = (msg?.blocks ?? []) as Array<Record<string, unknown>>
    // 正在执行/待确认的工具优先(此时模型确实在调工具)
    const tool = [...blocks].reverse().find(
      (b) => b.type === 'tool-call' && ['pending', 'running', 'confirming'].includes(String(b.status)),
    )
    if (tool) return tool.status === 'confirming' ? 'confirming' : 'tool'
    // 否则按**最后一个块**判断当前动作:思考中 / 回复中
    const last = blocks[blocks.length - 1]
    if (last?.type === 'thinking') return 'thinking'
    if (last?.type === 'text' && String(last.content ?? '').trim()) return 'text'
    return 'idle'
  })

  /** 气泡正文(不含状态前缀,由 UI 按 kind 加标签) */
  const streamPreview = useChatStore((s) => {
    const data = s.currentSessionId ? s.sessionCache[s.currentSessionId] : null
    if (!data?.isStreaming) return ''
    const msg = data.streamingMessageId
      ? data.allMessages.find((m) => m.id === data.streamingMessageId)
      : data.allMessages[data.allMessages.length - 1]
    if (!msg) return ''
    const blocks = (msg.blocks ?? []) as Array<Record<string, unknown>>

    // 与 streamKind 保持同一套判定:正在跑的 tool → 工具名;否则看最后一个块的内容
    const runningTool = [...blocks].reverse().find(
      (b) => b.type === 'tool-call' && ['pending', 'running', 'confirming'].includes(String(b.status)),
    )
    if (runningTool) return String(runningTool.displayName || runningTool.toolName || '工具调用')

    const last = blocks[blocks.length - 1]
    if (last?.type === 'thinking') {
      const content = stripMarkdown(String(last.content ?? ''))
      if (content) return content.length > 110 ? `…${content.slice(-110)}` : content
    }
    if (last?.type === 'text') {
      const content = stripMarkdown(String(last.content ?? ''))
      if (content) return content.length > 180 ? `…${content.slice(-180)}` : content
    }
    // 兜底:最近一次工具调用的名字(即使已完成,也让用户知道刚做了什么)
    const anyTool = [...blocks].reverse().find((b) => b.type === 'tool-call')
    if (anyTool) return String(anyTool.displayName || anyTool.toolName || '工具调用')
    return '正在准备…'
  })

  // 排查用:状态切换时打一次 blocks 概览,确认正文/工具块到底有没有进来
  const loggedKind = useRef('')
  useEffect(() => {
    if (streamKind === loggedKind.current) return
    loggedKind.current = streamKind
    const blocks = readStreamBlocks()
    console.log('[AssistantDock] kind=%s blocks=%o', streamKind, blocks)
  }, [streamKind, readStreamBlocks])

  /**
   * 是否有工具在等用户确认(角标变黄 + 铃铛)。
   * 不能要求 isStreaming:等待确认时流式已经停了,否则永远判成「已结束」显示绿勾。
   */
  const hasConfirming = useChatStore((s) => {
    const data = s.currentSessionId ? s.sessionCache[s.currentSessionId] : null
    if (!data?.allMessages?.length) return false
    const lastAssistant = [...data.allMessages].reverse().find((m) => m.role === 'assistant')
    if (!lastAssistant) return false
    return (lastAssistant.blocks as Array<Record<string, unknown>>).some(
      (b) => b.type === 'tool-call' && b.status === 'confirming',
    )
  })

  /** 桌宠动作：待确认 > 思考/工具/回复中 > 出错 > 拖动 > 打招呼 > 打断 > 完成 > 闲置 */

  /** 模型实际占用的画布区域：角标与气泡贴着角色，而不是大画布的四角 */
  const [petBox, setPetBox] = useState<{ width: number; height: number } | null>(null)
  /** 最新角色可视尺寸（同步到 ref，供传送动画闭包读取） */
  const petBoxRef = useRef<{ width: number; height: number } | null>(null)
  const handlePetFit = useCallback((box: { width: number; height: number }) => {
    petBoxRef.current = box
    setPetBox(box)
  }, [])
  useEffect(() => {
    // 切换模型时先清掉旧尺寸，等新模型加载后再对齐
    petBoxRef.current = null
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPetBox(null)
  }, [avatar.modelId, avatar.entry])

  /** 回复结束后气泡继续停留几秒，展示最终正文，而不是瞬间关闭 */
  const [lingerPreview, setLingerPreview] = useState<{ text: string; kind: string } | null>(null)
  const lastPreviewRef = useRef<{ text: string; kind: string }>({ text: '', kind: 'text' })
  const wasStreamingRef = useRef(false)

  /** 会话出错：桌宠播一次「出错」，几秒后回到待机 */
  const sessionError = useChatStore((s) => s.error)
  const [errorVisible, setErrorVisible] = useState(false)
  /** 用户打断：流式结束后没有正文时短暂播放 */
  const [interruptedVisible, setInterruptedVisible] = useState(false)
  /** 打开聊天窗后打招呼 */
  const [greetVisible, setGreetVisible] = useState(false)

  useEffect(() => {
    if (isStreaming && streamPreview) {
      lastPreviewRef.current = { text: streamPreview, kind: streamKind }
    }
  }, [isStreaming, streamPreview, streamKind])

  useEffect(() => {
    if (isStreaming) {
      wasStreamingRef.current = true
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLingerPreview(null)
      setInterruptedVisible(false)
      return
    }
    if (!wasStreamingRef.current) return
    wasStreamingRef.current = false
    const finalText = readFinalReplyPreview() || lastPreviewRef.current.text
    if (!finalText) {
      // 没有最终正文（用户点了停止）：播一次「用户打断」
      setInterruptedVisible(true)
      const stopTimer = window.setTimeout(() => setInterruptedVisible(false), 5000)
      return () => window.clearTimeout(stopTimer)
    }
    setLingerPreview({ text: finalText, kind: 'done' })
    const timer = window.setTimeout(() => setLingerPreview(null), 6000)
    return () => window.clearTimeout(timer)
  }, [isStreaming])

  /** 会话出错：桌宠播一次「出错」，几秒后回到待机 */
  useEffect(() => {
    if (!sessionError) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setErrorVisible(true)
    const timer = window.setTimeout(() => setErrorVisible(false), 8000)
    return () => window.clearTimeout(timer)
  }, [sessionError])

  useEffect(() => {
    if (!open) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setGreetVisible(true)
    const timer = window.setTimeout(() => setGreetVisible(false), 2500)
    return () => window.clearTimeout(timer)
  }, [open])

  /** 桌宠贴边折叠 */
  const [petHovered, setPetHovered] = useState(false)
  /** 鼠标直接悬浮在桌宠上：暂停自主移动并打招呼 */
  const [petCursorHovered, setPetCursorHovered] = useState(false)
  /** 自主活动：平台跳跃运动的当前动作（方向 / 是否在空中 / 是否在走） */
  const [petMotion, setPetMotion] = useState<{ dir: -1 | 1; airborne: boolean; walking: boolean }>({
    dir: 1,
    airborne: false,
    walking: false,
  })
  /** 传送门动画状态：null = 未在传送 */
  const [teleportFx, setTeleportFx] = useState<TeleportFx | null>(null)
  /** 桌宠外层节点：平台运动期间直接写 transform，避免每帧走 React 渲染 */
  const petWrapRef = useRef<HTMLDivElement>(null)
  /** 平台运动当前坐标（用于按下时冻结位置）：x<0 表示未在活动 */
  const petPosRef = useRef({ x: -1, y: -1 })
  /** 正在拖拽：拖拽开始时不要把旧坐标写回偏好 */
  const draggingRef = useRef(false)
  const prefsRef = useRef(prefs)
  useEffect(() => {
    prefsRef.current = prefs
  }, [prefs])
  /** 最新账号形象配置与流式状态：运动循环里落卡冒泡时读取，避免闭包过期 */
  const avatarRef = useRef(avatar)
  useEffect(() => {
    avatarRef.current = avatar
  }, [avatar])
  const isStreamingRef = useRef(isStreaming)
  useEffect(() => {
    isStreamingRef.current = isStreaming
  }, [isStreaming])
  /** 当前站着的卡片内容（右键互动时结合台词） */
  const petCardRef = useRef<PetCardInfo | null>(null)
  /** 上次落卡冒泡时间 */
  const lastCardBubbleAtRef = useRef(0)
  /** 语境台词请求序号：避免旧的异步结果覆盖新的一次互动/落卡冒泡 */
  const surfaceLineSeqRef = useRef(0)
  /** 当前形象包（AI 语境台词需要描述；运动循环里通过 ref 读取最新值） */
  const petxPackRef = useRef(petxPack)
  useEffect(() => {
    petxPackRef.current = petxPack
  }, [petxPack])
  /** 每个角色 + 元素 + 场景的 AI 语境台词缓存 */
  const surfaceLineCacheRef = useRef<Map<string, { lines: string[]; cursor: number }>>(new Map())
  /** 同一元素同时只发一个 AI 语境台词请求 */
  const surfaceLinePendingRef = useRef<Map<string, Promise<string[]>>>(new Map())

  /** 右键互动：计数递增一次，播放一次动作 */
  const [interactTick, setInteractTick] = useState(0)
  /** 右键互动 / 主动说话气泡：随机展示一条配置文本，几秒后自动收起 */
  const [interactBubble, setInteractBubble] = useState<string | null>(null)
  /** 气泡是否展开（手动收起后不再自动弹出，直到下次说话/回复） */
  const [bubbleOpen, setBubbleOpen] = useState(true)
  const interactTimerRef = useRef<number | undefined>(undefined)
  /** 待写入聊天记录的互动文本：下次打开聊天窗时追加 */
  const pendingInteractRef = useRef<string | null>(null)
  /** 上次主动说话的时间：待机自言自语按它判断间隔 */
  const lastSpeakAtRef = useRef(0)
  /** 弹出一句角色短句（互动、落卡、回复完成、待机共用） */
  const speakLine = useCallback((line: string, markPending = false) => {
    const text = line.replace(/[「」]/g, '').trim()
    if (!text) return
    setBubbleOpen(true)
    setInteractBubble(text)
    if (markPending) pendingInteractRef.current = text
    lastSpeakAtRef.current = Date.now()
    if (interactTimerRef.current) window.clearTimeout(interactTimerRef.current)
    interactTimerRef.current = window.setTimeout(() => setInteractBubble(null), 4000)
  }, [])
  useEffect(() => {
    return () => {
      if (interactTimerRef.current) window.clearTimeout(interactTimerRef.current)
    }
  }, [])

  /** 取缓存里下一句 AI 语境台词；关闭 AI 语境台词或缓存没有剩余时返回 null */
  const takeCachedSurfaceLine = useCallback((surface: PetCardInfo, scene: SurfaceScene): string | null => {
    const current = avatarRef.current
    if (!current.aiContextLines) return null
    const key = surfaceLineCacheKey(current, petxPackRef.current, surface, scene)
    const entry = surfaceLineCacheRef.current.get(key)
    if (!entry || entry.cursor >= entry.lines.length) return null
    return entry.lines[entry.cursor++] ?? null
  }, [])

  /**
   * 获取某个角色站在某元素上的 AI 台词（一次生成最多 3 句并缓存，后续复用）。
   * 返回本批台词；失败时返回空数组，由调用方保留本地兜底台词。
   */
  const requestSurfaceLines = useCallback((surface: PetCardInfo, scene: SurfaceScene): Promise<string[]> => {
    if (!surface.title) return Promise.resolve([])
    const current = avatarRef.current
    if (!current.aiContextLines) return Promise.resolve([])
    const pack = petxPackRef.current
    const key = surfaceLineCacheKey(current, pack, surface, scene)
    const existing = surfaceLineCacheRef.current.get(key)
    if (existing && existing.cursor < existing.lines.length) {
      return Promise.resolve(existing.lines.slice(existing.cursor))
    }
    const pending = surfaceLinePendingRef.current.get(key)
    if (pending) return pending
    const name =
      (current.kind === 'petx' ? current.packName || pack?.displayName : current.modelName) || '桌宠'
    const description = current.kind === 'petx' ? pack?.description ?? '' : ''
    const task = live2dApi
      .generateAvatarLines({
        name,
        description,
        kind: current.kind,
        tone: current.voiceTone,
        count: 3,
        context: {
          kind: surface.kind,
          title: surface.title,
          summary: surface.summary,
          scene,
        },
      })
      .then((res) => {
        const lines = res.lines
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(0, 3)
        if (lines.length > 0) {
          if (surfaceLineCacheRef.current.size >= SURFACE_LINE_CACHE_MAX) {
            const oldest = surfaceLineCacheRef.current.keys().next().value
            if (oldest) surfaceLineCacheRef.current.delete(oldest)
          }
          surfaceLineCacheRef.current.set(key, { lines, cursor: 0 })
        }
        return lines
      })
      .catch(() => [] as string[])
      .finally(() => {
        surfaceLinePendingRef.current.delete(key)
      })
    surfaceLinePendingRef.current.set(key, task)
    return task
  }, [])

  /** 当前账号的模型列表：用于读取当前模型内置的多套服装 */
  const [modelList, setModelList] = useState<Live2DModelInfo[]>([])
  useEffect(() => {
    if (!petEnabled) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setModelList([])
      return
    }
    let alive = true
    // 内置模型 + 当前账号上传的模型（上传关闭时后端返回空列表）
    Promise.all([
      loadBuiltinModels(),
      live2dApi.list().then((res) => res.models).catch(() => [] as Live2DModelInfo[]),
    ])
      .then(([builtin, uploaded]) => {
        if (alive) setModelList([...builtin, ...uploaded])
      })
      .catch(() => {
        /* 列表失败不影响桌宠展示 */
      })
    return () => {
      alive = false
    }
  }, [petEnabled, userId, avatar.modelId])

  /** 同一模型目录下的 model.*.json 即不同服装 */
  const currentModel = modelList.find((m) => m.id === avatar.modelId) ?? null
  /** 换装只有 Live2D 模型有多套；精灵图形象按动作行区分，不提供换装 */
  const variants = isPetx ? EMPTY_VARIANTS : (currentModel?.variants ?? EMPTY_VARIANTS)

  const changeCostume = useCallback(() => {
    if (!currentModel || variants.length < 2) return
    const currentIndex = variants.findIndex((v) => v.entry === avatar.entry)
    const next = variants[(currentIndex + 1) % variants.length]
    if (!next) return
    updateAiAvatarConfig({ enabled: true, entry: next.entry })
  }, [currentModel, variants, avatar.entry])

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs))
    } catch {
      /* ignore */
    }
  }, [prefs])

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (prefs.maximized) return
      // 标题栏右侧是按钮:在按钮上按下时不启动拖拽
      if ((e.target as HTMLElement).closest('button')) return
      const el = panelRef.current
      const rect = el?.getBoundingClientRect()
      if (!el || !rect) return

      // 坐标固化成像素 left/top,拖拽期间只改 transform(避免每帧 reflow)
      el.style.left = `${rect.left}px`
      el.style.top = `${rect.top}px`
      el.style.right = 'auto'
      el.style.bottom = 'auto'
      el.style.willChange = 'transform'

      const start = { left: rect.left, top: rect.top, x: e.clientX, y: e.clientY }
      setDragging(true)

      /**
       * 用 window 监听,不用 setPointerCapture:
       * 组件重渲染后 capture 会失效,表现为「拖一下就停住」。
       */
      const onMove = (ev: PointerEvent) => {
        el.style.transform = `translate3d(${ev.clientX - start.x}px, ${ev.clientY - start.y}px, 0)`
        setPanelShift({ dx: ev.clientX - start.x, dy: ev.clientY - start.y })
      }
      const onUp = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)

        // 两个捕获组都要抓完整数字:之前第二个写成 (-?) 只拿到负号,dy 变成 NaN → y 位置不更新
        const m = /translate3d\((-?[\d.]+)px,\s*(-?[\d.]+)px/.exec(el.style.transform || '')
        const dx = m ? Number(m[1]) : 0
        const dy = m ? Number(m[2]) : 0
        // 用元素实际尺寸 + 可见视口算边界:窄屏下窗口宽度不是 DOCK_W,
        // 布局视口也比可见区域高,写死常量会把窗口拖出屏幕
        const maxX = viewport.width - el.offsetWidth - MARGIN
        const maxY = viewport.height - el.offsetHeight - MARGIN
        const x = Math.min(Math.max(MARGIN, start.left + dx), Math.max(MARGIN, maxX))
        const y = Math.min(Math.max(MARGIN, start.top + dy), Math.max(MARGIN, maxY))

        el.style.transform = ''
        el.style.willChange = ''
        el.style.left = `${x}px`
        el.style.top = `${y}px`
        setDragging(false)
        setPanelShift({ dx: 0, dy: 0 })
        setPrefs((p) => ({ ...p, x, y }))
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      // 窄屏/触摸下浏览器可能把手势当滚动 → 发 pointercancel 而不再发 pointerup
      window.addEventListener('pointercancel', onUp)
    },
    [prefs.maximized, viewport],
  )

  /**
   * 最大化 / 还原时清掉拖拽留下的内联定位。
   *
   * 拖拽会把 left/top/right/bottom 直接写到元素上(为了走 transform 不 reflow),
   * 最大化依赖 className 的 inset-4;内联 left 优先级更高会让窗口从旧坐标开始、右侧超出屏幕。
   */
  useEffect(() => {
    const el = panelRef.current
    if (!el) return
    if (prefs.maximized) {
      el.style.left = ''
      el.style.top = ''
      el.style.right = ''
      el.style.bottom = ''
      el.style.width = ''
      el.style.height = ''
      el.style.transform = ''
    }
  }, [prefs.maximized])

  /**
   * Esc:最大化时先退出最大化,再次按下才关闭(避免误触丢失上下文);普通状态直接关闭。
   */
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // 有其他浮层（数据透视弹窗、确认弹窗、下拉菜单等）打开时，Esc 只交由最上层浮层处理，不关闭聊天窗口
      const target = e.target instanceof Element ? e.target : null
      if (
        target?.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [data-radix-popper-content-wrapper]') ||
        document.querySelector(
          '[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [role="menu"][data-state="open"], [data-radix-popper-content-wrapper]',
        )
      ) {
        return
      }
      if (prefs.maximized) {
        setPrefs((p) => ({ ...p, maximized: false }))
        return
      }
      setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, prefs.maximized])

  /**
   * 「点击外部关闭」改用遮罩层实现,不再用 document 监听:
   *   · 遮罩 z-index 低于浮窗,浮窗内点击不会命中遮罩
   *   · Radix 的下拉/气泡由 portal 渲染,层级在遮罩之上,点菜单项也不会误关
   *   · 只有真正点在浮窗之外才会触发
   * (之前用 contains 判断,点全屏按钮时 React 重渲染会让节点比对失效,直接把窗口关掉)
   */

  const positioned = prefs.x >= 0 && prefs.y >= 0
  const btnPositioned = prefs.btnX >= 0 && prefs.btnY >= 0
  /** 按钮在屏幕左半边:气泡改为向右展开,否则窄屏会越出左边界 */
  const bubbleOnLeft = btnPositioned && prefs.btnX < window.innerWidth / 2 - 80
  /** 按钮在上半屏:气泡改为向下展开,否则会越出上边界 */
  const bubbleBelow = btnPositioned && prefs.btnY < window.innerHeight / 2

  /**
   * 聊天窗尺寸与坐标（同时给面板定位和桌宠附着用）。
   *
   * 高度不能再用 `80vh`：移动端 `vh` 按布局视口算，比可见区域高，
   * 加上底部留白后窗口会从屏幕上沿顶出去。这里按 visualViewport 计算，
   * 并把宽高与 left/top 都钳制在可见区域内，换向/键盘弹出也不会越界。
   */
  const dockMargin = isMobile ? 8 : MARGIN
  /** 底部留白：移动端避开底部导航，桌面端避开首页控制台按钮 */
  const dockBottom = isMobile ? 76 : BOTTOM_SAFE
  const panelWidth = Math.min(DOCK_W, Math.max(200, viewport.width - dockMargin * 2))
  const panelHeight = Math.min(DOCK_H, Math.max(200, viewport.height - dockMargin - dockBottom))
  const clampLeft = (left: number) =>
    Math.min(Math.max(dockMargin, left), Math.max(dockMargin, viewport.width - panelWidth - dockMargin))
  const clampTop = (top: number) =>
    Math.min(Math.max(dockMargin, top), Math.max(dockMargin, viewport.height - panelHeight - dockMargin))
  /**
   * 聊天窗打开时桌宠附着在窗口左上角：
   * 窗口位置可能是拖拽坐标 / 最大化 / 默认右下角，这里统一换算成视口左上角坐标。
   */
  const petOpenSize = Math.min(240, Math.max(160, Math.round(btnSize * 1.25)))
  const panelLeft = prefs.maximized
    ? 16
    : positioned
      ? clampLeft(prefs.x)
      : clampLeft(viewport.width - 24 - panelWidth)
  const panelTop = prefs.maximized
    ? 16
    : positioned
      ? clampTop(prefs.y)
      : clampTop(viewport.height - dockBottom - panelHeight)
  const petOpenStyle: React.CSSProperties = {
    // 站在窗口左上角：底部压住标题栏（z-index 低于窗口，标题栏盖在桌宠上），
    // 看起来像从窗口后面探出半个身子
    left: Math.max(8, panelLeft - petOpenSize * 0.3 + panelShift.dx),
    top: Math.max(8, panelTop - petOpenSize + 52 + panelShift.dy),
    // 高于遮罩(z-40)、低于窗口(z-50)：重叠部分被标题栏遮住
    zIndex: 45,
  }

  // 浮动按钮拖拽:位移超过 4px 才算拖动,否则视为点击打开
  const [btnDragging, setBtnDragging] = useState(false)

  /** 话量（说话频率）：回复完成时按概率冒一句角色短句（不影响系统通知） */
  const doneLineRef = useRef<string>('')
  useEffect(() => {
    if (!lingerPreview || lingerPreview.kind !== 'done') return
    const profile = voiceRateProfile(avatar.voiceVolume)
    if (!profile) return
    if (doneLineRef.current === lingerPreview.text) return
    doneLineRef.current = lingerPreview.text
    if (Math.random() >= profile.doneChance) return
    const lines = avatar.interactionTexts.length > 0 ? avatar.interactionTexts : AI_PET_INTERACTION_DEFAULTS
    const line = lines[Math.floor(Math.random() * lines.length)]
    if (!line) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    speakLine(line)
  }, [lingerPreview, avatar.voiceVolume, avatar.interactionTexts, speakLine])

  /** 话量（说话频率）：待机时按节奏自言自语一句（流式输出/打开聊天窗/页面隐藏时不打扰） */
  useEffect(() => {
    if (!petEnabled || open) return
    const profile = voiceRateProfile(avatar.voiceVolume)
    if (!profile) return
    let timer = 0
    const schedule = () => {
      const delay = profile.idleMinMs + Math.random() * (profile.idleMaxMs - profile.idleMinMs)
      timer = window.setTimeout(() => {
        const current = avatarRef.current
        const currentProfile = voiceRateProfile(current.voiceVolume)
        if (
          currentProfile &&
          !isStreamingRef.current &&
          !document.hidden &&
          Date.now() - lastSpeakAtRef.current >= currentProfile.idleMinMs
        ) {
          const lines = current.interactionTexts.length > 0 ? current.interactionTexts : AI_PET_INTERACTION_DEFAULTS
          const line = lines[Math.floor(Math.random() * lines.length)]
          if (line) speakLine(line)
        }
        schedule()
      }, delay)
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [petEnabled, open, avatar.voiceVolume, speakLine])

  /** 桌宠动作：鼠标悬停 > 待确认 > 思考/工具/回复中 > 出错 > 拖动 > 打招呼 > 打断 > 完成 > 待机 */
  const petState: 'idle' | 'thinking' | 'tool' | 'streaming' | 'confirming' | 'error' | 'drag' | 'greet' | 'interrupted' | 'done' =
    petCursorHovered && !btnDragging && !open
      ? 'greet'
      : hasConfirming
        ? 'confirming'
        : isStreaming
          ? streamKind === 'thinking' ? 'thinking' : streamKind === 'tool' ? 'tool' : 'streaming'
          : errorVisible
            ? 'error'
            : btnDragging
              ? 'drag'
              : greetVisible
                ? 'greet'
                : interruptedVisible
                  ? 'interrupted'
                  : lingerPreview
                    ? 'done'
                    : 'idle'

  /** 右键：播放互动动作 + 随机弹出一句互动文本（站在卡片/按钮等元素上时优先用该角色的 AI 语境台词） */
  const handlePetInteract = useCallback(() => {
    setInteractTick((v) => v + 1)
    // 话量=静默：只播动作，不冒台词
    if (avatar.voiceVolume === 'off') return
    const texts = avatar.interactionTexts.length > 0 ? avatar.interactionTexts : AI_PET_INTERACTION_DEFAULTS
    const surface = petCardRef.current
    const cached = surface ? takeCachedSurfaceLine(surface, 'interact') : null
    const localText =
      cached ??
      (surface ? pickSurfaceLine(surface, texts, 'interact') : null) ??
      texts[Math.floor(Math.random() * texts.length)]
    if (!localText) return
    const seq = ++surfaceLineSeqRef.current
    speakLine(localText, true)
    // 站在卡片 / 按钮 / 列表行 / 图表上且还没有 AI 缓存时，异步让 AI 结合元素内容 + 角色形象 + 语气生成
    if (!surface || !surface.title || cached || !avatar.aiContextLines) return
    void requestSurfaceLines(surface, 'interact').then((lines) => {
      if (seq !== surfaceLineSeqRef.current) return
      if (!avatarRef.current.aiContextLines) return
      const line = takeCachedSurfaceLine(surface, 'interact') ?? lines[0]?.trim()
      if (line) speakLine(line, true)
    })
  }, [
    avatar.interactionTexts, avatar.voiceVolume, avatar.aiContextLines,
    speakLine, takeCachedSurfaceLine, requestSurfaceLines,
  ])

  /** 打开聊天窗：把右键互动的文本追加到当前会话的本地聊天记录 */
  const openChat = useCallback(() => {
    const pending = pendingInteractRef.current
    pendingInteractRef.current = null
    if (pending) {
      useChatStore.getState().appendLocalAssistantMessage(pending)
      setInteractBubble(null)
      if (interactTimerRef.current) window.clearTimeout(interactTimerRef.current)
    }
    setMounted(true)
    setOpen(true)
  }, [])

  const onBtnPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    // 只响应左键：右键留给互动，避免右键拖动/打开聊天
    if (e.button !== 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const offX = e.clientX - rect.left
    const offY = e.clientY - rect.top
    const start = { x: e.clientX, y: e.clientY }
    // 正在平台运动：先把当前视觉位置写回偏好了，拖拽起点才不会跳回旧坐标
    const pos = petPosRef.current
    if (pos.x >= 0 && pos.y >= 0) {
      setPrefs((p) => ({ ...p, btnX: Math.round(pos.x), btnY: Math.round(pos.y) }))
    }
    draggingRef.current = true
    setBtnDragging(true)

    // 与面板同一套:window 监听,不用 setPointerCapture(重渲染后 capture 会失效)
    const onMove = (ev: PointerEvent) => {
      const maxX = window.innerWidth - btnSize - MARGIN
      const maxY = window.innerHeight - btnSize - MARGIN
      const x = Math.min(Math.max(MARGIN, ev.clientX - offX), Math.max(MARGIN, maxX))
      const y = Math.min(Math.max(MARGIN, ev.clientY - offY), Math.max(MARGIN, maxY))
      setPrefs((p) => ({ ...p, btnX: x, btnY: y }))
    }
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      draggingRef.current = false
      setBtnDragging(false)
      // 位移 > 4px 视为拖动,否则视为点击打开
      if (Math.abs(ev.clientX - start.x) > 4 || Math.abs(ev.clientY - start.y) > 4) return
      openChat()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }, [btnSize, openChat])

  // 桌宠比原按钮大：旧坐标可能贴边，渲染时按当前尺寸重新钳制，避免跑出视口
  const btnStyle: React.CSSProperties = btnPositioned
    ? {
        left: Math.max(0, Math.min(prefs.btnX, Math.max(0, window.innerWidth - btnSize))),
        top: Math.max(0, Math.min(prefs.btnY, Math.max(0, window.innerHeight - btnSize))),
      }
    : { right: 24, bottom: 96 }

  // ── 精灵图活动：卡片间跳跃的平台运动（自主活动 / 跟随鼠标 / 走向最后操作位置）
  /** 最近一次鼠标位置：跟随鼠标模式切换后也能立刻按当前位置出发 */
  const lastPointerRef = useRef<PetTarget | null>(null)
  /** 流式输出结束后恢复跟随鼠标 */
  const resumeFollowRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!isStreaming) resumeFollowRef.current?.()
  }, [isStreaming])
  useEffect(() => {
    if (!petEnabled) return
    const onPointer = (event: PointerEvent) => {
      lastPointerRef.current = { x: event.clientX, y: event.clientY }
    }
    window.addEventListener('pointermove', onPointer, { passive: true })
    return () => window.removeEventListener('pointermove', onPointer)
  }, [petEnabled])
  /** 「整屏」把卡片 / 流水行 / 按钮 / 图表等页面元素上沿当地面；「页面底部」只在底边左右走 */
  const petPlatforming =
    petEnabled && isPetx && avatar.activityMode !== 'fixed' && !open && !btnDragging && !petCursorHovered
  useEffect(() => {
    const el = petWrapRef.current
    if (!petPlatforming || !el) {
      setPetMotion({ dir: 1, airborne: false, walking: false })
      if (el) el.style.transform = ''
      petCardRef.current = null
      return
    }
    const size = btnSize
    const width = window.innerWidth
    const height = window.innerHeight
    // 首次自主活动：先把默认位（右下角、贴底）落到显式坐标，下一帧再交给平台运动
    if (prefsRef.current.btnX < 0 || prefsRef.current.btnY < 0) {
      setPrefs((p) => ({
        ...p,
        btnX: Math.max(MARGIN, width - size - 24),
        btnY: Math.max(MARGIN, height - size),
      }))
      return
    }
    const baseX = Math.max(0, Math.min(prefsRef.current.btnX, Math.max(0, width - size)))
    const baseY = Math.max(0, Math.min(prefsRef.current.btnY, Math.max(0, height - size)))
    const scan = () =>
      avatar.activityScope === 'bottom'
        ? floorPlatforms(width, height)
        : scanPetPlatforms(width, height, size)
    // 与插件一致：速度随角色大小放大（基准身高 120px），大步子走得更快
    const speed = 70 * (avatar.activitySpeed || 1) * Math.max(0.5, size / 120)
    // 行动频率与行为概率：由工作室「活动」页设置（概率 0~100 → 0~1）
    const chance01 = (value: number) => Math.min(1, Math.max(0, value / 100))
    const behavior = {
      frequency: avatar.activityFrequency || 1,
      moveChance: chance01(avatar.activityMoveChance),
      hopChance: chance01(avatar.activityHopChance),
      stepOffChance: chance01(avatar.activityStepOffChance),
    }
    const mode = avatar.activityMode
    const travel = avatar.activityTravel
    /** 当前目标（跟随鼠标 / 最后操作位置）；null = 原地待机 */
    let target: PetTarget | null = null
    /** 监听器新记录、等待循环处理的目标 */
    let pendingTarget: PetTarget | null = null
    let targetVersion = 0
    let handledTargetVersion = 0
    /** 目标截止时间：长时间不可达时放弃，避免卡在够不着的平台 */
    let targetDeadline = 0
    const makeOptions = (platforms: ReturnType<typeof scan>, now: number) => ({
      platforms, size, width, height, speed, now, ...behavior,
      autoBehavior: mode === 'free',
      target: mode === 'free' ? null : target,
    })
    let platforms = scan()
    // 不瞬移贴合：松手时在半空就从松手位置开始自由落体，落到底或卡片上再站稳
    const walker = createWalker(baseX, baseY, makeOptions(platforms, performance.now()))

    // 目标模式：监听鼠标/操作位置，转换成移动目标
    let pointerTimer: number | undefined
    /** 上一次真正触发移动的位置：小范围抖动不再重复触发（需超过页面尺寸的 10%） */
    let lastFollowPoint: PetTarget | null = null
    const followMinDistance = Math.hypot(width, height) * FOLLOW_MIN_DISTANCE_RATIO
    const armTarget = (point: PetTarget, minMove = 0) => {
      if (
        minMove > 0 &&
        lastFollowPoint &&
        Math.hypot(point.x - lastFollowPoint.x, point.y - lastFollowPoint.y) < minMove
      ) {
        return
      }
      lastFollowPoint = point
      pendingTarget = point
      targetVersion += 1
    }
    /** 跟随鼠标：鼠标停下约 500ms 后再出发，避免一直追着移动中的鼠标乱跑 */
    const schedulePointerTarget = (point: PetTarget, force = false) => {
      if (pointerTimer) window.clearTimeout(pointerTimer)
      pointerTimer = window.setTimeout(() => {
        pointerTimer = undefined
        // 流式输出期间不跟随
        if (isStreamingRef.current) return
        armTarget(point, force ? 0 : followMinDistance)
      }, 500)
    }
    const onPointerMove = (event: PointerEvent) => {
      if (mode !== 'mouse') return
      const point = { x: event.clientX, y: event.clientY }
      lastPointerRef.current = point
      if (isStreamingRef.current) return
      schedulePointerTarget(point)
    }
    /** 向最后操作位置移动：记录每次点击/触摸的坐标 */
    const onPointerDown = (event: PointerEvent) => {
      if (mode !== 'action') return
      if (isStreamingRef.current) return
      const origin = event.target
      if (origin instanceof Element && origin.closest('[data-pet-layer]')) return
      armTarget({ x: event.clientX, y: event.clientY })
    }
    if (mode === 'mouse') {
      window.addEventListener('pointermove', onPointerMove, { passive: true })
      if (lastPointerRef.current && !isStreamingRef.current) schedulePointerTarget(lastPointerRef.current)
    } else if (mode === 'action') {
      window.addEventListener('pointerdown', onPointerDown, true)
    }
    /** 助手流式输出结束后：鼠标模式按当前鼠标位置恢复跟随（忽略小位移阈值，继续走完被打断的目标） */
    resumeFollowRef.current = () => {
      if (mode !== 'mouse' || isStreamingRef.current) return
      if (lastPointerRef.current) schedulePointerTarget(lastPointerRef.current, true)
    }

    // ── 传送动画：黑色椭圆传送门 + 角色跳入/跳出（进入与出来的运动方向保持统一）
    const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
    const teleportTimers: number[] = []
    let teleporting = false
    const scheduleTeleport = (fn: () => void, ms: number) => {
      const id = window.setTimeout(fn, ms)
      teleportTimers.push(id)
    }
    /** 传送门中心钳制在视口内，避免贴边时传送门跑出屏幕 */
    const clampPortal = (px: number, py: number, pW: number, pH: number) => ({
      x: Math.min(Math.max(px, pW / 2 + 4), Math.max(pW / 2 + 4, width - pW / 2 - 4)),
      y: Math.min(Math.max(py, pH / 2 + 4), Math.max(pH / 2 + 4, height - pH / 2 - 4)),
    })
    const runTeleport = (point: PetTarget) => {
      const dest = resolveTargetPosition(makeOptions(platforms, performance.now()), point)
      const half = size / 2
      const startCx = walker.x + half
      const startCy = walker.y + half
      const destCx = dest.x + half
      const destCy = dest.y + half
      const dx = destCx - startCx
      const dy = destCy - startCy
      const dir: TeleportDir =
        Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'up' : 'down')
      const horizontal = dir === 'left' || dir === 'right'
      // 保持椭圆形状并再压扁 30%，只缩放长边：
      // 左右传送竖椭圆长边（高）适配角色高度，上下传送横椭圆长边（宽）适配角色宽度
      const fitted = petBoxRef.current
      const charW = fitted?.width ?? size
      const charH = fitted?.height ?? size * (208 / 192)
      const portalLong = (horizontal ? charH : charW) * 1.06
      const portalW = Math.round(horizontal ? portalLong * PORTAL_SHORT_LONG_RATIO : portalLong)
      const portalH = Math.round(horizontal ? portalLong : portalLong * PORTAL_SHORT_LONG_RATIO)
      const jumpDist = horizontal ? charW * 0.5 + portalW * 0.3 : charH * 0.5 + portalH * 0.3
      const moveX = dir === 'left' ? -1 : dir === 'right' ? 1 : 0
      const moveY = dir === 'up' ? -1 : dir === 'down' ? 1 : 0
      /** 入口传送门在角色前进方向一侧 */
      const enterPortal = clampPortal(startCx + moveX * jumpDist, startCy + moveY * jumpDist, portalW, portalH)
      /** 出口传送门在目标点反方向一侧：角色从那里朝同一方向跳出来 */
      const exitPortal = clampPortal(destCx - moveX * jumpDist, destCy - moveY * jumpDist, portalW, portalH)
      const enterOffX = enterPortal.x - startCx
      const enterOffY = enterPortal.y - startCy
      const exitOffX = exitPortal.x - destCx
      const exitOffY = exitPortal.y - destCy

      if (reduceMotion) {
        teleportWalker(walker, makeOptions(platforms, performance.now()), point)
        target = null
        targetDeadline = 0
        prevGrounded = false
        return
      }

      teleporting = true
      target = null
      targetDeadline = 0
      // 阶段 1：传送门打开，角色朝入口传送门跳进去并缩小消失
      setTeleportFx({
        dir, phase: 'enter', portalX: enterPortal.x, portalY: enterPortal.y, portalW, portalH,
        portalScale: 0.15, portalOpacity: 0,
        petX: 0, petY: 0, petScale: 1, petOpacity: 1, active: false,
      })
      scheduleTeleport(() => {
        setTeleportFx((f) =>
          f && f.phase === 'enter'
            ? {
                ...f,
                active: true,
                portalScale: 1,
                portalOpacity: 1,
                petX: enterOffX,
                petY: enterOffY,
                petScale: 0.12,
                petOpacity: 0,
              }
            : f,
        )
      }, 16)
      scheduleTeleport(() => {
        // 阶段 2：落位到目标平台，从出口传送门朝同一方向跳出并放大恢复
        teleportWalker(walker, makeOptions(platforms, performance.now()), point)
        prevGrounded = false
        setTeleportFx({
          dir, phase: 'exit', portalX: exitPortal.x, portalY: exitPortal.y, portalW, portalH,
          portalScale: 0.15, portalOpacity: 0,
          petX: exitOffX, petY: exitOffY, petScale: 0.12, petOpacity: 0, active: false,
        })
        scheduleTeleport(() => {
          setTeleportFx((f) =>
            f && f.phase === 'exit'
              ? {
                  ...f,
                  active: true,
                  portalScale: 1,
                  portalOpacity: 1,
                  petX: 0,
                  petY: 0,
                  petScale: 1,
                  petOpacity: 1,
                }
              : f,
          )
        }, 16)
        scheduleTeleport(() => {
          // 阶段 3：角色落地缓冲，传送门同时合上
          setTeleportFx((f) =>
            f && f.phase === 'exit'
              ? {
                  ...f,
                  phase: 'land',
                  active: true,
                  portalScale: 0.15,
                  portalOpacity: 0,
                  petX: 0,
                  petY: 0,
                  petScale: 1,
                  petOpacity: 1,
                }
              : f,
          )
        }, TELEPORT_OUT_MS + 16)
        scheduleTeleport(() => {
          setTeleportFx(null)
          teleporting = false
        }, TELEPORT_OUT_MS + 16 + Math.max(TELEPORT_LAND_MS, TELEPORT_PORTAL_MS) + 60)
      }, TELEPORT_IN_MS)
    }

    let raf = 0
    let last = performance.now()
    let scanAt = last + 2500
    let lastKey = ''
    let prevGrounded = walker.grounded
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000))
      last = now
      if (now > scanAt) {
        // 卡片布局可能变了（打开面板/滚动）：重新扫一遍，站着的平台跟着走，没了就自然下落
        platforms = scan()
        scanAt = now + 3000
        if (!teleporting) resyncWalker(walker, makeOptions(platforms, now))
      }
      // 流式输出期间不跟随：清空当前目标与待处理目标，等输出结束后再恢复
      if (isStreamingRef.current) {
        if (target) {
          target = null
          targetDeadline = 0
        }
        if (pendingTarget) {
          pendingTarget = null
          handledTargetVersion = targetVersion
        }
      }
      // 处理新目标：传送播放传送门动画；逐个跳跃交给 stepWalker 朝目标移动
      if (mode !== 'free' && !teleporting && targetVersion !== handledTargetVersion) {
        handledTargetVersion = targetVersion
        const point = pendingTarget
        pendingTarget = null
        if (point) {
          if (travel === 'teleport') {
            runTeleport(point)
          } else {
            target = point
            const distance = Math.hypot(point.x - (walker.x + size / 2), point.y - (walker.y + size))
            targetDeadline =
              now + Math.min(60000, Math.max(10000, (distance / Math.max(1, speed)) * 1000 * 2 + 4000))
            walker.walkTo = null
            walker.stepOff = false
            walker.idleUntil = now
          }
        }
      }
      const frame = teleporting
        ? { dir: walker.dir, airborne: false, walking: false }
        : stepWalker(walker, dt, makeOptions(platforms, now))
      if (mode !== 'free') {
        if (frame.arrived) {
          target = null
          targetDeadline = 0
        } else if (target && targetDeadline && now > targetDeadline) {
          // 目标长时间不可达（例如目标在够不着的卡片上）：放弃，原地待机
          target = null
          targetDeadline = 0
        }
      }
      el.style.transform = `translate(${Math.round(walker.x - baseX)}px, ${Math.round(walker.y - baseY)}px)`
      petPosRef.current = { x: walker.x, y: walker.y }

      // 记录当前所站页面元素，右键互动时结合它的内容
      if (walker.grounded) {
        const surface = platforms[walker.platform]
        petCardRef.current = surface?.title
          ? { kind: surface.kind ?? 'card', title: surface.title, summary: surface.summary ?? '' }
          : null
      }

      // 落到页面元素上时按话量概率冒一句结合该元素内容的台词（带冷却；流式输出/静默时不打扰）
      const landed = walker.grounded && !prevGrounded
      prevGrounded = walker.grounded
      if (landed) {
        const surface = platforms[walker.platform]
        const current = avatarRef.current
        const nowMs = Date.now()
        const rateProfile = voiceRateProfile(current.voiceVolume)
        if (
          surface?.title &&
          rateProfile &&
          !isStreamingRef.current &&
          nowMs - lastCardBubbleAtRef.current >= rateProfile.landingCooldownMs &&
          Math.random() < rateProfile.landingChance
        ) {
          const roleLines =
            current.interactionTexts.length > 0 ? current.interactionTexts : AI_PET_INTERACTION_DEFAULTS
          const surfaceInfo: PetCardInfo = {
            kind: surface.kind ?? 'card',
            title: surface.title,
            summary: surface.summary ?? '',
          }
          const cached = takeCachedSurfaceLine(surfaceInfo, 'landing')
          const line = cached ?? pickSurfaceLine(surfaceInfo, roleLines, 'landing')
          if (line) {
            lastCardBubbleAtRef.current = nowMs
            const seq = ++surfaceLineSeqRef.current
            speakLine(line)
            // 先立即用本地台词兜底；同时在后台按角色形象 + 具体元素生成 AI 台词，返回后替换为更贴合角色的一句
            if (!cached && current.aiContextLines) {
              void requestSurfaceLines(surfaceInfo, 'landing').then(() => {
                if (seq !== surfaceLineSeqRef.current) return
                const latest = avatarRef.current
                if (
                  !latest.aiContextLines ||
                  !voiceRateProfile(latest.voiceVolume) ||
                  isStreamingRef.current
                ) {
                  return
                }
                // 确认角色此时仍站在同一个元素上，避免串台
                const standing = petCardRef.current
                if (
                  !standing ||
                  standing.kind !== surfaceInfo.kind ||
                  standing.title !== surfaceInfo.title ||
                  standing.summary !== surfaceInfo.summary
                ) {
                  return
                }
                const aiLine = takeCachedSurfaceLine(surfaceInfo, 'landing')
                if (aiLine) speakLine(aiLine)
              })
            }
          }
        }
      }

      const key = `${frame.dir}:${frame.airborne}:${frame.walking}`
      if (key !== lastKey) {
        lastKey = key
        setPetMotion(frame)
      }
    }
    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      if (pointerTimer) window.clearTimeout(pointerTimer)
      resumeFollowRef.current = null
      teleportTimers.forEach((id) => window.clearTimeout(id))
      teleportTimers.length = 0
      teleporting = false
      setTeleportFx(null)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerdown', onPointerDown, true)
      el.style.transform = ''
      // 停下来后把位置写回偏好，拖动和其它逻辑都从这里接着算；拖拽开始时已冻结当前位置，不覆盖
      if (!draggingRef.current) {
        const nextX = Math.round(walker.x)
        const nextY = Math.round(walker.y)
        // 同步更新 ref：切到传送/切换活动方式时新循环紧接着读取，避免用旧坐标导致角色与传送门错位
        prefsRef.current = { ...prefsRef.current, btnX: nextX, btnY: nextY }
        setPrefs((p) => ({ ...p, btnX: nextX, btnY: nextY }))
      }
      petPosRef.current = { x: -1, y: -1 }
      petCardRef.current = null
    }
  }, [
    petPlatforming, btnPositioned, btnSize, avatar.activityMode, avatar.activityTravel,
    avatar.activityScope, avatar.activitySpeed,
    avatar.activityFrequency, avatar.activityMoveChance, avatar.activityHopChance,
    avatar.activityStepOffChance, speakLine, takeCachedSurfaceLine, requestSurfaceLines,
  ])
  /** 桌宠被悬停时收起任何行走/跳跃动作，交给问候状态 */
  const petIdleHover = petCursorHovered && !btnDragging && !open

  /** 贴边折叠：拖到视口四边后收进去一半，鼠标移上去恢复（仅桌宠形态） */
  const edgeSide: 'left' | 'right' | 'top' | 'bottom' | null = (() => {
    if (!petEnabled || !btnPositioned) return null
    const left = Number(btnStyle.left)
    const top = Number(btnStyle.top)
    if (left <= MARGIN + 2) return 'left'
    if (left >= window.innerWidth - btnSize - MARGIN - 2) return 'right'
    if (top <= MARGIN + 2) return 'top'
    if (top >= window.innerHeight - btnSize - MARGIN - 2) return 'bottom'
    return null
  })()
  // 只有「固定在角落」才贴边吸附；自主活动时不吸附，免得走到边缘被吸住
  const edgeEligible = petEnabled && avatar.activityMode === 'fixed' && !!edgeSide && !btnDragging && !open
  const tucked = edgeEligible && !petHovered
  /** 贴边隐藏比例（0~100%）与倾斜角度（-90~90°）：Live2D 与桌宠共用 */
  const tuckRatio = Math.min(100, Math.max(0, avatar.tuckRatio ?? 66))
  const tuckAngle = Math.min(90, Math.max(-90, avatar.tuckAngle ?? 24))
  /** 左右边界始终让头部朝屏幕内侧倾斜；角度取绝对值并随左右边界镜像，避免头被藏进屏幕外 */
  const sideTilt = Math.abs(tuckAngle)
  /** 贴边时身体向外倾斜、只露出剩余部分 */
  const tuckTransform = !tucked
    ? undefined
    : edgeSide === 'left'
      ? `translateX(-${tuckRatio}%) rotate(${sideTilt}deg)`
      : edgeSide === 'right'
        ? `translateX(${tuckRatio}%) rotate(-${sideTilt}deg)`
        : edgeSide === 'top'
          ? `translateY(-${tuckRatio}%) rotate(-${tuckAngle}deg)`
          : `translateY(${tuckRatio}%) rotate(${tuckAngle}deg)`

  // 贴边展开用「接近边缘」判定，而不是元素自身的 enter/leave：
  // 折叠后元素本身会滑出视口一半，用 enter/leave 会在展开时把指针甩出边界，来回抖动。
  /** 拖拽结束后先把鼠标移出边缘感应区再回来，才触发悬停展开，避免松手后被鼠标位置卡在展开态 */
  const hoverArmedRef = useRef(false)
  useEffect(() => {
    if (!edgeEligible) {
      // 拖拽/打开浮窗期间不再保持悬停展开，松手后立即自动收起
      hoverArmedRef.current = false
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPetHovered(false)
      return
    }
    hoverArmedRef.current = false
    let last = false
    const onMove = (event: PointerEvent) => {
      const near =
        edgeSide === 'left'
          ? event.clientX <= 72
          : edgeSide === 'right'
            ? event.clientX >= window.innerWidth - 72
            : edgeSide === 'top'
              ? event.clientY <= 72
              : event.clientY >= window.innerHeight - 72
      if (!near) {
        hoverArmedRef.current = true
        if (last) {
          last = false
          setPetHovered(false)
        }
        return
      }
      if (!hoverArmedRef.current) return
      if (near === last) return
      last = near
      setPetHovered(near)
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => window.removeEventListener('pointermove', onMove)
  }, [edgeEligible, edgeSide])

  /**
   * 角标与气泡按模型实际占用区域对齐，而不是整个大画布的四角。
   * 精灵图在容器内底部对齐（裁切/脚底基线后脚底贴着容器底边），Live2D 保持居中。
   */
  const petBoxRawTop = petEnabled && petBox
    ? (isPetx ? btnSize - petBox.height : (btnSize - petBox.height) / 2)
    : 0
  const petBoxTopOffset = Math.max(0, petBoxRawTop)
  const petBoxBottomGap = petEnabled && petBox
    ? (isPetx ? 0 : Math.max(0, (btnSize - petBox.height) / 2))
    : 0
  const petBoxLeftOffset = petEnabled && petBox ? Math.max(0, (btnSize - petBox.width) / 2) : 0
  const petCornerStyle: React.CSSProperties | undefined = petEnabled && petBox
    ? {
        right: Math.max(0, petBoxLeftOffset - 4),
        top: Math.max(0, petBoxTopOffset - 4),
      }
    : undefined
  /** 换装按钮贴模型右下角 */
  const petCostumeStyle: React.CSSProperties | undefined = petEnabled && petBox
    ? {
        right: Math.max(0, petBoxLeftOffset - 4),
        bottom: Math.max(0, petBoxBottomGap - 4),
      }
    : undefined

  /** 贴边折叠时，气泡与折叠按钮按同样的像素距离跟着模型一起收进去 */
  const tuckDistance = tucked ? btnSize * (tuckRatio / 100) : 0
  const followTransform = !tucked
    ? undefined
    : edgeSide === 'left'
      ? `translateX(-${tuckDistance}px)`
      : edgeSide === 'right'
        ? `translateX(${tuckDistance}px)`
        : edgeSide === 'top'
          ? `translateY(-${tuckDistance}px)`
          : `translateY(${tuckDistance}px)`
  const followStyle: React.CSSProperties = {
    transform: followTransform,
    transition: 'transform 280ms ease',
  }

  const petToggleStyle: React.CSSProperties | undefined = petEnabled
    ? {
        ...(petBox
          ? {
              left: Math.max(0, petBoxLeftOffset - 4),
              top: Math.max(0, petBoxTopOffset - 4),
            }
          : {}),
        ...followStyle,
      }
    : undefined
  const petBubbleStyle: React.CSSProperties | undefined = petEnabled
    ? {
        ...(petBox
          ? {
              left: bubbleOnLeft ? petBoxLeftOffset : 'auto',
              right: bubbleOnLeft ? 'auto' : petBoxLeftOffset,
              // 气泡放在模型上方/下方：精灵图按实际视觉顶底（底部对齐）算
              top: bubbleBelow ? btnSize - petBoxBottomGap + 12 : 'auto',
              bottom: bubbleBelow ? 'auto' : btnSize - petBoxRawTop + 12,
              marginTop: 0,
              marginBottom: 0,
            }
          : {}),
        ...followStyle,
      }
    : undefined

  // 气泡优先级：流式回复 > 右键互动 > 回复结束后保留 6 秒的最终正文
  const interactVisible = !isStreaming && !!interactBubble
  const bubbleVisible = bubbleOpen && (isStreaming || !!lingerPreview || interactVisible)
  const bubblePreview = isStreaming
    ? streamPreview
    : interactVisible
      ? interactBubble ?? ''
      : lingerPreview?.text ?? ''
  const bubbleKind = isStreaming ? streamKind : interactVisible ? 'interact' : 'done'

  // 状态角标两种形态共用：待确认 > 输出中 > 已结束
  const statusBadge = (
    <span
      style={petCornerStyle}
      className={cn(
        // 与左上角切换按钮对称:同 20px、同外扩 4px(恢复到原来的角标位置)
        'absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full border-2 border-background shadow-sm',
        hasConfirming ? 'bg-amber-500' : isStreaming ? 'bg-primary' : 'bg-emerald-500',
      )}
      title={hasConfirming ? '有待确认操作' : isStreaming ? '输出中' : '已结束'}
    >
      {hasConfirming ? (
        <Bell size={11} className="text-white" />
      ) : isStreaming ? (
        <Loader2 size={11} className="animate-spin text-white" />
      ) : (
        <Check size={11} className="text-white" />
      )}
    </span>
  )

  /** 传送动画期间：角色内层按阶段做位移/缩放/透明度过渡与落地缓冲 */
  const teleportLanding = teleportFx?.phase === 'land'
  const teleportPetStyle: React.CSSProperties | undefined = teleportFx
    ? {
        transform: `translate(${teleportFx.petX}px, ${teleportFx.petY}px) scale(${teleportFx.petScale})`,
        opacity: teleportFx.petOpacity,
        transition: teleportFx.active && !teleportLanding
          ? `transform ${teleportFx.phase === 'enter' ? TELEPORT_IN_MS : TELEPORT_OUT_MS}ms ${teleportFx.phase === 'enter' ? TELEPORT_IN_EASE : TELEPORT_OUT_EASE}, opacity ${teleportFx.phase === 'enter' ? TELEPORT_IN_MS : TELEPORT_OUT_MS}ms ${teleportFx.phase === 'enter' ? 'cubic-bezier(0.5, 0, 1, 1)' : 'cubic-bezier(0, 0, 0.25, 1)'}`
          : 'none',
        transformOrigin: teleportLanding ? 'center bottom' : 'center 58%',
        animation: teleportLanding ? `pet-portal-land ${TELEPORT_LAND_MS}ms cubic-bezier(0.22, 0.9, 0.36, 1) both` : undefined,
        willChange: 'transform, opacity',
      }
    : undefined

  /** 传送播放中（不含落地缓冲）：左右播行走动作，上下播跳跃动作 */
  const teleportMoveDir: 'left' | 'right' | null =
    teleportFx && (teleportFx.phase === 'enter' || teleportFx.phase === 'exit') &&
    (teleportFx.dir === 'left' || teleportFx.dir === 'right')
      ? teleportFx.dir
      : null
  const teleportJumping =
    !!teleportFx && (teleportFx.phase === 'enter' || teleportFx.phase === 'exit') &&
    (teleportFx.dir === 'up' || teleportFx.dir === 'down')

  return (
    <>
      {/* 传送门：黑色椭圆（模拟视线角度的透视变形），位于角色跳入/跳出的那一侧；
          层级需盖住角色(z-48)但低于弹窗/浮窗(z-50)，避免弹窗操作时显示在弹窗上方 */}
      {teleportFx && (
        <div
          className="pointer-events-none fixed z-[49]"
          aria-hidden="true"
          style={{
            left: teleportFx.portalX - teleportFx.portalW / 2,
            top: teleportFx.portalY - teleportFx.portalH / 2,
            width: teleportFx.portalW,
            height: teleportFx.portalH,
            borderRadius: '50%',
            background:
              'radial-gradient(ellipse at center, #000 0%, #000 58%, #14141c 82%, #2a2a38 100%)',
            boxShadow:
              '0 0 16px rgba(0,0,0,0.55), inset 0 0 12px rgba(255,255,255,0.10), inset 0 0 0 1px rgba(255,255,255,0.18)',
            transform: `scale(${teleportFx.portalScale})`,
            opacity: teleportFx.portalOpacity,
            transition: teleportFx.active
              ? `transform ${TELEPORT_PORTAL_MS}ms ${teleportFx.phase === 'land' ? TELEPORT_IN_EASE : TELEPORT_OUT_EASE}, opacity ${TELEPORT_PORTAL_MS}ms ${teleportFx.phase === 'land' ? 'ease-in' : 'ease-out'}`
              : 'none',
            willChange: 'transform, opacity',
          }}
        />
      )}
      {/* 浮动按钮 / 桌宠 + 流式气泡预览；打开浮窗时桌宠改为附着在窗口左上角，不卸载以免 Live2D 重建 */}
      <div
        ref={petWrapRef}
        data-pet-layer=""
        className={cn('fixed z-[48]', open && !petEnabled && 'hidden')}
        style={open && petEnabled ? petOpenStyle : btnStyle}
      >
          {/* 设置页调整外观时，短暂显示整体区域边框，方便对齐尺寸 */}
          {petEnabled && petEditing && !open && (
            <div
              className="pointer-events-none absolute left-0 top-0 z-10 rounded-2xl border-2 border-dashed border-primary/60"
              style={{ width: btnSize, height: btnSize }}
            >
              <span className="absolute -top-5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-primary px-1.5 py-0.5 text-[10px] leading-none text-primary-foreground">
                区域 {btnSize}px
              </span>
            </div>
          )}
          {/* 实时回复预览:绝对定位在按钮上方,不改变容器尺寸(拖拽坐标才准)。
              该轮如果以工具调用为主(没有 text 块),退化为「正在处理…」,不然气泡会整个消失 */}
          {bubbleVisible && !open && (() => {
            const meta = KIND_META[bubbleKind as keyof typeof KIND_META] ?? KIND_META.idle
            const KindIcon = meta.icon
            return (
              <div
                style={petBubbleStyle}
                className={cn(
                  'absolute w-[min(320px,calc(100vw-40px))] overflow-hidden rounded-2xl border border-border bg-card shadow-lg',
                  // 上下:按钮在上半屏时向下展开,否则向上;气泡紧贴主按钮(切换按钮在对面)
                  bubbleBelow ? 'top-full mt-3' : 'bottom-full mb-3',
                  // 左右:按钮在左半边时向右展开,否则向左
                  bubbleOnLeft ? 'left-0' : 'right-0',
                  // 靠近按钮的那个角切平,视觉上像"从按钮长出来"
                  bubbleBelow
                    ? bubbleOnLeft ? 'rounded-tl-sm' : 'rounded-tr-sm'
                    : bubbleOnLeft ? 'rounded-bl-sm' : 'rounded-br-sm',
                )}
              >
                {/* 状态标签栏 */}
                <div className={cn('flex items-center gap-1.5 border-b border-border/60 px-3 py-1.5', meta.bg)}>
                  <KindIcon size={12} className={meta.cls} />
                  <span className={cn('text-[10px] font-medium tracking-wide', meta.cls)}>{meta.label}</span>
                  {!interactVisible && (
                    <span className="ml-auto inline-flex items-end gap-0.5 pb-0.5">
                      <span className="h-1 w-1 animate-bounce rounded-full bg-muted-foreground/70 [animation-delay:0ms]" />
                      <span className="h-1 w-1 animate-bounce rounded-full bg-muted-foreground/70 [animation-delay:150ms]" />
                      <span className="h-1 w-1 animate-bounce rounded-full bg-muted-foreground/70 [animation-delay:300ms]" />
                    </span>
                  )}
                </div>
                {/* 内容预览 */}
                <p className="px-3 py-2 text-xs leading-relaxed text-foreground/85 line-clamp-3">
                  {bubblePreview}
                </p>
                {/* 小尖角指向按钮:气泡在下方时尖角朝上,反之朝下 */}
                <span
                  className={cn(
                    'absolute h-2.5 w-2.5 rotate-45 border-border bg-card',
                    bubbleBelow ? '-top-1 border-l border-t' : '-bottom-1 border-b border-r',
                    bubbleOnLeft ? 'left-5' : 'right-5',
                  )}
                />
              </div>
            )
          })()}

          {/* 气泡展开/收起:贴在按钮内侧,随四向规则一起翻面。气泡收起后按钮仍保留，方便再展开 */}
          {(isStreaming || !!lingerPreview) && !open && (
            <button
              type="button"
              data-ui-raw=""
              onClick={() => setBubbleOpen((v) => !v)}
              onPointerDown={(e) => e.stopPropagation()}
              aria-label={bubbleOpen ? '收起预览' : '展开预览'}
              title={bubbleOpen ? '收起预览' : '展开预览'}
              style={petToggleStyle}
              className={cn(
                // 与右上角状态角标完全对称:同 20px、同外扩 4px(-left-1 / -top-1);
                // z-20 压在气泡之上(气泡从上方展开时会盖住这一角),保证始终可点
                'absolute -left-1 -top-1 z-20 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm transition-colors hover:text-foreground',
              )}
            >
              {bubbleOpen ? <ChevronDown size={11} /> : <ChevronUp size={11} />}
            </button>
          )}

          {petEnabled ? (
            <div
              role="button"
              tabIndex={open ? -1 : 0}
              onPointerDown={open ? undefined : onBtnPointerDown}
              onContextMenu={open ? undefined : (e) => {
                // 右键 = 互动：播放一次动作 + 随机展示一条互动文本
                e.preventDefault()
                handlePetInteract()
              }}
              onPointerEnter={() => {
                if (open || btnDragging) return
                setPetCursorHovered(true)
                // 悬停打招呼时同步触发一次互动，等价于右键点击
                handlePetInteract()
              }}
              onPointerLeave={() => setPetCursorHovered(false)}
              onKeyDown={open ? undefined : (e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return
                e.preventDefault()
                openChat()
              }}
              aria-label="打开 AI 助手（可拖动）"
              title={open ? undefined : '点击打开 / 拖动调整位置/ 右键互动'}
              // 桌宠形态不套按钮，避免各主题的通用 button 样式盖住模型
              className={cn(
                'relative flex touch-none justify-center rounded-2xl',
                isPetx ? 'items-end' : 'items-center',
                !open && (btnDragging ? 'cursor-grabbing' : 'cursor-grab'),
              )}
              style={{
                width: open ? petOpenSize : btnSize,
                height: open ? petOpenSize : btnSize,
                ...(teleportPetStyle ?? {
                  transform: open ? undefined : tuckTransform,
                  // 左右贴边时以身体下部为支点旋转，头部会更明显地探向屏幕内
                  transformOrigin:
                    tucked && (edgeSide === 'left' || edgeSide === 'right') ? '50% 82%' : undefined,
                  transition: 'transform 280ms ease',
                  willChange: 'transform',
                }),
              }}
            >
              <Suspense
                fallback={
                  // 首次加载桌宠代码分块：只显示占位光圈，避免闪一下 Bot 图标
                  <div className="flex h-full w-full items-center justify-center">
                    <span className="h-14 w-14 animate-pulse rounded-full bg-primary/15" />
                  </div>
                }
              >
                {/* key 只随形象变化：强制重建渲染器；尺寸变化由形象组件原地缩放 */}
                <PetAvatar
                  key={isPetx ? `petx:${avatar.packId}` : `${avatar.modelId}:${avatar.entry}`}
                  size={open ? petOpenSize : btnSize}
                  active
                  state={petState}
                  interactTick={interactTick}
                  // 传送期间：左右进出播行走动作，上下进出播跳跃动作
                  moveDirection={teleportMoveDir ?? (petIdleHover ? null : petMotion.walking ? (petMotion.dir === -1 ? 'left' : 'right') : null)}
                  // 空中播跳跃动作（落地后自动回到行走/待机）；悬停时由 greet 状态接管
                  animation={teleportJumping ? 'jumping' : petIdleHover ? undefined : petMotion.airborne ? 'jumping' : undefined}
                  onFit={handlePetFit}
                />
              </Suspense>
              {!open && !tucked && statusBadge}
              {!open && !tucked && variants.length > 1 && petBox && (
                <button
                  type="button"
                  data-ui-raw=""
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    changeCostume()
                  }}
                  style={petCostumeStyle}
                  title="更换服装"
                  aria-label="更换服装"
                  className="absolute z-20 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm transition-colors hover:text-foreground"
                >
                  <Shirt size={11} />
                </button>
              )}
            </div>
          ) : staticPetSrc ? (
            <button
              type="button"
              data-ui-raw=""
              onPointerDown={onBtnPointerDown}
              aria-label="打开 AI 助手（可拖动）"
              title="点击打开 / 拖动调整位置"
              className={cn(
                'relative flex touch-none items-center justify-center rounded-2xl',
                btnDragging ? 'cursor-grabbing' : 'cursor-grab',
              )}
              style={{ width: btnSize, height: btnSize }}
            >
              <img
                src={staticPetSrc}
                alt={avatar.modelName || 'AI 助手'}
                draggable={false}
                onError={() => setFailedStaticSrc(staticPetSrc)}
                className="h-full w-full object-contain"
              />
              {statusBadge}
            </button>
          ) : (
            <button
              type="button"
              data-ui-raw=""
              onPointerDown={onBtnPointerDown}
              aria-label="打开 AI 助手（可拖动）"
              title="点击打开 / 拖动调整位置/ 右键互动"
              className={cn(
                // touch-none:同上,避免触摸拖动被浏览器判为滚动
                'relative flex h-14 w-14 touch-none items-center justify-center rounded-full',
                'bg-primary text-primary-foreground shadow-lg transition-transform hover:scale-105 active:scale-95',
                btnDragging ? 'cursor-grabbing' : 'cursor-grab',
              )}
            >
              <Bot size={22} />
              {isStreaming && (
                <span className="pointer-events-none absolute -inset-1 animate-ping rounded-full border-2 border-primary/40" />
              )}
              {statusBadge}
            </button>
          )}
        </div>

      {/* 缺少 Live2D 运行库时：桌宠已降级为静态图标，这里给一张可关闭的安装指引卡 */}
      {coreMissing && !open && !coreHintDismissed && (
        <div
          className="fixed z-50 w-[280px] rounded-xl border border-border bg-card p-3 shadow-lg"
          style={{ right: 16, bottom: BOTTOM_SAFE + 76 }}
        >
          <div className="space-y-1">
            <p className="text-xs font-medium">缺少 Live2D 运行库</p>
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              {staticPetSrc ? '已降级为静态图标。' : '已暂用默认图标。'}
              {isAdmin
                ? `请到「设置 → AI 形象 → Live2D 运行库」上传${
                    requiredCore === 'cubism2' ? ' live2d.min.js' : ' live2dcubismcore.min.js'
                  }。`
                : `请联系管理员在「设置 → AI 形象 → Live2D 运行库」安装${
                    requiredCore === 'cubism2' ? ' live2d.min.js' : ' live2dcubismcore.min.js'
                  }。`}
              安装到部署服务器后全站生效。
            </p>
          </div>
          <div className="mt-2 flex justify-end gap-1.5">
            <button
              type="button"
              data-ui-raw=""
              onClick={() => setCoreHintDismissed(true)}
              className="rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              确认
            </button>
            <button
              type="button"
              data-ui-raw=""
              onClick={muteCoreHint}
              className="rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              不再提示
            </button>
          </div>
        </div>
      )}

      {/* 遮罩:只在打开时出现;z-40 低于浮窗(z-50),所以点窗口内部/标题按钮/窗口内菜单都不会命中它,
          Radix 下拉菜单 portal 后层级默认更高,也不会被遮罩挡住 */}
      {open && (
        <div
          className="fixed inset-0 z-40"
          onClick={() => setOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* 浮窗:display 控制显隐,组件始终挂载 → 流式不中断 */}
      <div
        ref={panelRef}
        className={cn(
          'fixed z-50 flex flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl',
          !open && 'hidden',
          prefs.maximized && 'inset-4',
          dragging && 'select-none',
        )}
        style={
          prefs.maximized
            ? undefined
            : { width: panelWidth, height: panelHeight, left: panelLeft, top: panelTop }
        }
      >
        {/* 标题栏:拖拽手柄 */}
        <div
          onPointerDown={onPointerDown}
          className={cn(
            // touch-none:阻止触摸/移动模拟下浏览器把拖动当滚动接管(touch-action: none)
            'flex shrink-0 touch-none items-center gap-2 border-b border-border bg-muted/40 px-3 py-2',
            !prefs.maximized && 'cursor-move',
          )}
        >
          {/* Live2D 形象已在窗口左上角附着时，移除标题栏的 Bot 头像 */}
          {!petEnabled &&
            (staticPetSrc ? (
              <img
                src={staticPetSrc}
                alt=""
                draggable={false}
                className="h-4 w-4 object-contain"
                onError={() => setFailedStaticSrc(staticPetSrc)}
              />
            ) : (
              <Bot size={14} className="text-muted-foreground" />
            ))}
          <span className="text-xs font-medium">{assistantName}</span>
          {isStreaming && <span className="text-[10px] text-muted-foreground">回复中…</span>}
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              data-ui-raw=""
              aria-label={prefs.maximized ? '还原' : '最大化'}
              onClick={() => setPrefs((p) => ({ ...p, maximized: !p.maximized }))}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {prefs.maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <button
              type="button"
              data-ui-raw=""
              aria-label="关闭"
              onClick={() => setOpen(false)}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {/* 内容区:必须是 flex 容器,ChatWindow 的 flex-1 才吃得到高度(否则输入区被挤出可视区) */}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {mounted ? chatBody : null}
        </div>
      </div>
    </>
  )
}
