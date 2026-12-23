import { describe, expect, it } from 'vitest'
import {
  addMonthsClamped,
  adjustForHoliday,
  computeNextTrigger,
  getNextOccurrences,
  monthDays,
  parseScheduleRule,
} from '../src/services/recurring-schedule.js'
import { ruleToCron, inferScheduleRuleFromCron } from '@homibook/core'
import {
  generateEqualInstallmentPlan,
  generateEqualPrincipalPlan,
} from '../src/services/recurring.js'

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min, 0, 0)

describe('日期钳制', () => {
  it('addMonthsClamped：1/31 + 1 月钳制到 2/28，闰年 2/29，3/31 + 1 月到 4/30', () => {
    expect(addMonthsClamped(local(2026, 1, 31), 1)).toEqual(local(2026, 2, 28))
    expect(addMonthsClamped(local(2024, 1, 31), 1)).toEqual(local(2024, 2, 29))
    expect(addMonthsClamped(local(2026, 3, 31), 1)).toEqual(local(2026, 4, 30))
    expect(addMonthsClamped(local(2026, 1, 31), 2)).toEqual(local(2026, 3, 31))
    expect(monthDays(2024, 1)).toBe(29)
  })

  it('贷款还款计划起始 1/31：后续各期钳制到月末而不是溢出到下月', () => {
    const start = local(2026, 1, 31)
    for (const plan of [
      generateEqualInstallmentPlan(120000, 4.2, 3, start),
      generateEqualPrincipalPlan(120000, 4.2, 3, start),
    ]) {
      expect(plan.map((p) => p.dueDate)).toEqual([
        local(2026, 2, 28),
        local(2026, 3, 31),
        local(2026, 4, 30),
      ])
    }
  })

  it('旧式 cron 每月 31 号在小月钳制到月末', () => {
    const input = { rule: null, cron: '0 0 31 * *', holidayPolicy: 'NONE' }
    expect(computeNextTrigger(input, local(2026, 1, 31, 0, 0))).toEqual(local(2026, 2, 28))
    expect(computeNextTrigger(input, local(2026, 2, 28, 0, 0))).toEqual(local(2026, 3, 31))
    expect(computeNextTrigger(input, local(2026, 4, 30, 0, 0))).toEqual(local(2026, 5, 31))
  })
})

describe('结构化周期规则', () => {
  it('每月最后一天：2 月落在 28/29 日，其他月落在月末', () => {
    const rule = { kind: 'monthly' as const, days: ['last' as const], hour: 9, minute: 30 }
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 15))).toEqual(local(2026, 1, 31, 9, 30))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 31, 9, 30))).toEqual(local(2026, 2, 28, 9, 30))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2024, 1, 31, 9, 30))).toEqual(local(2024, 2, 29, 9, 30))
  })

  it('每月 31 日规则自动钳制到小月月末', () => {
    const rule = { kind: 'monthly' as const, days: [31], hour: 0, minute: 0 }
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 31))).toEqual(local(2026, 2, 28))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 3, 31))).toEqual(local(2026, 4, 30))
  })

  it('每月多选日期（含最后一天）按时间顺序展开并去重', () => {
    const rule = { kind: 'monthly' as const, days: [1, 15, 'last' as const], hour: 0, minute: 0 }
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 10))).toEqual(local(2026, 1, 15))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 15))).toEqual(local(2026, 1, 31))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 31))).toEqual(local(2026, 2, 1))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 2, 1))).toEqual(local(2026, 2, 15))
    // 2 月 15 之后是 2 月最后一天（28），1 日与 last 在 31 日不会重复
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 2, 15))).toEqual(local(2026, 2, 28))
    const dedupeRule = { kind: 'monthly' as const, days: [31, 'last' as const], hour: 0, minute: 0 }
    // 1 月 31 日之后应直接跳到 2/28（2 月 31 与 last 同为 28，只算一次）
    expect(computeNextTrigger({ rule: dedupeRule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 31))).toEqual(local(2026, 2, 28))
    expect(computeNextTrigger({ rule: dedupeRule, cron: '', holidayPolicy: 'NONE' }, local(2026, 2, 28))).toEqual(local(2026, 3, 31))
    expect(ruleToCron(rule)).toBe('0 0 1,15,31 * *')
    expect(inferScheduleRuleFromCron('0 0 1,15 * *')).toEqual({
      kind: 'monthly', days: [1, 15], hour: 0, minute: 0,
    })
    expect(parseScheduleRule('{"kind":"monthly","day":15,"hour":9,"minute":0}')).toEqual({
      kind: 'monthly', days: [15], hour: 9, minute: 0,
    })
  })

  it('parseScheduleRule 容错数字字符串（LLM 常把数字输出成字符串）', () => {
    expect(parseScheduleRule({ kind: 'monthly', days: ['28'], hour: '10', minute: '0' })).toEqual({
      kind: 'monthly', days: [28], hour: 10, minute: 0,
    })
    expect(parseScheduleRule({ kind: 'yearly', months: ['3', '6', 9], days: ['15'], hour: '9', minute: '0' })).toEqual({
      kind: 'yearly', months: [3, 6, 9], days: [15], hour: 9, minute: 0,
    })
    expect(parseScheduleRule({ kind: 'weekly', intervalWeeks: '2', weekdays: ['1', 3], hour: '8', minute: '30' })).toEqual({
      kind: 'weekly', intervalWeeks: 2, weekdays: [1, 3], hour: 8, minute: 30,
    })
    expect(parseScheduleRule({ kind: 'daily', hour: '8', minute: '5' })).toEqual({ kind: 'daily', hour: 8, minute: 5 })
  })

  it('每天规则：当天时间已过取次日', () => {
    const rule = { kind: 'daily' as const, hour: 8, minute: 0 }
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 5, 1, 7, 59))).toEqual(local(2026, 5, 1, 8, 0))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 5, 1, 8, 0))).toEqual(local(2026, 5, 2, 8, 0))
  })

  it('每 N 周：按锚点周次奇偶展开，只命中所选星期', () => {
    // 2026-01-05 是周一；锚点当天所在周为第 0 周
    const rule = {
      kind: 'weekly' as const,
      intervalWeeks: 2,
      weekdays: [1],
      hour: 9,
      minute: 0,
      anchorDate: '2026-01-05',
    }
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 5, 10, 0))).toEqual(local(2026, 1, 19, 9, 0))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 19, 9, 0))).toEqual(local(2026, 2, 2, 9, 0))
    const multi = { ...rule, weekdays: [1, 3] }
    expect(getNextOccurrences({ rule: multi, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 5, 10, 0), 3))
      .toEqual([local(2026, 1, 7, 9, 0), local(2026, 1, 19, 9, 0), local(2026, 1, 21, 9, 0)])
  })

  it('每年规则：多月份多日期按时间顺序展开，不存在的日期钳制到月末', () => {
    const rule = { kind: 'yearly' as const, months: [3, 6, 9, 12], days: [15], hour: 9, minute: 0 }
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 1))).toEqual(local(2026, 3, 15, 9, 0))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 3, 15, 9, 0))).toEqual(local(2026, 6, 15, 9, 0))
    expect(computeNextTrigger({ rule, cron: '', holidayPolicy: 'NONE' }, local(2026, 12, 15, 9, 0))).toEqual(local(2027, 3, 15, 9, 0))

    const clamped = { kind: 'yearly' as const, months: [2, 4], days: [31], hour: 0, minute: 0 }
    expect(computeNextTrigger({ rule: clamped, cron: '', holidayPolicy: 'NONE' }, local(2026, 1, 1))).toEqual(local(2026, 2, 28))
    expect(computeNextTrigger({ rule: clamped, cron: '', holidayPolicy: 'NONE' }, local(2026, 2, 28))).toEqual(local(2026, 4, 30))
  })

  it('每年规则多月份/多日期与 cron 互转，并兼容旧版单月单日存储', () => {
    const rule = { kind: 'yearly' as const, months: [3, 6, 9, 12], days: [15], hour: 0, minute: 0 }
    expect(ruleToCron(rule)).toBe('0 0 15 3,6,9,12 *')
    expect(inferScheduleRuleFromCron('0 0 15 3,6,9,12 *')).toEqual(rule)
    expect(parseScheduleRule('{"kind":"yearly","month":3,"day":15,"hour":9,"minute":0}')).toEqual({
      kind: 'yearly', months: [3], days: [15], hour: 9, minute: 0,
    })
  })
})

describe('节假日顺延', () => {
  const holidays = new Map<string, boolean>([
    ['2026-10-01', false],
    ['2026-10-02', false],
    ['2026-10-10', true], // 调休上班（周六）
  ])

  it('顺延到下一工作日：跳过节假日与周末', () => {
    expect(adjustForHoliday(local(2026, 10, 1, 9, 0), 'NEXT_WORKDAY', holidays)).toEqual(local(2026, 10, 5, 9, 0))
  })

  it('提前到上一工作日', () => {
    expect(adjustForHoliday(local(2026, 10, 5, 9, 0), 'PREV_WORKDAY', new Map([['2026-10-05', false]])))
      .toEqual(local(2026, 10, 2, 9, 0))
  })

  it('调休上班的周末视为工作日', () => {
    expect(adjustForHoliday(local(2026, 10, 10, 9, 0), 'NEXT_WORKDAY', holidays)).toEqual(local(2026, 10, 10, 9, 0))
  })

  it('顺延只影响本次日期，不让后续计划基准漂移', () => {
    // 2026-08-01 是周六 → 顺延到 2026-08-03 周一；下一次仍应是 9/1
    const rule = { kind: 'monthly' as const, days: [1], hour: 9, minute: 0 }
    const input = { rule, cron: '', holidayPolicy: 'NEXT_WORKDAY' }
    const first = computeNextTrigger(input, local(2026, 7, 15), holidays)
    expect(first).toEqual(local(2026, 8, 3, 9, 0))
    expect(computeNextTrigger(input, first!, holidays)).toEqual(local(2026, 9, 1, 9, 0))
  })
})
