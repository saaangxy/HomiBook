import { api } from './http'
import type {
  LoanInterestMethod,
  LoanPreview,
  RecurringExecution,
  RecurringHolidayPolicy,
  RecurringScheduleRule,
  RecurringTransaction,
  RecurringType,
  RepaymentPlan,
} from '@homibook/core'

export {
  type LoanInterestMethod,
  type LoanPreview,
  type RecurringTransaction,
  type RecurringType,
  type RepaymentPlan,
  type RecurringExecution,
  type RecurringHolidayPolicy,
  type RecurringScheduleRule,
}

export interface RecurringCreatePayload {
  accountBookId: string
  name: string
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER'
  amount: number
  remark?: string
  tags?: string[]
  accountId: string
  toAccountId?: string
  categoryCode?: string
  payer?: string
  ownerId?: string
  cron?: string
  scheduleRule?: RecurringScheduleRule | null
  holidayPolicy?: RecurringHolidayPolicy
  recurringType: 'PERIODIC' | 'LOAN'
  loanTotalAmount?: number
  loanInterestRate?: number
  loanInterestMethod?: 'EQUAL_INSTALLMENT' | 'EQUAL_PRINCIPAL'
  loanStartDate?: string
  loanTermMonths?: number
  generateAll?: boolean
}

export interface RecurringUpdatePayload {
  name?: string
  type?: 'INCOME' | 'EXPENSE' | 'TRANSFER'
  amount?: number
  remark?: string | null
  tags?: string[]
  accountId?: string
  toAccountId?: string | null
  categoryCode?: string | null
  payer?: string | null
  cron?: string
  scheduleRule?: RecurringScheduleRule | null
  holidayPolicy?: RecurringHolidayPolicy
  active?: boolean
  loanInterestRate?: number
}

export const recurringApi = {
  list: (bookId: string) =>
    api.get<RecurringTransaction[]>(`/api/recurring?bookId=${bookId}`),

  get: (id: string) =>
    api.get<RecurringTransaction & { executions?: RecurringExecution[] }>(`/api/recurring/${id}`),

  create: (data: RecurringCreatePayload) => api.post<RecurringTransaction>('/api/recurring', data),

  update: (id: string, data: RecurringUpdatePayload) =>
    api.patch<RecurringTransaction>(`/api/recurring/${id}`, data),

  delete: (id: string) =>
    api.delete<{ success: boolean }>(`/api/recurring/${id}`),

  toggle: (id: string) =>
    api.patch<{ active: boolean }>(`/api/recurring/${id}/toggle`, {}),

  loanPreview: (data: {
    total: number
    annualRate: number
    months: number
    startDate: string
    method: 'EQUAL_INSTALLMENT' | 'EQUAL_PRINCIPAL'
  }) => api.post<LoanPreview>('/api/recurring/loan-preview', data),

  executions: (id: string, limit = 20) =>
    api.get<RecurringExecution[]>(`/api/recurring/${id}/executions?limit=${limit}`),

  retryExecution: (executionId: string) =>
    api.post<RecurringExecution>(`/api/recurring/executions/${encodeURIComponent(executionId)}/retry`, {}),

  previewSchedule: (data: {
    cron?: string
    scheduleRule?: RecurringScheduleRule | null
    holidayPolicy?: RecurringHolidayPolicy
  }) => api.post<{ times: string[] }>('/api/recurring/schedule-preview', data),
}
