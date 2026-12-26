import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

interface ChatReasoningProps {
  children: ReactNode
  /** 完成后的标题 */
  label?: string
  /** 外部指定耗时（如 "12s"），不传则按流式过程自动计时 */
  duration?: string
  /** 是否仍在流式输出：标题显示流光并隐藏耗时/预览 */
  isStreaming?: boolean
  defaultIsExpanded?: boolean
  className?: string
}

function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

function ThinkingIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
      <circle cx="7" cy="7" r="5.5" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2" />
      <circle cx="5.5" cy="7" r="0.75" fill="currentColor" />
      <circle cx="8.5" cy="7" r="0.75" fill="currentColor" />
    </svg>
  )
}

function ChevronDownIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none">
      <path
        d="M3 4.5L6 7.5L9 4.5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * 模型思考内容块（参考 Astryx ChatReasoning）：
 * 默认折叠为单行「图标 + 标题 + 耗时」，仅点击后通过 grid 行高过渡展开全文；
 * 输出思考内容期间标题行实时展示最新内容（尾部对齐），输出结束后不再展示该行文本。
 */
export function ChatReasoning({
  children,
  label = '思考过程',
  duration: durationProp,
  isStreaming = false,
  defaultIsExpanded = false,
  className,
}: ChatReasoningProps) {
  const [expanded, setExpanded] = useState(defaultIsExpanded)
  const contentId = useId()
  const startRef = useRef<number | null>(isStreaming ? Date.now() : null)
  const [elapsed, setElapsed] = useState<number | null>(null)

  useEffect(() => {
    if (isStreaming) {
      if (startRef.current == null) startRef.current = Date.now()
      setElapsed(null)
      return
    }
    if (startRef.current != null) {
      setElapsed(Math.max(0, Date.now() - startRef.current))
      startRef.current = null
    }
  }, [isStreaming])

  const duration = durationProp ?? (elapsed != null ? formatDuration(elapsed) : undefined)
  const preview = typeof children === 'string' ? children.replace(/\s+/g, ' ').trim() : ''

  return (
    <div className={cn('flex max-w-full flex-col', className)}>
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={contentId}
        onClick={() => setExpanded((v) => !v)}
        className="flex min-h-6 w-full cursor-pointer select-none items-center gap-1.5 py-0.5 text-left"
      >
        <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center text-muted-foreground">
          <ThinkingIcon />
        </span>
        <span className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
          <span
            className={cn(
              'shrink-0 whitespace-nowrap text-xs font-medium text-muted-foreground',
              isStreaming && 'chat-reasoning-shimmer',
            )}
          >
            {isStreaming ? '思考中' : label}
          </span>
          {duration && !isStreaming && (
            <>
              <span className="shrink-0 text-xs text-muted-foreground/60">·</span>
              <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground/60">{duration}</span>
            </>
          )}
          {!expanded && preview && isStreaming && (
            <>
              <span className="shrink-0 text-xs text-muted-foreground/60">—</span>
              {/* 尾部对齐 + 左侧裁切：内容超出时始终露出最新（末尾）内容 */}
              <span className="chat-reasoning-preview flex min-w-0 flex-1 justify-end overflow-hidden">
                <span className="shrink-0 whitespace-nowrap text-xs text-muted-foreground/60">{preview}</span>
              </span>
            </>
          )}
        </span>
        <span
          className={cn(
            'inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center text-muted-foreground/60 transition-transform',
            expanded && 'rotate-180',
          )}
        >
          <ChevronDownIcon />
        </span>
      </button>
      <div
        id={contentId}
        inert={!expanded}
        data-expanded={expanded ? 'true' : 'false'}
        className="chat-reasoning-content"
      >
        <div className="min-h-0 overflow-hidden">
          <div className="whitespace-pre-wrap break-words pl-[22px] pt-2 text-xs leading-relaxed text-muted-foreground">
            {children}
          </div>
        </div>
      </div>
    </div>
  )
}
