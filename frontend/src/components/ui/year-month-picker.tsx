import * as React from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

const CURRENT_YEAR = new Date().getFullYear()
const PAGE_SIZE = 12

/** 仅选年份的日历式选择器：分页展示 12 个年份，支持前后翻页 */
export function YearPicker({
  year,
  onChange,
  className,
}: {
  year: number
  onChange: (year: number) => void
  className?: string
}) {
  const [open, setOpen] = React.useState(false)
  const [pageBase, setPageBase] = React.useState(() => Math.floor((year - 1) / PAGE_SIZE) * PAGE_SIZE)

  React.useEffect(() => {
    if (open) setPageBase(Math.floor((year - 1) / PAGE_SIZE) * PAGE_SIZE)
  }, [open, year])

  const years = Array.from({ length: PAGE_SIZE }, (_, i) => pageBase + i)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className={cn('h-8 justify-start gap-1.5 px-2.5 text-xs font-normal bg-background border-border', className)}
        >
          <CalendarDays className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {year}年
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[232px] p-2" align="start">
        <div className="mb-2 flex items-center justify-between">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label="上一页年份"
            onClick={() => setPageBase((prev) => prev - PAGE_SIZE)}
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="text-xs font-medium tabular-nums">
            {pageBase} - {pageBase + PAGE_SIZE - 1}
          </span>
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            aria-label="下一页年份"
            onClick={() => setPageBase((prev) => prev + PAGE_SIZE)}
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
        <div className="grid grid-cols-3 gap-1">
          {years.map((y) => {
            const selected = y === year
            const isCurrent = y === CURRENT_YEAR
            return (
              <button
                key={y}
                type="button"
                onClick={() => {
                  onChange(y)
                  setOpen(false)
                }}
                className={cn(
                  'h-8 rounded-md text-xs tabular-nums transition-colors',
                  selected
                    ? 'bg-primary text-primary-foreground hover:bg-primary/90 font-medium'
                    : isCurrent
                      ? 'bg-muted text-foreground font-medium hover:bg-accent'
                      : 'hover:bg-accent',
                )}
              >
                {y}
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)

/** 月份选择器：展示所选年份的 12 个月，并附带「全年」选项 */
export function MonthPicker({
  year,
  month,
  onChange,
  onYearChange,
  className,
}: {
  year: number
  month?: number
  onChange: (month: number | undefined) => void
  onYearChange?: (year: number) => void
  className?: string
}) {
  const [open, setOpen] = React.useState(false)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className={cn('h-8 justify-start gap-1.5 px-2.5 text-xs font-normal bg-background border-border', className)}
        >
          <CalendarDays className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          {month === undefined ? '全年' : `${month}月`}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[236px] p-2" align="start">
        <div className="mb-2 flex items-center justify-between">
          {onYearChange ? (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="上一年"
              onClick={() => onYearChange(year - 1)}
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
          ) : (
            <span className="w-7" />
          )}
          <span className="text-xs font-medium tabular-nums">{year}年</span>
          {onYearChange ? (
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7"
              aria-label="下一年"
              onClick={() => onYearChange(year + 1)}
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          ) : (
            <span className="w-7" />
          )}
        </div>
        <div className="grid grid-cols-4 gap-1">
          {MONTHS.map((m) => {
            const selected = m === month
            return (
              <button
                key={m}
                type="button"
                onClick={() => {
                  onChange(m)
                  setOpen(false)
                }}
                className={cn(
                  'h-8 rounded-md text-xs tabular-nums transition-colors',
                  selected
                    ? 'bg-primary text-primary-foreground hover:bg-primary/90 font-medium'
                    : 'hover:bg-accent',
                )}
              >
                {m}月
              </button>
            )
          })}
        </div>
        <div className="mt-2 border-t pt-2">
          <button
            type="button"
            onClick={() => {
              onChange(undefined)
              setOpen(false)
            }}
            className={cn(
              'h-8 w-full rounded-md text-xs transition-colors',
              month === undefined
                ? 'bg-primary text-primary-foreground hover:bg-primary/90 font-medium'
                : 'hover:bg-accent',
            )}
          >
            全年
          </button>
        </div>
      </PopoverContent>
    </Popover>
  )
}
