import { http } from './http';
import { normalizeRecordType } from '@homibook/core';
import type { LoanInterestMethod, LoanPreview, RecurringTransaction, RepaymentPlan } from '@/types';
import type {
  RecurringExecution as CoreRecurringExecution,
  RecurringHolidayPolicy,
  RecurringScheduleRule,
  RecurringTransaction as CoreRecurring,
} from '@homibook/core';



// 固定收支数据访问层 —— 真实后端 API(签名对齐 frontend/src/api/recurring.ts)

function toRecurring(r: CoreRecurring): RecurringTransaction {
  return {
    id: r.id,
    name: r.name,
    // 归一化:历史数据可能出现非法类型,直接透传会导致列表按 type 查图标时崩溃
    type: normalizeRecordType(r.type),
    recurringType: r.recurringType ?? 'PERIODIC',
    amount: r.amount,
    accountId: r.accountId,
    accountName: r.account?.name ?? '',
    toAccountId: r.toAccountId ?? undefined,
    toAccountName: r.toAccount?.name ?? undefined,
    categoryCode: r.categoryCode ?? undefined,
    categoryName: r.categoryCode ?? undefined,
    payer: r.payer ?? undefined,
    remark: r.remark ?? undefined,
    tags: r.tags ?? [],
    cron: r.cron,
    scheduleRule: r.scheduleRule ?? null,
    holidayPolicy: r.holidayPolicy ?? 'NONE',
    active: r.active,
    nextGenerateAt: r.nextGenerateAt ?? undefined,
    loanTotalAmount: r.loanTotalAmount,
    loanRemainingAmount: r.loanRemainingAmount,
    loanInterestRate: r.loanInterestRate,
    loanInterestMethod: r.loanInterestMethod,
    loanStartDate: r.loanStartDate,
    loanTermMonths: r.loanTermMonths,
    // 后端列表接口已 include;贷款卡片的总还款/剩余本息靠它计算(丢了就只能按本金兜底,金额会错)
    repaymentPlans: r.repaymentPlans,
  };
}

export async function fetchRecurring(bookId: string): Promise<RecurringTransaction[]> {
  const res = await http.get<CoreRecurring[]>('/api/recurring/', { query: { bookId } });
  return (res ?? []).map(toRecurring);
}

export interface RecurringCreatePayload {
  name: string;
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER';
  amount: number;
  remark?: string | null;
  tags?: string[];
  accountId: string;
  toAccountId?: string;
  categoryCode?: string;
  payer?: string;
  cron: string;
  scheduleRule?: RecurringScheduleRule | null;
  holidayPolicy?: RecurringHolidayPolicy;
  recurringType?: 'PERIODIC' | 'LOAN';
  // 贷款字段(仅创建时提交)
  loanTotalAmount?: number;
  loanInterestRate?: number;
  loanInterestMethod?: LoanInterestMethod;
  /** ISO 日期 */
  loanStartDate?: string;
  loanTermMonths?: number;
  generateAll?: boolean;
}

export async function createRecurringApi(bookId: string, payload: RecurringCreatePayload): Promise<void> {
  await http.post('/api/recurring/', { ...payload, accountBookId: bookId });
}

export async function updateRecurringApi(id: string, payload: Partial<RecurringCreatePayload> & { active?: boolean }): Promise<void> {
  await http.patch(`/api/recurring/${id}`, payload);
}

export async function deleteRecurringApi(id: string): Promise<void> {
  await http.delete(`/api/recurring/${id}`);
}

/** 切换启用状态(后端自行取反) */
export async function toggleRecurringApi(id: string, _active: boolean): Promise<void> {
  await http.patch(`/api/recurring/${id}/toggle`, {});
}

/** 贷款还款计划预览 */
export async function loanPreviewApi(data: { total: number; annualRate: number; months: number; startDate: string; method: LoanInterestMethod }): Promise<LoanPreview> {
  return http.post<LoanPreview>('/api/recurring/loan-preview', data);
}

/** 已生成的还款计划列表 */
export async function fetchRepaymentPlanApi(id: string): Promise<RepaymentPlan[]> {
  return (await http.get<RepaymentPlan[]>(`/api/recurring/${id}/plan`).catch(() => [])) ?? [];
}

/** 固定收支执行历史 */
export async function fetchRecurringExecutionsApi(id: string, limit = 20): Promise<CoreRecurringExecution[]> {
  return (await http.get<CoreRecurringExecution[]>(`/api/recurring/${id}/executions?limit=${limit}`).catch(() => [])) ?? [];
}

/** 手动重试某条失败执行记录 */
export async function retryRecurringExecutionApi(executionId: string): Promise<CoreRecurringExecution | null> {
  return http.post<CoreRecurringExecution | null>(`/api/recurring/executions/${encodeURIComponent(executionId)}/retry`, {});
}

/** 预览周期规则最近 10 次执行时间 */
export async function previewRecurringScheduleApi(data: {
  cron?: string;
  scheduleRule?: RecurringScheduleRule | null;
  holidayPolicy?: RecurringHolidayPolicy;
}): Promise<{ times: string[] }> {
  return http.post<{ times: string[] }>('/api/recurring/schedule-preview', data);
}
