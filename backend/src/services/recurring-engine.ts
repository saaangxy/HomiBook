import { prisma } from '../app.js'
import { normalizeRecordType } from '@homibook/core'
import { dateTimeKey } from '../lib/date-time.js'
import { ensureFixedTag } from './recurring.js'
import {
  computeNextTrigger,
  loadHolidayMap,
  parseScheduleRule,
  type HolidayMap,
  type ScheduleInput,
} from './recurring-schedule.js'

/** 总尝试次数上限：首次 + 3 次自动重试 */
export const RECURRING_MAX_ATTEMPTS = 4
/** 失败后的退避时间（分钟）：第 1/2/3 次重试前分别等待 1/5/15 分钟 */
export const RECURRING_RETRY_DELAYS_MINUTES = [1, 5, 15]

export interface RecurringTickStats {
  due: number
  retried: number
  generated: number
  failed: number
}

export function scheduleInputOf(rt: {
  scheduleRule?: string | null
  cron: string
  holidayPolicy?: string | null
}): ScheduleInput {
  return {
    rule: parseScheduleRule(rt.scheduleRule),
    cron: rt.cron,
    holidayPolicy: rt.holidayPolicy || 'NONE',
  }
}

/** 计算某条固定收支在 from 之后的下一次实际触发时间 */
export function nextGenerateAtFor(
  rt: { scheduleRule?: string | null; cron: string; holidayPolicy?: string | null },
  from: Date = new Date(),
  holidays?: HolidayMap,
): Date | null {
  return computeNextTrigger(scheduleInputOf(rt), from, holidays)
}

function parseTags(raw: string | null | undefined): string[] {
  try {
    const parsed = JSON.parse(raw || '[]')
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : []
  } catch {
    return []
  }
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function retryDelayMinutes(attempt: number): number | null {
  if (attempt >= RECURRING_MAX_ATTEMPTS) return null
  return RECURRING_RETRY_DELAYS_MINUTES[attempt - 1] ?? null
}

interface AttemptResult {
  alreadyDone: boolean
  failed: boolean
  generated: boolean
}

/**
 * 尝试为某条固定收支的某个应执行周期生成流水（事务 + 幂等 + 失败记录/重试安排）。
 * - 幂等键：@@unique([recurringTransactionId, scheduledFor])
 * - 成功后：写 RecurringExecution SUCCESS + recordId，并在同一事务内完成流水/还款计划更新
 * - 失败后：写/更新 RecurringExecution FAILED，按 1/5/15 分钟安排 nextRetryAt；耗尽后清空 nextRetryAt
 */
async function attemptOccurrence(
  rt: any,
  scheduledFor: Date,
  existingExec: any | null,
  client: any,
  now: Date,
  _holidays: HolidayMap,
  planOverride?: any,
): Promise<AttemptResult> {
  const isLoan = rt.recurringType === 'LOAN'
  let plan: any = null
  if (isLoan) {
    plan = planOverride ?? await client.repaymentPlan.findFirst({
      where: { recurringTransactionId: rt.id, dueDate: scheduledFor },
    })
    if (!plan) throw new Error('还款计划不存在')
    if (plan.status === 'GENERATED') {
      return { alreadyDone: true, failed: false, generated: false }
    }
  }

  const attempt = (existingExec?.attempt ?? 0) + 1
  const startedAt = new Date()
  try {
    const result = await client.$transaction(async (tx: any) => {
      const current = await tx.recurringExecution.findUnique({
        where: {
          recurringTransactionId_scheduledFor: {
            recurringTransactionId: rt.id,
            scheduledFor,
          },
        },
      })
      if (current?.status === 'SUCCESS') {
        return { alreadyDone: true, recordId: current.recordId as string | null }
      }

      const tags = ensureFixedTag(parseTags(rt.tags))
      let recordId: string
      if (isLoan) {
        const baseRemark = rt.remark || ''
        const remark = `${baseRemark}\n本金: ${plan.principal.toFixed(2)} | 利息: ${plan.interest.toFixed(2)}`.trim()
        const record = await tx.record.create({
          data: {
            accountBookId: rt.accountBookId,
            type: normalizeRecordType(rt.type),
            amount: plan.totalPayment,
            date: plan.dueDate,
            remark,
            tags: JSON.stringify(tags),
            accountId: rt.accountId,
            categoryCode: rt.categoryCode,
            payer: rt.payer,
            ownerId: rt.ownerId,
          },
        })
        recordId = record.id
        await tx.repaymentPlan.update({
          where: { id: plan.id },
          data: { status: 'GENERATED', generatedRecordId: record.id },
        })
      } else {
        const isTransfer = rt.type === 'TRANSFER'
        const record = await tx.record.create({
          data: {
            accountBookId: rt.accountBookId,
            type: normalizeRecordType(rt.type),
            amount: rt.amount,
            date: scheduledFor,
            remark: rt.remark || undefined,
            tags: JSON.stringify(tags),
            accountId: rt.accountId,
            fromAccountId: isTransfer ? rt.accountId : undefined,
            toAccountId: isTransfer ? rt.toAccountId : undefined,
            categoryCode: rt.categoryCode,
            payer: rt.payer,
            ownerId: rt.ownerId,
          },
        })
        recordId = record.id
      }

      const finishedAt = new Date()
      const executionData = {
        status: 'SUCCESS',
        attempt,
        error: null,
        recordId,
        nextRetryAt: null,
        startedAt,
        finishedAt,
      }
      await tx.recurringExecution.upsert({
        where: {
          recurringTransactionId_scheduledFor: {
            recurringTransactionId: rt.id,
            scheduledFor,
          },
        },
        create: {
          recurringTransactionId: rt.id,
          scheduledFor,
          ...executionData,
        },
        update: executionData,
      })
      await tx.recurringTransaction.update({
        where: { id: rt.id },
        data: {
          lastGeneratedAt: finishedAt,
          ...(isLoan ? { loanRemainingAmount: plan.remainingPrincipal } : {}),
        },
      })
      return { alreadyDone: false, recordId }
    })

    if (result.alreadyDone) return { alreadyDone: true, failed: false, generated: false }
    return { alreadyDone: false, failed: false, generated: true }
  } catch (e) {
    const finishedAt = new Date()
    const nextRetryAt = retryDelayMinutes(attempt) !== null
      ? new Date(now.getTime() + retryDelayMinutes(attempt)! * 60000)
      : null
    const errText = errorMessage(e)
    try {
      const failureData = {
        status: 'FAILED',
        attempt,
        error: errText,
        recordId: null,
        nextRetryAt,
        startedAt,
        finishedAt,
      }
      await client.recurringExecution.upsert({
        where: {
          recurringTransactionId_scheduledFor: {
            recurringTransactionId: rt.id,
            scheduledFor,
          },
        },
        create: {
          recurringTransactionId: rt.id,
          scheduledFor,
          ...failureData,
        },
        update: failureData,
      })
      // 贷款：重试耗尽后把该期标记为 FAILED，避免阻塞后续期数
      if (isLoan && nextRetryAt === null && plan && plan.status !== 'GENERATED') {
        await client.repaymentPlan.update({
          where: { id: plan.id },
          data: { status: 'FAILED' },
        })
      }
    } catch (recordErr) {
      console.error(`[Recurring] 记录失败状态出错(${rt.id} @ ${dateTimeKey(scheduledFor)}):`, recordErr)
    }
    console.error(`[Recurring] 生成失败(${rt.id} @ ${dateTimeKey(scheduledFor)} 第 ${attempt} 次):`, errText)
    return { alreadyDone: false, failed: true, generated: false }
  }
}

async function processDueItem(
  rt: any,
  client: any,
  now: Date,
  holidays: HolidayMap,
): Promise<{ generated: boolean; failed: boolean }> {
  const isLoan = rt.recurringType === 'LOAN'
  if (isLoan) {
    const plan = await client.repaymentPlan.findFirst({
      where: {
        recurringTransactionId: rt.id,
        status: 'PENDING',
        dueDate: { lte: now },
      },
      orderBy: { period: 'asc' },
    })
    if (!plan) return { generated: false, failed: false }
    const scheduledFor = new Date(plan.dueDate)
    const existing = await client.recurringExecution.findUnique({
      where: {
        recurringTransactionId_scheduledFor: {
          recurringTransactionId: rt.id,
          scheduledFor,
        },
      },
    })
    // 已有成功记录：幂等跳过；失败记录交由重试循环处理（耗尽时计划已标 FAILED）
    if (existing) return { generated: false, failed: false }
    const res = await attemptOccurrence(rt, scheduledFor, null, client, now, holidays, plan)
    return { generated: res.generated, failed: res.failed }
  }

  const scheduledFor = rt.nextGenerateAt ? new Date(rt.nextGenerateAt) : now
  const existing = await client.recurringExecution.findUnique({
    where: {
      recurringTransactionId_scheduledFor: {
        recurringTransactionId: rt.id,
        scheduledFor,
      },
    },
  })
  if (existing) return { generated: false, failed: false }
  const res = await attemptOccurrence(rt, scheduledFor, null, client, now, holidays)
  return { generated: res.generated, failed: res.failed }
}

/**
 * 固定收支引擎 tick：
 * 1. 处理到期的固定收支/贷款（逐条隔离，单条失败不影响其他条目）
 * 2. 推进各条目 nextGenerateAt（无论成功失败都推进主调度，失败通过执行记录按退避重试）
 * 3. 处理到期的失败重试记录
 */
export async function runRecurringTick(
  client: any = prisma,
  nowInput: Date = new Date(),
): Promise<RecurringTickStats> {
  const now = nowInput
  const holidays = await loadHolidayMap(client)
  const stats: RecurringTickStats = { due: 0, retried: 0, generated: 0, failed: 0 }

  const due = await client.recurringTransaction.findMany({
    where: { active: true, nextGenerateAt: { lte: now } },
  })
  stats.due = due.length

  for (const rt of due) {
    try {
      const result = await processDueItem(rt, client, now, holidays)
      if (result.generated) stats.generated++
      if (result.failed) stats.failed++
      const next = nextGenerateAtFor(rt, now, holidays)
      await client.recurringTransaction.update({
        where: { id: rt.id },
        data: { nextGenerateAt: next },
      })
    } catch (e) {
      stats.failed++
      console.error(`[Recurring] 处理到期条目失败(${rt.id}):`, e)
    }
  }

  const retries = await client.recurringExecution.findMany({
    where: {
      status: 'FAILED',
      nextRetryAt: { not: null, lte: now },
    },
    include: { recurringTransaction: true },
    orderBy: { nextRetryAt: 'asc' },
  })

  for (const exec of retries) {
    const rt = exec.recurringTransaction
    if (!rt || !rt.active) continue
    stats.retried++
    try {
      const res = await attemptOccurrence(rt, new Date(exec.scheduledFor), exec, client, now, holidays)
      if (res.generated) stats.generated++
      if (res.failed) stats.failed++
    } catch (e) {
      stats.failed++
      console.error(`[Recurring] 重试失败(${exec.id}):`, e)
    }
  }

  return stats
}

/** 手动重试某条执行记录（允许对已耗尽重试的记录再试一次） */
export async function retryRecurringExecution(
  executionId: string,
  client: any = prisma,
): Promise<any> {
  const exec = await client.recurringExecution.findUnique({
    where: { id: executionId },
    include: { recurringTransaction: true },
  })
  if (!exec) throw Object.assign(new Error('执行记录不存在'), { statusCode: 404 })
  if (exec.status === 'SUCCESS') {
    throw Object.assign(new Error('该周期已成功生成，无需重试'), { statusCode: 409 })
  }
  const rt = exec.recurringTransaction
  if (!rt) throw Object.assign(new Error('固定收支不存在'), { statusCode: 404 })
  const holidays = await loadHolidayMap(client)
  await attemptOccurrence(rt, new Date(exec.scheduledFor), exec, client, new Date(), holidays)
  return client.recurringExecution.findUnique({ where: { id: executionId } })
}

/** 查询某条固定收支的执行历史 */
export async function listRecurringExecutions(
  recurringId: string,
  limit = 20,
  client: any = prisma,
): Promise<any[]> {
  const safeLimit = Math.min(100, Math.max(1, limit))
  return client.recurringExecution.findMany({
    where: { recurringTransactionId: recurringId },
    orderBy: [{ scheduledFor: 'desc' }, { createdAt: 'desc' }],
    take: safeLimit,
  })
}
