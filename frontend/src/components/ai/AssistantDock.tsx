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
} from '@/stores/ai-avatar'
import { live2dApi, type Live2DModelInfo, type Live2DVariant } from '@/api/live2d'
import { useAssistantName } from '@/stores/assistant-profile'
import { usePetEditorStore } from '@/stores/pet-editor'
import { usePetSnapshot } from '@/stores/pet-snapshot'
import { cn } from '@/lib/utils'
import { coreKindForModel, ensureLive2DCore, useLive2DCoreStatus } from '@/lib/live2d-core'
import { loadBuiltinModels } from '@/lib/live2d-builtin'
import * as React from "react";
import { lazy, Suspense } from 'react'

const AiPet = lazy(() => import('./AiPet').then((m) => ({ default: m.AiPet })))

/** 稳定空数组：避免 variants 兜底值每次渲染都变，导致换装回调反复重建 */
const EMPTY_VARIANTS: Live2DVariant[] = []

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
  confirming: { icon: Bell, label: '等待确认', cls: 'text-amber-600', bg: 'bg-amber-50' },
  tool: { icon: Wrench, label: '正在执行', cls: 'text-primary', bg: 'bg-primary/5' },
  thinking: { icon: Brain, label: '思考中', cls: 'text-violet-500', bg: 'bg-violet-50' },
  text: { icon: Sparkles, label: '回复中', cls: 'text-emerald-600', bg: 'bg-emerald-50' },
  done: { icon: Check, label: '回复完成', cls: 'text-emerald-600', bg: 'bg-emerald-50' },
  interact: { icon: MessageCircle, label: '互动', cls: 'text-sky-600', bg: 'bg-sky-50' },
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
  const chatBody = useMemo(() => <ChatWindow dock />, [])
  const [prefs, setPrefs] = useState<DockPrefs>(() => loadPrefs())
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
  const petConfigured = !!(userId && avatar.enabled && avatar.modelId && avatar.entry)
  /** 缺少运行库时桌宠降级为 Bot 图标，不尝试加载模型 */
  const petEnabled = petConfigured && coreReady
  const coreMissing = petConfigured && !coreReady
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
    petConfigured && !coreReady && petSnapshot && petSnapshot !== failedStaticSrc
      ? petSnapshot
      : null
  // 已配置桌宠时主动加载运行库；
  // 加载成功后 coreStatus 会自动更新，桌宠从静态图切换为可动模型
  useEffect(() => {
    if (!petConfigured) return
    void ensureLive2DCore(requiredCore)
  }, [petConfigured, requiredCore])
  /** 桌宠尺寸可在设置里调；未启用、也没有静态形象时沿用原来的 56px 圆形按钮 */
  const configuredPetSize = Math.min(
    avatar.size || AI_PET_SIZE_DEFAULT,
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

  /** 桌宠动作：待确认 > 思考中 > 回复中 > 闲置 */
  const petState = hasConfirming
    ? 'confirming'
    : isStreaming
      ? streamKind === 'thinking' ? 'thinking' : 'streaming'
      : 'idle'

  /** 模型实际占用的画布区域：角标与气泡贴着角色，而不是大画布的四角 */
  const [petBox, setPetBox] = useState<{ width: number; height: number } | null>(null)
  const handlePetFit = useCallback((box: { width: number; height: number }) => setPetBox(box), [])
  useEffect(() => {
    // 切换模型时先清掉旧尺寸，等新模型加载后再对齐
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPetBox(null)
  }, [avatar.modelId, avatar.entry])

  /** 回复结束后气泡继续停留几秒，展示最终正文，而不是瞬间关闭 */
  const [lingerPreview, setLingerPreview] = useState<{ text: string; kind: string } | null>(null)
  const lastPreviewRef = useRef<{ text: string; kind: string }>({ text: '', kind: 'text' })
  const wasStreamingRef = useRef(false)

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
      return
    }
    if (!wasStreamingRef.current) return
    wasStreamingRef.current = false
    const finalText = readFinalReplyPreview() || lastPreviewRef.current.text
    if (!finalText) return
    setLingerPreview({ text: finalText, kind: 'done' })
    const timer = window.setTimeout(() => setLingerPreview(null), 6000)
    return () => window.clearTimeout(timer)
  }, [isStreaming])

  /** 桌宠贴边折叠 */
  const [petHovered, setPetHovered] = useState(false)

  /** 右键互动：计数递增一次，播放一次动作 */
  const [interactTick, setInteractTick] = useState(0)
  /** 右键互动气泡：随机展示一条配置文本，几秒后自动收起 */
  const [interactBubble, setInteractBubble] = useState<string | null>(null)
  const interactTimerRef = useRef<number | undefined>(undefined)
  /** 待写入聊天记录的互动文本：下次打开聊天窗时追加 */
  const pendingInteractRef = useRef<string | null>(null)
  useEffect(() => {
    return () => {
      if (interactTimerRef.current) window.clearTimeout(interactTimerRef.current)
    }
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
  const variants = currentModel?.variants ?? EMPTY_VARIANTS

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

      // 固化成 left/top(默认是 right/bottom 定位),拖拽期间只改 transform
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
        const maxX = window.innerWidth - DOCK_W - MARGIN
        const maxY = window.innerHeight - 120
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
    [prefs.maximized],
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
   * 聊天窗打开时桌宠附着在窗口左上角：
   * 窗口位置可能是拖拽坐标 / 最大化 / 默认右下角，这里统一换算成视口左上角坐标。
   */
  const petOpenSize = Math.min(240, Math.max(160, Math.round(btnSize * 1.25)))
  const panelWidth = Math.min(DOCK_W, window.innerWidth - 32)
  const panelHeight = Math.min(DOCK_H, window.innerHeight * 0.8)
  const panelLeft = prefs.maximized ? 16 : positioned ? prefs.x : window.innerWidth - 24 - panelWidth
  const panelTop = prefs.maximized ? 16 : positioned ? prefs.y : window.innerHeight - BOTTOM_SAFE - panelHeight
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
  /** 流式气泡是否展开(手动收起后不再自动弹出,直到下次回复或再点开) */
  const [bubbleOpen, setBubbleOpen] = useState(true)

  /** 右键：播放互动动作 + 随机弹出一句互动文本 */
  const handlePetInteract = useCallback(() => {
    setInteractTick((v) => v + 1)
    const texts = avatar.interactionTexts.length > 0 ? avatar.interactionTexts : AI_PET_INTERACTION_DEFAULTS
    const text = texts[Math.floor(Math.random() * texts.length)]
    if (!text) return
    setBubbleOpen(true)
    setInteractBubble(text)
    pendingInteractRef.current = text
    if (interactTimerRef.current) window.clearTimeout(interactTimerRef.current)
    interactTimerRef.current = window.setTimeout(() => setInteractBubble(null), 4000)
  }, [avatar.interactionTexts])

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
        left: Math.max(MARGIN, Math.min(prefs.btnX, window.innerWidth - btnSize - MARGIN)),
        top: Math.max(MARGIN, Math.min(prefs.btnY, window.innerHeight - btnSize - MARGIN)),
      }
    : { right: 24, bottom: 96 }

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
  const tucked = petEnabled && !!edgeSide && !petHovered && !btnDragging && !open
  /** 贴边时身体向外倾斜、只露头肩；只保留约三分之一在屏幕内 */
  const tuckTransform = !tucked
    ? undefined
    : edgeSide === 'left'
      ? 'translateX(-66%) rotate(24deg)'
      : edgeSide === 'right'
        ? 'translateX(66%) rotate(-24deg)'
        : edgeSide === 'top'
          ? 'translateY(-66%) rotate(-8deg)'
          : 'translateY(66%) rotate(8deg)'

  // 贴边展开用「接近边缘」判定，而不是元素自身的 enter/leave：
  // 折叠后元素本身会滑出视口一半，用 enter/leave 会在展开时把指针甩出边界，来回抖动。
  useEffect(() => {
    if (!petEnabled || !edgeSide) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPetHovered(false)
      return
    }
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
      if (near === last) return
      last = near
      setPetHovered(near)
    }
    window.addEventListener('pointermove', onMove, { passive: true })
    return () => window.removeEventListener('pointermove', onMove)
  }, [petEnabled, edgeSide])

  /** 角标与气泡按模型实际占用区域对齐，而不是整个大画布的四角 */
  const petCornerStyle: React.CSSProperties | undefined = petEnabled && petBox
    ? {
        right: Math.max(0, (btnSize - petBox.width) / 2 - 4),
        top: Math.max(0, (btnSize - petBox.height) / 2 - 4),
      }
    : undefined
  /** 换装按钮贴模型右下角 */
  const petCostumeStyle: React.CSSProperties | undefined = petEnabled && petBox
    ? {
        right: Math.max(0, (btnSize - petBox.width) / 2 - 4),
        bottom: Math.max(0, (btnSize - petBox.height) / 2 - 4),
      }
    : undefined

  /** 贴边折叠时，气泡与折叠按钮按同样的像素距离跟着模型一起收进去 */
  const tuckDistance = tucked ? btnSize * 0.66 : 0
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
              left: Math.max(0, (btnSize - petBox.width) / 2 - 4),
              top: Math.max(0, (btnSize - petBox.height) / 2 - 4),
            }
          : {}),
        ...followStyle,
      }
    : undefined
  const petBubbleStyle: React.CSSProperties | undefined = petEnabled
    ? {
        ...(petBox
          ? {
              left: bubbleOnLeft ? Math.max(0, (btnSize - petBox.width) / 2) : 'auto',
              right: bubbleOnLeft ? 'auto' : Math.max(0, (btnSize - petBox.width) / 2),
              top: bubbleBelow ? btnSize / 2 + petBox.height / 2 + 12 : 'auto',
              bottom: bubbleBelow ? 'auto' : btnSize / 2 + petBox.height / 2 + 12,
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

  return (
    <>
      {/* 浮动按钮 / 桌宠 + 流式气泡预览；打开浮窗时桌宠改为附着在窗口左上角，不卸载以免 Live2D 重建 */}
      <div
        className={cn('fixed z-50', open && !petEnabled && 'hidden')}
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
              onKeyDown={open ? undefined : (e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return
                e.preventDefault()
                openChat()
              }}
              aria-label="打开 AI 助手（可拖动）"
              title={open ? undefined : '点击打开 / 拖动调整位置/ 右键互动'}
              // 桌宠形态不套按钮，避免各主题的通用 button 样式盖住模型
              className={cn(
                'relative flex touch-none items-center justify-center rounded-2xl',
                !open && (btnDragging ? 'cursor-grabbing' : 'cursor-grab'),
              )}
              style={{
                width: open ? petOpenSize : btnSize,
                height: open ? petOpenSize : btnSize,
                transform: open ? undefined : tuckTransform,
                // 左右贴边时以身体下部为支点旋转，头部会更明显地探向屏幕内
                transformOrigin:
                  tucked && (edgeSide === 'left' || edgeSide === 'right') ? '50% 82%' : undefined,
                transition: 'transform 280ms ease',
                willChange: 'transform',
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
                {/* key 只随模型变化：强制重建 canvas 与 PIXI；尺寸变化由 AiPet 原地缩放，避免拖动滑块时反复加载 */}
                <AiPet
                  key={`${avatar.modelId}:${avatar.entry}`}
                  size={open ? petOpenSize : btnSize}
                  active
                  state={petState}
                  interactTick={interactTick}
                  onFit={handlePetFit}
                />
              </Suspense>
              {!open && !tucked && statusBadge}
              {!open && !tucked && variants.length > 1 && petBox && (
                <button
                  type="button"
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
              onClick={() => setCoreHintDismissed(true)}
              className="rounded-md px-2 py-1 text-[11px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              确认
            </button>
            <button
              type="button"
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
            : {
                width: DOCK_W,
                maxWidth: 'calc(100vw - 32px)',
                height: `min(${DOCK_H}px, 80vh)`,
                ...(positioned ? { left: prefs.x, top: prefs.y } : { right: 24, bottom: BOTTOM_SAFE }),
              }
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
              aria-label={prefs.maximized ? '还原' : '最大化'}
              onClick={() => setPrefs((p) => ({ ...p, maximized: !p.maximized }))}
              className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              {prefs.maximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
            </button>
            <button
              type="button"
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
