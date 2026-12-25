import { useState, useEffect, useRef, type KeyboardEvent } from 'react'
import { Check, Plus, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from '@/components/ui/popover'
import { Spinner } from '@/components/ui/spinner'
import { budgetApi } from '@/api/budget'
import { recordApi } from '@/api/record'

interface Props {
  value: string[]
  onChange: (tags: string[]) => void
  bookId: string
  placeholder?: string
  disabled?: boolean
  protectedTags?: string[]
  compact?: boolean
}

/** 标签输入：已选 chip + 内联输入 + 下拉建议/创建（UI Moments Chip Input · MIT） */
export function TagCombobox({ value, onChange, bookId, placeholder = '选择或输入标签...', disabled, protectedTags = [], compact }: Props) {
  const [open, setOpen] = useState(false)
  const [budgetTags, setBudgetTags] = useState<string[]>([])
  const [recordTags, setRecordTags] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [highlight, setHighlight] = useState(-1)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!bookId) return
    setLoading(true)
    setError('')
    Promise.all([
      budgetApi.getTags(bookId),
      recordApi.getTags(bookId),
    ])
      .then(([bTags, rTags]) => {
        setBudgetTags(bTags)
        setRecordTags(rTags)
      })
      .catch((e) => setError(e.message || '加载失败'))
      .finally(() => setLoading(false))
  }, [bookId])

  const allTags = [...new Set([...budgetTags, ...recordTags])]

  const filtered = search.trim()
    ? allTags.filter((t) => t.toLowerCase().includes(search.toLowerCase()))
    : allTags

  // 分组：预算标签 vs 流水已有标签（去重）
  const budgetFiltered = filtered.filter((t) => budgetTags.includes(t) && !value.includes(t))
  const recordFiltered = filtered.filter((t) => !budgetTags.includes(t) && !value.includes(t))
  const suggestions = [
    ...budgetFiltered.map((tag) => ({ tag, group: 'budget' as const })),
    ...recordFiltered.map((tag) => ({ tag, group: 'record' as const })),
  ]

  const isNewTag = Boolean(search.trim() && !allTags.includes(search.trim()) && !value.includes(search.trim()))

  const focusInput = () => {
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const addTag = (tag: string) => {
    const next = tag.trim()
    if (!next) return
    if (!value.includes(next)) onChange([...value, next])
    setSearch('')
    setHighlight(-1)
    setOpen(true)
    focusInput()
  }

  const removeTag = (tag: string) => {
    if (protectedTags.includes(tag)) return
    onChange(value.filter((t) => t !== tag))
    setOpen(true)
    focusInput()
  }

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown' && suggestions.length > 0) {
      e.preventDefault()
      setHighlight((h) => (h + 1) % suggestions.length)
      return
    }
    if (e.key === 'ArrowUp' && suggestions.length > 0) {
      e.preventDefault()
      setHighlight((h) => (h <= 0 ? suggestions.length - 1 : h - 1))
      return
    }
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
      e.preventDefault()
      if (e.key === 'Enter' && highlight >= 0 && suggestions[highlight]) {
        addTag(suggestions[highlight].tag)
      } else if (search.trim()) {
        addTag(search.trim())
      }
      return
    }
    if (e.key === 'Backspace' && !search) {
      const lastRemovable = [...value].reverse().find((t) => !protectedTags.includes(t))
      if (lastRemovable) removeTag(lastRemovable)
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={(next) => { if (!disabled) setOpen(next) }}>
      <PopoverAnchor asChild>
        <div
          onClick={() => {
            if (disabled) return
            inputRef.current?.focus()
            setOpen(true)
          }}
          className={cn(
            'flex w-full flex-wrap items-center gap-1.5 rounded-lg border border-[hsl(var(--input))] bg-transparent px-2 transition-colors',
            'focus-within:border-[hsl(var(--ring))] focus-within:ring-1 focus-within:ring-[hsl(var(--ring))]',
            compact ? 'min-h-7 py-1 text-xs' : 'min-h-10 py-1.5',
            disabled && 'pointer-events-none opacity-50',
          )}
        >
          {value.map((tag) => {
            const isProtected = protectedTags.includes(tag)
            return (
              <Badge
                key={tag}
                variant="secondary"
                className={cn(
                  'tag-chip gap-1 px-2 pr-1 font-normal',
                  compact ? 'h-5 text-[11px]' : 'h-6 text-xs',
                  isProtected && 'bg-[#22c55e]/10 text-[#22c55e] hover:bg-[#22c55e]/20',
                )}
              >
                {tag}
                {!isProtected && (
                  <button
                    type="button"
                    aria-label={`移除标签 ${tag}`}
                    className="ml-0.5 rounded-full p-0.5 transition-transform hover:bg-muted-foreground/20 active:scale-90"
                    onClick={(e) => {
                      e.stopPropagation()
                      removeTag(tag)
                    }}
                    disabled={disabled}
                  >
                    <X size={compact ? 9 : 10} />
                  </button>
                )}
              </Badge>
            )
          })}
          <input
            ref={inputRef}
            value={search}
            onChange={(e) => {
              setSearch(e.target.value)
              setHighlight(-1)
              if (!open) setOpen(true)
            }}
            onFocus={() => { if (!disabled) setOpen(true) }}
            onKeyDown={handleKeyDown}
            placeholder={value.length === 0 ? placeholder : '继续输入...'}
            disabled={disabled}
            data-embedded-input=""
            aria-label="标签输入"
            className={cn(
              'min-w-[72px] flex-1 bg-transparent outline-none placeholder:text-muted-foreground',
              compact ? 'h-5 text-xs' : 'h-6 text-sm',
            )}
          />
        </div>
      </PopoverAnchor>
      <PopoverContent
        className="w-[var(--radix-popover-trigger-width)] p-0"
        align="start"
        onOpenAutoFocus={(e) => e.preventDefault()}
        onInteractOutside={() => setOpen(false)}
      >
        <div className="max-h-52 overflow-y-auto py-1" onWheel={(e) => e.stopPropagation()}>
          {loading ? (
            <div className="py-6 flex justify-center">
              <Spinner />
            </div>
          ) : error ? (
            <div className="py-4 text-center text-sm text-muted-foreground">{error}</div>
          ) : (
            <>
              {suggestions.length === 0 && !isNewTag && (
                <div className="py-4 text-center text-sm text-muted-foreground">无匹配标签</div>
              )}
              {budgetFiltered.length > 0 && (
                <div>
                  <div className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">预算标签</div>
                  {budgetFiltered.map((tag, i) => (
                    <button
                      key={tag}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setHighlight(i)}
                      onClick={() => addTag(tag)}
                      className={cn(
                        'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent cursor-pointer',
                        highlight === i && 'bg-accent',
                      )}
                    >
                      <Check className="h-4 w-4 opacity-0" />
                      {tag}
                    </button>
                  ))}
                </div>
              )}
              {recordFiltered.length > 0 && (
                <div>
                  <div className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">流水已有标签</div>
                  {recordFiltered.map((tag, i) => {
                    const index = budgetFiltered.length + i
                    return (
                      <button
                        key={tag}
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onMouseEnter={() => setHighlight(index)}
                        onClick={() => addTag(tag)}
                        className={cn(
                          'flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm hover:bg-accent cursor-pointer',
                          highlight === index && 'bg-accent',
                        )}
                      >
                        <Check className="h-4 w-4 opacity-0" />
                        {tag}
                      </button>
                    )
                  })}
                </div>
              )}
              {isNewTag && (
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => addTag(search.trim())}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm text-primary hover:bg-accent cursor-pointer"
                >
                  <Plus className="h-4 w-4" />
                  创建 &ldquo;{search.trim()}&rdquo;
                </button>
              )}
            </>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
