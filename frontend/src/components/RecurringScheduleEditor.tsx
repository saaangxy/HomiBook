import type { RecurringHolidayPolicy, RecurringScheduleRule, ScheduleRuleKind } from '@homibook/core'
import {
  HOLIDAY_POLICIES,
  HOLIDAY_POLICY_LABELS,
  SCHEDULE_RULE_KINDS,
  SCHEDULE_RULE_KIND_LABELS,
  WEEKDAY_LABELS,
  describeScheduleRule,
  ruleToCron,
} from '@homibook/core'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { CronExpressionEditor } from '@/components/CronExpressionEditor'

interface Props {
  rule: RecurringScheduleRule
  holidayPolicy: RecurringHolidayPolicy
  onChange: (rule: RecurringScheduleRule) => void
  onHolidayPolicyChange: (policy: RecurringHolidayPolicy) => void
  className?: string
}

const HOURS = Array.from({ length: 24 }, (_, i) => i)
const MINUTES = Array.from({ length: 60 }, (_, i) => i)
const DAYS = Array.from({ length: 31 }, (_, i) => i + 1)
const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)
const MONTHLY_DAY_OPTIONS: Array<number | 'last'> = [...DAYS, 'last']

function todayString(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function segmentClass(active: boolean): string {
  return `px-3 py-1.5 text-xs rounded-md border font-medium transition-colors ${
    active
      ? 'bg-primary text-primary-foreground border-primary'
      : 'bg-background text-foreground border-border hover:bg-muted'
  }`
}

function TimeSelects({ hour, minute, onChange }: {
  hour: number
  minute: number
  onChange: (hour: number, minute: number) => void
}) {
  return (
    <div className="flex items-center gap-1">
      <Select value={String(hour)} onValueChange={(v) => onChange(Number(v), minute)}>
        <SelectTrigger className="h-8 w-16 px-2 text-xs bg-background border-border" aria-label="小时">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="bg-card border-border max-h-60">
          {HOURS.map((h) => (
            <SelectItem key={h} value={String(h)}>{String(h).padStart(2, '0')}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className="text-xs text-muted-foreground">:</span>
      <Select value={String(minute)} onValueChange={(v) => onChange(hour, Number(v))}>
        <SelectTrigger className="h-8 w-16 px-2 text-xs bg-background border-border" aria-label="分钟">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="bg-card border-border max-h-60">
          {MINUTES.map((m) => (
            <SelectItem key={m} value={String(m)}>{String(m).padStart(2, '0')}</SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function RecurringScheduleEditor({
  rule,
  holidayPolicy,
  onChange,
  onHolidayPolicyChange,
  className,
}: Props) {
  const changeKind = (nextKind: ScheduleRuleKind) => {
    const prevTime = rule.kind !== 'cron'
      ? { hour: rule.hour, minute: rule.minute }
      : { hour: 0, minute: 0 }
    switch (nextKind) {
      case 'daily':
        onChange({ kind: 'daily', ...prevTime })
        break
      case 'weekly':
        onChange({ kind: 'weekly', intervalWeeks: 1, weekdays: [1], ...prevTime, anchorDate: todayString() })
        break
      case 'monthly':
        onChange({ kind: 'monthly', days: [1], ...prevTime })
        break
      case 'yearly':
        onChange({ kind: 'yearly', months: [1], days: [1], ...prevTime })
        break
      case 'cron':
        onChange({ kind: 'cron', expr: ruleToCron(rule) || '0 0 * * *' })
        break
    }
  }

  const updateTime = (hour: number, minute: number) => {
    if (rule.kind === 'cron') return
    onChange({ ...rule, hour, minute })
  }

  const toggleYearMonth = (month: number) => {
    if (rule.kind !== 'yearly') return
    const active = rule.months.includes(month)
    const next = active ? rule.months.filter((m) => m !== month) : [...rule.months, month]
    if (next.length === 0) return
    onChange({ ...rule, months: next.sort((a, b) => a - b) })
  }

  const toggleYearDay = (day: number) => {
    if (rule.kind !== 'yearly') return
    const active = rule.days.includes(day)
    const next = active ? rule.days.filter((d) => d !== day) : [...rule.days, day]
    if (next.length === 0) return
    onChange({ ...rule, days: next.sort((a, b) => a - b) })
  }

  const toggleMonthDay = (day: number | 'last') => {
    if (rule.kind !== 'monthly') return
    const active = rule.days.includes(day)
    const next = active ? rule.days.filter((d) => d !== day) : [...rule.days, day]
    if (next.length === 0) return
    const numbers = next.filter((d): d is number => d !== 'last').sort((a, b) => a - b)
    const hasLast = next.includes('last')
    onChange({ ...rule, days: [...numbers, ...(hasLast ? ['last' as const] : [])] })
  }

  const timeNode = rule.kind !== 'cron'
    ? <TimeSelects hour={rule.hour} minute={rule.minute} onChange={updateTime} />
    : null

  return (
    <div className={`space-y-3 ${className || ''}`}>
      <div className="flex flex-wrap gap-1.5">
        {SCHEDULE_RULE_KINDS.map((kind) => (
          <button
            key={kind}
            type="button"
            onClick={() => changeKind(kind)}
            className={segmentClass(rule.kind === kind)}
          >
            {SCHEDULE_RULE_KIND_LABELS[kind]}
          </button>
        ))}
      </div>

      <div className="rounded-lg border border-border bg-muted/20 p-3">
        {rule.kind === 'cron' && (
          <CronExpressionEditor
            cron={rule.expr}
            holidayPolicy={holidayPolicy}
            onChange={(expr) => onChange({ kind: 'cron', expr })}
          />
        )}

        {rule.kind === 'daily' && (
          <div className="flex items-center gap-2">
            <span className="text-xs text-muted-foreground">每天</span>
            <span className="text-xs text-muted-foreground ml-1">时间</span>
            {timeNode}
          </div>
        )}

        {rule.kind === 'weekly' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs text-muted-foreground">每</span>
              <Input
                type="number"
                min="1"
                max="52"
                aria-label="每隔几周"
                className="h-8 w-16 bg-background border-border text-center"
                value={rule.intervalWeeks}
                onChange={(e) => onChange({
                  ...rule,
                  intervalWeeks: Math.min(52, Math.max(1, parseInt(e.target.value) || 1)),
                })}
              />
              <span className="text-xs text-muted-foreground">周</span>
              <span className="text-xs text-muted-foreground ml-2">时间</span>
              {timeNode}
            </div>
            <div className="flex flex-wrap gap-1">
              {WEEKDAY_LABELS.map((label, idx) => {
                const active = rule.weekdays.includes(idx)
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      const next = active
                        ? rule.weekdays.filter((d) => d !== idx)
                        : [...rule.weekdays, idx]
                      if (next.length === 0) return
                      onChange({ ...rule, weekdays: next.sort((a, b) => a - b) })
                    }}
                    className={`px-2.5 py-1 text-xs rounded border transition-colors ${
                      active
                        ? 'bg-primary text-primary-foreground border-primary'
                        : 'bg-background text-foreground border-border hover:bg-muted'
                    }`}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
            {rule.intervalWeeks > 1 && (
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">锚点日期</span>
                <Input
                  type="date"
                  aria-label="锚点日期"
                  className="h-8 w-40 bg-background border-border"
                  value={rule.anchorDate ?? todayString()}
                  onChange={(e) => onChange({ ...rule, anchorDate: e.target.value || undefined })}
                />
              </div>
            )}
          </div>
        )}

        {rule.kind === 'monthly' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">每月</span>
              <span className="text-xs text-muted-foreground ml-1">时间</span>
              {timeNode}
            </div>
            <div className="space-y-1.5">
              <span className="text-[11px] text-muted-foreground">日期（可多选）</span>
              <div className="grid grid-cols-10 gap-1">
                {MONTHLY_DAY_OPTIONS.map((day) => {
                  const active = rule.days.includes(day)
                  return (
                    <button
                      key={String(day)}
                      type="button"
                      onClick={() => toggleMonthDay(day)}
                      className={`py-1 text-[11px] rounded border transition-colors ${
                        day === 'last' ? 'col-span-2' : ''
                      } ${
                        active
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-background text-foreground border-border hover:bg-muted'
                      }`}
                    >
                      {day === 'last' ? '最后一天' : day}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        )}

        {rule.kind === 'yearly' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="text-xs text-muted-foreground">每年</span>
              <span className="text-xs text-muted-foreground ml-1">时间</span>
              {timeNode}
            </div>
            <div className="space-y-1.5">
              <span className="text-[11px] text-muted-foreground">月份（可多选）</span>
              <div className="grid grid-cols-12 gap-1">
                {MONTHS.map((m) => {
                  const active = rule.months.includes(m)
                  return (
                    <button
                      key={m}
                      type="button"
                      title={`${m} 月`}
                      onClick={() => toggleYearMonth(m)}
                      className={`py-1 text-[11px] rounded border transition-colors ${
                        active
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-background text-foreground border-border hover:bg-muted'
                      }`}
                    >
                      {m}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="space-y-1.5">
              <span className="text-[11px] text-muted-foreground">日期（可多选）</span>
              <div className="grid grid-cols-10 gap-1">
                {DAYS.map((d) => {
                  const active = rule.days.includes(d)
                  return (
                    <button
                      key={d}
                      type="button"
                      onClick={() => toggleYearDay(d)}
                      className={`py-1 text-[11px] rounded border transition-colors ${
                        active
                          ? 'bg-primary text-primary-foreground border-primary'
                          : 'bg-background text-foreground border-border hover:bg-muted'
                      }`}
                    >
                      {d}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
        )}
      </div>

      <div className="space-y-1.5">
        <span className="text-xs text-muted-foreground">节假日处理</span>
        <div className="flex flex-wrap gap-1.5">
          {HOLIDAY_POLICIES.map((policy) => (
            <button
              key={policy}
              type="button"
              onClick={() => onHolidayPolicyChange(policy)}
              className={segmentClass(holidayPolicy === policy)}
            >
              {HOLIDAY_POLICY_LABELS[policy]}
            </button>
          ))}
        </div>
      </div>

      <p className="text-[11px] text-muted-foreground">执行规则：{describeScheduleRule(rule)}</p>
    </div>
  )
}

export default RecurringScheduleEditor
