import type {FastifyInstance} from 'fastify'
import {prisma} from '../app.js'
import {authenticate, assertIsMember} from '../middleware/auth.js'
import {z} from 'zod'
import {zSchema} from '../lib/schema-helpers.js'
import {
  createRecurringSchema,
  listRecurringSchema,
  schedulePreviewSchema,
  updateRecurringSchema,
} from '../schemas/recurring.js'
import {normalizeRecordType} from '@homibook/core'
import {
  calcEqualInstallment,
  ensureFixedTag,
  generateEqualInstallmentPlan,
  generateEqualPrincipalPlan,
} from '../services/recurring.js'
import {
  getNextOccurrences,
  loadHolidayMap,
  normalizeScheduleRule,
  parseScheduleRule,
  ruleToCron,
  serializeScheduleRule,
} from '../services/recurring-schedule.js'
import {
  listRecurringExecutions,
  nextGenerateAtFor,
  retryRecurringExecution,
} from '../services/recurring-engine.js'
import {
  adjustLoanPendingPlanDays,
  recalculateLoanForRateChange,
} from '../services/recurring-loan.js'
import type { RecurringScheduleRule } from '@homibook/core'

function parseCronLoanDay(cron?: string | null): number | null {
  if (!cron) return null
  const m = /^0\s+0\s+(\d{1,2})\s+\*\s+\*$/.exec(cron.trim())
  if (!m) return null
  const day = Number(m[1])
  return day >= 1 && day <= 31 ? day : null
}

/**
 * Fastify 默认 AJV 开启 removeAdditional=true：oneOf 各分支的 additionalProperties:false
 * 会在校验首个分支时把其它分支字段删掉，导致判别联合永远校验失败。
 * 这里仅去掉 scheduleRule 子树里的 additionalProperties（严格校验仍由 Zod safeParse 兜底）。
 */
function recurringBodySchema(schema: z.ZodType) {
  const json = zSchema(schema) as any
  const scheduleRule = json?.properties?.scheduleRule
  const relax = (node: any) => {
    if (!node || typeof node !== 'object') return
    if (Array.isArray(node)) {
      node.forEach(relax)
      return
    }
    if (node.additionalProperties === false) delete node.additionalProperties
    for (const key of ['oneOf', 'anyOf']) {
      if (Array.isArray(node[key])) node[key].forEach(relax)
    }
  }
  if (scheduleRule) relax(scheduleRule)
  return json
}

function serializeExecution(e: any) {
  return {
    ...e,
    scheduledFor: new Date(e.scheduledFor).toISOString(),
    nextRetryAt: e.nextRetryAt ? new Date(e.nextRetryAt).toISOString() : null,
    startedAt: e.startedAt ? new Date(e.startedAt).toISOString() : null,
    finishedAt: e.finishedAt ? new Date(e.finishedAt).toISOString() : null,
    createdAt: new Date(e.createdAt).toISOString(),
    updatedAt: new Date(e.updatedAt).toISOString(),
  }
}

export async function recurringRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // 列表
  app.get('/', {
    schema: {
      tags: ['固定收支'],
      summary: '获取固定收支/贷款列表',
      querystring: zSchema(listRecurringSchema),
    },
    config: {
      swaggerResponse: {
        200: {
          type: 'array',
          description: '固定收支列表',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '记录ID' },
              accountBookId: { type: 'string', description: '所属账本ID' },
              name: { type: 'string', description: '名称' },
              type: { type: 'string', description: '类型' },
              amount: { type: 'number', description: '金额' },
              remark: { type: 'string', description: '备注' },
              tags: { type: 'array', items: { type: 'string' }, description: '标签' },
              accountId: { type: 'string', description: '账户ID' },
              toAccountId: { type: 'string', description: '目标账户ID' },
              categoryCode: { type: 'string', description: '分类编码' },
              payer: { type: 'string', description: '交易方' },
              ownerId: { type: 'string', description: '归属人ID' },
              cron: { type: 'string', description: '触发时间（cron表达式）' },
              active: { type: 'boolean', description: '是否启用' },
              recurringType: { type: 'string', description: '周期类型' },
              loanTotalAmount: { type: 'number', description: '贷款总额' },
              loanRemainingAmount: { type: 'number', description: '贷款剩余金额' },
              loanInterestRate: { type: 'number', description: '贷款利率' },
              loanInterestMethod: { type: 'string', description: '贷款计息方式' },
              loanStartDate: { type: 'string', description: '贷款开始日期' },
              loanTermMonths: { type: 'number', description: '贷款期数（月）' },
              loanMonthlyPayment: { type: 'number', description: '月还款额' },
              nextGenerateAt: { type: 'string', description: '下次生成时间' },
              lastGeneratedAt: { type: 'string', description: '上次生成时间' },
              account: { type: 'object', description: '账户信息', properties: { id: { type: 'string', description: '账户ID' }, name: { type: 'string', description: '账户名称' }, type: { type: 'string', description: '账户类型' } } },
              toAccount: { type: 'object', description: '目标账户信息', properties: { id: { type: 'string', description: '账户ID' }, name: { type: 'string', description: '账户名称' }, type: { type: 'string', description: '账户类型' } } },
              owner: { type: 'object', description: '归属人信息', properties: { id: { type: 'string', description: '用户ID' }, nickname: { type: 'string', description: '昵称' }, email: { type: 'string', description: '邮箱' } } },
              repaymentPlans: { type: 'array', description: '还款计划列表', items: { type: 'object' } },
              createdAt: { type: 'string', description: '创建时间' },
              updatedAt: { type: 'string', description: '更新时间' },
            },
          },
        },
      },
    },
  }, async (req) => {
    const parsed = listRecurringSchema.safeParse(req.query)
    if (!parsed.success) throw Object.assign(new Error('参数错误'), { statusCode: 400 })

    const { bookId } = parsed.data
    const userId = (req as any).user.id as string
    await assertIsMember(bookId, userId)

    const list = await prisma.recurringTransaction.findMany({
      where: { accountBookId: bookId },
      orderBy: [{ active: 'desc' }, { createdAt: 'desc' }],
      include: {
        account: { select: { id: true, name: true, type: true } },
        toAccount: { select: { id: true, name: true, type: true } },
        owner: { select: { id: true, nickname: true, email: true } },
        repaymentPlans: { orderBy: { period: 'asc' } },
      },
    })

    const holidays = await loadHolidayMap(prisma)
    const now = new Date()
    return list.map((r: { tags: string; nextGenerateAt: any; active: any; cron: string; scheduleRule: any; holidayPolicy: any }) => ({
      ...r,
      tags: JSON.parse(r.tags),
      scheduleRule: parseScheduleRule(r.scheduleRule),
      holidayPolicy: r.holidayPolicy || 'NONE',
      nextGenerateAt: r.nextGenerateAt || (r.active ? nextGenerateAtFor(r, now, holidays) : null),
    }))
  })

  // 计算贷款预览
  app.post('/loan-preview', {
    schema: {
      tags: ['固定收支'],
      summary: '贷款计算预览',
      body: zSchema(z.object({
        total: z.number().positive(),
        annualRate: z.number().min(0),
        months: z.number().int().min(1),
        startDate: z.string(),
        method: z.enum(['EQUAL_INSTALLMENT', 'EQUAL_PRINCIPAL']),
      })),
    },
  }, async (req) => {
    const { total, annualRate, months, startDate, method } = req.body as {
      total: number
      annualRate: number
      months: number
      startDate: string
      method: string
    }

    if (!total || !months || !startDate || !method) {
      throw Object.assign(new Error('缺少参数'), { statusCode: 400 })
    }

    const start = new Date(startDate)
    const calc = calcEqualInstallment(total, annualRate, months)
    const plan = method === 'EQUAL_PRINCIPAL'
      ? generateEqualPrincipalPlan(total, annualRate, months, start)
      : generateEqualInstallmentPlan(total, annualRate, months, start)

    return {
      monthlyPayment: calc.monthlyPayment,
      totalPayment: calc.totalPayment,
      totalInterest: calc.totalInterest,
      plan,
    }
  })

  // 执行历史
  app.get('/:id/executions', {
    schema: {
      tags: ['固定收支'],
      summary: '获取固定收支执行历史',
      params: zSchema(z.object({ id: z.string() })),
      querystring: zSchema(z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) })),
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const rt = await prisma.recurringTransaction.findUnique({ where: { id } })
    if (!rt) return reply.status(404).send({ message: '记录不存在' })
    await assertIsMember(rt.accountBookId, (req as any).user.id as string)
    const parsedQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20) }).safeParse(req.query)
    const limit = parsedQuery.success ? parsedQuery.data.limit : 20
    const rows = await listRecurringExecutions(id, limit, prisma)
    return rows.map((e: any) => ({
      ...e,
      scheduledFor: new Date(e.scheduledFor).toISOString(),
      nextRetryAt: e.nextRetryAt ? new Date(e.nextRetryAt).toISOString() : null,
      startedAt: e.startedAt ? new Date(e.startedAt).toISOString() : null,
      finishedAt: e.finishedAt ? new Date(e.finishedAt).toISOString() : null,
      createdAt: new Date(e.createdAt).toISOString(),
      updatedAt: new Date(e.updatedAt).toISOString(),
    }))
  })

  // 手动重试某条执行记录
  app.post('/executions/:executionId/retry', {
    schema: {
      tags: ['固定收支'],
      summary: '重试固定收支执行记录',
      params: zSchema(z.object({ executionId: z.string() })),
    },
  }, async (req, reply) => {
    const { executionId } = req.params as { executionId: string }
    const exec = await prisma.recurringExecution.findUnique({
      where: { id: executionId },
      include: { recurringTransaction: { select: { accountBookId: true } } },
    })
    if (!exec) return reply.status(404).send({ message: '执行记录不存在' })
    await assertIsMember(exec.recurringTransaction.accountBookId, (req as any).user.id as string)
    const updated = await retryRecurringExecution(executionId, prisma)
    if (!updated) return null
    return {
      ...updated,
      scheduledFor: new Date(updated.scheduledFor).toISOString(),
      nextRetryAt: updated.nextRetryAt ? new Date(updated.nextRetryAt).toISOString() : null,
      startedAt: updated.startedAt ? new Date(updated.startedAt).toISOString() : null,
      finishedAt: updated.finishedAt ? new Date(updated.finishedAt).toISOString() : null,
      createdAt: new Date(updated.createdAt).toISOString(),
      updatedAt: new Date(updated.updatedAt).toISOString(),
    }
  })

  // 预览周期规则未来 10 次执行时间（用于自定义 Cron 编辑）
  app.post('/schedule-preview', {
    schema: {
      tags: ['固定收支'],
      summary: '预览周期规则最近 10 次执行时间',
      body: recurringBodySchema(schedulePreviewSchema),
    },
  }, async (req, reply) => {
    const parsed = schedulePreviewSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.status(400).send({ message: parsed.error.issues[0].message })
    }
    const data = parsed.data
    let rule = data.scheduleRule ?? null
    if (rule) rule = normalizeScheduleRule(rule)
    const cronExpr = rule ? ruleToCron(rule) : (data.cron || '').trim()
    if (!cronExpr) return reply.status(400).send({ message: '请填写 Cron 表达式' })
    const holidays = await loadHolidayMap(prisma)
    const times = getNextOccurrences(
      { rule, cron: cronExpr, holidayPolicy: data.holidayPolicy || 'NONE' },
      new Date(),
      10,
      holidays,
    )
    if (times.length === 0) return reply.status(400).send({ message: 'Cron 表达式无效' })
    return { times: times.map((d) => d.toISOString()) }
  })

  // 获取还款计划
  app.get('/:id/plan', {
    schema: {
      tags: ['固定收支'],
      summary: '获取还款计划',
      params: zSchema(z.object({ id: z.string() })),
    },
    config: {
      swaggerResponse: {
        200: {
          type: 'array',
          description: '还款计划列表',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '计划ID' },
              recurringTransactionId: { type: 'string', description: '所属固定收支ID' },
              period: { type: 'number', description: '期数' },
              dueDate: { type: 'string', description: '应还日期' },
              totalPayment: { type: 'number', description: '应还总额' },
              principal: { type: 'number', description: '本金' },
              interest: { type: 'number', description: '利息' },
              remainingPrincipal: { type: 'number', description: '剩余本金' },
              status: { type: 'string', description: '状态' },
              generatedRecordId: { type: 'string', description: '已生成流水ID' },
              createdAt: { type: 'string', description: '创建时间' },
            },
          },
        },
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string }

    const rt = await prisma.recurringTransaction.findUnique({ where: { id } })
    if (!rt) return reply.status(404).send({ message: '记录不存在' })

    const userId = (req as any).user.id as string
    await assertIsMember(rt.accountBookId, userId)

    return prisma.repaymentPlan.findMany({
      where: {recurringTransactionId: id},
      orderBy: {period: 'asc'},
    });
  })

  // 详情
  app.get('/:id', {
    schema: {
      tags: ['固定收支'],
      summary: '获取固定收支详情',
      params: zSchema(z.object({ id: z.string() })),
    },
    config: {
      swaggerResponse: {
        200: {
          type: 'object',
          description: '固定收支详情',
          properties: {
            id: { type: 'string', description: '记录ID' },
            accountBookId: { type: 'string', description: '所属账本ID' },
            name: { type: 'string', description: '名称' },
            type: { type: 'string', description: '类型' },
            amount: { type: 'number', description: '金额' },
            remark: { type: 'string', description: '备注' },
            tags: { type: 'array', items: { type: 'string' }, description: '标签' },
            accountId: { type: 'string', description: '账户ID' },
            toAccountId: { type: 'string', description: '目标账户ID' },
            categoryCode: { type: 'string', description: '分类编码' },
            payer: { type: 'string', description: '交易方' },
            ownerId: { type: 'string', description: '归属人ID' },
            cron: { type: 'string', description: '触发时间（cron表达式）' },
            active: { type: 'boolean', description: '是否启用' },
            recurringType: { type: 'string', description: '周期类型' },
            loanTotalAmount: { type: 'number', description: '贷款总额' },
            loanRemainingAmount: { type: 'number', description: '贷款剩余金额' },
            loanInterestRate: { type: 'number', description: '贷款利率' },
            loanInterestMethod: { type: 'string', description: '贷款计息方式' },
            loanStartDate: { type: 'string', description: '贷款开始日期' },
            loanTermMonths: { type: 'number', description: '贷款期数（月）' },
            loanMonthlyPayment: { type: 'number', description: '月还款额' },
            nextGenerateAt: { type: 'string', description: '下次生成时间' },
            lastGeneratedAt: { type: 'string', description: '上次生成时间' },
            account: { type: 'object', description: '账户信息', properties: { id: { type: 'string', description: '账户ID' }, name: { type: 'string', description: '账户名称' }, type: { type: 'string', description: '账户类型' } } },
            toAccount: { type: 'object', description: '目标账户信息', properties: { id: { type: 'string', description: '账户ID' }, name: { type: 'string', description: '账户名称' }, type: { type: 'string', description: '账户类型' } } },
            owner: { type: 'object', description: '归属人信息', properties: { id: { type: 'string', description: '用户ID' }, nickname: { type: 'string', description: '昵称' }, email: { type: 'string', description: '邮箱' } } },
            repaymentPlans: { type: 'array', description: '还款计划列表', items: { type: 'object' } },
            createdAt: { type: 'string', description: '创建时间' },
            updatedAt: { type: 'string', description: '更新时间' },
          },
        },
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string }

    const rt = await prisma.recurringTransaction.findUnique({
      where: { id },
      include: {
        account: { select: { id: true, name: true, type: true } },
        toAccount: { select: { id: true, name: true, type: true } },
        owner: { select: { id: true, nickname: true, email: true } },
        repaymentPlans: { orderBy: { period: 'asc' } },
      },
    })
    if (!rt) return reply.status(404).send({ message: '记录不存在' })

    const userId = (req as any).user.id as string
    await assertIsMember(rt.accountBookId, userId)

    const executions = (await listRecurringExecutions(id, 20, prisma)).map(serializeExecution)
    return {
      ...rt,
      tags: JSON.parse(rt.tags),
      scheduleRule: parseScheduleRule(rt.scheduleRule),
      holidayPolicy: rt.holidayPolicy || 'NONE',
      executions,
    }
  })

  // 创建
  app.post('/', {
    schema: {
      tags: ['固定收支'],
      summary: '创建固定收支或贷款',
      body: recurringBodySchema(createRecurringSchema),
    },
  }, async (req, reply) => {
    const parsed = createRecurringSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.status(400).send({ message: parsed.error.issues[0].message })
    }
    const data = parsed.data
    const userId = (req as any).user.id as string
    await assertIsMember(data.accountBookId, userId)

    const tags = ensureFixedTag(data.tags || [])
    let monthlyPayment = data.amount
    let finalType = data.type
    let finalAmount = data.amount

    // 周期规则：结构化规则优先，旧 cron 兼容
    let scheduleRule: RecurringScheduleRule | null = data.scheduleRule ?? null
    if (scheduleRule) scheduleRule = normalizeScheduleRule(scheduleRule)
    const cronExpr = scheduleRule ? ruleToCron(scheduleRule) : (data.cron || '')
    if (!cronExpr) return reply.status(400).send({ message: '请设置触发时间' })
    const holidays = await loadHolidayMap(prisma)
    const nextGenerate = nextGenerateAtFor({
      scheduleRule: scheduleRule ? serializeScheduleRule(scheduleRule) : null,
      cron: cronExpr,
      holidayPolicy: data.holidayPolicy,
    }, new Date(), holidays)

    // 贷款类型：固定支出，金额自动计算
    if (data.recurringType === 'LOAN') {
      finalType = 'EXPENSE'
      const calc = calcEqualInstallment(
        data.loanTotalAmount!,
        data.loanInterestRate!,
        data.loanTermMonths!,
      )
      monthlyPayment = calc.monthlyPayment
      finalAmount = monthlyPayment
    }

    const rt = await prisma.recurringTransaction.create({
      data: {
        accountBookId: data.accountBookId,
        name: data.name,
        type: finalType,
        amount: finalAmount,
        remark: data.remark,
        tags: JSON.stringify(tags),
        accountId: data.accountId,
        toAccountId: data.toAccountId,
        categoryCode: data.categoryCode,
        payer: data.payer,
        ownerId: data.ownerId || userId,
        cron: cronExpr,
        scheduleRule: scheduleRule ? serializeScheduleRule(scheduleRule) : null,
        holidayPolicy: data.holidayPolicy,
        active: data.active,
        recurringType: data.recurringType,
        loanTotalAmount: data.loanTotalAmount,
        loanRemainingAmount: data.loanTotalAmount,
        loanInterestRate: data.loanInterestRate,
        loanInterestMethod: data.loanInterestMethod,
        loanStartDate: data.loanStartDate ? new Date(data.loanStartDate) : null,
        loanTermMonths: data.loanTermMonths,
        loanMonthlyPayment: data.recurringType === 'LOAN' ? monthlyPayment : null,
        nextGenerateAt: nextGenerate,
      },
      include: {
        account: { select: { id: true, name: true, type: true } },
        toAccount: { select: { id: true, name: true, type: true } },
        owner: { select: { id: true, nickname: true, email: true } },
      },
    })

    // 贷款类型：生成还款计划
    if (data.recurringType === 'LOAN') {
      const startDate = new Date(data.loanStartDate!)
      const plan = data.loanInterestMethod === 'EQUAL_PRINCIPAL'
        ? generateEqualPrincipalPlan(data.loanTotalAmount!, data.loanInterestRate!, data.loanTermMonths!, startDate)
        : generateEqualInstallmentPlan(data.loanTotalAmount!, data.loanInterestRate!, data.loanTermMonths!, startDate)

      const now = new Date()

      const planData = plan.map((p) => {
        const isPastDue = p.dueDate <= now
        let status: string = 'PENDING'
        if (isPastDue && data.generateAll) {
          status = 'PENDING' // will be generated below
        }
        return {
          recurringTransactionId: rt.id,
          period: p.period,
          dueDate: p.dueDate,
          totalPayment: p.totalPayment,
          principal: p.principal,
          interest: p.interest,
          remainingPrincipal: p.remainingPrincipal,
          status,
        }
      })

      await prisma.repaymentPlan.createMany({ data: planData })

      // 全部生成：立即为已到期的计划创建流水记录
      if (data.generateAll) {
        const pastDuePlans = planData.filter((p) => p.dueDate <= now)
        if (pastDuePlans.length > 0) {
          const createdPlans = await prisma.repaymentPlan.findMany({
            where: { recurringTransactionId: rt.id, period: { in: pastDuePlans.map(p => p.period) } },
            orderBy: { period: 'asc' },
          })

          for (const pp of createdPlans) {
            const tags = ensureFixedTag(JSON.parse(rt.tags))
            const record = await prisma.record.create({
              data: {
                accountBookId: rt.accountBookId,
                // 归一化:固定收支若为历史脏数据,生成的流水也不应继承非法类型
                type: normalizeRecordType(rt.type),
                amount: pp.totalPayment,
                date: pp.dueDate,
                remark: `${rt.remark || '还款'}\n本金: ${pp.principal.toFixed(2)} | 利息: ${pp.interest.toFixed(2)}`.trim(),
                tags: JSON.stringify(tags),
                accountId: rt.accountId,
                categoryCode: rt.categoryCode,
                payer: rt.payer,
                ownerId: rt.ownerId,
              },
            })

            await prisma.repaymentPlan.update({
              where: { id: pp.id },
              data: { status: 'GENERATED', generatedRecordId: record.id },
            })
            await prisma.recurringExecution.upsert({
              where: {
                recurringTransactionId_scheduledFor: {
                  recurringTransactionId: rt.id,
                  scheduledFor: pp.dueDate,
                },
              },
              create: {
                recurringTransactionId: rt.id,
                scheduledFor: pp.dueDate,
                status: 'SUCCESS',
                attempt: 1,
                recordId: record.id,
                startedAt: now,
                finishedAt: now,
              },
              update: {
                status: 'SUCCESS',
                attempt: 1,
                error: null,
                recordId: record.id,
                nextRetryAt: null,
                finishedAt: now,
              },
            })
          }

          // 更新剩余本金为最后已生成期的剩余本金
          const lastCreated = createdPlans[createdPlans.length - 1]
          await prisma.recurringTransaction.update({
            where: { id: rt.id },
            data: {
              loanRemainingAmount: lastCreated.remainingPrincipal,
              lastGeneratedAt: now,
              nextGenerateAt: nextGenerate,
            },
          })
        }
      }
    }

    return { ...rt, tags, scheduleRule }
  })

  // 更新
  app.patch('/:id', {
    schema: {
      tags: ['固定收支'],
      summary: '更新固定收支',
      body: recurringBodySchema(updateRecurringSchema),
      params: zSchema(z.object({ id: z.string() })),
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const parsed = updateRecurringSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.status(400).send({ message: parsed.error.issues[0].message })
    }

    const existing = await prisma.recurringTransaction.findUnique({ where: { id } })
    if (!existing) return reply.status(404).send({ message: '记录不存在' })

    const userId = (req as any).user.id as string
    await assertIsMember(existing.accountBookId, userId)

    const data = parsed.data as any
    if (data.tags) data.tags = JSON.stringify(ensureFixedTag(data.tags))
    delete data.loanRemark

    const holidays = await loadHolidayMap(prisma)
    const now = new Date()

    // 调度规则：结构化规则优先；只传 cron 时清除旧的结构化规则
    const existingRule = parseScheduleRule(existing.scheduleRule)
    let nextRule: RecurringScheduleRule | null = existingRule
    if (data.scheduleRule !== undefined) {
      if (data.scheduleRule === null) {
        nextRule = null
        data.scheduleRule = null
        if (data.cron === undefined) data.cron = existing.cron
      } else {
        nextRule = normalizeScheduleRule(data.scheduleRule as RecurringScheduleRule)
        data.scheduleRule = serializeScheduleRule(nextRule)
        data.cron = ruleToCron(nextRule)
      }
    } else if (data.cron !== undefined) {
      nextRule = null
      data.scheduleRule = null
    }
    const resultingCron: string = data.cron !== undefined ? data.cron : existing.cron
    const resultingPolicy: string = data.holidayPolicy !== undefined
      ? data.holidayPolicy
      : (existing.holidayPolicy || 'NONE')
    const existingRuleSerialized = existingRule ? JSON.stringify(existingRule) : null
    const resultingRuleSerialized = nextRule ? JSON.stringify(nextRule) : null
    const scheduleChanged = resultingRuleSerialized !== existingRuleSerialized
      || resultingCron !== existing.cron
      || resultingPolicy !== (existing.holidayPolicy || 'NONE')
    if (scheduleChanged || (data.active === true && !existing.active)) {
      data.nextGenerateAt = nextGenerateAtFor({
        scheduleRule: nextRule ? serializeScheduleRule(nextRule) : null,
        cron: resultingCron,
        holidayPolicy: resultingPolicy,
      }, now, holidays)
    }

    // 贷款编辑：改利率时保留已生成期、重算未生成期；改还款日同步未生成期应还日期
    const isLoan = existing.recurringType === 'LOAN'
    const newRate = data.loanInterestRate !== undefined ? Number(data.loanInterestRate) : null
    const rateChanged = isLoan && newRate !== null && newRate !== existing.loanInterestRate
    const newLoanDay = isLoan && data.cron !== undefined ? parseCronLoanDay(data.cron) : null
    const include = {
      account: { select: { id: true, name: true, type: true } },
      toAccount: { select: { id: true, name: true, type: true } },
      owner: { select: { id: true, nickname: true, email: true } },
      repaymentPlans: { orderBy: { period: 'asc' as const } },
    }

    let updated
    if (isLoan && (rateChanged || (newLoanDay !== null && data.cron !== undefined))) {
      updated = await prisma.$transaction(async (tx) => {
        let extra: Record<string, unknown> = {}
        if (rateChanged) {
          extra = await recalculateLoanForRateChange(tx, existing, newRate!, newLoanDay)
        } else if (newLoanDay !== null) {
          await adjustLoanPendingPlanDays(tx, id, newLoanDay)
        }
        return tx.recurringTransaction.update({
          where: { id },
          data: { ...data, ...extra },
          include,
        })
      })
    } else {
      updated = await prisma.recurringTransaction.update({
        where: { id },
        data,
        include,
      })
    }

    return {
      ...updated,
      tags: JSON.parse(updated.tags),
      scheduleRule: parseScheduleRule(updated.scheduleRule),
      holidayPolicy: updated.holidayPolicy || 'NONE',
      executions: (await listRecurringExecutions(id, 20, prisma)).map(serializeExecution),
    }
  })

  // 删除
  app.delete('/:id', {
    schema: {
      tags: ['固定收支'],
      summary: '删除固定收支',
      params: zSchema(z.object({ id: z.string() })),
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string }

    const existing = await prisma.recurringTransaction.findUnique({ where: { id } })
    if (!existing) return reply.status(404).send({ message: '记录不存在' })

    const userId = (req as any).user.id as string
    await assertIsMember(existing.accountBookId, userId)

    await prisma.recurringTransaction.delete({ where: { id } })
    return { success: true }
  })

  // 切换启用/停用
  app.patch('/:id/toggle', {
    schema: {
      tags: ['固定收支'],
      summary: '切换启用/停用状态',
      params: zSchema(z.object({ id: z.string() })),
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string }

    const existing = await prisma.recurringTransaction.findUnique({ where: { id } })
    if (!existing) return reply.status(404).send({ message: '记录不存在' })

    const userId = (req as any).user.id as string
    await assertIsMember(existing.accountBookId, userId)

    const holidays = await loadHolidayMap(prisma)
    const nextWhenEnabled = nextGenerateAtFor(existing, new Date(), holidays)
    const updated = await prisma.recurringTransaction.update({
      where: { id },
      data: {
        active: !existing.active,
        nextGenerateAt: existing.active ? null : nextWhenEnabled,
      },
    })

    return { active: updated.active }
  })
}
