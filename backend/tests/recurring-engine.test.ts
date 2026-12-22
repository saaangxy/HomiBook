import { describe, expect, it } from 'vitest'
import {
  RECURRING_MAX_ATTEMPTS,
  RECURRING_RETRY_DELAYS_MINUTES,
  retryRecurringExecution,
  runRecurringTick,
} from '../src/services/recurring-engine.js'

const MINUTE = 60000

function createFakePrisma() {
  const rts: any[] = []
  const execs: any[] = []
  const records: any[] = []
  const failBooks = new Set<string>()
  let seq = 0

  const findExecByUnique = (where: any) => {
    const key = where.recurringTransactionId_scheduledFor
    if (key) {
      return execs.find(
        (e) => e.recurringTransactionId === key.recurringTransactionId &&
          new Date(e.scheduledFor).getTime() === new Date(key.scheduledFor).getTime(),
      )
    }
    if (where.id) return execs.find((e) => e.id === where.id)
    return undefined
  }

  const client: any = {
    recurringTransaction: {
      findMany: async ({ where }: any) => rts.filter((rt) =>
        (!where?.active || rt.active) &&
        (!where?.nextGenerateAt?.lte || (rt.nextGenerateAt && new Date(rt.nextGenerateAt) <= new Date(where.nextGenerateAt.lte))),
      ),
      update: async ({ where, data }: any) => {
        const rt = rts.find((r) => r.id === where.id)
        Object.assign(rt, data)
        return rt
      },
    },
    recurringExecution: {
      findUnique: async ({ where, include }: any) => {
        const row = findExecByUnique(where)
        if (!row) return null
        if (include?.recurringTransaction) {
          return { ...row, recurringTransaction: rts.find((r) => r.id === row.recurringTransactionId) ?? null }
        }
        return row
      },
      findFirst: async ({ where }: any) => findExecByUnique(where) ?? null,
      findMany: async ({ where }: any) => execs
        .filter((e) => {
          if (where?.status && e.status !== where.status) return false
          if (where?.nextRetryAt) {
            if (!e.nextRetryAt) return false
            if (where.nextRetryAt.lte && new Date(e.nextRetryAt) > new Date(where.nextRetryAt.lte)) return false
          }
          return true
        })
        .map((e) => ({
          ...e,
          recurringTransaction: rts.find((r) => r.id === e.recurringTransactionId) ?? null,
        })),
      upsert: async ({ where, create, update }: any) => {
        const existing = findExecByUnique(where)
        if (existing) {
          Object.assign(existing, update, { updatedAt: new Date() })
          return existing
        }
        const row = {
          ...create,
          id: `exec-${++seq}`,
          createdAt: new Date(),
          updatedAt: new Date(),
        }
        execs.push(row)
        return row
      },
    },
    repaymentPlan: {
      findFirst: async () => null,
      update: async () => ({}),
    },
    record: {
      create: async ({ data }: any) => {
        if (failBooks.has(data.accountBookId)) throw new Error('模拟生成失败')
        const record = { id: `rec-${++seq}`, ...data }
        records.push(record)
        return record
      },
    },
    holiday: {
      findMany: async () => [],
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(client),
  }

  return { client, rts, execs, records, failBooks }
}

function makePeriodicRt(id: string, nextGenerateAt: Date, cron = '0 0 1 * *') {
  return {
    id,
    accountBookId: `book-${id}`,
    name: id,
    type: 'EXPENSE',
    amount: 100,
    remark: '',
    tags: '[]',
    accountId: 'acc-1',
    toAccountId: null,
    categoryCode: null,
    payer: null,
    ownerId: 'user-1',
    cron,
    scheduleRule: null,
    holidayPolicy: 'NONE',
    active: true,
    recurringType: 'PERIODIC',
    loanTotalAmount: null,
    loanRemainingAmount: null,
    loanInterestRate: null,
    loanInterestMethod: null,
    loanStartDate: null,
    loanTermMonths: null,
    loanMonthlyPayment: null,
    lastGeneratedAt: null,
    nextGenerateAt,
  }
}

describe('固定收支引擎：单条隔离 / 重试 / 幂等', () => {
  it('单条失败不影响其他条目，失败按退避重试并最终成功，且幂等不重复生成', async () => {
    const { client, rts, execs, records, failBooks } = createFakePrisma()
    const dueAt = new Date('2026-12-22T00:05:00')
    rts.push(makePeriodicRt('good', dueAt), makePeriodicRt('bad', dueAt))
    failBooks.add('book-bad')

    const stats1 = await runRecurringTick(client, dueAt)
    expect(stats1).toMatchObject({ due: 2, generated: 1, failed: 1 })
    expect(records).toHaveLength(1)
    expect(records[0].accountBookId).toBe('book-good')
    expect(records[0].date).toEqual(dueAt)

    const goodExec = execs.find((e) => e.recurringTransactionId === 'good')
    const badExec = execs.find((e) => e.recurringTransactionId === 'bad')
    expect(goodExec).toMatchObject({ status: 'SUCCESS', attempt: 1 })
    expect(goodExec.recordId).toBe(records[0].id)
    expect(badExec).toMatchObject({ status: 'FAILED', attempt: 1, error: '模拟生成失败' })
    expect(new Date(badExec.nextRetryAt).getTime()).toBe(dueAt.getTime() + RECURRING_RETRY_DELAYS_MINUTES[0] * MINUTE)

    // 主调度 nextGenerateAt 已推进到下个周期
    for (const rt of rts) {
      expect(new Date(rt.nextGenerateAt).getTime()).toBeGreaterThan(dueAt.getTime())
    }

    // 同一时刻再次 tick：不重复生成、未到重试时间不重试
    const stats2 = await runRecurringTick(client, dueAt)
    expect(stats2).toMatchObject({ due: 0, retried: 0, generated: 0 })
    expect(records).toHaveLength(1)

    // 到重试时间后恢复成功
    failBooks.delete('book-bad')
    const retryAt = new Date(dueAt.getTime() + MINUTE)
    const stats3 = await runRecurringTick(client, retryAt)
    expect(stats3).toMatchObject({ due: 0, retried: 1, generated: 1, failed: 0 })
    expect(records).toHaveLength(2)
    const badAfter = execs.find((e) => e.recurringTransactionId === 'bad')
    expect(badAfter).toMatchObject({ status: 'SUCCESS', attempt: 2, error: null, nextRetryAt: null })
    expect(badAfter.recordId).toBe(records[1].id)

    // 已成功的周期不会再次生成
    expect(execs.filter((e) => e.recurringTransactionId === 'bad')).toHaveLength(1)
    expect(execs.filter((e) => e.recurringTransactionId === 'good')).toHaveLength(1)
  })

  it('重试耗尽后停止自动重试，手动重试仍可成功', async () => {
    const { client, rts, execs, records, failBooks } = createFakePrisma()
    let now = new Date('2026-12-22T00:05:00')
    rts.push(makePeriodicRt('bad', now))
    failBooks.add('book-bad')

    let stats = await runRecurringTick(client, now)
    expect(stats.failed).toBe(1)
    let exec = execs[0]
    expect(exec.attempt).toBe(1)

    // 依次按 1/5/15 分钟退避重试，直到耗尽
    for (let i = 0; i < RECURRING_RETRY_DELAYS_MINUTES.length; i++) {
      expect(exec.status).toBe('FAILED')
      expect(new Date(exec.nextRetryAt).getTime()).toBe(now.getTime() + RECURRING_RETRY_DELAYS_MINUTES[i] * MINUTE)
      now = new Date(exec.nextRetryAt)
      stats = await runRecurringTick(client, now)
      expect(stats.retried).toBe(1)
      exec = execs[0]
    }
    expect(exec.attempt).toBe(RECURRING_MAX_ATTEMPTS)
    expect(exec.status).toBe('FAILED')
    expect(exec.nextRetryAt).toBeNull()
    expect(records).toHaveLength(0)

    // 耗尽后不再自动重试
    now = new Date(now.getTime() + MINUTE)
    stats = await runRecurringTick(client, now)
    expect(stats.retried).toBe(0)

    // 手动重试成功
    failBooks.delete('book-bad')
    const updated = await retryRecurringExecution(exec.id, client)
    expect(updated).toMatchObject({ status: 'SUCCESS', error: null, nextRetryAt: null })
    expect(updated.attempt).toBe(RECURRING_MAX_ATTEMPTS + 1)
    expect(updated.recordId).toBe(records[0].id)

    // 已成功的记录不可再重试
    await expect(retryRecurringExecution(exec.id, client)).rejects.toMatchObject({ statusCode: 409 })
  })
})
