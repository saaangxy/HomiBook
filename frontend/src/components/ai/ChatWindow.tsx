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
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { ScrollArea } from '@/components/ui/scroll-area'
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel,
  AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Send, StopCircle, Upload, Paperclip, FileText, X, Globe, Menu, Plus, Loader2, ArrowDown, Settings, Shirt } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { parseContentIntoBlocks, buildImportMessage } from '@homibook/core'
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
    setSessions, setCurrentSession, sendMessage, retryMessage, selectBranch, stopStreaming,
    setSessionData, setSessionLoading, clearSessionData, hasCachedSession,
    webSearchEnabled, setWebSearchEnabled,
  } = useChatStore()
  // 当前会话消息视图(活跃路径按分支选择派生,单一数据源在 sessionCache)
  const { messages, allMessages, loading: messagesLoading } = useSessionView()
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
  // 体积超限 / 上传失败等提示
  const [attachError, setAttachError] = useState('')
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
      setAttachError('')
      addFiles(files)
    },
    onOversized: (files) => setAttachError(`${files.map((f) => f.name).join('、')} 超过 ${MAX_ATTACH_MB}MB，已跳过`),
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
    } catch {
      // ignore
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
          parentMessageId: m.parentMessageId ?? undefined,
          // 恢复用户消息附件(服务端 URL,刷新/冷启动后仍可回显)
          ...(m.attachments?.length ? { attachments: m.attachments } : {}),
          // 历史回显也带上用量与注入信息(此前只映射附件,刷新后 Token 行与注入提示会消失)
          ...(m.usage ? { usage: m.usage } : {}),
          ...(m.injections?.length ? { injections: m.injections } : {}),
        }
      })
      // 老数据里首条消息的 parent 为空（当时前端还没用 greeting 做锚点），它自成「根」；
      // 而 buildActivePath 在根级别不做择一 ⇒ 编辑首条时新旧两条会并列、没有版本切换。
      // 这里把「无父的 user 消息」统一挂到 greeting 下并把 greeting 补进集合，让它重新参与分支择一。
      const needsGreeting = parsed.some(
        (m) => m.parentMessageId === 'greeting' || (m.role === 'user' && !m.parentMessageId),
      )
      const normalized = needsGreeting
        ? parsed.map((m) => (m.role === 'user' && !m.parentMessageId ? { ...m, parentMessageId: 'greeting' } : m))
        : parsed
      setSessionData(id, needsGreeting ? [greetingMsg, ...normalized] : (parsed.length > 0 ? parsed : [greetingMsg]))
    } catch {
      // 拉取失败:清掉占位条目,否则下次切回来会被 hasCachedSession 当成「已缓存」而不再拉取
      clearSessionData(id)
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
    } catch {
      // ignore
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
    } catch {
      // ignore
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

    // 父 = 对话末端**有实体**的消息：从末尾往前找第一条有 dbId 的（本地锚点 greeting 也算）。
    // 尚未落库的临时 msg-* 跳过 —— 发给后端会写入指向不存在消息的外键（84d70a1 修的就是它）。
    //
    // 原实现是「只认最后一条」，前提是「发送时流一定已结束，末端要么有 dbId、要么是 greeting」。
    // 该前提在上游报错时不成立：错误以**流内 error part** 到达，后端只推 error 事件、**不落库**
    // （routes/chat.ts 的 error part 分支），于是末条 assistant 永远没有 dbId → parentId 被丢空 →
    // 落库成 parentMessageId=null → 刷新后被前端归一化成 greeting 的子节点，和首条用户消息
    // 成了同一父下的多版本分支（消息"跑"到会话开头）。
    let parentId: string | undefined
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.dbId) { parentId = m.dbId; break }
      if (m.id === 'greeting') { parentId = 'greeting'; break }
    }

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
      } catch {
        // 上传失败时仍发送消息（无附件）
      }
      setUploadingFiles(false)
    }

    if (!currentSessionId) {
      const title = msg.length > 30 ? msg.slice(0, 30) + '...' : msg
      createSession({ accountBookId: currentBookId, title }).then((res) => {
        setSessions([res.session, ...sessions])
        setCurrentSession(res.session.id)
        sendMessage(currentBookId, msg, parentId, undefined, attachmentIds, attachments, webSearchEnabled)
      })
      return
    }

    sendMessage(currentBookId, msg, parentId, undefined, attachmentIds, attachments, webSearchEnabled)

    // 首条消息且有文本时更新会话标题（纯图片由 AI 生成标题）
    if ((!parentId || parentId === 'greeting') && currentSessionId && msg.trim()) {
      const title = msg.length > 30 ? msg.slice(0, 30) + '...' : msg
      updateSession(currentSessionId, { title }).catch(() => {})
      setSessions(sessions.map(s => s.id === currentSessionId ? { ...s, title } : s))
    }
  }

  // 编辑消息并提交：取被编辑消息的前一条消息作为 parent，创建新分支
  const handleEditSubmit = (msgId: string, newText: string) => {
    if (!currentBookId || isCurrentStreaming) return
    const idx = messages.findIndex((m) => m.id === msgId)
    // 编辑重发同样要带上原附件:否则改完文字后图片/文件就丢了
    const attachments = idx >= 0 ? messages[idx].attachments : undefined
    const attachmentIds = attachments?.map((a) => a.id)
    // 编辑重发 = 在原位置「新开一条分支」：新消息必须与被编辑消息同父，
    // 否则两条会各成一支（既不出现版本切换，也不互相替换）。
    // 所以直接用被编辑消息自己的 parentMessageId，不再「往前找带 dbId 的消息」——
    // 那种查找会跳过 greeting / 本地父，导致新旧的父不一致（版本分支消失）。
    const parentId = idx >= 0 ? messages[idx].parentMessageId : undefined

    if (!currentSessionId) {
      const title = newText.length > 30 ? newText.slice(0, 30) + '...' : newText
      createSession({ accountBookId: currentBookId, title }).then((res) => {
        setSessions([res.session, ...sessions])
        setCurrentSession(res.session.id)
        sendMessage(currentBookId, newText, parentId, undefined, attachmentIds, attachments)
      })
      return
    }

    sendMessage(currentBookId, newText, parentId, undefined, attachmentIds, attachments)
  }

  // 重试：清理本地状态后重新生成
  const handleRetry = (assistantMsgId: string) => {
    if (!currentBookId) return
    const idx = messages.findIndex((m) => m.id === assistantMsgId)
    if (idx <= 0) return
    const prevUserMsg = messages[idx - 1]
    if (prevUserMsg.role !== 'user') return
    const text = prevUserMsg.blocks
      .filter((b) => b.type === 'text')
      .map((b) => b.content)
      .join('\n')
    // 附件随原消息一起重发:否则新插入的用户消息没有附件 —— 模型既看不到图,也收不到
    // 附件清单(表现为「重试后 AI 忘了刚才那张图/那个账单文件」)。纯图片消息(无文本)
    // 同样允许重试(后端 schema 要求「文本或附件至少一个」)。
    const attachments = prevUserMsg.attachments
    if (!text && !attachments?.length) return

    const assistantDbId = messages[idx].dbId || messages[idx].id
    // 重试同理：新的用户消息要顶替被重试的那一轮（与被重试的前一条用户消息同父），
    // 否则会插到别处、旧回复也不被替换。用 prevUserMsg 自己的 parentMessageId。
    const parentId = prevUserMsg.parentMessageId

    // 先清理本地状态
    retryMessage(assistantMsgId)
    // 再发送新消息（replaceAssistantDbId 告诉后端删除旧消息）
    sendMessage(currentBookId, text, parentId, assistantDbId, attachments?.map((a) => a.id), attachments)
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
      handleSend()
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
    if (messagesLoading) return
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
          <div ref={scrollRef} className="p-4 space-y-4" onPointerDown={() => setStreamPaused(true)}>
            {/* 历史消息加载中:切会话时先占位,避免先白屏一下再整块出现 */}
            {messagesLoading && messages.length === 0 && (
              <div className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
                <Loader2 size={16} className="animate-spin" />
                正在加载聊天记录...
              </div>
            )}
            {messages.map((msg, msgIndex) => {
              // 检查当前消息所在位置的所有版本（同一 parentMessageId 的消息）
              const allVersions = msg.parentMessageId
                ? allMessages
                    .filter((m) => m.parentMessageId === msg.parentMessageId)
                    .map((m, i) => ({
                      id: m.dbId || m.id,
                      label: `v${i + 1}`,
                      isActive: (m.dbId || m.id) === (msg.dbId || msg.id),
                    }))
                : []
              // 欢迎语内容按当前配置实时渲染：设置页改完立刻生效，不用重开会话
              const displayMsg = msg.id === 'greeting'
                ? {
                    ...msg,
                    blocks: [{ id: 'greeting-text', type: 'text' as const, content: greetingText }],
                  }
                : msg
              return (
                <React.Fragment key={msg.id}>
                  <div data-chat-msg-index={msgIndex}>
                    <MessageBubble
                      message={displayMsg}
                      onRetry={msg.role === 'assistant' && msg.id !== 'greeting' && !!msg.dbId && !msg.isStreaming
                        ? () => handleRetry(msg.id)
                        : undefined}
                      onEditSubmit={msg.role === 'user'
                        ? handleEditSubmit
                        : undefined}
                      versions={allVersions.length > 1 ? allVersions : undefined}
                      onSwitchVersion={(versionId) => {
                        if (msg.parentMessageId) selectBranch(msg.parentMessageId, versionId)
                      }}
                    />
                  </div>
                  {/* 桌宠互动插话：紧跟在发生互动时的那条消息之后 */}
                  {notesByAnchor.get(msg.dbId || msg.id)?.map((note) => (
                    <MessageBubble key={note.id} message={noteToMessage(note)} />
                  ))}
                </React.Fragment>
              )
            })}
            {orphanNotes.map((note) => (
              <MessageBubble key={note.id} message={noteToMessage(note)} />
            ))}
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
          {attachError && <p className="text-xs text-red-500 mb-2">{attachError}</p>}
          {/* 隐藏文件上传(工具栏「导入账单」下拉:用户已显式指定来源,选完即发起导入) */}
          <input
            ref={fileInputRef}
            type="file"
            className="hidden"
            accept=".csv,.xls,.xlsx"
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
          <div className="rounded-2xl border bg-background focus-within:border-primary/40 focus-within:ring-1 focus-within:ring-primary/20 transition-colors">
            <Textarea
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder="输入消息... (Enter 发送，Shift+Enter 换行，可直接粘贴或拖拽文件)"
              rows={2}
              className="border-0 focus-visible:ring-0 focus-visible:ring-offset-0 resize-none px-4 py-3 min-h-[60px]"
              disabled={isCurrentStreaming || importing || uploadingFiles}
            />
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
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
              {isCurrentStreaming ? (
                <Button variant="ghost" size="sm" className="h-7 px-3 text-muted-foreground stop-btn-streaming" onClick={() => stopStreaming()}>
                  <StopCircle size={15} className="mr-1" />
                  停止
                </Button>
              ) : (
                <Button
                  size="icon"
                  className="h-8 w-8 rounded-full"
                  onClick={() => handleSend()}
                  disabled={(!input.trim() && pendingFiles.length === 0) || !currentBookId || importing || uploadingFiles}
                  title="发送"
                >
                  <Send size={15} />
                </Button>
              )}
            </div>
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
            <AlertDialogAction className="bg-[#ef4444] hover:bg-[#dc2626]" onClick={confirmDeleteSession}>
              删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
