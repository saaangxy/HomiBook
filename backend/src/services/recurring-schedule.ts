import { CronExpressionParser } from 'cron-parser'
import type {
  RecurringHolidayPolicy,
  RecurringScheduleRule,
} from '@homibook/core'
export { ruleToCron } from '@homibook/core'
import { dateKey } from '../lib/date-time.js'

export type HolidayMap = Map<string, boolean>

export interface ScheduleInput {
  rule: RecurringScheduleRule | null
  cron: string
  holidayPolicy?: string | null
}

const DAY_MS = 86400000

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

export function monthDays(year: number, monthIndex: number): number {
  return new Date(year, monthIndex + 1, 0).getDate()
}

/** 构造本地时区日期：日超过当月天数时钳制到月末 */
export function clampDate(
  year: number,
  monthIndex: number,
  day: number,
  hour = 0,
  minute = 0,
): Date {
  const maxDay = monthDays(year, monthIndex)
  return new Date(year, monthIndex, Math.min(day, maxDay), hour, minute, 0, 0)
}

/** 加 N 个月并保留原始「日」，目标月没有该日时钳制到月末（如 1/31 + 1 月 → 2/28） */
export function addMonthsClamped(date: Date, months: number): Date {
  const totalMonth = date.getFullYear() * 12 + date.getMonth() + months
  const year = Math.floor(totalMonth / 12)
  const monthIndex = ((totalMonth % 12) + 12) % 12
  const day = Math.min(date.getDate(), monthDays(year, monthIndex))
  return new Date(
    year,
    monthIndex,
    day,
    date.getHours(),
    date.getMinutes(),
    date.getSeconds(),
    date.getMilliseconds(),
  )
}

export function parseScheduleRule(raw: unknown): RecurringScheduleRule | null {
  if (!raw) return null
  let value: unknown = raw
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw)
    } catch {
      return null
    }
  }
  if (!value || typeof value !== 'object') return null
  const r = value as Record<string, any>
  if (r.kind === 'cron') {
    if (typeof r.expr !== 'string' || !r.expr.trim()) return null
    return { kind: 'cron', expr: r.expr.trim() }
  }
  if (r.kind === 'daily') {
    const hour = coerceIntIn(r.hour, 0, 23)
    const minute = coerceIntIn(r.minute, 0, 59)
    if (hour === null || minute === null) return null
    return { kind: 'daily', hour, minute }
  }
  if (r.kind === 'weekly') {
    const intervalWeeks = coerceIntIn(r.intervalWeeks, 1, 52)
    const hour = coerceIntIn(r.hour, 0, 23)
    const minute = coerceIntIn(r.minute, 0, 59)
    if (intervalWeeks === null || hour === null || minute === null) return null
    if (!Array.isArray(r.weekdays) || r.weekdays.length === 0) return null
    const weekdays = r.weekdays
      .map((d: unknown) => coerceIntIn(d, 0, 6))
      .filter((d: number | null): d is number => d !== null)
    if (weekdays.length === 0) return null
    const rule: RecurringScheduleRule = {
      kind: 'weekly',
      intervalWeeks,
      weekdays: [...new Set<number>(weekdays)].sort((a, b) => a - b),
      hour,
      minute,
    }
    if (typeof r.anchorDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.anchorDate)) {
      rule.anchorDate = r.anchorDate
    }
    return rule
  }
  if (r.kind === 'monthly') {
    const hour = coerceIntIn(r.hour, 0, 23)
    const minute = coerceIntIn(r.minute, 0, 59)
    if (hour === null || minute === null) return null
    // 兼容旧版单 day 结构，自动归一为数组（LLM 可能把数字写成字符串）
    const rawDays = Array.isArray(r.days) ? r.days : r.day !== undefined ? [r.day] : []
    const days: (number | 'last')[] = []
    for (const d of rawDays) {
      if (d === 'last') {
        days.push('last')
      } else {
        const n = coerceIntIn(d, 1, 31)
        if (n !== null) days.push(n)
      }
    }
    if (days.length === 0) return null
    const unique = [...new Set<number | 'last'>(days)]
    const sorted = [
      ...unique.filter((d): d is number => typeof d === 'number').sort((a, b) => a - b),
      ...(unique.includes('last') ? ['last' as const] : []),
    ]
    return { kind: 'monthly', days: sorted, hour, minute }
  }
  if (r.kind === 'yearly') {
    const hour = coerceIntIn(r.hour, 0, 23)
    const minute = coerceIntIn(r.minute, 0, 59)
    if (hour === null || minute === null) return null
    // 兼容旧版单 month/day 结构，自动归一为数组（LLM 可能把数字写成字符串）
    const monthsRaw = Array.isArray(r.months) ? r.months : r.month !== undefined ? [r.month] : []
    const daysRaw = Array.isArray(r.days) ? r.days : r.day !== undefined ? [r.day] : []
    const months = monthsRaw
      .map((m: unknown) => coerceIntIn(m, 1, 12))
      .filter((m: number | null): m is number => m !== null)
    const days = daysRaw
      .map((d: unknown) => coerceIntIn(d, 1, 31))
      .filter((d: number | null): d is number => d !== null)
    if (months.length === 0 || days.length === 0) return null
    return {
      kind: 'yearly',
      months: [...new Set<number>(months)].sort((a, b) => a - b),
      days: [...new Set<number>(days)].sort((a, b) => a - b),
      hour,
      minute,
    }
  }
  return null
}

/** 数字或纯数字字符串都转成整数；非法/越界返回 null（容忍 LLM 把数字输出成字符串） */
function coerceIntIn(value: unknown, min: number, max: number): number | null {
  let n: number | null = null
  if (typeof value === 'number') n = value
  else if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) n = Number(value.trim())
  if (n === null || !Number.isInteger(n) || n < min || n > max) return null
  return n
}

export function serializeScheduleRule(rule: RecurringScheduleRule): string {
  return JSON.stringify(rule)
}

/** 每 N 周且未提供锚点时，用今天作为锚点，保证后续周次奇偶稳定 */
export function normalizeScheduleRule(
  rule: RecurringScheduleRule,
  today: Date = new Date(),
): RecurringScheduleRule {
  if (rule.kind === 'weekly' && rule.intervalWeeks > 1 && !rule.anchorDate) {
    return { ...rule, anchorDate: dateKey(today) }
  }
  return rule
}

function nextForRule(rule: RecurringScheduleRule, from: Date): Date | null {
  switch (rule.kind) {
    case 'daily': {
      const candidate = new Date(
        from.getFullYear(), from.getMonth(), from.getDate(),
        rule.hour, rule.minute, 0, 0,
      )
      if (candidate.getTime() > from.getTime()) return candidate
      return new Date(from.getFullYear(), from.getMonth(), from.getDate() + 1, rule.hour, rule.minute, 0, 0)
    }
    case 'monthly': {
      for (let i = 0; i < 24; i++) {
        const base = new Date(from.getFullYear(), from.getMonth() + i, 1)
        const year = base.getFullYear()
        const monthIndex = base.getMonth()
        const maxDay = monthDays(year, monthIndex)
        const dayNumbers = [...new Set(
          rule.days.map((d) => (d === 'last' ? maxDay : Math.min(d, maxDay))),
        )].sort((a, b) => a - b)
        for (const day of dayNumbers) {
          const candidate = clampDate(year, monthIndex, day, rule.hour, rule.minute)
          if (candidate.getTime() > from.getTime()) return candidate
        }
      }
      return null
    }
    case 'yearly': {
      const months = [...new Set(rule.months)].sort((a, b) => a - b)
      const days = [...new Set(rule.days)].sort((a, b) => a - b)
      for (let year = from.getFullYear(); year <= from.getFullYear() + 8; year++) {
        for (const month of months) {
          for (const day of days) {
            const candidate = clampDate(year, month - 1, day, rule.hour, rule.minute)
            if (candidate.getTime() > from.getTime()) return candidate
          }
        }
      }
      return null
    }
    case 'weekly': {
      const weekdays = new Set(rule.weekdays)
      if (weekdays.size === 0) return null
      const interval = Math.max(1, rule.intervalWeeks)
      const anchor = parseLocalDay(rule.anchorDate) ?? from
      const anchorWeekStart = new Date(
        anchor.getFullYear(), anchor.getMonth(), anchor.getDate() - anchor.getDay(),
      )
      const anchorWeekStartUtc = Date.UTC(
        anchorWeekStart.getFullYear(), anchorWeekStart.getMonth(), anchorWeekStart.getDate(),
      )
      const maxDays = interval * 7 + 7
      for (let offset = 0; offset <= maxDays; offset++) {
        const dayStart = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset, 0, 0, 0, 0)
        if (!weekdays.has(dayStart.getDay())) continue
        const dayUtc = Date.UTC(dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate())
        const diffDays = Math.round((dayUtc - anchorWeekStartUtc) / DAY_MS)
        const weekDiff = Math.floor(diffDays / 7)
        if (((weekDiff % interval) + interval) % interval !== 0) continue
        const candidate = new Date(
          dayStart.getFullYear(), dayStart.getMonth(), dayStart.getDate(),
          rule.hour, rule.minute, 0, 0,
        )
        if (candidate.getTime() > from.getTime()) return candidate
      }
      return null
    }
    case 'cron':
      return nextCronOccurrenceWithClamp(rule.expr, from)
  }
}

function parseLocalDay(raw?: string): Date | null {
  if (!raw) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const date = new Date(y, mo - 1, d)
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null
  return date
}

/**
 * cron 兼容：旧式「每月 29/30/31 号」表达式在没有对应日期的小月会自动钳制到月末；
 * 其余表达式沿用 cron-parser。
 */
function nextCronOccurrenceWithClamp(expr: string, from: Date): Date | null {
  const parts = expr.trim().split(/\s+/)
  if (parts.length === 5) {
    const [minRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts
    const dow = dowRaw === '?' ? '*' : dowRaw
    const month = monthRaw === '?' ? '*' : monthRaw
    if (
      /^\d{1,2}$/.test(minRaw) && /^\d{1,2}$/.test(hourRaw) &&
      /^(29|30|31)$/.test(domRaw) && month === '*' && (dow === '*' || /^[0-6](,[0-6])*$/.test(dow))
    ) {
      const minute = Number(minRaw)
      const hour = Number(hourRaw)
      const day = Number(domRaw)
      if (minute <= 59 && hour <= 23) {
        for (let i = 0; i < 24; i++) {
          const base = new Date(from.getFullYear(), from.getMonth() + i, 1)
          const candidate = clampDate(base.getFullYear(), base.getMonth(), day, hour, minute)
          if (candidate.getTime() > from.getTime()) return candidate
        }
        return null
      }
    }
  }
  try {
    return CronExpressionParser.parse(expr, { currentDate: from }).next().toDate()
  } catch {
    return null
  }
}

const DEFAULT_HOLIDAY_POLICY: RecurringHolidayPolicy = 'NONE'

function isWorkday(date: Date, holidays?: HolidayMap): boolean {
  const key = dateKey(date)
  if (holidays?.has(key)) return holidays.get(key) === true
  const dow = date.getDay()
  return dow !== 0 && dow !== 6
}

/** 按节假日策略调整日期（只改日期，保留时分秒；不改变后续计划基准） */
export function adjustForHoliday(
  date: Date,
  policy?: string | null,
  holidays?: HolidayMap,
): Date {
  const effective = (policy || DEFAULT_HOLIDAY_POLICY) as RecurringHolidayPolicy
  if (effective === 'NONE') return new Date(date)
  if (effective !== 'NEXT_WORKDAY' && effective !== 'PREV_WORKDAY') return new Date(date)
  const step = effective === 'NEXT_WORKDAY' ? 1 : -1
  let current = new Date(date)
  for (let i = 0; i < 60 && !isWorkday(current, holidays); i++) {
    current = new Date(
      current.getFullYear(),
      current.getMonth(),
      current.getDate() + step,
      current.getHours(),
      current.getMinutes(),
      current.getSeconds(),
      current.getMilliseconds(),
    )
  }
  return current
}

function nextNominal(schedule: ScheduleInput, from: Date): Date | null {
  if (schedule.rule) return nextForRule(schedule.rule, from)
  return nextCronOccurrenceWithClamp(schedule.cron, from)
}

/** 计算严格晚于 from 的下一次实际触发时间（日期钳制 + 节假日调整） */
export function computeNextTrigger(
  schedule: ScheduleInput,
  from: Date,
  holidays?: HolidayMap,
): Date | null {
  let searchFrom = from
  for (let i = 0; i < 6; i++) {
    const nominal = nextNominal(schedule, searchFrom)
    if (!nominal) return null
    const adjusted = adjustForHoliday(nominal, schedule.holidayPolicy, holidays)
    if (adjusted.getTime() > from.getTime()) return adjusted
    searchFrom = nominal
  }
  return null
}

/** 连续展开 count 次未来触发时间 */
export function getNextOccurrences(
  schedule: ScheduleInput,
  from: Date,
  count: number,
  holidays?: HolidayMap,
): Date[] {
  const out: Date[] = []
  let cursor = from
  for (let i = 0; i < count; i++) {
    const next = computeNextTrigger(schedule, cursor, holidays)
    if (!next) break
    out.push(next)
    cursor = next
  }
  return out
}

/** 从数据库加载节假日表为 Map<'YYYY-MM-DD', isWorkday>；无表/失败时返回空 Map */
export async function loadHolidayMap(client: any): Promise<HolidayMap> {
  const map: HolidayMap = new Map()
  try {
    if (!client?.holiday?.findMany) return map
    const rows: Array<{ date: Date | string; isWorkday: boolean }> = await client.holiday.findMany({})
    for (const row of rows) {
      const d = new Date(row.date)
      if (!Number.isNaN(d.getTime())) map.set(dateKey(d), Boolean(row.isWorkday))
    }
  } catch {
    /* 节假日表不可用时仅按周末处理 */
  }
  return map
}

export { pad2 }
