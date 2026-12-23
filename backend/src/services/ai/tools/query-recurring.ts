import { prisma } from '../../../app.js'
import { checkEnums, desensitize, ToolError } from '../security.js'
import { loadHolidayMap, parseScheduleRule } from '../../recurring-schedule.js'
import { dateKey } from '../../../lib/date-time.js'
import { nextGenerateAtFor } from '../../recurring-engine.js'
import type { ToolDef, ToolContext } from './types.js'
import { RECURRING_TYPES, type RecurringType } from '@homibook/core'

interface QueryRecurringArgs {
  type?: RecurringType
  active?: boolean
}

export const queryRecurringTool: ToolDef = {
  name: 'query_recurring',
  displayName: '查询固定收支',
  promptHint: '查看定期收支和贷款',
  description: '查询固定收支/贷款列表。支持按类型(PERIODIC/LOAN)和启用状态筛选。',
  parameters: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: [...RECURRING_TYPES], description: '类型筛选' },
      active: { type: 'boolean', description: '是否启用' },
    },
  },

  async execute(args: QueryRecurringArgs, ctx: ToolContext) {
    // 入参枚举校验:非法筛选类型直接回报给模型
    const badEnum = checkEnums({ type: [args.type, RECURRING_TYPES] })
    if (badEnum) throw new ToolError(badEnum.error ?? '参数非法', badEnum.retryable)

    const where: Record<string, unknown> = { accountBookId: ctx.accountBookId }
    if (args.type) where.recurringType = args.type
    if (args.active !== undefined) where.active = args.active

    const list = await prisma.recurringTransaction.findMany({
      where,
      orderBy: [{ active: 'desc' }, { createdAt: 'desc' }],
      include: {
        account: { select: { id: true, name: true, type: true } },
        toAccount: { select: { id: true, name: true, type: true } },
        repaymentPlans: { orderBy: { period: 'asc' }, select: { period: true, dueDate: true, totalPayment: true, principal: true, interest: true, remainingPrincipal: true, status: true } },
      },
    })

    const holidays = await loadHolidayMap(prisma)
    const now = new Date()
    return desensitize({
      count: list.length,
      items: list.map((r) => ({
        id: r.id,
        name: r.name,
        type: r.type,
        amount: r.amount,
        recurringType: r.recurringType,
        cron: r.cron,
        scheduleRule: parseScheduleRule(r.scheduleRule),
        holidayPolicy: r.holidayPolicy || 'NONE',
        active: r.active,
        categoryCode: r.categoryCode,
        remark: r.remark,
        tags: JSON.parse(r.tags),
        account: r.account,
        toAccount: r.toAccount,
        nextGenerateAt: r.nextGenerateAt || (r.active ? nextGenerateAtFor(r, now, holidays) : null),
        loanTotalAmount: r.loanTotalAmount,
        loanRemainingAmount: r.loanRemainingAmount,
        loanInterestRate: r.loanInterestRate,
        loanInterestMethod: r.loanInterestMethod,
        loanStartDate: r.loanStartDate ? dateKey(r.loanStartDate) : null,
        loanTermMonths: r.loanTermMonths,
        loanMonthlyPayment: r.loanMonthlyPayment,
      })),
    })
  },
}
