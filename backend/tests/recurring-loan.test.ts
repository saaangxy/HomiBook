import { describe, expect, it } from 'vitest'
import { calcEqualInstallment } from '../src/services/recurring.js'
import {
  adjustLoanPendingPlanDays,
  recalculateLoanForRateChange,
} from '../src/services/recurring-loan.js'

function createTx(plans: any[]) {
  const calls: { updates: Array<{ where: any; data: any }> } = { updates: [] }
  const tx = {
    repaymentPlan: {
      findMany: async ({ where }: any) => plans.filter((p) =>
        p.recurringTransactionId === where.recurringTransactionId &&
        (!where.status || p.status === where.status),
      ),
      update: async ({ where, data }: any) => {
        calls.updates.push({ where, data })
        const plan = plans.find((p) => p.id === where.id)
        Object.assign(plan, data)
        return plan
      },
    },
  }
  return { tx, calls, plans }
}

describe('贷款编辑策略', () => {
  it('改利率：保留已生成期，重算未生成期金额与剩余本金', async () => {
    const plans = [
      {
        id: 'p1', recurringTransactionId: 'rt1', period: 1, dueDate: new Date(2026, 1, 28),
        totalPayment: 100, principal: 30000, interest: 100, remainingPrincipal: 90000,
        status: 'GENERATED', generatedRecordId: 'rec1',
      },
      {
        id: 'p2', recurringTransactionId: 'rt1', period: 2, dueDate: new Date(2026, 2, 31),
        totalPayment: 100, principal: 1, interest: 1, remainingPrincipal: 1, status: 'PENDING',
      },
      {
        id: 'p3', recurringTransactionId: 'rt1', period: 3, dueDate: new Date(2026, 3, 30),
        totalPayment: 100, principal: 1, interest: 1, remainingPrincipal: 1, status: 'PENDING',
      },
    ]
    const { tx, plans: after } = createTx(plans)
    const existing = {
      id: 'rt1',
      recurringType: 'LOAN',
      amount: 100,
      loanTotalAmount: 120000,
      loanRemainingAmount: 90000,
      loanInterestRate: 4.2,
      loanInterestMethod: 'EQUAL_INSTALLMENT',
      loanStartDate: new Date(2026, 0, 31),
      loanTermMonths: 3,
      loanMonthlyPayment: 100,
    }

    const result = await recalculateLoanForRateChange(tx, existing, 3.5, null)
    const calc = calcEqualInstallment(90000, 3.5, 2)
    expect(result.loanInterestRate).toBe(3.5)
    expect(result.loanMonthlyPayment).toBeCloseTo(calc.monthlyPayment, 2)
    expect(result.loanRemainingAmount).toBe(90000)

    // 已生成期保持原样
    expect(after[0]).toMatchObject({
      id: 'p1', status: 'GENERATED', totalPayment: 100, remainingPrincipal: 90000,
    })
    // 未生成期金额重算，但已确定的还款日（如用户改过还款日）保留
    expect(after[1].status).toBe('PENDING')
    expect(after[2].status).toBe('PENDING')
    expect(after[1].dueDate).toEqual(new Date(2026, 2, 31))
    expect(after[2].dueDate).toEqual(new Date(2026, 3, 30))
    const totalPending = after[1].totalPayment + after[2].totalPayment
    expect(totalPending).toBeCloseTo(calc.monthlyPayment * 2, 1)
    expect(after[2].remainingPrincipal).toBe(0)
  })

  it('只改还款日：同步未生成期日期并钳制到月末，已生成期不动', async () => {
    const plans = [
      {
        id: 'p1', recurringTransactionId: 'rt1', period: 1, dueDate: new Date(2026, 1, 28),
        status: 'GENERATED', totalPayment: 100, principal: 1, interest: 1, remainingPrincipal: 90000,
      },
      {
        id: 'p2', recurringTransactionId: 'rt1', period: 2, dueDate: new Date(2026, 2, 31),
        status: 'PENDING', totalPayment: 100, principal: 1, interest: 1, remainingPrincipal: 1,
      },
      {
        id: 'p3', recurringTransactionId: 'rt1', period: 3, dueDate: new Date(2026, 3, 30),
        status: 'PENDING', totalPayment: 100, principal: 1, interest: 1, remainingPrincipal: 1,
      },
    ]
    const { tx, plans: after } = createTx(plans)
    const count = await adjustLoanPendingPlanDays(tx, 'rt1', 31)
    expect(count).toBe(2)
    expect(after[0].dueDate).toEqual(new Date(2026, 1, 28))
    // 4 月没有 31 日 → 钳制到 4/30；3 月有 31 日
    expect(after[1].dueDate).toEqual(new Date(2026, 2, 31))
    expect(after[2].dueDate).toEqual(new Date(2026, 3, 30))
  })
})
