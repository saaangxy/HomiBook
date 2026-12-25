import { useState, type ReactNode } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { cn } from '@/lib/utils'
import { useSessionView, type Message, type MessageBlock } from '@/stores/chat'
import { parseImportMessage, type ChatInjection } from '@homibook/core'
import { useAuthStore } from '@/stores/auth'
import { ToolCallCard, SaveImageHint } from './ToolCallCard'
import { ChatReasoning } from './ChatReasoning'
import { AlertTriangle, ChevronDown, FileSpreadsheet, FileText, RefreshCw, Pencil, Sparkles } from 'lucide-react'
import { Textarea } from '@/components/ui/textarea'
import { Button } from '@/components/ui/button'
import { CopyIcon } from '@/components/ui/copy-icon'
import { NestedSquares } from '@/components/ui/nested-squares'

/** 图片扩展名(与 RecordFormDialog / AttachmentViewer 同一份判定) */
const IMAGE_EXT_RE = /\.(jpg|jpeg|png|gif|webp|bmp)$/i

/** 附件是不是图片:原文件名与 URL 任一命中即按图片渲染 */
function isImageAttachment(att: { url: string; originalFilename: string }): boolean {
  return IMAGE_EXT_RE.test(att.originalFilename || '') || IMAGE_EXT_RE.test(att.url || '')
}

interface Props {
  message: Message
  onRetry?: () => void
  onResend?: () => void
  onEditSubmit?: (msgId: string, newText: string) => void
  /** note: 桌宠互动插话，紧凑排版且不显示复制/重试等操作按钮 */
  variant?: 'default' | 'note'
  /** 整批回复的中间消息 / 等待用户确认时隐藏操作区 */
  hideActions?: boolean
  /** 整批回复的复制文本（默认仅复制当前消息） */
  copyText?: string
}

/**
 * 本轮上下文注入提示:告诉用户「这轮给模型补了什么上下文」(日期/记忆/技能/附件清单)。
 * 这些内容为保持前缀缓存而只在有变化时追加注入、不进入对话正文,故单独折叠展示。
 */
function InjectChip({ injection }: { injection: ChatInjection }) {
  const [open, setOpen] = useState(false)
  const { date, memories, skills, hasAttachments, raw } = injection.summary
  const parts = [
    date ? `日期 ${date}` : '',
    memories.length > 0 ? `${memories.length} 条记忆` : '',
    skills.length > 0 ? skills.join('、') : '',
    hasAttachments ? '附件清单' : '',
  ].filter(Boolean)
  if (parts.length === 0) return null

  return (
    <div className="text-xs text-muted-foreground max-w-full text-left">
      <button
        className="flex items-center gap-1.5 py-0.5 hover:text-foreground transition-colors"
        onClick={() => setOpen((v) => !v)}
      >
        <Sparkles size={12} />
        <span className="truncate">本轮注入:{parts.join(' · ')}</span>
        <ChevronDown size={12} className={cn('shrink-0 transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="mt-1 pl-5 space-y-1.5 text-muted-foreground break-words">
          {date && <div>日期:{date}</div>}
          {memories.length > 0 && (
            <div>
              <div className="text-foreground/70 font-medium">记忆</div>
              <ul className="list-disc pl-4 space-y-0.5">
                {memories.map((m, i) => <li key={i}>{m}</li>)}
              </ul>
            </div>
          )}
          {skills.length > 0 && (
            <div>
              <div className="text-foreground/70 font-medium">技能</div>
              <ul className="list-disc pl-4 space-y-0.5">
                {skills.map((s, i) => <li key={i}>{s}</li>)}
              </ul>
            </div>
          )}
          {hasAttachments && <div>含附件清单(attachmentId / 文件名)</div>}
          <details>
            <summary className="cursor-pointer select-none">原始注入文本</summary>
            <pre className="mt-1 whitespace-pre-wrap break-words text-[10px] leading-relaxed">{raw}</pre>
          </details>
        </div>
      )}
    </div>
  )
}

/** 获取消息的全部文本内容 */
export function getMessageText(message: Message): string {
  return message.blocks
    .filter((b): b is Extract<MessageBlock, { type: 'text' }> => b.type === 'text')
    .map((b) => b.content)
    .join('\n')
}

export function MessageBubble({ message, onRetry, onResend, onEditSubmit, variant = 'default', hideActions = false, copyText }: Props) {
  // 当前分支的最后一条:不是它,说明这条消息之后又有了新对话,里面的待确认卡片应视为过期
  const { messages: sessionMessages } = useSessionView()
  const isLatestMessage =
    sessionMessages.length === 0 || sessionMessages[sessionMessages.length - 1]?.id === message.id
  const user = useAuthStore((s) => s.user)
  const userInitial = (user?.nickname || user?.username || '用')[0]

  const isUser = message.role === 'user'
  const [copied, setCopied] = useState(false)
  const [isEditing, setIsEditing] = useState(false)
  const [editText, setEditText] = useState('')

  const isStreaming = message.isStreaming
  const isEmpty = !isUser && isStreaming && message.blocks.length === 0

  const handleStartEdit = () => {
    setEditText(getMessageText(message))
    setIsEditing(true)
  }

  const handleCancelEdit = () => {
    setIsEditing(false)
    setEditText('')
  }

  const handleSubmitEdit = () => {
    const trimmed = editText.trim()
    if (trimmed && onEditSubmit) {
      onEditSubmit(message.id, trimmed)
    }
    setIsEditing(false)
    setEditText('')
  }

  const handleCopy = async () => {
    const text = copyText ?? getMessageText(message)
    await navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  /** 渲染单个助手消息块 */
  const renderAssistantBlock = (block: MessageBlock, blockIndex: number): ReactNode => {
    switch (block.type) {
      case 'thinking': {
        const isThinkingStreaming = isStreaming && blockIndex === message.blocks.length - 1
        return (
          <ChatReasoning key={block.id} isStreaming={isThinkingStreaming}>
            {block.content}
          </ChatReasoning>
        )
      }
      case 'text':
        return (
          <div key={block.id} className="text-sm leading-relaxed break-words markdown-body max-w-full overflow-x-auto">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{block.content}</ReactMarkdown>
          </div>
        )
      case 'tool-call':
        // 读图工具只给一行轻量进度(不落库,历史里不会出现),不渲染完整工具卡
        // view_image 的「请求看原图」没有视觉产出(只有 requestImage 标记),卡片无信息量
        if (
          block.toolName === 'view_image' &&
          (block.result as { data?: { requestImage?: boolean } } | undefined)?.data?.requestImage === true
        ) {
          return null
        }
        return block.toolName === 'save_image_content'
          ? <SaveImageHint key={block.id} status={block.status} />
          : <ToolCallCard key={block.id} toolCall={block} stale={!isLatestMessage} />
      default:
        return null
    }
  }

  /** 把连续的思考/工具调用归为一组，组内超过一项时用左侧竖线串联成过程轨道 */
  const blockGroups: Array<{ key: string; process: boolean; items: Array<{ block: MessageBlock; index: number }> }> = []
  message.blocks.forEach((block, index) => {
    const isProcess = block.type === 'thinking' || block.type === 'tool-call'
    const last = blockGroups[blockGroups.length - 1]
    if (isProcess && last?.process) {
      last.items.push({ block, index })
    } else {
      blockGroups.push({ key: block.id, process: isProcess, items: [{ block, index }] })
    }
  })

  return (
    <div
      className={cn('flex gap-3 group', isUser ? 'flex-row-reverse' : 'flex-row', variant === 'note' && 'py-0.5')}
    >
      {/* 只保留用户头像；助手（agent）头像不再展示 */}
      {isUser && (
      <Avatar
        className="shrink-0 rounded-lg w-8 h-8 bg-gradient-to-br from-primary to-primary/40"
      >
        <AvatarFallback className={cn('text-xs font-medium', 'text-primary-foreground bg-transparent')}>
          {userInitial}
        </AvatarFallback>
      </Avatar>
      )}

      <div className={cn('flex flex-1 flex-col min-w-0', variant === 'note' ? 'gap-1' : 'gap-2', isUser ? 'items-end' : 'items-start')}>
        {isUser ? (
          <>
            {isEditing ? (
              <>
                <Textarea
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                  className="bg-background border rounded-2xl rounded-tr-md px-4 py-2.5 text-sm w-full resize-none min-h-[60px] leading-relaxed text-foreground placeholder:text-muted-foreground focus-visible:ring-1"
                  placeholder="输入消息..."
                  rows={3}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault()
                      handleSubmitEdit()
                    } else if (e.key === 'Escape') {
                      handleCancelEdit()
                    }
                  }}
                  autoFocus
                />
                <div className="flex items-center justify-end gap-2">
                  <span className="text-[11px] text-muted-foreground mr-auto">发送后将移除该消息及其后的全部消息</span>
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-7 px-3 text-xs"
                    onClick={handleCancelEdit}
                  >
                    取消
                  </Button>
                  <Button
                    size="sm"
                    className="h-7 px-3 text-xs"
                    onClick={handleSubmitEdit}
                    disabled={!editText.trim()}
                  >
                    重新发送
                  </Button>
                </div>
              </>
            ) : (
              message.blocks.map((block) => {
                if (block.type === 'text' && !block.content.trim()) return null
                // 旧版导入消息(v1,把 fileId/source/文件名 编码在文本里)渲染为文件卡片,仅保留描述文本;
                // 新版导入消息只含一句「请导入XX账单文件」,这里返回 null,按普通文本渲染,文件由 attachments 渲染
                const importMeta = block.type === 'text' ? parseImportMessage(block.content) : null
                return (
                <div key={block.id} className="space-y-1.5 max-w-full">
                  <div
                    className="bg-primary text-primary-foreground rounded-2xl rounded-tr-md px-4 py-2 text-sm leading-relaxed whitespace-pre-wrap break-words max-w-full"
                  >
                    {block.type === 'text' ? (importMeta ? importMeta.desc : block.content) : ''}
                  </div>
                  {importMeta && (
                    <div className="flex items-center gap-2.5 bg-primary/90 text-primary-foreground rounded-xl px-3.5 py-2.5">
                      <div className="w-9 h-9 rounded-lg bg-white/20 flex items-center justify-center shrink-0">
                        <FileSpreadsheet size={17} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium truncate">{importMeta.fileName}</p>
                        <p className="text-xs opacity-75 mt-0.5">{importMeta.source}账单 · 待导入</p>
                      </div>
                    </div>
                  )}
                </div>
              )})
            )}
            {/* 附件展示:图片给缩略图,其余(csv / Excel / pdf…)给文件条 ——
                非图片当 <img> 渲染只会出坏图,这里按扩展名分流 */}
            {message.attachments && message.attachments.length > 0 && (
              <div className="flex gap-1.5 flex-wrap">
                {message.attachments.map((att) => (
                  isImageAttachment(att) ? (
                    <a key={att.id} href={att.url} target="_blank" rel="noopener noreferrer" title={att.originalFilename}>
                      <img
                        src={att.url}
                        alt={att.originalFilename}
                        className="w-20 h-20 object-cover rounded-lg border hover:opacity-80 transition-opacity"
                      />
                    </a>
                  ) : (
                    <a
                      key={att.id}
                      href={att.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={att.originalFilename}
                      className="flex items-center gap-2 max-w-[220px] rounded-lg border bg-card px-2.5 py-2 hover:bg-muted/50 transition-colors"
                    >
                      <span className="w-8 h-8 rounded-md bg-muted flex items-center justify-center shrink-0">
                        <FileText size={15} className="text-muted-foreground" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-xs truncate">{att.originalFilename}</span>
                        <span className="block text-[10px] text-muted-foreground">附件</span>
                      </span>
                    </a>
                  )
                ))}
              </div>
            )}
            {/* 上下文注入(日期/记忆/技能/附件清单):仅在此处展示,不属于对话正文 */}
            {message.injections?.map((injection) => (
              <InjectChip key={injection.id} injection={injection} />
            ))}
          </>
        ) : (
          <div className={cn('min-w-0 w-full', variant === 'note' ? 'space-y-1' : 'space-y-2')}>
            {/* 加载状态：流式但还没有任何 block */}
            {isEmpty && (
              <div className="flex items-center gap-2 py-0.5 text-sm text-muted-foreground">
                <NestedSquares size={20} />
                思考中...
              </div>
            )}

            {variant === 'note'
              ? message.blocks.map((block) => block.type === 'text' ? (
                  <div key={block.id} className="text-[13px] leading-[1.5] break-words whitespace-pre-wrap text-foreground">
                    {block.content}
                  </div>
                ) : null)
              : blockGroups.map((group) => {
                  if (group.items.length === 1) {
                    const { block, index } = group.items[0]
                    return renderAssistantBlock(block, index)
                  }
                  return (
                    <div key={group.key} className="space-y-1.5 border-l border-border pl-2.5">
                      {group.items.map(({ block, index }) => renderAssistantBlock(block, index))}
                    </div>
                  )
                })}

            {/* 端内提示(流中断 / 输出截断):独立于正文,不影响复制内容 */}
            {message.notice && (
              <div
                className={cn(
                  'flex items-start gap-1.5 text-xs leading-relaxed max-w-full',
                  message.notice.kind === 'error' ? 'text-destructive' : 'text-muted-foreground',
                )}
              >
                <AlertTriangle size={13} className="mt-0.5 shrink-0" />
                <span className="break-words">{message.notice.text}</span>
              </div>
            )}

            {/* 操作按钮 / Token 消耗(互动插话、整批中间消息、等待确认时不显示) */}
            {!isStreaming && variant !== 'note' && !hideActions && (
              <div className="space-y-1">
                {/* 操作按钮 —— 仅非流式时显示；PC 端悬停消息时才显示 */}
                <div className="msg-hover-actions flex items-center gap-1">
                  <button
                    className="inline-flex items-center gap-1 px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted rounded transition-colors"
                    onClick={handleCopy}
                    aria-label={copied ? '已复制' : '复制'}
                  >
                    <CopyIcon copied={copied} size={12} />
                    <span className="copy-swap" data-done={copied ? '' : undefined} aria-hidden="true">
                      <span>复制</span>
                      <span>已复制</span>
                    </span>
                  </button>
                  {onRetry && (
                    <button
                      className="inline-flex items-center gap-1 px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted rounded transition-colors"
                      onClick={onRetry}
                    >
                      <RefreshCw size={12} />
                      重试
                    </button>
                  )}
                </div>

                {/* Token 消耗展示 */}
                {message.usage && message.usage.inputTokens != null && (
                  <div className="msg-hover-actions text-xs text-muted-foreground/60">
                    Token: ↑{message.usage.inputTokens.toLocaleString()} + ↓{message.usage.outputTokens?.toLocaleString() ?? 0} = {message.usage.totalTokens?.toLocaleString() ?? 0}
                    {message.usage.cachedInputTokens != null && message.usage.cachedInputTokens > 0 && (
                      <>
                        {' '}| 缓存命中 {message.usage.cachedInputTokens.toLocaleString()}
                        （{Math.round((message.usage.cachedInputTokens / Math.max(message.usage.inputTokens, 1)) * 100)}%）
                      </>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* 用户消息操作按钮 */}
        {isUser && !isStreaming && !isEditing && onEditSubmit && (
          <div className="msg-hover-actions flex items-center gap-1">
            <button
              className="inline-flex items-center gap-1 px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted rounded transition-colors"
              onClick={handleCopy}
              aria-label={copied ? '已复制' : '复制'}
            >
              <CopyIcon copied={copied} size={12} />
              <span className="copy-swap" data-done={copied ? '' : undefined} aria-hidden="true">
                <span>复制</span>
                <span>已复制</span>
              </span>
            </button>
            <button
              className="inline-flex items-center gap-1 px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted rounded transition-colors"
              onClick={handleStartEdit}
            >
              <Pencil size={12} />
              编辑
            </button>
            {onResend && (
              <button
                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-muted-foreground hover:text-foreground hover:bg-muted rounded transition-colors"
                onClick={onResend}
              >
                <RefreshCw size={12} />
                重新发送
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
