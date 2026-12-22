// 固定收支调度规则：三端共用类型、标签与展示/反推工具

export type RecurringHolidayPolicy = 'NONE' | 'NEXT_WORKDAY' | 'PREV_WORKDAY'

export const HOLIDAY_POLICIES = ['NONE', 'NEXT_WORKDAY', 'PREV_WORKDAY'] as const

export const HOLIDAY_POLICY_LABELS: Record<RecurringHolidayPolicy, string> = {
  NONE: '不处理',
  NEXT_WORKDAY: '顺延到下一工作日',
  PREV_WORKDAY: '提前到上一工作日',
}

export type RecurringScheduleRule =
  | { kind: 'cron'; expr: string }
  | { kind: 'daily'; hour: number; minute: number }
  | {
    kind: 'weekly'
    intervalWeeks: number
    /** 0=周日 ... 6=周六 */
    weekdays: number[]
    hour: number
    minute: number
    /** 每 N 周的锚点日期 YYYY-MM-DD（间隔 > 1 时用于确定周次奇偶） */
    anchorDate?: string
  }
  | { kind: 'monthly'; days: Array<number | 'last'>; hour: number; minute: number }
  | { kind: 'yearly'; months: number[]; days: number[]; hour: number; minute: number }

export const SCHEDULE_RULE_KINDS = ['daily', 'weekly', 'monthly', 'yearly', 'cron'] as const
export type ScheduleRuleKind = (typeof SCHEDULE_RULE_KINDS)[number]

export const SCHEDULE_RULE_KIND_LABELS: Record<ScheduleRuleKind, string> = {
  daily: '每天',
  weekly: '每周',
  monthly: '每月',
  yearly: '每年',
  cron: '自定义 Cron',
}

export const WEEKDAY_LABELS = ['日', '一', '二', '三', '四', '五', '六']

const pad2 = (n: number) => String(n).padStart(2, '0')

/** 把结构化规则转成兼容旧字段/展示用的 5 段 cron（每 N 周等无法用 cron 表达的规则仅做近似展示） */
export function ruleToCron(rule: RecurringScheduleRule): string {
  switch (rule.kind) {
    case 'cron':
      return rule.expr
    case 'daily':
      return `${rule.minute} ${rule.hour} * * *`
    case 'weekly': {
      const dows = [...new Set(rule.weekdays)].sort((a, b) => a - b).join(',') || '*'
      return `${rule.minute} ${rule.hour} * * ${dows}`
    }
    case 'monthly': {
      const days = [...new Set(rule.days.map((d) => (d === 'last' ? 31 : d)))].sort((a, b) => a - b)
      return `${rule.minute} ${rule.hour} ${days.join(',') || '*'} * *`
    }
    case 'yearly': {
      const months = [...new Set(rule.months)].sort((a, b) => a - b).join(',') || '*'
      const days = [...new Set(rule.days)].sort((a, b) => a - b).join(',') || '*'
      return `${rule.minute} ${rule.hour} ${days} ${months} *`
    }
  }
}

/** 从简单 cron 反推结构化规则；复杂表达式返回 null（按自定义 cron 处理） */
export function inferScheduleRuleFromCron(cron: string): RecurringScheduleRule | null {
  const parts = cron.trim().split(/\s+/)
  if (parts.length !== 5) return null
  const [minRaw, hourRaw, domRaw, monthRaw, dowRaw] = parts
  if (!/^\d+$/.test(minRaw) || !/^\d+$/.test(hourRaw)) return null
  const minute = Number(minRaw)
  const hour = Number(hourRaw)
  if (minute < 0 || minute > 59 || hour < 0 || hour > 23) return null
  const dom = domRaw === '*' || domRaw === '?' ? '*' : domRaw
  const month = monthRaw === '*' ? '*' : monthRaw
  const dow = dowRaw === '*' || dowRaw === '?' ? '*' : dowRaw

  if (dom === '*' && month === '*' && dow === '*') {
    return { kind: 'daily', hour, minute }
  }
  if (dom === '*' && month === '*' && dow !== '*') {
    const items = dow.split(',')
    if (!items.every((s) => /^\d+$/.test(s))) return null
    const weekdays = [...new Set(items.map(Number))].filter((d) => d >= 0 && d <= 6)
    if (weekdays.length !== items.length || weekdays.length === 0) return null
    return { kind: 'weekly', intervalWeeks: 1, weekdays: weekdays.sort((a, b) => a - b), hour, minute }
  }
  if (month === '*' && dow === '*') {
    if (dom === '*') return null
    const items = dom.split(',')
    if (!items.every((s) => /^\d+$/.test(s))) return null
    const days = [...new Set(items.map(Number))]
    if (days.length !== items.length || days.length === 0) return null
    if (!days.every((d) => d >= 1 && d <= 31)) return null
    return { kind: 'monthly', days: days.sort((a, b) => a - b), hour, minute }
  }
  if (dow === '*' && month !== '*' && dom !== '*') {
    const parseNumList = (raw: string, min: number, max: number): number[] | null => {
      const items = raw.split(',')
      if (!items.every((s) => /^\d+$/.test(s))) return null
      const values = [...new Set(items.map(Number))]
      if (values.length !== items.length) return null
      if (!values.every((v) => v >= min && v <= max)) return null
      return values.sort((a, b) => a - b)
    }
    const days = parseNumList(dom, 1, 31)
    const months = parseNumList(month, 1, 12)
    if (days && months && days.length > 0 && months.length > 0) {
      return { kind: 'yearly', months, days, hour, minute }
    }
  }
  return null
}

/** 可读规则描述 */
export function describeScheduleRule(rule: RecurringScheduleRule): string {
  const hm = (hour: number, minute: number) => `${pad2(hour)}:${pad2(minute)}`
  switch (rule.kind) {
    case 'cron':
      return `cron(${rule.expr})`
    case 'daily':
      return `每天 ${hm(rule.hour, rule.minute)}`
    case 'weekly': {
      const days = [...new Set(rule.weekdays)].sort((a, b) => a - b)
        .map((d) => WEEKDAY_LABELS[d] ?? String(d)).join('、')
      const prefix = rule.intervalWeeks > 1 ? `每 ${rule.intervalWeeks} 周` : '每周'
      return `${prefix}${days} ${hm(rule.hour, rule.minute)}`
    }
    case 'monthly': {
      const days = [...new Set(rule.days)]
      if (days.length === 1 && days[0] === 'last') {
        return `每月最后一天 ${hm(rule.hour, rule.minute)}`
      }
      const parts = [
        ...days.filter((d): d is number => typeof d === 'number').sort((a, b) => a - b).map((d) => `${d} 日`),
        ...(days.includes('last') ? ['最后一天'] : []),
      ]
      return `每月 ${parts.join('、')} ${hm(rule.hour, rule.minute)}`
    }
    case 'yearly': {
      const months = [...new Set(rule.months)].sort((a, b) => a - b).join('、')
      const days = [...new Set(rule.days)].sort((a, b) => a - b).join('、')
      return `每年 ${months} 月 ${days} 日 ${hm(rule.hour, rule.minute)}`
    }
  }
}

export type RecurringExecutionStatus = 'SUCCESS' | 'FAILED'

export const RECURRING_EXECUTION_STATUSES = ['SUCCESS', 'FAILED'] as const

export const RECURRING_EXECUTION_STATUS_LABELS: Record<RecurringExecutionStatus, string> = {
  SUCCESS: '成功',
  FAILED: '失败',
}

export interface RecurringExecution {
  id: string
  recurringTransactionId: string
  scheduledFor: string
  status: RecurringExecutionStatus
  attempt: number
  error: string | null
  recordId: string | null
  nextRetryAt: string | null
  startedAt: string | null
  finishedAt: string | null
  createdAt: string
  updatedAt: string
}
