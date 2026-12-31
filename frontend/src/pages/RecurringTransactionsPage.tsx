import { useState, useEffect, useMemo, useRef } from 'react';
import dayjs from 'dayjs'
import { toast } from 'sonner'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogFooter, } from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, } from '@/components/ui/alert-dialog'
import { HoldConfirmButton } from '@/components/ui/hold-confirm-button'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, } from '@/components/ui/select'
import {
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell, } from '@/components/ui/table'
import { RecurringScheduleEditor } from '@/components/RecurringScheduleEditor'
import { DatePicker } from '@/components/ui/date-picker'
import { RepaymentPlanTable } from '@/components/RepaymentPlanTable'
import { DictCombobox } from '@/components/DictCombobox'
import { TagCombobox } from '@/components/TagCombobox'
import { recurringApi, type RecurringTransaction, type LoanPreview, type RecurringExecution } from '@/api/recurring'
import { accountApi, type AccountItem } from '@/api/account'
import {
  accountLabel, isMultiOwnerAccounts,
  LOAN_INTEREST_METHOD_LABELS as METHOD_LABELS, RECURRING_TYPE_LABELS,
  RECURRING_EXECUTION_STATUS_LABELS, HOLIDAY_POLICY_LABELS,
  describeScheduleRule, inferScheduleRuleFromCron, ruleToCron,
  formatMoney, errorMessage,
  type RecurringHolidayPolicy, type RecurringScheduleRule,
} from '@homibook/core';



import { useBookStore } from '@/stores/book'
import { useIsMobile } from '@/hooks/use-mobile'
import { Plus, Pencil, Trash2, Power, PowerOff, FileText, History } from 'lucide-react'
import { cn } from '@/lib/utils'

import { RECORD_TYPE_LABELS as TYPE_LABELS, RECORD_TYPE_BADGE_CLASS as TYPE_COLORS, RECORD_TYPE_TEXT_CLASS } from '@/lib/record-type'

/**
 * 贷款列表摘要:总还款(本息合计 = 全部期次月供之和)与剩余本息(未还期次月供之和)。
 * 与还款计划弹窗顶部的口径一致;无计划行(未生成计划)时回退本金口径,避免显示 0。
 */
function loanPlanSummary(t: { loanTotalAmount?: number | null; loanRemainingAmount?: number | null; repaymentPlans?: { totalPayment: number; status: string }[] }) {
  let total = 0
  let remaining = 0
  for (const p of t.repaymentPlans ?? []) {
    total += p.totalPayment
    if (p.status !== 'GENERATED') remaining += p.totalPayment
  }
  return {
    totalRepay: total || (t.loanTotalAmount ?? 0),
    remainingRepay: total ? remaining : (t.loanRemainingAmount ?? 0),
  }
}

function describeRecurringSchedule(rt: { cron: string; scheduleRule?: RecurringScheduleRule | null; holidayPolicy?: RecurringHolidayPolicy }) {
  const rule = rt.scheduleRule ?? inferScheduleRuleFromCron(rt.cron)
  const text = rule ? describeScheduleRule(rule) : `cron(${rt.cron})`
  return rt.holidayPolicy && rt.holidayPolicy !== 'NONE'
    ? `${text} · ${HOLIDAY_POLICY_LABELS[rt.holidayPolicy]}`
    : text
}

function formatExecTime(iso: string | null | undefined) {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false })
}

export function RecurringTransactionsPage() {
  const { currentBookId } = useBookStore()
  const isMobile = useIsMobile()
  const [list, setList] = useState<RecurringTransaction[]>([])
  const [accounts, setAccounts] = useState<AccountItem[]>([])
  const multiOwnerAccounts = isMultiOwnerAccounts(accounts)
  const [loading, setLoading] = useState(false)

  // 弹窗
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<RecurringTransaction | null>(null)

  // 还款计划查看
  const [planTarget, setPlanTarget] = useState<RecurringTransaction | null>(null)

  // 执行记录
  const [historyTarget, setHistoryTarget] = useState<RecurringTransaction | null>(null)
  const [historyList, setHistoryList] = useState<RecurringExecution[]>([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [retryingId, setRetryingId] = useState('')
  /**
   * 还款计划汇总:
   *   total / remaining 按**本息合计**口径(月供之和 = 本金 + 利息),满足 total = remaining + 已还本息;
   *   paidPrincipal / paidInterest 为已还部分(status=GENERATED 表示该期已生成流水,即已还)。
   * 无计划行(未生成计划的老数据)时回退本金口径,避免显示 0。
   */
  const planStats = useMemo(() => {
    const acc = { total: 0, remaining: 0, paidPrincipal: 0, paidInterest: 0 }
    for (const p of planTarget?.repaymentPlans ?? []) {
      acc.total += p.totalPayment
      if (p.status === 'GENERATED') {
        acc.paidPrincipal += p.principal
        acc.paidInterest += p.interest
      } else {
        acc.remaining += p.totalPayment
      }
    }
    return {
      total: acc.total || (planTarget?.loanTotalAmount || 0),
      remaining: acc.total ? acc.remaining : (planTarget?.loanRemainingAmount || 0),
      paidPrincipal: acc.paidPrincipal,
      paidInterest: acc.paidInterest,
    }
  }, [planTarget])

  // 贷款预览
  const [loanPreview, setLoanPreview] = useState<LoanPreview | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)

  // 表单
  const [formName, setFormName] = useState('')
  const [formType, setFormType] = useState<'INCOME' | 'EXPENSE' | 'TRANSFER'>('EXPENSE')
  const [formAmount, setFormAmount] = useState('')
  const [formAccountId, setFormAccountId] = useState('')
  const [formToAccountId, setFormToAccountId] = useState('')
  const [formCategoryCode, setFormCategoryCode] = useState('')
  const [formPayer, setFormPayer] = useState('')
  const [formRemark, setFormRemark] = useState('')
  const [formCron, setFormCron] = useState('0 0 * * *')
  const [formScheduleRule, setFormScheduleRule] = useState<RecurringScheduleRule>({ kind: 'daily', hour: 0, minute: 0 })
  const [formHolidayPolicy, setFormHolidayPolicy] = useState<RecurringHolidayPolicy>('NONE')
  const [formRecurringType, setFormRecurringType] = useState<'PERIODIC' | 'LOAN'>('PERIODIC')
  // 贷款字段
  const [formLoanTotal, setFormLoanTotal] = useState('')
  const [formLoanRate, setFormLoanRate] = useState('')
  const [formLoanMethod, setFormLoanMethod] = useState<'EQUAL_INSTALLMENT' | 'EQUAL_PRINCIPAL'>('EQUAL_INSTALLMENT')
  const [formLoanStartDate, setFormLoanStartDate] = useState('')
  const [formLoanTermMonths, setFormLoanTermMonths] = useState('')
  const [formLoanDay, setFormLoanDay] = useState(1) // 每月还款日
  const [formLoanGenerateAll, setFormLoanGenerateAll] = useState(true) // 全部生成|只生成未还款
  const [formTags, setFormTags] = useState<string[]>(['固定收支'])
  const [formActive, setFormActive] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  const loadData = async () => {
    if (!currentBookId) return
    setLoading(true)
    try {
      const [listData, accData] = await Promise.all([
        recurringApi.list(currentBookId),
        accountApi.list(currentBookId),
      ])
      setList(listData)
      setAccounts(accData)
    } catch (e) { toast.error(errorMessage(e, '加载固定收支失败')) }
    finally { setLoading(false) }
  }

  useEffect(() => { loadData() }, [currentBookId])

  const resetForm = () => {
    setFormName('')
    setFormType('EXPENSE')
    setFormAmount('')
    setFormAccountId('')
    setFormToAccountId('')
    setFormCategoryCode('')
    setFormPayer('')
    setFormRemark('')
    setFormCron('0 0 * * *')
    setFormScheduleRule({ kind: 'daily', hour: 0, minute: 0 })
    setFormHolidayPolicy('NONE')
    setFormRecurringType('PERIODIC')
    setFormLoanTotal('')
    setFormLoanRate('')
    setFormLoanMethod('EQUAL_INSTALLMENT')
    setFormLoanStartDate('')
    setFormLoanTermMonths('')
    setFormLoanDay(1)
    setFormLoanGenerateAll(true)
    setFormTags(['固定收支'])
    setFormActive(true)
    setLoanPreview(null)
    setFieldErrors({})
  }

  const openCreate = () => {
    setEditingId(null)
    resetForm()
    setDialogOpen(true)
  }

  const openEdit = (rt: RecurringTransaction) => {
    setEditingId(rt.id)
    setFieldErrors({})
    setFormName(rt.name || '')
    setFormType(rt.type as 'INCOME' | 'EXPENSE' | 'TRANSFER')
    setFormAmount(String(rt.amount))
    setFormAccountId(rt.accountId)
    setFormToAccountId(rt.toAccountId || '')
    setFormCategoryCode(rt.categoryCode || '')
    setFormPayer(rt.payer || '')
    setFormRemark(rt.remark || '')
    setFormCron(rt.cron)
    setFormRecurringType(rt.recurringType)
    setFormScheduleRule(
      rt.scheduleRule
      ?? inferScheduleRuleFromCron(rt.cron)
      ?? { kind: 'cron', expr: rt.cron },
    )
    setFormHolidayPolicy(rt.holidayPolicy ?? 'NONE')
    setFormTags(rt.tags?.length ? rt.tags : ['固定收支'])
    setFormActive(rt.active)
    if (rt.recurringType === 'LOAN') {
      setFormLoanTotal(rt.loanTotalAmount ? String(rt.loanTotalAmount) : '')
      setFormLoanRate(rt.loanInterestRate ? String(rt.loanInterestRate) : '')
      setFormLoanMethod(rt.loanInterestMethod as 'EQUAL_INSTALLMENT' | 'EQUAL_PRINCIPAL' || 'EQUAL_INSTALLMENT')
      setFormLoanStartDate(rt.loanStartDate ? dayjs(rt.loanStartDate).format('YYYY-MM-DD') : '')
      setFormLoanTermMonths(rt.loanTermMonths ? String(rt.loanTermMonths) : '')
      // 从 cron 解析还款日: 0 0 <day> * *
      const parts = rt.cron.split(' ')
      setFormLoanDay(Math.min(31, parseInt(parts[2]) || 1))
    }
    setLoanPreview(null)
    setDialogOpen(true)
  }

  // 贷款预览
  const handleLoanPreview = async () => {
    const total = parseFloat(formLoanTotal)
    const rate = parseFloat(formLoanRate)
    const months = parseInt(formLoanTermMonths)
    if (!total || !months || !formLoanStartDate) return

    setPreviewLoading(true)
    try {
      const preview = await recurringApi.loanPreview({
        total,
        annualRate: rate || 0,
        months,
        startDate: formLoanStartDate,
        method: formLoanMethod,
      })
      setLoanPreview(preview)
    } catch (e) { toast.error(errorMessage(e, '计算还款计划预览失败')) }
    finally { setPreviewLoading(false) }
  }

  // 贷款预览自动触发（debounce 500ms）
  const previewTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    if (formRecurringType !== 'LOAN' || editingId) return

    const total = parseFloat(formLoanTotal)
    const months = parseInt(formLoanTermMonths)
    if (!total || !months || !formLoanStartDate || total <= 0 || months <= 0) {
      setLoanPreview(null)
      return
    }

    if (previewTimerRef.current) clearTimeout(previewTimerRef.current)
    previewTimerRef.current = setTimeout(() => {
      handleLoanPreview()
    }, 500)

    return () => {
      if (previewTimerRef.current) clearTimeout(previewTimerRef.current)
    }
  }, [formLoanTotal, formLoanRate, formLoanTermMonths, formLoanStartDate, formLoanMethod, formRecurringType, editingId])

  const handleSubmit = async () => {
    if (!currentBookId) return

    const errors: Record<string, string> = {}
    if (!formName.trim()) errors.name = '请输入名称'
    if (!formAccountId) errors.accountId = '请选择账户'
    if (formType === 'TRANSFER' && !formToAccountId) errors.toAccountId = '请选择目标账户'

    const isLoan = formRecurringType === 'LOAN'
    if (isLoan && !formCron) errors.cron = '请设置还款日'
    const amount = parseFloat(formAmount)
    if (!isLoan && (!amount || amount <= 0)) errors.amount = '请输入有效金额'
    if (isLoan) {
      const loanTotal = parseFloat(formLoanTotal)
      const loanTerm = parseInt(formLoanTermMonths)
      if (!loanTotal || !loanTerm || !formLoanStartDate) errors.loan = '请填写完整的贷款信息'
    }
    if (Object.keys(errors).length > 0) { setFieldErrors(errors); return }
    setFieldErrors({})

    setSubmitting(true)
    try {
      const baseData = {
        accountBookId: currentBookId,
        name: formName.trim(),
        type: formType,
        amount: isLoan ? 0 : amount,
        remark: formRemark || undefined,
        tags: formTags,
        accountId: formAccountId,
        toAccountId: formType === 'TRANSFER' ? formToAccountId : undefined,
        categoryCode: formCategoryCode || undefined,
        payer: formPayer || undefined,
        cron: isLoan ? formCron : ruleToCron(formScheduleRule),
        recurringType: formRecurringType,
        ...(isLoan ? {} : { scheduleRule: formScheduleRule, holidayPolicy: formHolidayPolicy }),
      }

      if (formRecurringType === 'LOAN') {
        const loanTotal = parseFloat(formLoanTotal)
        const loanRate = parseFloat(formLoanRate)
        const loanTerm = parseInt(formLoanTermMonths)

        if (editingId) {
          // 编辑模式：不更新 amount（贷款金额由系统计算）；修改利率时后端重算未生成期
          const updateData = { ...baseData }
          delete (updateData as { amount?: number }).amount
          await recurringApi.update(editingId, {
            ...updateData,
            active: formActive,
            loanInterestRate: loanRate || 0,
          })
        } else {
          await recurringApi.create({
            ...baseData,
            loanTotalAmount: loanTotal,
            loanInterestRate: loanRate || 0,
            loanInterestMethod: formLoanMethod,
            loanStartDate: formLoanStartDate,
            loanTermMonths: loanTerm,
            generateAll: formLoanGenerateAll,
          })
        }
      } else {
        if (editingId) {
          await recurringApi.update(editingId, { ...baseData, active: formActive })
        } else {
          await recurringApi.create(baseData)
        }
      }

      setDialogOpen(false)
      resetForm()
      await loadData()
    } catch (e) { toast.error(errorMessage(e, '保存固定收支失败')) }
    finally { setSubmitting(false) }
  }

  const openHistory = async (rt: RecurringTransaction) => {
    setHistoryTarget(rt)
    setHistoryList([])
    setHistoryLoading(true)
    try {
      const rows = await recurringApi.executions(rt.id, 20)
      setHistoryList(rows)
    } catch (e) {
      toast.error(errorMessage(e, '加载执行记录失败'))
    } finally {
      setHistoryLoading(false)
    }
  }

  const handleRetryExecution = async (exec: RecurringExecution) => {
    setRetryingId(exec.id)
    try {
      await recurringApi.retryExecution(exec.id)
      if (historyTarget) {
        const rows = await recurringApi.executions(historyTarget.id, 20)
        setHistoryList(rows)
      }
      await loadData()
    } catch (e) {
      toast.error(errorMessage(e, '重试失败'))
    } finally {
      setRetryingId('')
    }
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    try {
      await recurringApi.delete(deleteTarget.id)
      setDeleteTarget(null)
      await loadData()
    } catch (e) { toast.error(errorMessage(e, '删除固定收支失败')) }
  }

  const handleToggle = async (rt: RecurringTransaction) => {
    try {
      await recurringApi.toggle(rt.id)
      await loadData()
    } catch (e) { toast.error(errorMessage(e, '操作失败')) }
  }

  const getCategoryGroup = (type: string) => {
    if (type === 'INCOME') return 'transaction_category_income'
    if (type === 'TRANSFER') return 'transaction_category_transfer'
    return 'transaction_category_expense'
  }

  return (
    <div>
      <div className="flex items-center justify-end mb-6">
        <Button onClick={openCreate} className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-lg h-8 text-xs">
          <Plus size={14} /> 新增固定收支
        </Button>
      </div>

      {loading && list.length === 0 ? (
        <div className="py-12"><Spinner className="mx-auto" /></div>
      ) : list.length === 0 ? (
        <Card className="rounded-2xl">
          <CardContent className="flex flex-col items-center justify-center py-12 text-center gap-2">
            <FileText size={40} className="opacity-30" />
            <p className="text-sm text-muted-foreground">暂无固定收支</p>
            <Button onClick={openCreate} variant="outline" className="text-xs h-8"><Plus size={14} /> 新增</Button>
          </CardContent>
        </Card>
      ) : (
        <Card className="rounded-xl overflow-hidden">
          {isMobile ? (
            <div className="space-y-2 p-3">
              {list.map((rt) => (
                <div key={rt.id} className={cn('p-3 rounded-xl border', !rt.active ? 'opacity-50' : 'border-border hover:bg-accent/60')}>
                  <div className="flex items-center gap-2 mb-2">
                    <span className="text-sm font-medium truncate">{rt.name || '-'}</span>
                    <Badge className={`text-[10px] ${TYPE_COLORS[rt.type]}`}>{TYPE_LABELS[rt.type]}</Badge>
                    <span className="text-[10px] text-muted-foreground">{RECURRING_TYPE_LABELS[rt.recurringType]}</span>
                    <span className="ml-auto text-sm font-bold tabular-nums">
                      {rt.active ? <span className={RECORD_TYPE_TEXT_CLASS[rt.type]}>{formatMoney(rt.amount)}</span> : <span className="text-muted-foreground">{formatMoney(rt.amount)}</span>}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground mb-1.5">
                    <span>{rt.categoryCode || '未分类'}</span>
                    <span className="mx-1">|</span>
                    <span className="truncate">
                      {rt.type === 'TRANSFER' ? `${rt.account?.name || '-'} → ${rt.toAccount?.name || '-'}` : (rt.account?.name || '-')}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground/70 mb-1.5">
                    <span>{describeRecurringSchedule(rt)}</span>
                    <span className="mx-1">|</span>
                    <span>{rt.nextGenerateAt ? new Date(rt.nextGenerateAt).toLocaleString('zh-CN') : '-'}</span>
                  </div>
                  {rt.recurringType === 'LOAN' && rt.loanTotalAmount && (() => {
                    const sum = loanPlanSummary(rt)
                    return (
                      <div className="text-xs text-muted-foreground mb-1.5">
                        贷款总额: {formatMoney(rt.loanTotalAmount)} | 总还款: {formatMoney(sum.totalRepay)} | 利率: {rt.loanInterestRate}% | 剩余(本息): {formatMoney(sum.remainingRepay)} | {rt.loanTermMonths}期
                      </div>
                    )
                  })()}
                  <div className="flex items-center gap-0.5 justify-end">
                    <button onClick={() => handleToggle(rt)} title={rt.active ? '停用' : '启用'} className="p-0.5 rounded hover:bg-accent">
                      {rt.active ? <Power size={14} className="text-[#22c55e]" /> : <PowerOff size={14} className="text-muted-foreground" />}
                    </button>
                    {rt.recurringType === 'LOAN' && (
                      <Button aria-label="还款计划" variant="ghost" size="icon" className="h-7 w-7" title="还款计划" onClick={() => setPlanTarget(rt)}>
                        <FileText size={13} />
                      </Button>
                    )}
                    <Button aria-label="执行记录" variant="ghost" size="icon" className="h-7 w-7" title="执行记录" onClick={() => void openHistory(rt)}>
                      <History size={13} />
                    </Button>
                    <Button aria-label="编辑" variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(rt)}>
                      <Pencil size={13} />
                    </Button>
                    <Button aria-label="删除" variant="ghost" size="icon" className="h-7 w-7" onClick={() => setDeleteTarget(rt)}>
                      <Trash2 size={13} />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-xs">名称</TableHead>
                <TableHead className="text-xs">类型</TableHead>
                <TableHead className="text-xs">分类</TableHead>
                <TableHead className="text-xs text-right">金额</TableHead>
                <TableHead className="text-xs">账户</TableHead>
                <TableHead className="text-xs">触发规则</TableHead>
                <TableHead className="text-xs">下次触发</TableHead>
                <TableHead className="text-xs">贷款详情</TableHead>
                <TableHead className="text-xs w-36 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
<TableBody>
              {list.map((rt) => (
                <TableRow key={rt.id} className={!rt.active ? 'opacity-50' : ''}>
                  <TableCell className="text-xs font-medium">{rt.name || '-'}</TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <Badge className={`text-[10px] ${TYPE_COLORS[rt.type]}`}>{TYPE_LABELS[rt.type]}</Badge>
                      <span className="text-[10px] text-muted-foreground">{RECURRING_TYPE_LABELS[rt.recurringType]}</span>
                    </div>
                  </TableCell>
                  <TableCell className="text-xs">{rt.categoryCode || '-'}</TableCell>
                  <TableCell className="text-xs text-right font-mono">
                    {rt.active ? <span className={RECORD_TYPE_TEXT_CLASS[rt.type]}>{formatMoney(rt.amount)}</span> : <span className="text-muted-foreground">{formatMoney(rt.amount)}</span>}
                  </TableCell>
                  <TableCell className="text-xs">
                    {rt.type === 'TRANSFER' ? `${rt.account?.name || '-'} → ${rt.toAccount?.name || '-'}` : (rt.account?.name || '-')}
                  </TableCell>
                  <TableCell className="text-xs">{describeRecurringSchedule(rt)}</TableCell>
                  <TableCell className="text-xs">
                    {rt.nextGenerateAt ? new Date(rt.nextGenerateAt).toLocaleString('zh-CN') : '-'}
                  </TableCell>
                  <TableCell className="text-xs">
                    {rt.recurringType === 'LOAN' && rt.loanTotalAmount ? (() => {
                      const sum = loanPlanSummary(rt)
                      return (
                        <div className="space-y-0.5">
                          <div>贷款总额: {formatMoney(rt.loanTotalAmount)}</div>
                          <div>总还款: {formatMoney(sum.totalRepay)}</div>
                          <div>剩余(本息): {formatMoney(sum.remainingRepay)}</div>
                          <div>利率: {rt.loanInterestRate}%</div>
                          <div>期数: {rt.loanTermMonths}期</div>
                        </div>
                      )
                    })() : '-'}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-0.5 justify-end">
                      <button onClick={() => handleToggle(rt)} title={rt.active ? '停用' : '启用'} className="p-0.5 rounded hover:bg-accent">
                        {rt.active
                          ? <Power size={14} className="text-[#22c55e]" />
                          : <PowerOff size={14} className="text-muted-foreground" />
                        }
                      </button>
                      {rt.recurringType === 'LOAN' && (
                        <Button aria-label="还款计划" variant="ghost" size="icon" className="h-7 w-7" title="还款计划" onClick={() => setPlanTarget(rt)}>
                          <FileText size={13} />
                        </Button>
                      )}
                      <Button aria-label="执行记录" variant="ghost" size="icon" className="h-7 w-7" title="执行记录" onClick={() => void openHistory(rt)}>
                        <History size={13} />
                      </Button>
                      <Button aria-label="编辑" variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(rt)}>
                        <Pencil size={13} />
                      </Button>
                      <Button aria-label="删除" variant="ghost" size="icon" className="h-7 w-7" onClick={() => setDeleteTarget(rt)}>
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          )}

        </Card>
      )}

      {/* 创建/编辑弹窗 */}
      <Dialog open={dialogOpen} onOpenChange={(open) => { if (!open) setDialogOpen(false) }}>
        <DialogTrigger />
        <DialogContent className="max-w-xl max-h-[85vh] flex flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="shrink-0 border-b border-border px-6 py-4 pr-10">
            <DialogTitle>{editingId ? '编辑' : '新增'}固定收支</DialogTitle>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
          <div className="flex flex-col gap-4">
            {/* 固定收支类型 */}
            {!editingId && (
              <div>
                <Label className="text-xs text-muted-foreground mb-1 block">固定收支类型</Label>
                <div className="inline-flex rounded-md border border-border overflow-hidden h-9">
                  {(['PERIODIC', 'LOAN'] as const).map((t, idx) => (
                    <button
                      key={t} type="button"
                      className={`px-4 text-xs font-medium transition-colors ${
                        idx === 0 ? 'border-r border-border' : ''
                      } ${
                        formRecurringType === t ? 'bg-primary text-primary-foreground' : 'bg-background text-foreground hover:bg-muted'
                      }`}
                      onClick={() => {
                        setFormRecurringType(t)
                        setLoanPreview(null)
                        if (t === 'PERIODIC') {
                          setFormLoanTotal(''); setFormLoanRate(''); setFormLoanStartDate(''); setFormLoanTermMonths('')
                          setFormCron('0 0 * * *')
                          setFormScheduleRule({ kind: 'daily', hour: 0, minute: 0 })
                          setFormHolidayPolicy('NONE')
                        } else if (t === 'LOAN') {
                          const day = formLoanStartDate ? dayjs(formLoanStartDate).date() : 1
                          setFormLoanDay(day)
                          setFormCron(`0 0 ${day} * *`)
                        }
                      }}
                    >
                      {RECURRING_TYPE_LABELS[t]}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* 名称 */}
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">名称</Label>
              <Input
                aria-label="名称"
                placeholder="固定收支名称"
                value={formName}
                onChange={(e) => { setFormName(e.target.value); clearFieldError('name') }}
                className={cn('bg-background border-border h-9', fieldErrors.name && 'border-destructive')}
              />
              {fieldErrors.name && <p className="mt-1 text-xs text-destructive">{fieldErrors.name}</p>}
            </div>

            {/* 启用开关（编辑模式） */}
            {editingId && (
                <div className="flex items-center gap-3">
                  <Label className="text-xs text-muted-foreground">启用状态</Label>
                  <div className="inline-flex rounded-md border border-border overflow-hidden h-9">
                    {([true, false] as const).map((val, idx) => (
                        <button
                            key={String(val)} type="button"
                            data-toggle-btn=""
                            className={`px-4 text-xs font-medium transition-colors ${
                                idx === 0 ? 'border-r border-border' : ''
                            } ${
                                formActive === val ? (val ? 'bg-[#22c55e] text-white' : 'bg-[#6b7280] text-white') : 'bg-background text-foreground hover:bg-muted'
                            }`}
                            onClick={() => setFormActive(val)}
                        >
                          {val ? '启用' : '停用'}
                        </button>
                    ))}
                  </div>
                </div>
            )}

            {/* 类型 + 金额（贷款类型隐藏） */}
            {formRecurringType !== 'LOAN' && (
              <div className="flex gap-3">
                <div className="w-24">
                  <Label className="text-xs text-muted-foreground mb-1 block">类型</Label>
                  <Select value={formType} onValueChange={(v) => { setFormType(v as 'INCOME' | 'EXPENSE' | 'TRANSFER'); setFormCategoryCode('') }}>
                    <SelectTrigger className="bg-background border-border h-9">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="INCOME">收入</SelectItem>
                      <SelectItem value="EXPENSE">支出</SelectItem>
                      <SelectItem value="TRANSFER">转账</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex-1">
                  <Label className="text-xs text-muted-foreground mb-1 block">金额</Label>
                  <Input
                    aria-label="金额"
                    type="number" min="0" step="0.01"
                    placeholder="0.00"
                    value={formAmount}
                    onChange={(e) => { setFormAmount(e.target.value); clearFieldError('amount') }}
                    className={cn('bg-background border-border h-9', fieldErrors.amount && 'border-destructive')}
                  />
                  {fieldErrors.amount && <p className="mt-1 text-xs text-destructive">{fieldErrors.amount}</p>}
                </div>
              </div>
            )}

            {/* 账户 */}
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">
                {formType === 'TRANSFER' ? '源账户' : '账户'}
              </Label>
              <Select value={formAccountId} onValueChange={(v) => { setFormAccountId(v); clearFieldError('accountId') }}>
                <SelectTrigger className={cn('bg-background border-border h-9', fieldErrors.accountId && 'border-destructive')}><SelectValue placeholder="选择账户" /></SelectTrigger>
                <SelectContent>
                  {accounts.map((a) => <SelectItem key={a.id} value={a.id}>{accountLabel(a, multiOwnerAccounts)}</SelectItem>)}
                </SelectContent>
              </Select>
              {fieldErrors.accountId && <p className="mt-1 text-xs text-destructive">{fieldErrors.accountId}</p>}
            </div>

            {/* 目标账户（转账类型专用） */}
            {formType === 'TRANSFER' && (
              <div>
                <Label className="text-xs text-muted-foreground mb-1 block">目标账户</Label>
                <Select value={formToAccountId} onValueChange={(v) => { setFormToAccountId(v); clearFieldError('toAccountId') }}>
                  <SelectTrigger className={cn('bg-background border-border h-9', fieldErrors.toAccountId && 'border-destructive')}><SelectValue placeholder="选择目标账户" /></SelectTrigger>
                  <SelectContent>
                    {accounts.filter((a) => a.id !== formAccountId).map((a) => <SelectItem key={a.id} value={a.id}>{accountLabel(a, multiOwnerAccounts)}</SelectItem>)}
                  </SelectContent>
                </Select>
                {fieldErrors.toAccountId && <p className="mt-1 text-xs text-destructive">{fieldErrors.toAccountId}</p>}
              </div>
            )}

            {/* 分类 */}
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">分类</Label>
              <DictCombobox
                group={getCategoryGroup(formType)}
                value={formCategoryCode}
                onChange={setFormCategoryCode}
                placeholder="选择分类"
              />
            </div>

            {/* 交易方 */}
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">交易方</Label>
              <Input
                aria-label="交易方"
                placeholder="交易方"
                value={formPayer}
                onChange={(e) => setFormPayer(e.target.value)}
                className="bg-background border-border h-9"
              />
            </div>

            {/* 备注 */}
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">备注</Label>
              <Textarea
                aria-label="备注"
                placeholder="备注"
                value={formRemark}
                onChange={(e) => setFormRemark(e.target.value)}
                className="bg-background border-border min-h-[60px]" rows={2}
              />
            </div>

            {/* 标签 */}
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">标签</Label>
              <TagCombobox
                value={formTags}
                onChange={(tags) => setFormTags(tags.includes('固定收支') ? tags : ['固定收支', ...tags])}
                bookId={currentBookId || ''}
                placeholder="添加标签..."
                protectedTags={['固定收支']}
              />
            </div>

            {/* 贷款字段 */}
            {formRecurringType === 'LOAN' && editingId && (
              <div>
                <Label className="text-xs text-muted-foreground mb-1 block">年利率(%)</Label>
                <Input
                  aria-label="年利率"
                  type="number" min="0" step="0.01"
                  value={formLoanRate}
                  onChange={(e) => setFormLoanRate(e.target.value)}
                  className="bg-background border-border h-9"
                />
                <p className="text-[11px] text-muted-foreground mt-1">
                  修改利率将重算未生成期还款计划，已生成的期数与流水保持不变
                </p>
              </div>
            )}
            {formRecurringType === 'LOAN' && !editingId && (
              <>
                <div className="flex gap-3">
                  <div className="flex-1">
                    <Label className="text-xs text-muted-foreground mb-1 block">贷款总额</Label>
                    <Input aria-label="贷款总额" type="number" min="0" step="0.01" value={formLoanTotal} onChange={(e) => { setFormLoanTotal(e.target.value); setLoanPreview(null); clearFieldError('loan') }} className={cn('bg-background border-border h-9', fieldErrors.loan && 'border-destructive')} />
                  </div>
                  <div className="flex-1">
                    <Label className="text-xs text-muted-foreground mb-1 block">年利率(%)</Label>
                    <Input aria-label="年利率" type="number" min="0" step="0.01" value={formLoanRate} onChange={(e) => { setFormLoanRate(e.target.value); setLoanPreview(null) }} className="bg-background border-border h-9" />
                  </div>
                </div>
                <div className="flex gap-3">
                  <div className="flex-1">
                    <Label className="text-xs text-muted-foreground mb-1 block">计息方式</Label>
                    <Select value={formLoanMethod} onValueChange={(v) => { setFormLoanMethod(v as 'EQUAL_INSTALLMENT' | 'EQUAL_PRINCIPAL'); setLoanPreview(null) }}>
                      <SelectTrigger className="bg-background border-border h-9"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="EQUAL_INSTALLMENT">等额本息</SelectItem>
                        <SelectItem value="EQUAL_PRINCIPAL">等额本金</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex-1">
                    <Label className="text-xs text-muted-foreground mb-1 block">还款期数(月)</Label>
                    <Input aria-label="还款期数" type="number" min="1" max="360" value={formLoanTermMonths} onChange={(e) => { setFormLoanTermMonths(e.target.value); setLoanPreview(null); clearFieldError('loan') }} className={cn('bg-background border-border h-9', fieldErrors.loan && 'border-destructive')} />
                  </div>
                </div>
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">开始日期</Label>
                  <DatePicker value={formLoanStartDate} onChange={(v) => { setFormLoanStartDate(v); setLoanPreview(null); clearFieldError('loan'); clearFieldError('cron'); const d = v ? dayjs(v).date() : 1; setFormLoanDay(d); setFormCron(`0 0 ${d} * *`) }} className={fieldErrors.loan ? 'border-destructive' : undefined} />
                  {fieldErrors.loan && <p className="mt-1 text-xs text-destructive">{fieldErrors.loan}</p>}
                </div>

                {/* 全部生成开关 */}
                <div>
                  <Label className="text-xs text-muted-foreground mb-1 block">生成方式</Label>
                  <div className="inline-flex rounded-md border border-border overflow-hidden h-9">
                    {([true, false] as const).map((val, idx) => (
                      <button
                        key={String(val)} type="button"
                        className={`px-4 text-xs font-medium transition-colors ${
                          idx === 0 ? 'border-r border-border' : ''
                        } ${
                          formLoanGenerateAll === val ? 'bg-primary text-primary-foreground' : 'bg-background text-foreground hover:bg-muted'
                        }`}
                        onClick={() => { setFormLoanGenerateAll(val); setLoanPreview(null) }}
                      >
                        {val ? '全部生成' : '只生成未还款'}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    {formLoanGenerateAll ? '将立即为已到期月份创建流水记录' : '仅从下次还款日开始生成流水'}
                  </p>
                </div>

                {/* 贷款预览结果 */}
                <div>
                  {!loanPreview && (
                    <Button variant="outline" size="sm" className="text-xs" onClick={handleLoanPreview} disabled={previewLoading || !formLoanTotal || !formLoanTermMonths || !formLoanStartDate}>
                      {previewLoading ? <Spinner /> : '计算还款计划预览'}
                    </Button>
                  )}
                  {previewLoading && <Spinner className="mt-2" />}
                </div>
                {loanPreview && (
                  <>
                    <div className="flex gap-4 text-xs">
                      <span>月还款额: <strong className="text-primary">{formatMoney(loanPreview.monthlyPayment)}</strong></span>
                      <span>总还款: {formatMoney(loanPreview.totalPayment)}</span>
                      <span>总利息: {formatMoney(loanPreview.totalInterest)}</span>
                      {formLoanGenerateAll && (
                        <span className="text-primary">
                          将立即生成 {loanPreview.plan.filter(p => !dayjs(p.dueDate).isAfter(dayjs())).length} 期历史流水
                        </span>
                      )}
                    </div>
                    <RepaymentPlanTable plans={loanPreview.plan.map((p) => ({
                      id: String(p.period),
                      recurringTransactionId: '',
                      period: p.period,
                      dueDate: p.dueDate,
                      totalPayment: p.totalPayment,
                      principal: p.principal,
                      interest: p.interest,
                      remainingPrincipal: p.remainingPrincipal,
                      status: 'PENDING' as const,
                      generatedRecordId: null,
                    }))} />
                  </>
                )}
              </>
            )}

            {/* 触发时间 */}
            <div>
              <Label className="text-xs text-muted-foreground mb-1 block">触发时间</Label>
              {formRecurringType === 'LOAN' ? (
                <div className="flex items-center gap-2">
                  <span className="text-xs text-muted-foreground">每月</span>
                  <Input
                    aria-label="每月还款日"
                    type="number" min={1} max={31}
                    value={formLoanDay}
                    onChange={(e) => {
                      const d = Math.min(31, Math.max(1, parseInt(e.target.value) || 1))
                      setFormLoanDay(d)
                      setFormCron(`0 0 ${d} * *`)
                      clearFieldError('cron')
                    }}
                    className={cn('w-20 h-9', fieldErrors.cron && 'border-destructive')}
                  />
                  <span className="text-xs text-muted-foreground">号（当月无该日时自动落到月末）</span>
                </div>
              ) : (
                <RecurringScheduleEditor
                  rule={formScheduleRule}
                  holidayPolicy={formHolidayPolicy}
                  onChange={setFormScheduleRule}
                  onHolidayPolicyChange={setFormHolidayPolicy}
                />
              )}
              {fieldErrors.cron && <p className="mt-1 text-xs text-destructive">{fieldErrors.cron}</p>}
            </div>
          </div>
          </div>
          <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
            <Button variant="outline" onClick={() => setDialogOpen(false)}>取消</Button>
            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={handleSubmit} disabled={submitting}>
              {submitting ? '保存中...' : (editingId ? '保存' : '创建')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认 */}
      <AlertDialog open={!!deleteTarget} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除这条固定收支吗？已生成的流水不会被删除，还款计划将被清除。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <HoldConfirmButton onConfirm={handleDelete}>删除</HoldConfirmButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 执行记录 */}
      <Dialog open={!!historyTarget} onOpenChange={() => setHistoryTarget(null)}>
        <DialogTrigger />
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="shrink-0 border-b border-border px-6 py-4 pr-10">
            <DialogTitle>执行记录{historyTarget?.name ? ` · ${historyTarget.name}` : ''}</DialogTitle>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-3">
          {historyLoading ? (
            <Spinner className="py-8" />
          ) : historyList.length === 0 ? (
            <p className="text-sm text-muted-foreground text-center py-6">暂无执行记录</p>
          ) : (
            <div className="space-y-2">
              {historyList.map((exec) => (
                <div key={exec.id} className="rounded-lg border border-border p-3 text-xs space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{formatExecTime(exec.scheduledFor)}</span>
                    <Badge
                      variant={exec.status === 'SUCCESS' ? 'default' : 'destructive'}
                      className="text-[10px]"
                    >
                      {RECURRING_EXECUTION_STATUS_LABELS[exec.status]}
                    </Badge>
                    <span className="text-muted-foreground">第 {exec.attempt} 次尝试</span>
                    {exec.nextRetryAt && (
                      <span className="text-muted-foreground">下次重试 {formatExecTime(exec.nextRetryAt)}</span>
                    )}
                    {exec.status === 'FAILED' && (
                      <Button
                        size="sm"
                        variant="outline"
                        className="ml-auto h-6 text-[11px]"
                        disabled={retryingId === exec.id}
                        onClick={() => void handleRetryExecution(exec)}
                      >
                        {retryingId === exec.id ? '重试中...' : '重试'}
                      </Button>
                    )}
                  </div>
                  {exec.error && <p className="text-destructive break-words">{exec.error}</p>}
                  {exec.recordId && <p className="text-muted-foreground break-all">已生成流水：{exec.recordId}</p>}
                </div>
              ))}
            </div>
          )}
          </div>
        </DialogContent>
      </Dialog>

      {/* 还款计划查看 */}
      <Dialog open={!!planTarget} onOpenChange={() => setPlanTarget(null)}>
        <DialogTrigger />
        <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col gap-0 overflow-hidden p-0">
          <DialogHeader className="shrink-0 border-b border-border px-6 py-4 pr-10">
            <DialogTitle>还款计划</DialogTitle>
          </DialogHeader>
          <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4">
          {planTarget && (
            <div className="space-y-2">
              <div className="flex gap-4 text-xs text-muted-foreground">
                <span>总额: {formatMoney(planStats.total)}</span>
                <span>剩余: {formatMoney(planStats.remaining)}</span>
                <span>已还本金: {formatMoney(planStats.paidPrincipal)}</span>
                <span>已还利息: {formatMoney(planStats.paidInterest)}</span>
                <span>方式: {(METHOD_LABELS as Record<string, string>)[planTarget.loanInterestMethod || ''] || '-'}</span>
                <span>利率: {planTarget.loanInterestRate}%</span>
              </div>
              <RepaymentPlanTable plans={planTarget.repaymentPlans || []} />
            </div>
          )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
