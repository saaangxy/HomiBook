import { useMemo } from 'react'
import { create } from 'zustand'
import {
  processTextDelta,
  appendThinkingToBlocks,
  isDeltaEvent,
  isStreamPaused,
  registerDeltaFlusher,
  DELTA_FLUSH_MS,
  type DeltaEvent,
  type DeltaState,
  type Message,
  type MessageBlock,
  type SuggestionOption,
  type ToolCallEntry,
  isAwaitingUserAction,
} from '@homibook/core'
import type { SSEEvent } from '../api/chat'
import { sendMessageStream, confirmActionStream } from '../api/chat'
import { useBookStore } from './book'

// ---- 消息块类型 ----
// 权威定义在 @homibook/core(与 mobile 共享),此处 re-export 供组件引用
export type { Message, MessageBlock, SuggestionOption, ToolCallEntry }

// ── 流式增量刷新调度 ──
// 调度与判定统一在 @homibook/core（与 mobile 共用），store 只保留本平台特有的接线。
export { setStreamPaused } from '@homibook/core'

export interface ChatSession {
  id: string
  title: string
  modelProvider: string
  modelName: string
  updatedAt: string
}

/**
 * 仅前端存在的互动消息（桌宠右键互动）。
 * afterId 是插入位置：渲染时挂在这条消息之后，后续新消息仍在它后面；
 * 不写数据库、不参与分支，刷新/切会话后消失。
 */
export interface LocalNote {
  id: string
  /** 锚点消息 id（dbId 或本地 id）；空字符串表示放到末尾 */
  afterId: string
  content: string
}

/**
 * 单会话持久态：allMessages 即单条线性消息链（不再做消息树/分支）。
 * 当前会话视图直接读取该链，切换会话无需保存/恢复。
 */
interface SessionData {
  allMessages: Message[]
  isStreaming: boolean
  streamingMessageId: string | null
  /** 首次拉取该会话消息中:界面据此显示「正在加载聊天记录」而不是空态 */
  loading: boolean
  /** 仅本地的互动插话，按 afterId 挂在对应消息之后 */
  notes: LocalNote[]
}

interface ChatState {
  sessions: ChatSession[]
  currentSessionId: string | null
  sessionCache: Record<string, SessionData>
  error: string | null
  abortControllers: Record<string, AbortController>

  setSessions: (sessions: ChatSession[]) => void
  setCurrentSession: (sessionId: string | null) => void
  setError: (error: string | null) => void
  /** 切换账号/登出时清空:会话与缓存属于上一个账号,不能带过去 */
  reset: () => void

  /** 写入会话全量消息（单条线性链） */
  setSessionData: (sessionId: string, allMessages: Message[]) => void
  /** 在当前对话末端插入一条仅前端的互动插话（不写库），后续消息仍在它后面 */
  appendLocalAssistantMessage: (content: string) => void
  /** 标记会话消息正在加载(拉取前后各调一次):聊天区据此显示 loading 而不是空白 */
  setSessionLoading: (sessionId: string, loading: boolean) => void
  /** 兼容接口:清空指定会话数据 */
  clearSessionData: (sessionId: string) => void
  /** 兼容查询:会话是否有本地缓存(有则切换时不必重新拉取) */
  hasCachedSession: (sessionId: string) => boolean
  /**
   * 联网搜索开关。放在 store 而不是组件本地:发送(/send)与确认后续写(/confirm)
   * 两条请求都要带同一个状态,组件本地 state 在 store 的 decideTool 里读不到。
   */
  webSearchEnabled: boolean
  setWebSearchEnabled: (enabled: boolean) => void

  sendMessage: (accountBookId: string, message: string, resendFromMessageId?: string, attachmentIds?: string[], attachments?: { id: string; url: string; originalFilename: string }[], enableWebSearch?: boolean) => void
  confirmAndContinue: (accountBookId: string, toolCallId: string, approved: boolean, data?: Record<string, unknown>) => void
  respondToSuggestion: (accountBookId: string, toolCallId: string, values: Record<string, string | string[]> | null) => void
  switchBook: (accountBookId: string, toolCallId: string, bookId: string) => void
  /** 从指定消息节点起截断本地链（该消息及之后全部移除） */
  truncateMessagesFrom: (messageId: string) => void
  stopStreaming: (sessionId?: string) => void

  updateStreamMessage: (sessionId: string, messageId: string, updater: (msg: Message) => Message) => void
}

let msgIdCounter = 0
function nextId() {
  return `msg-${Date.now()}-${++msgIdCounter}`
}

const EMPTY_SESSION: SessionData = {
  allMessages: [],
  isStreaming: false,
  streamingMessageId: null,
  loading: false,
  notes: [],
}

type SetState = (partial: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => void
type GetState = () => ChatState

// ---- 共享:当前会话视图与统一写入口 ----

/** 当前会话视图（单条线性消息链），store 内部逻辑共用 */
function viewOf(data: SessionData) {
  return {
    messages: data.allMessages,
    allMessages: data.allMessages,
    loading: data.loading,
  }
}

/** 统一写入口:不可变更新指定会话的数据切片 */
function patchSession(set: SetState, sid: string, fn: (d: SessionData) => Partial<SessionData>) {
  set((s) => {
    const current = s.sessionCache[sid] ?? EMPTY_SESSION
    return { sessionCache: { ...s.sessionCache, [sid]: { ...current, ...fn(current) } } }
  })
}

/** 清理会话的流式状态并移除中止控制器(流结束/出错/手动停止共用) */
function clearStreaming(set: SetState, sid: string) {
  set((s) => {
    const newAbortControllers = { ...s.abortControllers }
    delete newAbortControllers[sid]
    const newCache = { ...s.sessionCache }
    if (newCache[sid]) newCache[sid] = { ...newCache[sid], isStreaming: false, streamingMessageId: null }
    return { sessionCache: newCache, abortControllers: newAbortControllers }
  })
}

/** 把临时消息追加到线性链末端并进入流式状态 */
function appendStreamingMessages(
  set: SetState,
  sid: string,
  msgs: Message[],
  streamingMessageId: string,
) {
  patchSession(set, sid, (d) => ({
    allMessages: [...d.allMessages, ...msgs],
    isStreaming: true,
    streamingMessageId,
  }))
  set({ error: null })
}

// ---- 共享 SSE 事件处理工厂 ----

type SSEStreamContext = {
  sid: string
  assistantMsgId: string
  parentMsgId?: string
  /** 本轮用户消息的本地句柄(context-injected 落点:流式期间它尚未落库,无法按 DB id 匹配) */
  userMsgId?: string
  shouldGenerateTitle?: boolean
  get: GetState
  set: SetState
  thinkState: { value: DeltaState }
  blockIdCounter: { value: number }
}

function makeSSEHandler(
  ctx: SSEStreamContext,
  onFinish: (event: Extract<SSEEvent, { type: 'finish' }>) => void,
) {
  const updateMsg = (updater: (msg: Message) => Message) => {
    ctx.get().updateStreamMessage(ctx.sid, ctx.assistantMsgId, updater)
  }

  // 更新 tool-result：同时更新当前消息和父消息（initialSSEEvents 场景），
  // 其中一个找不到对应 block 时自然成为 no-op
  const updateToolResult = (updater: (msg: Message) => Message) => {
    ctx.get().updateStreamMessage(ctx.sid, ctx.assistantMsgId, updater)
    if (ctx.parentMsgId) {
      ctx.get().updateStreamMessage(ctx.sid, ctx.parentMsgId, updater)
    }
  }

  // 增量缓冲:delta 先入队,窗口到期(或结构性事件到达)时合批提交一次(见文件头「流式增量刷新调度」)
  const bufferedDeltas: DeltaEvent[] = []
  let flushTimer: ReturnType<typeof setTimeout> | null = null

  const flushDeltas = () => {
    if (flushTimer) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
    if (bufferedDeltas.length === 0) return
    // 按序重放:合并窗口不改变 processTextDelta 的语义(同函数同序,共享 thinkState/idCounter)
    const batch = bufferedDeltas.splice(0, bufferedDeltas.length)
    updateMsg((msg) => {
      const blocks = [...msg.blocks]
      for (const delta of batch) {
        if (delta.type === 'text-delta') {
          ctx.thinkState.value = processTextDelta(delta.delta, ctx.thinkState.value, blocks, ctx.blockIdCounter)
        } else {
          // DeepSeek 等推理模型的思考内容:渲染为 thinking 块
          appendThinkingToBlocks(blocks, delta.delta, ctx.blockIdCounter)
        }
      }
      return { ...msg, blocks }
    })
  }
  const unregisterFlusher = registerDeltaFlusher(flushDeltas)

  const scheduleFlush = () => {
    if (isStreamPaused() || flushTimer) return
    flushTimer = setTimeout(() => {
      flushTimer = null
      if (!isStreamPaused()) flushDeltas()
    }, DELTA_FLUSH_MS)
  }

  const handleEvent = (event: SSEEvent) => {
    if (isDeltaEvent(event)) {
      bufferedDeltas.push(event)
      scheduleFlush()
      return
    }
    // 结构性事件(工具调用/结束/错误)不能等窗口:先落地缓冲文本,再按序处理
    flushDeltas()
    switch (event.type) {
      case 'tool-call':
        updateMsg((msg) => ({
          ...msg,
          blocks: [
            ...msg.blocks,
            {
              id: `block-${++ctx.blockIdCounter.value}`,
              type: 'tool-call' as const,
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              args: event.args,
              status: 'pending' as const,
            },
          ],
        }))
        break

      case 'tool-result':
        updateToolResult((msg) => ({
          ...msg,
          blocks: msg.blocks.map((b) => {
            if (b.type === 'tool-call' && b.toolCallId === event.toolCallId) {
              if (event.merge?.action === 'append') {
                const existing = (b as any).result || {}
                const existingData = existing.data || {}
                const incomingData = (event.result as any)?.data || {}
                const mergedData: any = { ...existingData }
                // 只追加被后端拆分过的数组字段(未拆分的数组每批都会重复携带,盲合并会翻倍)
                for (const key of event.merge.splitKeys ?? ['records']) {
                  const incoming = incomingData[key]
                  if (Array.isArray(incoming) && Array.isArray(mergedData[key])) {
                    mergedData[key] = [...mergedData[key], ...incoming]
                  }
                }
                return { ...b, result: { ...existing, data: mergedData }, status: event.status as 'success' | 'error' }
              }
              return {
                ...b,
                result: event.result ?? (event.error ? { error: event.error } : undefined),
                durationMs: event.durationMs,
                status: (event.status === 'success' ? 'success' : 'error') as 'success' | 'error',
              }
            }
            return b
          }),
        }))
        break

      case 'tool-confirm-required':
        updateMsg((msg) => ({
          ...msg,
          blocks: msg.blocks.map((b) =>
            b.type === 'tool-call' && b.toolCallId === event.toolCallId
              ? { ...b, status: 'confirming' as const, preview: event.preview }
              : b,
          ),
        }))
        break

      case 'tool-suggest-required':
        updateMsg((msg) => ({
          ...msg,
          blocks: msg.blocks.map((b) =>
            b.type === 'tool-call' && b.toolCallId === event.toolCallId
              ? { ...b, status: 'suggesting' as const, suggestion: { questions: event.questions } }
              : b,
          ),
        }))
        break

      case 'tool-switch-book':
        updateMsg((msg) => ({
          ...msg,
          blocks: msg.blocks.map((b) =>
            b.type === 'tool-call' && b.toolCallId === event.toolCallId
              ? { ...b, status: 'switching' as const, result: { books: event.books, currentBookId: event.currentBookId } }
              : b,
          ),
        }))
        break

      case 'context-injected': {
        // 本轮注入的上下文:挂到触发它的用户消息上(界面在用户消息下方展示「本轮注入了什么」)。
        // 必须用本轮用户消息的本地句柄:此时它还没落库(dbId 要到 finish 才回传),
        // 用 event.userMessageId(DB id)匹配不到任何本地消息 → 只能等刷新后从历史里读出来。
        const targetId = ctx.userMsgId || event.userMessageId
        if (targetId) {
          ctx.get().updateStreamMessage(ctx.sid, targetId, (msg) => ({
            ...msg,
            injections: [...(msg.injections ?? []), event.injection],
          }))
        }
        break
      }

      case 'finish':
        updateMsg((msg) => {
          const usage = event.usage as Message['usage']
          return {
            ...msg,
            usage,
            // 输出达到上限被截断:模型是正常结束,不提示的话用户会以为回复莫名其妙断在半截
            ...(event.finishReason === 'length'
              ? { notice: { kind: 'warn' as const, text: '回复达到最大输出 token 上限，已被截断。可在模型配置中调大「最大输出 token」后重试。' } }
              : {}),
          }
        })
        onFinish(event)
        break

      case 'error':
        // 无论是否已有部分文本都展示错误原因:只静默停下会让用户以为"回复中断"无从排查
        updateMsg((msg) => ({
          ...msg,
          isStreaming: false,
          notice: { kind: 'error' as const, text: event.message },
        }))
        clearStreaming(ctx.set, ctx.sid)
        ctx.set({ error: event.message })
        break
    }
  }

  const handleDone = () => {
    flushDeltas() // 收尾前落地残余增量,避免丢字
    unregisterFlusher()
    updateMsg((msg) => ({ ...msg, isStreaming: false }))
    clearStreaming(ctx.set, ctx.sid)

    const refreshSessions = () => {
      import('../api/chat').then(({ fetchSessions }) => {
        fetchSessions().then((sessions) => {
          ctx.set((s) => ({ sessions, currentSessionId: s.currentSessionId }))
        })
      })
    }

    // 第二轮对话完成后，或首条消息为纯图片（无文本）时，异步生成标题
    if (ctx.shouldGenerateTitle) {
      import('../api/chat').then(({ generateSessionTitle }) => {
        generateSessionTitle(ctx.sid).then(() => refreshSessions()).catch(() => refreshSessions())
      })
    } else {
      refreshSessions()
    }
  }

  return { handleEvent, handleDone }
}

/**
 * finish 后的统一收尾:把临时 id 替换为数据库 id(assistant + 本轮尚存的 user)并清理流式状态。
 * sendMessage / 确认续流共用此唯一实现。
 */
function applyFinishPatch(
  set: SetState,
  sid: string,
  assistantMsgId: string,
  userTempId: string | undefined,
  event: Extract<SSEEvent, { type: 'finish' }>,
) {
  patchSession(set, sid, (d) => {
    const allMessages = [...d.allMessages]
    const asstIdx = allMessages.findIndex((m) => m.id === assistantMsgId)
    if (asstIdx >= 0) {
      const asst = allMessages[asstIdx]
      allMessages[asstIdx] = { ...asst, dbId: event.assistantMessageId ?? undefined, isStreaming: false }
    }
    if (userTempId) {
      const userIdx = allMessages.findIndex((m) => m.id === userTempId)
      if (userIdx >= 0 && !allMessages[userIdx].dbId) {
        allMessages[userIdx] = { ...allMessages[userIdx], dbId: event.userMessageId }
      }
    }
    return { allMessages }
  })
  clearStreaming(set, sid)
}

// ---- Store ----

export const useChatStore = create<ChatState>()((set, get) => {
  // ---- 共享：创建续写助手消息并启动 SSE 流 ----
  function startContinuationStream(
    parentId: string,
    streamStarter: (handleEvent: (e: SSEEvent) => void, handleDone: () => void) => AbortController,
  ) {
    const state = get()
    const sid = state.currentSessionId!
    if (state.sessionCache[sid]?.isStreaming || state.abortControllers[sid]) return

    const continuationMsg: Message = {
      id: nextId(),
      role: 'assistant',
      blocks: [],
      isStreaming: true,
    }
    const continuationMsgId = continuationMsg.id

    appendStreamingMessages(set, sid, [continuationMsg], continuationMsgId)

    const ctx: SSEStreamContext = {
      sid, assistantMsgId: continuationMsgId, parentMsgId: parentId,
      get, set,
      thinkState: { value: { mode: 'text', pending: '' } },
      blockIdCounter: { value: 0 },
    }

    const { handleEvent, handleDone } = makeSSEHandler(ctx, (event) => {
      applyFinishPatch(set, sid, continuationMsgId, undefined, event)
    })

    const controller = streamStarter(handleEvent, handleDone)
    set((s) => ({ abortControllers: { ...s.abortControllers, [sid]: controller } }))
  }

  /**
   * 工具决定的统一入口（覆盖全部工具：普通确认/导入/建议选项/切换账本）。
   * 同一 assistant 消息内存在待决定块（confirming/suggesting/switching）时等待，
   * 全部决定后把 decisions（含各自暂存的 decisionData）统一提交给 /confirm 续流。
   */
  function decideTool(
    accountBookId: string,
    toolCallId: string,
    approved: boolean,
    data?: Record<string, unknown>,
  ) {
    const sid = get().currentSessionId
    if (!sid) return

    const view = viewOf(get().sessionCache[sid] ?? EMPTY_SESSION)
    const parentMsg = view.messages.find(m =>
      m.role === 'assistant' && m.blocks.some(b =>
        b.type === 'tool-call' && b.toolCallId === toolCallId
      )
    )
    const parentDbId = parentMsg?.dbId
    if (!parentDbId) return
    const parentId = parentMsg!.id

    // 标记当前块为已决定：批准 → pending（保留旧 result，避免 SSE tool-result 到达前被误判为"数据已过期"）
    // 并暂存 decisionData，提交时各 decision 携带自己的 data；decided 让交互卡与"还没点过"区分开
    get().updateStreamMessage(sid, parentId, (msg) => ({
      ...msg,
      blocks: msg.blocks.map((b) =>
        b.type === 'tool-call' && b.toolCallId === toolCallId
          ? {
              ...b,
              status: approved ? 'pending' as const : 'error' as const,
              preview: undefined,
              decisionData: data,
              decided: true,
              ...(approved ? {} : { result: { error: '用户拒绝了此操作' } as any }),
            }
          : b,
      ),
    }))

    // 同一条 assistant 消息里还有等用户点的块 → 等待，全部点完再一次性提交 decisions。
    // （只点其中一张就提交，会让该消息里其它 tool_call 缺 tool 结果，上游直接拒整轮请求）
    const updatedView = viewOf(get().sessionCache[sid] ?? EMPTY_SESSION)
    const updatedMsg = updatedView.messages.find(m => m.id === parentId)
    const awaiting = (updatedMsg?.blocks.filter(b =>
      b.type === 'tool-call' && isAwaitingUserAction(b)
    ) || []) as Extract<MessageBlock, { type: 'tool-call' }>[]
    if (awaiting.length > 0) return

    // 全部决定，收集已决定块（pending=刚批准 / error=刚拒绝），各 decision 带自己的 decisionData
    const decidedBlocks = (updatedMsg?.blocks.filter(b =>
      b.type === 'tool-call' && (b.status === 'pending' || b.status === 'error')
    ) || []) as Extract<MessageBlock, { type: 'tool-call' }>[]
    if (decidedBlocks.length === 0) return

    const decisions = decidedBlocks.map(b => ({
      toolCallId: b.toolCallId,
      approved: b.status !== 'error',
      ...(b.decisionData ? { data: b.decisionData } : {}),
    }))

    // 切换账本决定:提交前同步前端当前账本(与后端续流上下文保持一致)
    const switchBlock = decidedBlocks.find(b => b.toolName === 'switch_book' && b.status !== 'error')
    const switchTarget = (switchBlock?.decisionData as any)?.bookId as string | undefined
    if (switchTarget && switchTarget !== useBookStore.getState().currentBookId) {
      useBookStore.getState().setCurrentBook(switchTarget)
    }

    startContinuationStream(
      parentId,
      (handleEvent, handleDone) => confirmActionStream(
        // 续写同样要带联网开关:后端用它做执行层拦截(与 /send 同一口径)
        { decisions, accountBookId, sessionId: sid, enableWebSearch: get().webSearchEnabled },
        handleEvent, handleDone,
      ),
    )
  }

  return {
  sessions: [],
  currentSessionId: null,
  sessionCache: {},
  error: null,
  abortControllers: {},

  setSessions: (sessions) => set({ sessions }),
  setCurrentSession: (sessionId) => set({ currentSessionId: sessionId }),
  setError: (error) => set({ error }),
  webSearchEnabled: true,
  setWebSearchEnabled: (enabled) => set({ webSearchEnabled: enabled }),

  /**
   * 切换账号 / 登出时清空聊天内存态(与移动端 chat store 的 reset 同口径)。
   * 先中断在途流:否则请求返回后的回调会把上一个账号的消息写回新账号的状态里。
   */
  reset: () => {
    const { abortControllers } = get()
    for (const c of Object.values(abortControllers)) c.abort()
    set({
      sessions: [],
      currentSessionId: null,
      sessionCache: {},
      error: null,
      abortControllers: {},
    })
  },

  setSessionData: (sessionId, allMessages) => {
    set((s) => ({
      sessionCache: {
        ...s.sessionCache,
        [sessionId]: {
          allMessages,
          isStreaming: false,
          streamingMessageId: null,
          loading: false,
          // 重新拉取历史时保留本地的互动插话
          notes: s.sessionCache[sessionId]?.notes ?? [],
        },
      },
    }))
  },

  appendLocalAssistantMessage: (content) => {
    const text = content.trim()
    if (!text) return
    const sid = get().currentSessionId
    if (!sid) return
    const data = get().sessionCache[sid]
    // 会话还没加载完时不插入，避免随后被历史消息覆盖
    if (!data || data.loading) return
    // 锚定到当前对话末端
    const tip = data.allMessages[data.allMessages.length - 1]
    const note: LocalNote = {
      id: nextId(),
      afterId: tip ? tip.dbId || tip.id : '',
      content: text,
    }
    patchSession(set, sid, (d) => ({ notes: [...d.notes, note] }))
  },

  setSessionLoading: (sessionId, loading) => {    // 会话首次拉取时先建出缓存条目(loading=true),切过去立刻能看到占位而不是空白
    if (!get().sessionCache[sessionId] && !loading) return
    patchSession(set, sessionId, () => ({ loading }))
  },

  clearSessionData: (sessionId) => {
    set((s) => {
      const newCache = { ...s.sessionCache }
      delete newCache[sessionId]
      return { sessionCache: newCache }
    })
  },

  hasCachedSession: (sessionId) => !!get().sessionCache[sessionId],

  updateStreamMessage: (sessionId, messageId, updater) =>
    set((s) => {
      const cache = s.sessionCache[sessionId]
      if (!cache) return {}
      const allMessages = [...cache.allMessages]
      const idx = allMessages.findIndex((m) => m.id === messageId)
      if (idx < 0) return {}
      allMessages[idx] = updater(allMessages[idx])
      return { sessionCache: { ...s.sessionCache, [sessionId]: { ...cache, allMessages } } }
    }),

  sendMessage: (accountBookId, message, resendFromMessageId, attachmentIds, attachments, enableWebSearch) => {
    const state = get()
    const sid = state.currentSessionId
    if (!sid) return
    if (state.sessionCache[sid]?.isStreaming || state.abortControllers[sid]) return

    const userMsg: Message = {
      id: nextId(),
      role: 'user',
      blocks: message.trim() ? [{ id: nextId(), type: 'text', content: message }] : [],
      attachments: attachments || undefined,
    }
    const assistantMsg: Message = {
      id: nextId(),
      role: 'assistant',
      blocks: [],
      isStreaming: true,
    }
    const assistantMsgId = assistantMsg.id

    appendStreamingMessages(set, sid, [userMsg, assistantMsg], assistantMsgId)

    const existingUserMsgCount = state.sessionCache[sid]?.allMessages.filter(m => m.role === 'user').length ?? 0
    // 第二轮对话，或首轮无文本（纯图片）时需要 AI 生成标题
    const shouldGenerateTitle = existingUserMsgCount === 1 || (existingUserMsgCount === 0 && !message.trim())

    const ctx: SSEStreamContext = {
      sid, assistantMsgId,
      get, set,
      shouldGenerateTitle,
      userMsgId: userMsg.id,
      thinkState: { value: { mode: 'text', pending: '' } },
      blockIdCounter: { value: 0 },
    }

    const { handleEvent, handleDone } = makeSSEHandler(ctx, (event) => {
      applyFinishPatch(set, sid, assistantMsgId, userMsg.id, event)
    })

    const controller = sendMessageStream(
      { sessionId: sid, accountBookId, message, resendFromMessageId, attachmentIds, enableWebSearch },
      handleEvent,
      handleDone,
    )

    set((s) => ({ abortControllers: { ...s.abortControllers, [sid]: controller } }))
  },

  confirmAndContinue: (accountBookId, toolCallId, approved, data) => {
    decideTool(accountBookId, toolCallId, approved, data)
  },

  respondToSuggestion: (accountBookId, toolCallId, values) => {
    // 取消 = 拒绝决定；选择 = 批准并携带 values，统一走 /confirm 批量决策
    decideTool(accountBookId, toolCallId, values !== null, values !== null ? { values } : undefined)
  },

  switchBook: (accountBookId, toolCallId, bookId) => {
    decideTool(accountBookId, toolCallId, true, { bookId })
  },

  truncateMessagesFrom: (messageId) => {
    const state = get()
    const sid = state.currentSessionId
    if (!sid || state.sessionCache[sid]?.isStreaming) return
    const data = state.sessionCache[sid] ?? EMPTY_SESSION
    const idx = data.allMessages.findIndex(m => m.id === messageId || m.dbId === messageId)
    if (idx < 0) return
    const removed = data.allMessages.slice(idx)
    const removedIds = new Set<string>()
    for (const m of removed) {
      removedIds.add(m.id)
      if (m.dbId) removedIds.add(m.dbId)
    }
    patchSession(set, sid, (d) => ({
      allMessages: d.allMessages.slice(0, idx),
      notes: d.notes.filter(n => !removedIds.has(n.afterId)),
    }))
  },

  stopStreaming: (sessionId) => {
    const sid = sessionId || get().currentSessionId
    if (!sid) return
    const controller = get().abortControllers[sid]
    if (controller) {
      controller.abort()
      clearStreaming(set, sid)
    }
  },
  }
})

/** 当前会话视图：单条线性消息链。组件响应式消费 */
export function useSessionView() {
  const sid = useChatStore((s) => s.currentSessionId)
  const data = useChatStore((s) => (sid ? s.sessionCache[sid] : undefined))
  return useMemo(
    () => (data ? viewOf(data) : { messages: [], allMessages: [], loading: false }),
    [data],
  )
}

/** 非 hook 场景(getState 式)读取当前会话视图 */
export function getSessionView() {
  const s = useChatStore.getState()
  const data = s.currentSessionId ? s.sessionCache[s.currentSessionId] : undefined
  return data ? viewOf(data) : { messages: [], allMessages: [], loading: false }
}
