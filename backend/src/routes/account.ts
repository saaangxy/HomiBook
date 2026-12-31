import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { prisma } from '../app.js'
import { authenticate, assertIsMember } from '../middleware/auth.js'
import { zSchema } from '../lib/schema-helpers.js'
import {
  dayStartOf,
  parseDayStart,
  parseDayEnd,
  dateKey,
  monthKey,
} from '../lib/date-time.js'
import {
  createAccountSchema,
  updateAccountSchema,
  createAdjustmentSchema,
  balanceHistorySchema,
} from '../schemas/account.js'
import {
  assertCanManageAccount,
  assertAccountDeletable,
  sanitizeAccount,
  computeAccountBalance,
  refreshAccountBalance,
} from '../services/account.js'
import { balanceHistoryCache, BAL_HIST_TTL_MS } from '../services/cache.js'

// 保留导出以兼容现有引用
export { computeAccountBalance, refreshAccountBalance } from '../services/account.js'

export async function accountRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // 列出账本下所有账户
  app.get('/', {
    schema: {
      description: '获取账本下所有账户，含实时计算余额',
      tags: ['账户'],
      querystring: zSchema(z.object({ bookId: z.string() })),
    },
    config: {
      swaggerResponse: {
        200: {
          type: 'array',
          description: '账户列表',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '账户ID' },
              name: { type: 'string', description: '账户名称' },
              type: { type: 'string', description: '账户类型' },
              currency: { type: 'string', description: '货币代码' },
              initialBalance: { type: 'number', description: '初始余额' },
              balance: { type: 'number', description: '数据库余额' },
              balanceAt: { type: 'string', description: '余额时间' },
              accountNo: { type: 'string', description: '账号' },
              bankName: { type: 'string', description: '银行名称' },
              visibility: { type: 'string', description: '可见性' },
              status: { type: 'string', description: '状态' },
              accountBookId: { type: 'string', description: '所属账本ID' },
              ownerId: { type: 'string', description: '归属人ID' },
              computedBalance: { type: 'number', description: '实时计算余额' },
              ownerName: { type: 'string', description: '归属人名称' },
              createdAt: { type: 'string', description: '创建时间' },
              updatedAt: { type: 'string', description: '更新时间' },
            },
          },
        },
      },
    },
  }, async (req, reply) => {
    const { bookId } = req.query as { bookId?: string }
    if (!bookId) {
      return reply.status(400).send({ message: '缺少 bookId 参数' })
    }
    const userId = (req as any).user.id as string

    try {
      await assertIsMember(bookId, userId)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }

    const accounts = await prisma.account.findMany({
      // deletedAt 过滤软删除：删除只改 status=ARCHIVED，不过滤会让已删账户继续出现在列表里
      where: { accountBookId: bookId, deletedAt: null },
      include: { owner: { select: { id: true, nickname: true, email: true } } },
      orderBy: { createdAt: 'desc' },
    })

    // 实时计算每个账户的余额
    return Promise.all(
      accounts.map(async (a) => {
        const computedBalance = await computeAccountBalance(a.id)
        const base: Record<string, unknown> = {
          ...a,
          computedBalance,
          ownerName: a.owner.nickname || a.owner.email,
        }
        delete (base as any).owner
        return sanitizeAccount(base, userId)
      })
    )
  })

  // 创建账户
  app.post('/', {
    schema: {
      description: '创建新账户',
      tags: ['账户'],
      body: zSchema(createAccountSchema),
    },
  }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const parsed = createAccountSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.status(400).send({ message: parsed.error.issues[0].message })
    }
    const { accountBookId, name, type, currency, initialBalance, accountNo, bankName, visibility } = parsed.data

    try {
      await assertIsMember(accountBookId, userId)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }

    if (type === 'CREDIT_CARD' && initialBalance > 0) {
      return reply.status(400).send({ message: '信用卡初始余额不能大于0' })
    }

    const account = await prisma.account.create({
      data: {
        accountBookId,
        ownerId: userId,
        name,
        type,
        currency,
        initialBalance,
        balance: initialBalance,
        balanceAt: initialBalance !== 0 ? new Date() : null,
        accountNo,
        bankName,
        visibility,
      },
      include: { owner: { select: { id: true, nickname: true, email: true } } },
    })

    const result: Record<string, unknown> = {
      ...account,
      computedBalance: account.balance,
      ownerName: account.owner.nickname || account.owner.email,
    }
    delete (result as any).owner
    return sanitizeAccount(result, userId)
  })

  // 账户余额历史：按日或按月返回余额变化
  app.get('/balance-history', {
    schema: {
      description: '获取账户余额历史变化，按月或按日',
      tags: ['账户'],
      querystring: zSchema(balanceHistorySchema),
    },
    config: {
      swaggerResponse: {
        200: {
          type: 'array',
          description: '余额历史列表',
          items: {
            type: 'object',
            properties: {
              accountId: { type: 'string', description: '账户ID' },
              accountName: { type: 'string', description: '账户名称' },
              balances: {
                type: 'array',
                description: '余额明细',
                items: {
                  type: 'object',
                  properties: {
                    date: { type: 'string', description: '日期' },
                    balance: { type: 'number', description: '余额' },
                  },
                },
              },
            },
          },
        },
      },
    },
  }, async (req, reply) => {
    const parsed = balanceHistorySchema.safeParse(req.query)
    if (!parsed.success) {
      return reply.status(400).send({ message: parsed.error.issues[0].message })
    }
    const { bookId, accountIds, ownerId, granularity, dateFrom, dateTo } = parsed.data
    const userId = (req as any).user.id as string

    try {
      await assertIsMember(bookId, userId)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }

    // 查询缓存(同账本成员数据一致,按请求键缓存。TTL 到期自愈,无需在各写路径失效)
    const cacheKey = `balhist:${bookId}:${granularity}:${accountIds ?? 'all'}:${ownerId ?? 'any'}:${dateFrom}:${dateTo}`
    const cached = balanceHistoryCache.get(cacheKey)
    if (cached) return cached

    // 查询账户
    const accountFilter = accountIds
      ? accountIds.split(',').map((s: string) => s.trim()).filter(Boolean)
      : null

    const accounts = await prisma.account.findMany({
      where: {
        accountBookId: bookId,
        deletedAt: null,
        ...(accountFilter ? { id: { in: accountFilter } } : {}),
        ...(ownerId ? { ownerId } : {}),
      },
      orderBy: { createdAt: 'asc' },
    })

    // 查询范围锚定本地日(与分桶口径一致)
    const startDate = parseDayStart(dateFrom)
    const endDate = parseDayEnd(dateTo)

    const result = []

    for (const account of accounts) {
      // 找到 dateFrom 之前最近的余额调整
      const latestAdjustment = await prisma.balanceAdjustment.findFirst({
        where: { accountId: account.id, date: { lt: startDate } },
        orderBy: { date: 'desc' },
      })

      const baseBalance = latestAdjustment?.balanceAfter ?? account.initialBalance ?? 0
      const baseDate = latestAdjustment?.date ?? null

      // 查询 baseDate(本地日对齐)之后、startDate 之前的记录
      const preRecords = await prisma.record.findMany({
        where: {
          OR: [
            { accountId: account.id },
            { fromAccountId: account.id },
            { toAccountId: account.id },
          ],
          // 已平账不参与余额曲线(与 computeBalance 同口径)
          offsetAt: null,
          date: {
            ...(baseDate ? { gt: dayStartOf(baseDate) } : {}),
            lt: startDate,
          },
        },
        select: { type: true, amount: true, accountId: true, fromAccountId: true, toAccountId: true },
      })

      let runningBalance = baseBalance
      for (const r of preRecords) {
        // 收支与转账分开判:同账户转账(accountId === toAccountId)两侧都要计,净额为 0;
        // 用 else-if 串起来时「转入」永远进不来,曲线会比账面少掉这一截
        if (r.type === 'TRANSFER') {
          if (r.fromAccountId === account.id) runningBalance -= r.amount
          if (r.toAccountId === account.id) runningBalance += r.amount
        } else if (r.accountId === account.id) {
          if (r.type === 'INCOME') runningBalance += r.amount
          if (r.type === 'EXPENSE') runningBalance -= r.amount
        }
      }

      // 查询范围内的记录
      const rangeRecords = await prisma.record.findMany({
        where: {
          OR: [
            { accountId: account.id },
            { fromAccountId: account.id },
            { toAccountId: account.id },
          ],
          // 已平账不参与余额曲线(与 computeBalance 同口径)
          offsetAt: null,
          date: { gte: startDate, lte: endDate },
        },
        select: { type: true, amount: true, date: true, accountId: true, fromAccountId: true, toAccountId: true },
        orderBy: { date: 'asc' },
      })

      // 按粒度分组(本地日/月键,与前端本地展示口径一致)
      const periodMap: Record<string, number> = {}
      for (const r of rangeRecords) {
        const key = granularity === 'monthly'
          ? monthKey(r.date)
          : dateKey(r.date)
        if (!periodMap[key]) periodMap[key] = 0
        // 与上面同一口径:转账两侧独立判断,同账户转账自然抵消,而不是被 else-if 吞掉转入那条
        if (r.type === 'TRANSFER') {
          if (r.fromAccountId === account.id) periodMap[key] -= r.amount
          if (r.toAccountId === account.id) periodMap[key] += r.amount
        } else if (r.accountId === account.id) {
          if (r.type === 'INCOME') periodMap[key] += r.amount
          if (r.type === 'EXPENSE') periodMap[key] -= r.amount
        }
      }

      // 查询范围内的余额调整，按粒度取最后一个
      const rangeAdjustments = await prisma.balanceAdjustment.findMany({
        where: { accountId: account.id, date: { gte: startDate, lte: endDate } },
        orderBy: { date: 'asc' },
      })
      const adjustmentMap: Record<string, number> = {}
      for (const adj of rangeAdjustments) {
        const key = granularity === 'monthly'
          ? monthKey(adj.date)
          : dateKey(adj.date)
        adjustmentMap[key] = adj.balanceAfter
      }

      // 生成本地日期/月份键序列(原 cursor 混用本地时区与 UTC 键)
      const keys: string[] = []
      if (granularity === 'monthly') {
        let [y, m] = monthKey(startDate).split('-').map(Number)
        const [ey, em] = monthKey(endDate).split('-').map(Number)
        while (y < ey || (y === ey && m <= em)) {
          keys.push(`${y}-${String(m).padStart(2, '0')}`)
          m += 1
          if (m > 12) { m = 1; y += 1 }
        }
      } else {
        for (let t = startDate.getTime(); t <= endDate.getTime(); t += 86_400_000) {
          keys.push(dateKey(new Date(t)))
        }
      }

      const balances: { date: string; balance: number }[] = keys.map((key) => {
        // 先应用余额调整（如果有的话），再叠加期间交易变动
        if (adjustmentMap[key] !== undefined) {
          runningBalance = adjustmentMap[key]
        }
        if (periodMap[key] !== undefined) {
          runningBalance += periodMap[key]
        }
        return { date: key, balance: Math.round(runningBalance * 100) / 100 }
      })

      result.push({
        accountId: account.id,
        accountName: account.name,
        balances,
      })
    }

    balanceHistoryCache.set(cacheKey, result, BAL_HIST_TTL_MS)
    return result
  })

  // 获取单个账户详情
  app.get('/:id', {
    schema: {
      description: '获取单个账户详情及实时余额',
      tags: ['账户'],
      params: zSchema(z.object({ id: z.string() })),
    },
    config: {
      swaggerResponse: {
        200: {
          type: 'object',
          description: '账户详情',
          properties: {
            id: { type: 'string', description: '账户ID' },
            name: { type: 'string', description: '账户名称' },
            type: { type: 'string', description: '账户类型' },
            currency: { type: 'string', description: '货币代码' },
            initialBalance: { type: 'number', description: '初始余额' },
            balance: { type: 'number', description: '数据库余额' },
            balanceAt: { type: 'string', description: '余额时间' },
            accountNo: { type: 'string', description: '账号' },
            bankName: { type: 'string', description: '银行名称' },
            visibility: { type: 'string', description: '可见性' },
            status: { type: 'string', description: '状态' },
            accountBookId: { type: 'string', description: '所属账本ID' },
            ownerId: { type: 'string', description: '归属人ID' },
            computedBalance: { type: 'number', description: '实时计算余额' },
            ownerName: { type: 'string', description: '归属人名称' },
            createdAt: { type: 'string', description: '创建时间' },
            updatedAt: { type: 'string', description: '更新时间' },
          },
        },
      },
    },
  }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }

    const account = await prisma.account.findUnique({
      where: { id },
      include: { owner: { select: { id: true, nickname: true, email: true } } },
    })
    if (!account) {
      return reply.status(404).send({ message: '账户不存在' })
    }

    try {
      await assertIsMember(account.accountBookId, userId)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }

    const computedBalance = await computeAccountBalance(id)

    const result: Record<string, unknown> = {
      ...account,
      computedBalance,
      ownerName: account.owner.nickname || account.owner.email,
    }
    delete (result as any).owner
    return sanitizeAccount(result, userId)
  })

  // 更新账户元数据
  app.patch('/:id', {
    schema: {
      description: '更新账户元数据',
      tags: ['账户'],
      body: zSchema(updateAccountSchema),
      params: zSchema(z.object({ id: z.string() })),
    },
  }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }
    const parsed = updateAccountSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.status(400).send({ message: parsed.error.issues[0].message })
    }

    let currentAccount
    try {
      currentAccount = await assertCanManageAccount(id, userId)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }

    const newType = parsed.data.type ?? currentAccount.type
    if (newType === 'CREDIT_CARD') {
      const computedBalance = await computeAccountBalance(id)
      if (computedBalance > 0) {
        return reply.status(400).send({ message: '信用卡余额不能大于0，请先调整余额再修改类型' })
      }
    }

    const account = await prisma.account.update({
      where: { id, deletedAt: null },
      data: parsed.data,
      include: { owner: { select: { id: true, nickname: true, email: true } } },
    })

    const result: Record<string, unknown> = {
      ...account,
      computedBalance: account.balance,
      ownerName: account.owner.nickname || account.owner.email,
    }
    delete (result as any).owner
    return sanitizeAccount(result, userId)
  })

  // 删除账户（软删除）
  app.delete('/:id', {
    schema: {
      description: '软删除账户（账户下仍有流水时拒绝删除）',
      tags: ['账户'],
      params: zSchema(z.object({ id: z.string() })),
    },
  }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }

    try {
      await assertCanManageAccount(id, userId)
      // 有流水就不允许删除:删完这些流水会变成指向已删除账户的孤儿数据
      await assertAccountDeletable(id)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }

    const account = await prisma.account.findUnique({ where: { id } })
    if (!account) {
      return reply.status(404).send({ message: '账户不存在' })
    }

    await prisma.account.update({
      where: { id },
      data: { status: 'ARCHIVED', deletedAt: new Date(), deletedBy: userId },
    })

    return { success: true }
  })

  // 获取余额调整历史
  app.get('/:id/adjustments', {
    schema: {
      description: '获取账户的余额调整历史',
      tags: ['账户'],
      params: zSchema(z.object({ id: z.string() })),
    },
    config: {
      swaggerResponse: {
        200: {
          type: 'array',
          description: '余额调整历史列表',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '调整记录ID' },
              accountId: { type: 'string', description: '账户ID' },
              date: { type: 'string', description: '调整日期' },
              amount: { type: 'number', description: '调整金额' },
              balanceBefore: { type: 'number', description: '调整前余额' },
              balanceAfter: { type: 'number', description: '调整后余额' },
              remark: { type: 'string', description: '备注' },
              createdAt: { type: 'string', description: '创建时间' },
            },
          },
        },
      },
    },
  }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }

    const account = await prisma.account.findUnique({ where: { id } })
    if (!account) {
      return reply.status(404).send({ message: '账户不存在' })
    }

    try {
      await assertIsMember(account.accountBookId, userId)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }

    return prisma.balanceAdjustment.findMany({
      where: { accountId: id },
      orderBy: { date: 'desc' },
    })
  })

  // 创建余额调整
  app.post('/:id/adjustments', {
    schema: {
      description: '创建余额调整记录，同步更新账户余额',
      tags: ['账户'],
      body: zSchema(createAdjustmentSchema),
      params: zSchema(z.object({ id: z.string() })),
    },
  }, async (req, reply) => {
    const userId = (req as any).user.id as string
    const { id } = req.params as { id: string }
    const parsed = createAdjustmentSchema.safeParse(req.body)
    if (!parsed.success) {
      return reply.status(400).send({ message: parsed.error.issues[0].message })
    }
    const { date, balanceAfter, remark } = parsed.data

    try {
      await assertCanManageAccount(id, userId)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }

    const account = await prisma.account.findUnique({ where: { id } })
    if (!account) {
      return reply.status(404).send({ message: '账户不存在' })
    }

    if (account.type === 'CREDIT_CARD' && balanceAfter > 0) {
      return reply.status(400).send({ message: '信用卡余额不能大于0' })
    }

    const balanceBefore = account.balance
    const amount = balanceAfter - balanceBefore

    await prisma.$transaction([
      prisma.balanceAdjustment.create({
        data: {
          accountId: id,
          // 锚定本地日 00:00:调整日当天的交易(含更早时刻)都计入调整之后,与 computeBalance 口径一致
          date: parseDayStart(date),
          amount,
          balanceBefore,
          balanceAfter,
          remark,
        },
      }),
      prisma.account.update({
        where: { id },
        data: { balance: balanceAfter, balanceAt: parseDayStart(date) },
      }),
    ])

    return { success: true }
  })
}
