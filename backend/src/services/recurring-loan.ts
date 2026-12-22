import { addMonthsClamped, clampDate } from './recurring-schedule.js'
import {
  calcEqualInstallment,
  generateEqualInstallmentPlan,
  generateEqualPrincipalPlan,
} from './recurring.js'

/** 把某天的应还日期调整到指定还款日（按目标月天数钳制） */
function applyDayToDate(date: Date, day: number): Date {
  const clamped = clampDate(
    date.getFullYear(),
    date.getMonth(),
    day,
    date.getHours(),
    date.getMinutes(),
  )
  return new Date(
    clamped.getTime() + date.getSeconds() * 1000 + date.getMilliseconds(),
  )
}

/** 贷款改利率：保留已生成的期数/流水，重算剩余未生成期还款计划 */
export async function recalculateLoanForRateChange(
  tx: any,
  existing: any,
  newRate: number,
  newDay?: number | null,
): Promise<{
  loanInterestRate: number
  amount: number
  loanMonthlyPayment: number | null
  loanRemainingAmount: number
}> {
  const plans: any[] = await tx.repaymentPlan.findMany({
    where: { recurringTransactionId: existing.id },
    orderBy: { period: 'asc' },
  })
  const generated = plans.filter((p) => p.status === 'GENERATED')
  const remainingPlans = plans.filter((p) => p.status !== 'GENERATED')
  const lastGenerated = generated[generated.length - 1]
  const remainingPrincipal = lastGenerated
    ? Number(lastGenerated.remainingPrincipal)
    : Number(existing.loanTotalAmount ?? 0)
  const totalMonths = Number(existing.loanTermMonths ?? plans.length)
  const remainingMonths = Math.max(0, totalMonths - generated.length)

  if (remainingMonths <= 0 || remainingPrincipal <= 0 || remainingPlans.length === 0) {
    return {
      loanInterestRate: newRate,
      amount: existing.amount,
      loanMonthlyPayment: existing.loanMonthlyPayment,
      loanRemainingAmount: remainingPrincipal,
    }
  }

  const method = existing.loanInterestMethod === 'EQUAL_PRINCIPAL'
    ? 'EQUAL_PRINCIPAL'
    : 'EQUAL_INSTALLMENT'
  const monthlyCalc = calcEqualInstallment(remainingPrincipal, newRate, remainingMonths)
  const startShift = addMonthsClamped(existing.loanStartDate ?? new Date(), generated.length)
  const newPlan = method === 'EQUAL_PRINCIPAL'
    ? generateEqualPrincipalPlan(remainingPrincipal, newRate, remainingMonths, startShift)
    : generateEqualInstallmentPlan(remainingPrincipal, newRate, remainingMonths, startShift)

  for (let i = 0; i < remainingPlans.length; i++) {
    const plan = remainingPlans[i]
    const item = newPlan[i]
    if (!item) break
    const dueDate = newDay
      ? applyDayToDate(new Date(plan.dueDate), newDay)
      : new Date(plan.dueDate)
    await tx.repaymentPlan.update({
      where: { id: plan.id },
      data: {
        dueDate,
        totalPayment: item.totalPayment,
        principal: item.principal,
        interest: item.interest,
        remainingPrincipal: item.remainingPrincipal,
      },
    })
  }

  return {
    loanInterestRate: newRate,
    amount: monthlyCalc.monthlyPayment,
    loanMonthlyPayment: monthlyCalc.monthlyPayment,
    loanRemainingAmount: remainingPrincipal,
  }
}

/** 贷款只改还款日：同步未生成（PENDING）期的应还日期，已生成期保持不变 */
export async function adjustLoanPendingPlanDays(
  tx: any,
  recurringId: string,
  newDay: number,
): Promise<number> {
  const plans: any[] = await tx.repaymentPlan.findMany({
    where: { recurringTransactionId: recurringId, status: 'PENDING' },
    orderBy: { period: 'asc' },
  })
  for (const plan of plans) {
    await tx.repaymentPlan.update({
      where: { id: plan.id },
      data: { dueDate: applyDayToDate(new Date(plan.dueDate), newDay) },
    })
  }
  return plans.length
}
