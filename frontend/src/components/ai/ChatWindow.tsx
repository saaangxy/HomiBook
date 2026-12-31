import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { setStreamPaused, useChatStore, useSessionView } from '@/stores/chat'
import { useBookStore } from '@/stores/book'
import { fetchSessions, fetchMessages, createSession, updateSession, deleteSession as deleteSessionApi } from '@/api/chat'
import { loadToolNames } from '@/lib/tool-names'
import { importExportApi } from '@/api/import-export'
import { recordApi } from '@/api/record'
import { MessageBubble } from './MessageBubble'
import { SessionList } from './SessionList'
import { cn } from '@/lib/utils'
import { prefersReducedMotion } from '@/lib/motion'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { HoldConfirmButton } from '@/components/ui/hold-confirm-button'
import { StopCircle, Upload, Paperclip, FileText, X, Globe, Menu, Plus, Loader2, ArrowDown, Settings, Shirt, Mic, Check } from 'lucide-react'
import { useVoiceInput } from '@/hooks/use-voice-input'
import { useVoiceEnabled } from '@/hooks/use-voice-enabled'
import { VoiceLevelBars } from './VoiceLevelBars'
import { useNavigate } from 'react-router-dom'
import { parseContentIntoBlocks, buildImportMessage, isAwaitingUserAction, errorMessage } from '@homibook/core'
import { toast } from 'sonner'
import { type Message, type MessageBlock, type ChatSession, type LocalNote } from '@/stores/chat'
import { useIsMobile } from '@/hooks/use-mobile'
import { useAssistantGreeting, useAssistantName, DEFAULT_ASSISTANT_GREETING } from '@/stores/assistant-profile'
import { MAX_ATTACH_MB, useFileIntake } from '@/hooks/use-file-intake'
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from '@/components/ui/sheet'
import * as React from "react";

/** 稳定的空数组：避免 selector 每次返回新引用导致重渲染 */
const EMPTY_NOTES: LocalNote[] = []

/** 录音秒数 → m:ss */
function formatRecordElapsed(sec: number): string {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`
}

/** 本地互动插话 → 气泡消息（无 dbId，不参与分支与重试） */
function noteToMessage(note: LocalNote): Message {
  return {
    id: note.id,
    role: 'assistant',
    blocks: [{ id: `${note.id}-text`, type: 'text', content: note.content }],
  }
}

export function ChatWindow({
  dock = false,
  onNavigate,
}: {
  /** 浮窗模式:桌面也把会话列表收进抽屉,给正文让出宽度 */
  dock?: boolean
  /** 跳转到设置页时通知宿主收起浮窗 */
  onNavigate?: () => void
} = {}) {
  const navigate = useNavigate()
  const assistantName = useAssistantName()
  const assistantGreeting = useAssistantGreeting()
  /** 欢迎语：自定义文本里的 {name} 替换成助手名称，留空用默认招呼语 */
  const greetingText = (assistantGreeting.trim() || DEFAULT_ASSISTANT_GREETING).replace(
    /\{name\}/g,
    assistantName,
  )
  const [input, setInput] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // 语音记账：录音转写后填入输入框（可编辑），用户确认发送后走现有自然语言记账链路
  const voiceEnabled = useVoiceEnabled()
  const voice = useVoiceInput({
    onText: (text: string) => {
      setInput((prev) => (prev.trim() ? `${prev.trim()} ${text}` : text))
      requestAnimationFrame(() => textareaRef.current?.focus())
    },
  })
  const voiceCancelling = voice.status === 'recording' && voice.cancelHint
  /** 流式识别实时文字：只展示最新内容（最多两行），空时保留原提示 */
  const liveRaw = voice.liveText.trim()
  const voiceLiveText = liveRaw.length > 90 ? `…${liveRaw.slice(-90)}` : liveRaw
  const voiceStatusLabel = voice.status === 'preparing'
    ? '正在准备…'
    : voice.status === 'transcribing'
      ? '正在识别语音…'
      : voiceCancelling
        ? '松开取消'
        : '正在聆听'
  const { pressStart: voicePressStart, pressMove: voicePressMove, pressEnd: voicePressEnd, pressCancel: voicePressCancel } = voice
  /** 当前按住输入框/麦克风开始语音手势的 pointerId（松手/取消时匹配） */
  const voicePointerIdRef = useRef<number | null>(null)
  // 长按输入框后的上滑/松手在 window 上监听：指针滑出输入框、输入框被动效覆盖时仍能收到
  useEffect(() => {
    const onMove = (ev: PointerEvent) => {
      if (voicePointerIdRef.current !== ev.pointerId) return
      voicePressMove(ev.clientY)
    }
    const onUp = (ev: PointerEvent) => {
      if (voicePointerIdRef.current !== ev.pointerId) return
      voicePointerIdRef.current = null
      voicePressEnd()
    }
    const onCancel = (ev: PointerEvent) => {
      if (voicePointerIdRef.current !== ev.pointerId) return
      voicePointerIdRef.current = null
      voicePressCancel()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }, [voicePressMove, voicePressEnd, voicePressCancel])
  // 进入语音输入时收起输入框焦点（移动浏览器键盘）
  useEffect(() => {
    if (voice.status === 'idle') return
    textareaRef.current?.blur()
  }, [voice.status])
  const [sendLaunching, setSendLaunching] = useState(false)
  const sendLaunchTimerRef = useRef<number | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  /**
   * 真正的滚动容器是 radix ScrollArea 的 Viewport —— 给内容 div 设 scrollTop 是无效的,
   * 这也是「打开会话时停在顶部」的根因(旧实现一直滚的是内容 div)。
   */
  const viewportOf = useCallback(
    () => scrollRef.current?.closest('[data-radix-scroll-area-viewport]') as HTMLElement | null,
    [],
  )
  /** 是否贴着底部(控制「回到底部」按钮显隐) */
  const [atBottom, setAtBottom] = useState(true)
  const isAtBottomRef = useRef(true)
  /** 刚打开/切换会话:后续几批消息到达都要重新贴底,直到用户自己上翻 */
  const forceBottomRef = useRef(true)

  const scrollToBottom = useCallback((smooth = false) => {
    const el = viewportOf()
    if (!el) return
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' })
    isAtBottomRef.current = true
    setAtBottom(true)
  }, [viewportOf])

  const isMobile = useIsMobile()
  const [sessionOpen, setSessionOpen] = useState(false)

  const {
    sessions, currentSessionId,
    setSessions, setCurrentSession, sendMessage, truncateMessagesFrom, stopStreaming,
    setSessionData, setSessionLoading, clearSessionData, hasCachedSession,
    webSearchEnabled, setWebSearchEnabled,
  } = useChatStore()
  // 当前会话消息（单条线性链）
  const { messages, loading: messagesLoading } = useSessionView()
  /** 会话列表加载中(首次进入):列表用占位而不是「暂无会话」 */
  const [sessionsLoading, setSessionsLoading] = useState(false)

  const isCurrentStreaming = useChatStore((s) =>
    s.sessionCache[s.currentSessionId ?? '']?.isStreaming ?? false
  )

  /** 桌宠右键互动的本地插话：按锚点插在对应消息之后 */
  const notes = useChatStore((s) =>
    s.currentSessionId ? s.sessionCache[s.currentSessionId]?.notes ?? EMPTY_NOTES : EMPTY_NOTES,
  )
  const notesByAnchor = useMemo(() => {
    const map = new Map<string, LocalNote[]>()
    for (const note of notes) {
      if (!note.afterId) continue
      const list = map.get(note.afterId) ?? []
      list.push(note)
      map.set(note.afterId, list)
    }
    return map
  }, [notes])
  /** 锚点已不在当前分支（切换版本/历史刷新）时退到末尾 */
  const orphanNotes = useMemo(
    () => notes.filter((n) => !n.afterId || !messages.some((m) => (m.dbId || m.id) === n.afterId)),
    [notes, messages],
  )

  // ── 右侧消息导航:按用户发送的消息快速定位 ──
  /** 用户消息列表(按列表顺序),右侧导航条据此渲染缩略标记 */
  const navItems = useMemo(() => {
    const items: { id: string; index: number; text: string }[] = []
    messages.forEach((m, index) => {
      if (m.role !== 'user') return
      const text = m.blocks
        .filter((b): b is Extract<MessageBlock, { type: 'text' }> => b.type === 'text')
        .map((b) => b.content)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
      items.push({ id: m.id, index, text: text || (m.attachments?.length ? '（图片/附件）' : '（空消息）') })
    })
    return items
  }, [messages])

  /** 选中项 + 气泡位置(只在跨条时更新,拖动中的平滑跟随由 DOM 直接改) */
  const [navActive, setNavActive] = useState<{ k: number; y: number } | null>(null)
  const navActiveRef = useRef<number | null>(null)
  const navRef = useRef<HTMLDivElement>(null)
  const navWrapRef = useRef<HTMLDivElement>(null)
  const bubbleRef = useRef<HTMLDivElement>(null)

  /** 手指/指针 y → 最近的用户消息序号(导航条按消息数等距排布) */
  const handleNavPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = navRef.current
    if (!el || navItems.length === 0) return
    const rect = el.getBoundingClientRect()
    // 扣掉标记区上下各 12px 内边距(py-3),让首/末条与边缘对齐
    const ratio = Math.min(1, Math.max(0, (e.clientY - rect.top - 12) / Math.max(1, rect.height - 24)))
    const k = Math.round(ratio * (navItems.length - 1))

    // 气泡跟手:直接改 DOM,避免每帧 setState 重渲染整棵聊天区(含所有 Markdown 气泡)
    const wrap = navWrapRef.current
    const top = wrap
      ? Math.max(8, Math.min(e.clientY - wrap.getBoundingClientRect().top - 26, wrap.clientHeight - 80))
      : 12
    if (bubbleRef.current) bubbleRef.current.style.top = `${top}px`

    // 只有跨到另一条消息才 setState
    if (navActiveRef.current === k) return
    navActiveRef.current = k
    setNavActive({ k, y: top })
  }

  /** 松手才真正跳转(拖动过程中只预览内容) */
  const endNav = () => {
    const k = navActiveRef.current
    navActiveRef.current = null
    setNavActive(null)
    if (k === null) return
    const item = navItems[k]
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-chat-msg-index="${item?.index}"]`)
    const vp = viewportOf()
    if (!item || !el || !vp) return
    vp.scrollTo({ top: el.getBoundingClientRect().top - vp.getBoundingClientRect().top + vp.scrollTop - 8, behavior: 'smooth' })
    // 跳过去后不要让「贴底」逻辑把人拉回底部
    forceBottomRef.current = false
    isAtBottomRef.current = false
    setAtBottom(false)
  }

  const { currentBookId } = useBookStore()

  // 从 sessionCache 提取正在流式的会话 ID（用字符串避免引用不稳定导致无限循环）
  const streamingSessionIdsStr = useChatStore((s) =>
    Object.entries(s.sessionCache)
      .filter(([, cache]) => cache.isStreaming)
      .map(([id]) => id)
      .sort()
      .join(',')
  )
  const streamingSessionIds = streamingSessionIdsStr ? streamingSessionIdsStr.split(',') : []

  // ---- 待发送附件(图片显示缩略图,其余显示文件名) ----
  const [pendingFiles, setPendingFiles] = useState<{ file: File; preview?: string }[]>([])
  const [uploadingFiles, setUploadingFiles] = useState(false)
  const attachInputRef = useRef<HTMLInputElement>(null)

  // ---- 网络搜索开关 ----
  // 放在 chat store 里:发送(/send)与确认后续写(/confirm)两条请求都要带同一个状态

  /**
   * 统一的「加入待发送内容」入口:选择 / 粘贴 / 拖拽共用（体积校验在 useFileIntake 里）。
   * 挂进待发送列表 —— **不在这里发任何请求**(拖进来 ≠ 要发)。
   * csv/excel 是不是账单,在点「发送」时才由服务端识别,见 handleSend。
   */
  const addFiles = (files: File[]) => {
    if (files.length === 0) return
    setPendingFiles((prev) => [
      ...prev,
      ...files.map((file) => ({
        file,
        preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined,
      })),
    ])
  }

  // 拖拽 / 粘贴 / 选择共用同一套判定:粘贴只认图片,纯文本粘贴走默认行为
  const { dragOver, dragHandlers, handlePaste, intakeFiles } = useFileIntake({
    enabled: !!currentBookId && !isCurrentStreaming,
    acceptPaste: (f) => f.type.startsWith('image/'),
    onFiles: (files) => {
      addFiles(files)
    },
    onOversized: (files) => toast.error(`${files.map((f) => f.name).join('、')} 超过 ${MAX_ATTACH_MB}MB，已跳过`),
  })

  const handleAttachSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    intakeFiles(Array.from(e.target.files || []))
    e.target.value = '' // 允许重复选同一文件
  }

  const removeFile = (index: number) => {
    setPendingFiles((prev) => {
      if (prev[index]?.preview) URL.revokeObjectURL(prev[index].preview as string)
      return prev.filter((_, i) => i !== index)
    })
  }

  // 初始化加载会话列表 + 工具名称缓存
  useEffect(() => {
    loadSessions()
    loadToolNames()
  }, [])

  const loadSessions = async () => {
    setSessionsLoading(true)
    try {
      const list = await fetchSessions()
      setSessions(list)
    } catch (e) {
      toast.error(errorMessage(e, '加载会话列表失败'))
    } finally {
      setSessionsLoading(false)
    }
  }

  const handleSelectSession = async (id: string) => {
    setCurrentSession(id)

    // 优先从缓存恢复（保留后台流式进度）
    if (hasCachedSession(id)) return

    // 标记加载:聊天区显示占位,而不是切过去先白屏一下
    setSessionLoading(id, true)
    try {
      const msgs = await fetchMessages(id)
      const parsed = msgs.map((m) => {
        const blocks: MessageBlock[] = m.role === 'assistant'
          ? parseContentIntoBlocks(m.content || '', m.toolCalls)
          : (m.content?.trim() ? [{ id: `hist-0`, type: 'text' as const, content: m.content }] : [])
        // 推理模型的思考内容(独立字段):置顶为 thinking 块
        if (m.role === 'assistant' && m.reasoningContent) {
          blocks.unshift({ id: `hist-thinking-${m.id}`, type: 'thinking' as const, content: m.reasoningContent })
        }
        return {
          id: m.id,
          dbId: m.id,
          role: m.role as 'user' | 'assistant',
          blocks,
          // 恢复用户消息附件(服务端 URL,刷新/冷启动后仍可回显)
          ...(m.attachments?.length ? { attachments: m.attachments } : {}),
          // 历史回显也带上用量与注入信息(此前只映射附件,刷新后 Token 行与注入提示会消失)
          ...(m.usage ? { usage: m.usage } : {}),
          ...(m.injections?.length ? { injections: m.injections } : {}),
        }
      })
      // 单消息链：始终在顶部放本地欢迎语
      setSessionData(id, parsed.length > 0 ? [greetingMsg, ...parsed] : [greetingMsg])
    } catch (e) {
      // 拉取失败:清掉占位条目,否则下次切回来会被 hasCachedSession 当成「已缓存」而不再拉取
      clearSessionData(id)
      toast.error(errorMessage(e, '加载会话消息失败'))
    } finally {
      // 失败也要撤 loading,否则聊天区永远停在占位上(条目已被清掉时是 no-op,见 store 内守卫)
      setSessionLoading(id, false)
    }
  }

  const greetingMsg = {
    id: 'greeting',
    role: 'assistant' as const,
    blocks: [
      {
        id: 'greeting-text',
        type: 'text' as const,
        content: greetingText,
      },
    ],
  }

  const handleCreateSession = async () => {
    try {
      const res = await createSession({ accountBookId: currentBookId || undefined })
      const list = await fetchSessions()
      setSessions(list)
      setCurrentSession(res.session.id)
      setSessionData(res.session.id, [greetingMsg])
    } catch (e) {
      toast.error(errorMessage(e, '创建会话失败'))
    }
  }

  /** 待确认删除的会话:删除不可恢复,点垃圾桶先弹确认(对齐移动端抽屉) */
  const [deleteTarget, setDeleteTarget] = useState<ChatSession | null>(null)
  const askDeleteSession = (id: string) => setDeleteTarget(sessions.find((s) => s.id === id) ?? null)
  const confirmDeleteSession = async () => {
    const target = deleteTarget
    setDeleteTarget(null)
    if (target) await handleDeleteSession(target.id)
  }

  const handleDeleteSession = async (id: string) => {
    try {
      await deleteSessionApi(id)
      setSessions(sessions.filter((s) => s.id !== id))
      if (currentSessionId === id) {
        setCurrentSession(null)
        clearSessionData(id)
      }
    } catch (e) {
      toast.error(errorMessage(e, '删除会话失败'))
    }
  }

  const handleSend = async (
    text?: string,
    preset?: { attachmentIds: string[]; attachments: { id: string; url: string; originalFilename: string }[] },
  ) => {
    const msg = (text || input).trim()
    const hasPreset = !!preset?.attachmentIds?.length
    if ((!msg && pendingFiles.length === 0 && !hasPreset) || !currentBookId || isCurrentStreaming) return
    setInput('')
    const isFirstUserMessage = !messages.some((m) => m.role === 'user')

    // 附件一律当普通附件发出(模型只对图片做视觉直读,其余进附件清单)。
    // preset 是已经在别处上传好的附件(工具栏「导入账单」入口:账单文件先落成附件,再把 attachmentId 交给 AI)。
    let attachments: { id: string; url: string; originalFilename: string }[] | undefined = preset?.attachments
    let attachmentIds: string[] | undefined = preset?.attachmentIds
    if (pendingFiles.length > 0) {
      setUploadingFiles(true)
      try {
        const results = await Promise.all(
          pendingFiles.map((it) => recordApi.uploadAttachment(it.file)),
        )
        attachments = [...(attachments ?? []), ...results.map((r) => ({ id: r.id, url: r.url, originalFilename: r.originalFilename }))]
        attachmentIds = [...(attachmentIds ?? []), ...results.map((r) => r.id)]
        // 清理预览 URL
        pendingFiles.forEach((it) => { if (it.preview) URL.revokeObjectURL(it.preview) })
        setPendingFiles([])
      } catch (e) {
        // 上传失败：提示后端原因并中止本次发送，保留待发附件与输入内容以便重试
        setUploadingFiles(false)
        setInput(msg)
        toast.error(errorMessage(e, '附件上传失败'))
        return
      }
      setUploadingFiles(false)
    }

    if (!currentSessionId) {
      const title = msg.length > 30 ? msg.slice(0, 30) + '...' : msg
      createSession({ accountBookId: currentBookId, title }).then((res) => {
        setSessions([res.session, ...sessions])
        setCurrentSession(res.session.id)
        sendMessage(currentBookId, msg, undefined, attachmentIds, attachments, webSearchEnabled)
      }).catch((e) => {
        setInput(msg)
        toast.error(errorMessage(e, '创建会话失败'))
      })
      return
    }

    sendMessage(currentBookId, msg, undefined, attachmentIds, attachments, webSearchEnabled)

    // 首条消息且有文本时更新会话标题（纯图片由 AI 生成标题）
    if (isFirstUserMessage && currentSessionId && msg.trim()) {
      const title = msg.length > 30 ? msg.slice(0, 30) + '...' : msg
      updateSession(currentSessionId, { title }).catch(() => {})
      setSessions(sessions.map(s => s.id === currentSessionId ? { ...s, title } : s))
    }
  }

  useEffect(() => () => {
    if (sendLaunchTimerRef.current) window.clearTimeout(sendLaunchTimerRef.current)
  }, [])

  /** 发送按钮：先让纸飞机飞出，再真正发送（避免流式开始后按钮立刻被停止按钮替换，动画看不到） */
  const triggerSend = () => {
    const canSend = Boolean(input.trim() || pendingFiles.length > 0) && !!currentBookId && !uploadingFiles && !isCurrentStreaming
    if (!canSend || sendLaunching) return
    setSendLaunching(true)
    if (sendLaunchTimerRef.current) window.clearTimeout(sendLaunchTimerRef.current)
    sendLaunchTimerRef.current = window.setTimeout(() => {
      setSendLaunching(false)
      sendLaunchTimerRef.current = null
      handleSend()
    }, 260)
  }

  // 编辑并重新发送：移除该用户消息及其后的全部消息，再以新文本重发
  const handleEditSubmit = (msgId: string, newText: string) => {
    if (!currentBookId || isCurrentStreaming) return
    const target = messages.find((m) => m.id === msgId)
    if (!target || target.role !== 'user') return
    const attachments = target.attachments
    const attachmentIds = attachments?.map((a) => a.id)
    const resendFromMessageId = target.dbId

    truncateMessagesFrom(target.id)
    if (!currentSessionId) {
      const title = newText.length > 30 ? newText.slice(0, 30) + '...' : newText
      createSession({ accountBookId: currentBookId, title }).then((res) => {
        setSessions([res.session, ...sessions])
        setCurrentSession(res.session.id)
        sendMessage(currentBookId, newText, resendFromMessageId, attachmentIds, attachments, webSearchEnabled)
      })
      return
    }

    sendMessage(currentBookId, newText, resendFromMessageId, attachmentIds, attachments, webSearchEnabled)
  }

  // 从某个用户消息节点重新发送（内容不变）：移除该节点及其后的全部消息
  const handleResendUser = (userMsgId: string) => {
    if (!currentBookId || isCurrentStreaming) return
    const target = messages.find((m) => m.id === userMsgId)
    if (!target || target.role !== 'user') return
    const text = target.blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.content)
      .join('\n')
    const attachments = target.attachments
    if (!text && !attachments?.length) return

    truncateMessagesFrom(target.id)
    sendMessage(currentBookId, text, target.dbId, attachments?.map((a) => a.id), attachments, webSearchEnabled)
  }

  // 重试助手回复：回到上一次用户发送的节点重新发送，并移除该节点之后的整批回复
  // （确认工具中断产生的多条 assistant 消息属于同一批，需要一起重试）
  const handleRetry = (assistantMsgId: string) => {
    if (!currentBookId || isCurrentStreaming) return
    const idx = messages.findIndex((m) => m.id === assistantMsgId)
    if (idx <= 0) return
    let userIdx = idx - 1
    while (userIdx >= 0 && messages[userIdx].role !== 'user') userIdx -= 1
    if (userIdx < 0) return
    const prevUserMsg = messages[userIdx]
    const text = prevUserMsg.blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.content)
      .join('\n')
    const attachments = prevUserMsg.attachments
    if (!text && !attachments?.length) return

    truncateMessagesFrom(prevUserMsg.id)
    sendMessage(currentBookId, text, prevUserMsg.dbId, attachments?.map((a) => a.id), attachments, webSearchEnabled)
  }

  /**
   * 取助手消息所在整批回复（上一次用户发送之后、下一条用户消息之前）的纯文本，
   * 用于「复制」复制整个回复而不是被确认工具打断的其中一段。
   */
  const getAssistantBatchCopyText = (assistantMsgIndex: number) => {
    let start = assistantMsgIndex
    while (start > 0 && messages[start - 1].role !== 'user') start -= 1
    let end = assistantMsgIndex
    while (end + 1 < messages.length && messages[end + 1].role !== 'user') end += 1
    return messages
      .slice(start, end + 1)
      .filter((m) => m.role === 'assistant')
      .map((m) => m.blocks.filter((b) => b.type === 'text').map((b) => b.content).join('\n'))
      .filter(Boolean)
      .join('\n\n')
  }

  // ---- 导入 ----
  const [importing, setImporting] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const pendingSourceRef = useRef<string>('')

  const handleImportClick = (source: string) => {
    pendingSourceRef.current = source
    fileInputRef.current?.click()
  }

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || !currentBookId) return

    setImporting(true)
    try {
      const res = await importExportApi.uploadImportFile(file)
      // 账单文件本身就是一个附件:把 attachmentId 一起发出去,AI 从附件清单取 id 调 preview_import。
      // 消息里只留一句自然语言请求(见 core buildImportMessage),不再往文本里编码任何 id。
      await handleSend(buildImportMessage({source: pendingSourceRef.current}), {
        attachmentIds: [res.attachmentId],
        attachments: [{id: res.attachmentId, url: res.url, originalFilename: res.filename}],
      })
    } catch {
      // ignore
    }
    setImporting(false)
    // 清除 input 以允许重复选择同一文件
    if (fileInputRef.current) fileInputRef.current.value = ''
  }

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      triggerSend()
    }
  }

  // 监听真实滚动容器:维护「是否贴底」,并在用户上翻后取消强制贴底
  useEffect(() => {
    const el = viewportOf()
    if (!el) return
    const onScroll = () => {
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < 80
      isAtBottomRef.current = near
      if (!near) forceBottomRef.current = false
      setAtBottom(near)
    }
    onScroll()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [viewportOf])

  // 切换会话 / 历史加载完成:内容区滑入 + 淡入(与移动端同口径:220ms、从 0.3 起步不闪白)。
  // 用 Web Animations API 直接打在内容节点上 —— 不重挂消息树、不触发额外渲染
  useEffect(() => {
    if (messagesLoading || prefersReducedMotion()) return
    const el = scrollRef.current
    el?.animate?.(
      [
        { opacity: 0.3, transform: 'translateY(10px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ],
      { duration: 220, easing: 'ease-out' },
    )
  }, [currentSessionId, messagesLoading])

  // 打开/切换会话:落到底部(消息分批到达,后续批次由下面的 effect 接着贴)
  useEffect(() => {
    forceBottomRef.current = true
    const raf = requestAnimationFrame(() => scrollToBottom(false))
    return () => cancelAnimationFrame(raf)
  }, [currentSessionId, scrollToBottom])

  // 消息变化(含流式增量):贴底时跟随;刚切会话时无论原来滚到哪都跟随
  useEffect(() => {
    if (!forceBottomRef.current && !isAtBottomRef.current) return
    // 放到下一帧,等本次 DOM 更新完成后再量 scrollHeight
    const raf = requestAnimationFrame(() => scrollToBottom(false))
    // 图片/代码块/markdown 布局稳定后会再长高,补一次贴底
    const timer = window.setTimeout(() => {
      if (forceBottomRef.current || isAtBottomRef.current) scrollToBottom(false)
    }, 150)
    return () => {
      cancelAnimationFrame(raf)
      window.clearTimeout(timer)
    }
  }, [messages, notes.length, scrollToBottom])

  // 按住消息列表/输入区工具行期间暂停流式增量刷新(见 stores/chat 顶部「流式增量刷新调度」):
  // 流式每 50ms 就会改变消息高度,DOM 位移会让 mousedown/mouseup 落在不同元素上 → click 丢失。
  // 恢复挂在 window 上:指针可能在容器外抬起,只监听容器内的 pointerup 会导致永久暂停。
  useEffect(() => {
    const resume = () => setStreamPaused(false)
    window.addEventListener('pointerup', resume)
    window.addEventListener('pointercancel', resume)
    return () => {
      window.removeEventListener('pointerup', resume)
      window.removeEventListener('pointercancel', resume)
    }
  }, [])

  return (
    // 高度交给父容器(flex-1 吃掉剩余空间)：不要设 min-h —— 有 overflow-hidden 的 flex 项
    // 自动最小尺寸本就是 0，设了 min-h 反而会把页面撑出滚动条（撑满应当是"当前屏幕内"）
    <div
      className="relative flex flex-1 rounded-xl border bg-card overflow-hidden"
      {...dragHandlers}
    >
      {/* 拖拽文件到聊天框:整块高亮提示(pointer-events-none 让 drop 仍落在容器上) */}
      {dragOver && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10">
          <div className="flex items-center gap-2 rounded-lg bg-card px-3 py-1.5 text-sm font-medium shadow-sm">
            <Paperclip size={16} className="text-primary" />
            松开即可添加附件
          </div>
        </div>
      )}
      {/* 桌面端左侧会话列表(浮窗模式下改为抽屉) */}
      {!isMobile && !dock && (
        <div className="w-52 border-r shrink-0">
          <SessionList
            sessions={sessions}
            currentId={currentSessionId}
            streamingSessionIds={streamingSessionIds}
            loading={sessionsLoading}
            onSelect={handleSelectSession}
            onCreate={handleCreateSession}
            onDelete={askDeleteSession}
          />
        </div>
      )}

      {/* 浮窗模式的会话抽屉:Sheet 会 portal 到 body 铺满整页,
          这里改用窗口内部的绝对定位层(根节点是 relative + overflow-hidden,会被裁在窗口内) */}
      {dock && sessionOpen && (
        <div className="absolute inset-0 z-20 flex">
          <div className="w-64 shrink-0 border-r bg-card">
            <SessionList
              sessions={sessions}
              currentId={currentSessionId}
              streamingSessionIds={streamingSessionIds}
              loading={sessionsLoading}
              onSelect={(id) => { handleSelectSession(id); setSessionOpen(false) }}
              onCreate={() => { handleCreateSession(); setSessionOpen(false) }}
              onDelete={askDeleteSession}
            />
          </div>
          <button
            type="button"
            aria-label="关闭会话列表"
            className="flex-1 bg-black/20"
            onClick={() => setSessionOpen(false)}
          />
        </div>
      )}

      {/* 移动端:保持原有 Sheet(全屏抽屉) */}
      {isMobile && (
        <Sheet open={sessionOpen} onOpenChange={setSessionOpen}>
          <SheetContent side="left" className="w-72 p-0 [&>button]:hidden">
            <SheetHeader className="sr-only">
              <SheetTitle>会话列表</SheetTitle>
            </SheetHeader>
            <SessionList
              sessions={sessions}
              currentId={currentSessionId}
              streamingSessionIds={streamingSessionIds}
              loading={sessionsLoading}
              onSelect={(id) => { handleSelectSession(id); setSessionOpen(false) }}
              onCreate={() => { handleCreateSession(); setSessionOpen(false) }}
              onDelete={askDeleteSession}
            />
          </SheetContent>
        </Sheet>
      )}

      {/* 右侧聊天区 */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* 移动端 / 浮窗模式的顶部工具行(含会话列表按钮) */}
        {(isMobile || dock) && (
          <div className="flex items-center gap-2 border-b px-3 py-2 shrink-0">
            <Button variant="outline" size="icon" className="h-8 w-8" onClick={() => setSessionOpen(true)}>
              <Menu size={16} />
            </Button>
            {/* 浮窗模式:外层标题栏已有产品名,这里显示当前会话名称;移动端仍显示「AI 助手」 */}
            <span className="text-sm font-medium flex-1 truncate">
              {dock
                ? (sessions.find((s) => s.id === currentSessionId)?.title || '新对话')
                : assistantName}
            </span>
            <Button variant="ghost" size="icon" className="h-8 w-8" onClick={handleCreateSession}>
              <Plus size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title="AI 形象设置"
              aria-label="AI 形象设置"
              onClick={() => {
                onNavigate?.()
                navigate('/settings', { state: { section: 'ai-avatar' } })
              }}
            >
              <Shirt size={16} />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              title="AI 助手设置"
              aria-label="AI 助手设置"
              onClick={() => {
                onNavigate?.()
                navigate('/settings', { state: { section: 'ai-assistant' } })
              }}
            >
              <Settings size={16} />
            </Button>
          </div>
        )}
        {/* 消息列表 */}
        <div className="relative flex-1 min-h-0">
        <ScrollArea className="h-full">
          <div ref={scrollRef} className="px-3 py-3" onPointerDown={() => setStreamPaused(true)}>
            {/* 正文区底色比两侧留白略深一点，帮助识别聊天内容边界 */}
            <div className="bg-foreground/[0.02] px-5 py-3">
            {/* 历史消息加载中:切会话时先占位,避免先白屏一下再整块出现 */}
            {messagesLoading && messages.length === 0 && (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
                <Loader2 size={16} className="animate-spin" />
                正在加载聊天记录...
              </div>
            )}
            {messages.map((msg, msgIndex) => {
              // 欢迎语内容按当前配置实时渲染：设置页改完立刻生效，不用重开会话
              const displayMsg = msg.id === 'greeting'
                ? {
                    ...msg,
                    blocks: [{ id: 'greeting-text', type: 'text' as const, content: greetingText }],
                  }
                : msg
              const nextMsg = messages[msgIndex + 1]
              // 操作按钮只在整批回复结束时出现：下一条是用户消息（或没有下一条），
              // 且当前没有等待用户确认的工具调用（确认中断后还会续写同一批回复）
              const awaitingAction = msg.role === 'assistant' && msg.blocks.some((b) => b.type === 'tool-call' && isAwaitingUserAction(b))
              const isBatchTail = msg.role === 'assistant' && (!nextMsg || nextMsg.role === 'user')
              const hideActions = msg.role === 'assistant' && (!isBatchTail || awaitingAction)
              const copyText = msg.role === 'assistant' && !hideActions ? getAssistantBatchCopyText(msgIndex) : undefined
              return (
                <div
                  key={msg.id}
                  data-chat-msg-index={msgIndex}
                  className={cn(
                    msgIndex > 0 && 'mt-3',
                    msgIndex > 0 && messages[msgIndex - 1]?.role !== msg.role && 'border-t border-border/80 pt-3',
                  )}
                >
                  <MessageBubble
                    message={displayMsg}
                    hideActions={hideActions}
                    copyText={copyText}
                    onRetry={msg.role === 'assistant' && msg.id !== 'greeting' && !!msg.dbId && !msg.isStreaming
                      ? () => handleRetry(msg.id)
                      : undefined}
                    onResend={(msg.role === 'user' && msg.id !== 'greeting' && !!msg.dbId && !msg.isStreaming)
                      ? () => handleResendUser(msg.id)
                      : undefined}
                    onEditSubmit={msg.role === 'user'
                      ? handleEditSubmit
                      : undefined}
                  />
                  {/* 桌宠互动插话：紧凑排列，不显示操作按钮 */}
                  {notesByAnchor.get(msg.dbId || msg.id)?.length ? (
                    <div className="mt-2 space-y-1">
                      {notesByAnchor.get(msg.dbId || msg.id)!.map((note) => (
                        <MessageBubble key={note.id} message={noteToMessage(note)} variant="note" />
                      ))}
                    </div>
                  ) : null}
                </div>
              )
            })}
            {orphanNotes.length > 0 && (
              <div className={cn(messages.length > 0 && 'mt-3 border-t border-border/80 pt-3')}>
                <div className="space-y-1">
                  {orphanNotes.map((note) => (
                    <MessageBubble key={note.id} message={noteToMessage(note)} variant="note" />
                  ))}
                </div>
              </div>
            )}
            </div>
          </div>
        </ScrollArea>
        {/* 右侧消息导航:每条「用户发送」的消息一个缩略标记(紧凑居中排列),按住上下滑动可快速定位 */}
        {navItems.length >= 2 && (
          <div ref={navWrapRef} className="pointer-events-none absolute right-1 top-0 bottom-0 z-10 flex w-5 items-center justify-center">
            <div
              ref={navRef}
              onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); handleNavPointer(e) }}
              onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) handleNavPointer(e) }}
              onPointerUp={endNav}
              onPointerCancel={endNav}
              className="pointer-events-auto flex cursor-pointer touch-none select-none flex-col items-end gap-[3px] py-3"
              title="消息导航"
            >
              {navItems.map((it, k) => (
                <span
                  key={it.id}
                  className={`h-[2.5px] rounded-full transition-all ${navActive?.k === k ? 'w-3.5 bg-primary' : 'w-2 bg-foreground/25'}`}
                />
              ))}
            </div>
          </div>
        )}
        {/* 拖动中的内容气泡:跟随指针位置,展示该条发送的消息内容 */}
        {navActive && navItems[navActive.k] && (
          <div
            ref={bubbleRef}
            className="pointer-events-none absolute right-7 z-20 max-w-[60%] rounded-xl border bg-card px-3 py-2 text-xs leading-relaxed text-foreground shadow-md"
            style={{ top: navActive.y }}
          >
            {navItems[navActive.k].text}
          </div>
        )}
        {/* 上翻阅读历史时出现:一键回到最新消息 */}
        {!atBottom && (
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            className="absolute bottom-3 right-4 z-20 flex h-8 items-center gap-1 rounded-full border bg-background/95 px-3 text-xs text-muted-foreground shadow-md backdrop-blur transition-colors hover:text-foreground"
            title="回到底部"
          >
            <ArrowDown size={13} />
            回到底部
          </button>
        )}
        </div>

        {/* 输入区：主流聊天布局（输入框在上，工具栏在下） */}
        <div className="border-t p-3">
          {/* 已选附件(图片显示缩略图,其余显示文件名) */}
          {pendingFiles.length > 0 && (
            <div className="flex gap-2 mb-2 flex-wrap">
              {pendingFiles.map((item, i) => (
                <div key={i} className="relative">
                  {item.preview ? (
                    <div className="w-16 h-16 rounded-lg overflow-hidden border">
                      <img src={item.preview} alt="" className="w-full h-full object-cover" />
                    </div>
                  ) : (
                    <div className="h-16 max-w-[168px] rounded-lg border bg-muted/40 px-2 flex items-center gap-1.5">
                      <FileText size={14} className="text-muted-foreground shrink-0" />
                      <span className="text-xs truncate" title={item.file.name}>{item.file.name}</span>
                    </div>
                  )}
                  <button
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-black/70 flex items-center justify-center"
                    onClick={() => removeFile(i)}
                    title="移除"
                  >
                    <X size={12} className="text-white" />
                  </button>
                </div>
              ))}
            </div>
          )}
          {/* 隐藏文件上传(工具栏「导入账单」下拉:用户已显式指定来源,选完即发起导入) */}
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            accept=".csv,.xls,.xlsx,.pdf"
            onChange={handleFileChange}
          />
          {/* 任意文件(不限制类型):一律作为普通附件发送,不做账单识别 */}
          <input
            ref={attachInputRef}
            type="file"
            className="hidden"
            multiple
            onChange={handleAttachSelect}
          />
          {/* 输入框区域 */}
          <div className="relative rounded-2xl border bg-background focus-within:border-primary/40 focus-within:ring-1 focus-within:ring-primary/20 transition-colors">
            {/* 原输入框内容（语音输入时透明隐藏，保持挂载/占位，避免打断正在进行的指针序列） */}
            <div className={cn(voice.status !== 'idle' && 'pointer-events-none opacity-0')}>
              {/* 文本输入区：长按进入语音输入（松手结束并上传，上滑取消） */}
              <div
                className="relative"
                data-voice-hold=""
                onPointerDown={(e) => {
                  if (!voiceEnabled) return
                  if (voice.status !== 'idle' || isCurrentStreaming || importing || uploadingFiles || !currentBookId) return
                  // 输入框有文字时长按保留浏览器原生选字/选择文本，不触发语音输入
                  if (input.trim()) return
                  if (e.pointerType === 'mouse' && e.button !== 0) return
                  voicePointerIdRef.current = e.pointerId
                  voicePressStart(e.clientY)
                }}
              >
                <Textarea
                  ref={textareaRef}
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={handleKeyDown}
                  onPaste={handlePaste}
                  placeholder={
                    voiceEnabled
                      ? '输入消息...（长按语音转文字 · Enter 发送 · Shift+Enter 换行）'
                      : '输入消息... (Enter 发送，Shift+Enter 换行，可直接粘贴或拖拽文件)'
                  }
                  rows={2}
                  data-embedded-input=""
                  className="border-0 focus-visible:ring-0 focus-visible:ring-offset-0 resize-none px-4 py-3 min-h-[60px]"
                  disabled={isCurrentStreaming || importing || uploadingFiles || voice.status !== 'idle'}
                />
              </div>
            {/* 工具栏：工具按钮在左，发送在右（按住期间暂停流式刷新，避免按钮被 DOM 位移吞掉） */}
            <div className="flex items-center justify-between px-3 pb-2" onPointerDown={() => setStreamPaused(true)}>
              <div className="flex items-center gap-1">
                {/* 网络搜索开关 */}
                <button
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                    webSearchEnabled
                      ? 'bg-primary text-primary-foreground shadow-sm'
                      : 'text-muted-foreground hover:bg-muted',
                  )}
                  onClick={() => setWebSearchEnabled(!webSearchEnabled)}
                  title={webSearchEnabled ? '网络搜索已开启' : '网络搜索已关闭'}
                >
                  <Globe size={13} />
                  联网搜索
                </button>
                {/* 上传附件(任意文件;csv/excel 自动识别是否账单) */}
                <Button
                  size="icon"
                  variant="ghost"
                  className="h-7 w-7 text-muted-foreground hover:text-foreground"
                  disabled={!currentBookId || importing || uploadingFiles}
                  title={`上传附件（${MAX_ATTACH_MB}MB 以内，也可直接粘贴或拖拽）`}
                  onClick={() => attachInputRef.current?.click()}
                >
                  <Paperclip size={16} />
                </Button>
                {/* 导入账单 */}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-foreground" disabled={!currentBookId || importing} title="导入账单">
                      <Upload size={16} />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="top" align="start">
                    <DropdownMenuItem onClick={() => handleImportClick('alipay')}>支付宝</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleImportClick('wechat')}>微信</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleImportClick('jd')}>京东</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => handleImportClick('csv')}>其他文件（CSV / Excel / PDF）</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              <div className="flex items-center gap-1">
                {!isCurrentStreaming && voiceEnabled && (
                  <>
                    {voice.status === 'recording' && (
                      <Button
                        size="icon"
                        variant="ghost"
                        className="h-7 w-7 text-muted-foreground hover:text-foreground"
                        title="取消录音"
                        onClick={voice.cancel}
                      >
                        <X size={15} />
                      </Button>
                    )}
                    <Button
                      size="icon"
                      variant="ghost"
                      className={cn(
                        'h-7 w-7 rounded-full transition-colors',
                        voice.status === 'recording'
                          ? 'text-destructive hover:text-destructive'
                          : 'bg-primary/[0.07] text-primary hover:bg-primary/15 hover:text-primary',
                      )}
                      disabled={!currentBookId || importing || uploadingFiles || voice.status === 'transcribing' || voice.status === 'preparing'}
                      title={
                        voice.status === 'recording'
                          ? '点击结束录音并识别'
                          : voice.status === 'transcribing' || voice.status === 'preparing'
                            ? '正在识别语音…'
                            : '语音记账：长按输入框或点击开始说话'
                      }
                      aria-label="语音记账"
                      onClick={voice.toggle}
                    >
                      {voice.status === 'transcribing' || voice.status === 'preparing'
                        ? <Loader2 size={16} className="animate-spin" />
                        : <Mic size={16} />}
                    </Button>
                  </>
                )}
                {isCurrentStreaming ? (
                  <Button variant="ghost" size="sm" className="h-7 px-3 text-muted-foreground stop-btn-streaming" onClick={() => stopStreaming()}>
                    <StopCircle size={15} className="mr-1" />
                    停止
                  </Button>
                ) : (
                  <Button
                    size="icon"
                    className="h-8 w-8 rounded-full overflow-hidden"
                    onClick={triggerSend}
                    disabled={(!input.trim() && pendingFiles.length === 0) || !currentBookId || importing || uploadingFiles}
                    title="发送"
                    aria-label="发送"
                  >
                    <span className={cn('send-plane', sendLaunching && 'send-plane-fly')} aria-hidden="true">
                      <svg viewBox="0 0 20 20" style={{ width: 15, height: 15 }}>
                        <path d="M17.5 2.5 9 11M17.5 2.5l-5 15-3.5-6.5L2.5 7.5l15-5Z" />
                      </svg>
                    </span>
                  </Button>
                )}
              </div>
              </div>
            </div>
            {/* 语音输入时：不透明覆盖整块输入框，居中展示随音量实时跳动的音量条与操作 */}
            {voice.status !== 'idle' && (
              <div
                className={cn(
                  'voice-overlay absolute inset-0 z-10 flex select-none flex-col items-center justify-center gap-1.5 overflow-hidden rounded-2xl border bg-background px-3',
                  voiceCancelling ? 'border-destructive/40' : 'border-primary/25',
                )}
              >
                {/* 顶部柔光底纹（覆盖层本身不透明，原输入框不可见） */}
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0"
                  style={{
                    background: voiceCancelling
                      ? 'radial-gradient(120% 90% at 50% 0%, hsl(var(--destructive) / 0.16), transparent 65%)'
                      : 'radial-gradient(120% 90% at 50% 0%, hsl(var(--primary) / 0.14), transparent 65%)',
                  }}
                />
                {voiceLiveText && (
                  <div className="relative w-full px-1 text-center text-[13px] font-semibold leading-snug break-words line-clamp-2">
                    {voiceLiveText}
                  </div>
                )}
                <div className="relative flex w-full items-center gap-2">
                  <div
                    className={cn(
                      'flex h-10 min-w-0 flex-1 items-center justify-center rounded-full border px-4',
                      voiceCancelling
                        ? 'border-destructive/20 bg-destructive/[0.06]'
                        : 'border-primary/15 bg-primary/[0.05]',
                    )}
                    style={{
                      filter: voiceCancelling
                        ? 'drop-shadow(0 0 8px hsl(var(--destructive) / 0.35))'
                        : 'drop-shadow(0 0 8px hsl(var(--primary) / 0.35))',
                    }}
                  >
                    <span className={voiceCancelling ? 'text-destructive' : 'text-primary'}>
                      <VoiceLevelBars bars={37} height={28} barWidth={3} gap={2} speed={1.2} getLevel={voice.getLevel} />
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {voice.status !== 'transcribing' && (
                      <button
                        type="button"
                        onClick={voice.cancel}
                        title="取消录音"
                        aria-label="取消录音"
                        className={cn(
                          'voice-action-btn inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border bg-background/70 text-muted-foreground hover:text-foreground',
                          voiceCancelling
                            ? 'border-destructive/40 text-destructive hover:text-destructive'
                            : 'border-border hover:border-foreground/30',
                        )}
                      >
                        <X size={14} />
                      </button>
                    )}
                    {voice.status === 'recording' ? (
                      <button
                        type="button"
                        onClick={voice.toggle}
                        title="完成并识别"
                        aria-label="完成并识别"
                        className="voice-action-btn inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm hover:brightness-105"
                      >
                        <Check size={15} strokeWidth={3} />
                      </button>
                    ) : (
                      <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-primary/20 bg-primary/10 text-primary">
                        <Loader2 size={15} className="animate-spin" />
                      </span>
                    )}
                  </div>
                </div>
                <div className="relative flex items-center gap-2 text-[11px]">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className={cn(
                        'voice-live-dot h-1.5 w-1.5 rounded-full',
                        voiceCancelling ? 'bg-destructive' : 'bg-primary',
                      )}
                    />
                    <span className={cn('font-semibold', voiceCancelling ? 'text-destructive' : 'text-foreground')}>
                      {voiceStatusLabel}
                    </span>
                  </span>
                  {voice.status === 'recording' && !voiceCancelling && !voiceLiveText && (
                    <>
                      <span className="tabular-nums text-muted-foreground">{formatRecordElapsed(voice.elapsed)}</span>
                      <span className="text-muted-foreground/50">·</span>
                      <span className="text-muted-foreground">松开结束 · 上滑取消</span>
                    </>
                  )}
                  {voice.status === 'recording' && voiceCancelling && (
                    <span className="text-muted-foreground">松手不会上传</span>
                  )}
                  {voice.status === 'preparing' && <span className="text-muted-foreground">正在开启麦克风</span>}
                  {voice.status === 'transcribing' && <span className="text-muted-foreground">结果将自动填入输入框</span>}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 删除会话二次确认(聊天记录不可恢复;与移动端抽屉内的确认弹窗对齐) */}
      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除会话</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除「{deleteTarget?.title || '新对话'}」吗？该会话的聊天记录会一并删除，且不可恢复。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <HoldConfirmButton onConfirm={confirmDeleteSession}>删除</HoldConfirmButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
