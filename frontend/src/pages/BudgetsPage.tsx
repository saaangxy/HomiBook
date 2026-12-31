import { errorMessage, BUDGET_TYPE_LABELS, BUDGET_DIMENSION_LABELS } from '@homibook/core'
import { toast } from 'sonner'
import { useState, useEffect, useCallback, useMemo } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { HoldConfirmButton } from '@/components/ui/hold-confirm-button'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Alert, AlertDescription } from '@/components/ui/alert'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table'
import { Spinner } from '@/components/ui/spinner'
import { DictCombobox } from '@/components/DictCombobox'
import { TagCombobox } from '@/components/TagCombobox'
import { BudgetDetailSheet } from '@/components/BudgetDetailSheet'
import { TideProgress } from '@/components/ui/tide-progress'
import { budgetTone } from '@/lib/budget-tone'
import { DatePicker } from '@/components/ui/date-picker'
import { MonthPicker, YearPicker } from '@/components/ui/year-month-picker'
import { useBookStore } from '../stores/book'
import { useIsMobile } from '@/hooks/use-mobile'
import { budgetApi, type BudgetItem, type BudgetType, type BudgetOwnerOption } from '@/api/budget'
import { settingsApi } from '@/api/settings'
import { Plus, Copy, Trash2, Pencil, Search, Check, PiggyBank, TrendingUp, Info } from 'lucide-react'
import { cn } from '@/lib/utils'

const MONTHS = Array.from({ length: 12 }, (_, i) => i + 1)

function BudgetTypeBadge({ type }: { type: BudgetType }) {
  return type === 'FIXED'
    ? <Badge variant="outline" className="text-xs border-[#3b82f6]/50 text-[#3b82f6]">{BUDGET_TYPE_LABELS.FIXED}</Badge>
    : <Badge variant="outline" className="text-xs border-primary/50 text-primary">{BUDGET_TYPE_LABELS.FREE}</Badge>
}

/** 维度列：分类 / 标签 / 成员，未限定的维度不展示 */
function BudgetDimensions({ budget, categoryLabels }: { budget: BudgetItem; categoryLabels: Record<string, string> }) {
  const hasAny = budget.categoryCode || (budget.tags?.length ?? 0) > 0 || budget.ownerId
  if (!hasAny) return <span className="text-xs text-muted-foreground">全部</span>
  return (
    <div className="flex flex-wrap items-center gap-1">
      {budget.categoryCode && (
        <Badge variant="outline" className="text-[10px]">
          {BUDGET_DIMENSION_LABELS.category}：{categoryLabels[budget.categoryCode] || budget.categoryCode}
        </Badge>
      )}
      {budget.tags?.map((t) => (
        <Badge key={t} variant="secondary" className="text-[10px]">{BUDGET_DIMENSION_LABELS.project}：{t}</Badge>
      ))}
      {budget.ownerId && (
        <Badge variant="secondary" className="text-[10px]">{BUDGET_DIMENSION_LABELS.member}：{budget.ownerName || '成员'}</Badge>
      )}
    </div>
  )
}

interface DimensionGroup {
  key: string
  name: string
  amount: number
  actual: number
}

/** 维度汇总卡片：按成员/分类/项目聚合预算与实际支出 */
function DimensionSummaryCard({ title, groups }: { title: string; groups: DimensionGroup[] }) {
  if (groups.length === 0) {
    return (
      <Card>
        <CardContent className="py-4">
          <div className="text-xs font-medium mb-2">{title}</div>
          <div className="text-xs text-muted-foreground">暂无相关预算</div>
        </CardContent>
      </Card>
    )
  }
  return (
    <Card>
      <CardContent className="py-4 space-y-2.5">
        <div className="text-xs font-medium">{title}</div>
        {groups.slice(0, 5).map((g) => {
          const percent = g.amount > 0 ? (g.actual / g.amount) * 100 : 0
          return (
            <div key={g.key} className="space-y-1">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="truncate">{g.name}</span>
                <span className={percent > 100 ? 'text-[#ef4444] tabular-nums' : 'text-muted-foreground tabular-nums'}>
                  ¥{g.actual.toFixed(0)} / ¥{g.amount.toFixed(0)} · {percent.toFixed(0)}%
                </span>
              </div>
              <TideProgress
                percent={percent}
                tone={budgetTone(percent)}
                showLabel={false}
                className="h-4 w-full"
                ariaLabel={`${title} ${g.name} 使用进度`}
              />
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}

function UsageBar({ percent, remaining }: { percent: number; remaining: number }) {
  return (
    <div className="flex items-center gap-2">
      <TideProgress
        percent={percent}
        tone={budgetTone(percent)}
        className="h-4 min-w-[84px] flex-1"
        ariaLabel="预算使用进度"
      />
      <span className={`text-xs tabular-nums w-20 text-right ${remaining < 0 ? 'text-[#ef4444]' : 'text-muted-foreground'}`}>
        {remaining < 0 ? `超支 ¥${Math.abs(remaining).toFixed(2)}` : `剩余 ¥${remaining.toFixed(2)}`}
      </span>
    </div>
  )
}

export function BudgetsPage() {
  const currentBookId = useBookStore((s) => s.currentBookId)
  const isMobile = useIsMobile()
  const [fixedBudgets, setFixedBudgets] = useState<BudgetItem[]>([])
  const [freeBudgets, setFreeBudgets] = useState<BudgetItem[]>([])
  const [loading, setLoading] = useState(false)

  // 筛选
  const now = new Date()
  const [year, setYear] = useState(now.getFullYear())
  const [month, setMonth] = useState<number | undefined>(now.getMonth() + 1)
  const [tabView, setTabView] = useState<'ALL' | 'FIXED' | 'FREE'>('ALL')
  const [searchName, setSearchName] = useState('')
  const [freeStartDate, setFreeStartDate] = useState('')
  const [freeEndDate, setFreeEndDate] = useState('')
  // 维度筛选
  const [filterCategory, setFilterCategory] = useState('')
  const [filterTag, setFilterTag] = useState('')
  const [filterOwner, setFilterOwner] = useState('')
  const [members, setMembers] = useState<BudgetOwnerOption[]>([])
  const [categoryLabels, setCategoryLabels] = useState<Record<string, string>>({})

  // 对话框状态
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingBudget, setEditingBudget] = useState<BudgetItem | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<BudgetItem | null>(null)
  const [detailBudget, setDetailBudget] = useState<BudgetItem | null>(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [copyOpen, setCopyOpen] = useState(false)

  // 批量编辑
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [batchEditOpen, setBatchEditOpen] = useState(false)
  const [batchEditAmount, setBatchEditAmount] = useState('')
  const [batchEditCategory, setBatchEditCategory] = useState('')
  const [batchEditTags, setBatchEditTags] = useState<string[]>([])
  const [batchEditOwner, setBatchEditOwner] = useState('')
  const [batchEditStartDate, setBatchEditStartDate] = useState('')
  const [batchEditEndDate, setBatchEditEndDate] = useState('')
  const [batchEditRemark, setBatchEditRemark] = useState('')
  const [batchEditSaving, setBatchEditSaving] = useState(false)

  // 表单
  const [formName, setFormName] = useState('')
  const [formType, setFormType] = useState<BudgetType>('FIXED')
  const [formAmount, setFormAmount] = useState('')
  const [formCategory, setFormCategory] = useState('')
  const [formMonth, setFormMonth] = useState(now.getMonth() + 1)
  const [formTags, setFormTags] = useState<string[]>([])
  const [formOwner, setFormOwner] = useState('')
  const [formStartDate, setFormStartDate] = useState('')
  const [formEndDate, setFormEndDate] = useState('')
  const [formRemark, setFormRemark] = useState('')
  const [formSaving, setFormSaving] = useState(false)

  // 批量生成表单
  const [batchName, setBatchName] = useState('')
  const [batchType, setBatchType] = useState<BudgetType>('FIXED')
  const [batchAmount, setBatchAmount] = useState('')
  const [batchCategory, setBatchCategory] = useState('')
  const [batchMonths, setBatchMonths] = useState<number[]>([])
  const [batchTags, setBatchTags] = useState<string[]>([])
  const [batchOwner, setBatchOwner] = useState('')
  const [batchStartDate, setBatchStartDate] = useState('')
  const [batchEndDate, setBatchEndDate] = useState('')
  const [batchYear, setBatchYear] = useState(now.getFullYear())
  const [batchRemark, setBatchRemark] = useState('')
  const [batchSaving, setBatchSaving] = useState(false)

  // 复制表单
  const [copySourceYear, setCopySourceYear] = useState(now.getFullYear())
  const [copySourceMonth, setCopySourceMonth] = useState(now.getMonth() + 1)
  const [copyTargets, setCopyTargets] = useState<Array<{ year: number; month: number }>>([])
  const [copyTargetYear, setCopyTargetYear] = useState(now.getFullYear())
  const [copySaving, setCopySaving] = useState(false)

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  const loadFixedBudgets = useCallback(async () => {
    if (!currentBookId) return
    try {
      const data = await budgetApi.listFixed({ bookId: currentBookId, year, month })
      setFixedBudgets(data)
    } catch (e) {
      toast.error(errorMessage(e, '加载月度预算失败'))
    }
  }, [currentBookId, year, month])

  const loadFreeBudgets = useCallback(async () => {
    if (!currentBookId) return
    try {
      const data = await budgetApi.listFree({
        bookId: currentBookId,
        startDate: freeStartDate || undefined,
        endDate: freeEndDate || undefined,
      })
      setFreeBudgets(data)
    } catch (e) {
      toast.error(errorMessage(e, '加载项目预算失败'))
    }
  }, [currentBookId, freeStartDate, freeEndDate])

  useEffect(() => {
    if (!currentBookId) return
    setLoading(true)
    const promises: Promise<any>[] = []
    if (tabView !== 'FREE') promises.push(loadFixedBudgets())
    if (tabView !== 'FIXED') promises.push(loadFreeBudgets())
    Promise.all(promises).finally(() => setLoading(false))
  }, [currentBookId, tabView, loadFixedBudgets, loadFreeBudgets])

  // 家庭成员维度选项
  useEffect(() => {
    if (!currentBookId) return
    budgetApi.listMembers(currentBookId).then(setMembers).catch(() => {})
  }, [currentBookId])

  // 分类编码 → 名称（支出 + 收入）
  useEffect(() => {
    Promise.all([
      settingsApi.getDictionary('transaction_category_expense'),
      settingsApi.getDictionary('transaction_category_income'),
    ])
      .then(([expense, income]) => {
        const map: Record<string, string> = {}
        for (const d of [...expense, ...income]) map[d.code] = d.label
        setCategoryLabels(map)
      })
      .catch(() => {})
  }, [])

  const matchesDimensions = (b: BudgetItem) =>
    (!filterCategory || b.categoryCode === filterCategory) &&
    (!filterTag || (b.tags || []).includes(filterTag)) &&
    (!filterOwner || b.ownerId === filterOwner)

  // 前端名称 + 维度筛选
  const filteredFixedBudgets = fixedBudgets.filter((b) =>
    (!searchName.trim() || b.name.toLowerCase().includes(searchName.trim().toLowerCase())) && matchesDimensions(b)
  )
  const filteredFreeBudgets = freeBudgets.filter((b) =>
    (!searchName.trim() || b.name.toLowerCase().includes(searchName.trim().toLowerCase())) && matchesDimensions(b)
  )

  // 打开创建弹窗
  const openCreate = () => {
    setEditingBudget(null)
    setFieldErrors({})
    setFormName('')
    setFormType('FIXED')
    setFormAmount('')
    setFormCategory('')
    setFormMonth(month ?? now.getMonth() + 1)
    setFormTags([])
    setFormOwner('')
    setFormStartDate('')
    setFormEndDate('')
    setFormRemark('')
    setDialogOpen(true)
  }

  // 打开编辑弹窗
  const openEdit = (b: BudgetItem) => {
    setEditingBudget(b)
    setFieldErrors({})
    setFormName(b.name)
    setFormType(b.type as BudgetType)
    setFormAmount(String(b.amount))
    setFormCategory(b.categoryCode || '')
    setFormMonth(b.month)
    setFormTags(b.tags || [])
    setFormOwner(b.ownerId || '')
    setFormStartDate(b.startDate ? b.startDate.slice(0, 10) : '')
    setFormEndDate(b.endDate ? b.endDate.slice(0, 10) : '')
    setFormRemark(b.remark || '')
    setDialogOpen(true)
  }

  // 保存（创建/编辑）
  const handleSave = async () => {
    if (!currentBookId) return
    const errors: Record<string, string> = {}
    if (!formName.trim()) errors.name = '请输入预算名称'
    if (!formAmount || Number(formAmount) <= 0) errors.amount = '请输入有效金额'
    if (formType === 'FREE' && !formCategory && formTags.length === 0 && !formOwner) {
      errors.dimension = '项目预算请至少选择分类、标签或成员之一'
    }
    if (Object.keys(errors).length > 0) { setFieldErrors(errors); return }
    setFieldErrors({})

    setFormSaving(true)
    try {
      if (editingBudget) {
        await budgetApi.update(editingBudget.id, {
          name: formName.trim(),
          amount: Number(formAmount),
          categoryCode: formCategory || null,
          tags: formTags,
          ownerId: formOwner || null,
          startDate: formType === 'FREE' ? (formStartDate || null) : null,
          endDate: formType === 'FREE' ? (formEndDate || null) : null,
          remark: formRemark || null,
        })
      } else {
        await budgetApi.create({
          accountBookId: currentBookId,
          name: formName.trim(),
          type: formType,
          year,
          month: formType === 'FREE' ? 0 : formMonth,
          amount: Number(formAmount),
          categoryCode: formCategory || undefined,
          tags: formTags.length > 0 ? formTags : undefined,
          ownerId: formOwner || undefined,
          startDate: formType === 'FREE' ? (formStartDate || undefined) : undefined,
          endDate: formType === 'FREE' ? (formEndDate || undefined) : undefined,
          remark: formRemark || undefined,
        })
      }
      setDialogOpen(false)
      await loadFixedBudgets()
      await loadFreeBudgets()
} catch (e) {
      toast.error(errorMessage(e, '保存失败'))
    } finally {
      setFormSaving(false)
    }
  }

  // 删除
  const handleDelete = async () => {
    if (!deleteTarget) return
    try {
      await budgetApi.delete(deleteTarget.id)
      setDeleteTarget(null)
      await loadFixedBudgets()
      await loadFreeBudgets()
} catch (e) {
      // 确认弹窗打开中页面级错误会被遮住，用 toast 提示后端返回原因
      toast.error(errorMessage(e, '删除预算失败'))
    }
  }

  // 批量生成
  const handleBatchCreate = async () => {
    if (!currentBookId) return
    const errors: Record<string, string> = {}
    if (!batchName.trim()) errors.name = '请输入预算名称'
    if (!batchAmount || Number(batchAmount) <= 0) errors.amount = '请输入有效金额'
    if (batchType === 'FIXED' && batchMonths.length === 0) errors.months = '请至少选择一个月份'
    if (batchType === 'FREE' && !batchCategory && batchTags.length === 0 && !batchOwner) {
      errors.dimension = '项目预算请至少选择分类、标签或成员之一'
    }
    if (Object.keys(errors).length > 0) { setFieldErrors(errors); return }
    setFieldErrors({})

    setBatchSaving(true)
    try {
      await budgetApi.batchCreate({
        accountBookId: currentBookId,
        name: batchName.trim(),
        type: batchType,
        amount: Number(batchAmount),
        categoryCode: batchCategory || undefined,
        tags: batchTags.length > 0 ? batchTags : undefined,
        ownerId: batchOwner || undefined,
        months: batchType === 'FREE' ? [0] : batchMonths,
        year: batchType === 'FREE' ? now.getFullYear() : batchYear,
        startDate: batchType === 'FREE' ? (batchStartDate || undefined) : undefined,
        endDate: batchType === 'FREE' ? (batchEndDate || undefined) : undefined,
        remark: batchRemark || undefined,
      })
      setBatchOpen(false)
      await loadFixedBudgets()
      await loadFreeBudgets()
} catch (e) {
      toast.error(errorMessage(e, '批量生成预算失败'))
    } finally {
      setBatchSaving(false)
    }
  }

  // 复制
  const handleCopy = async () => {
    if (!currentBookId) return
    if (copyTargets.length === 0) return

    setCopySaving(true)
    try {
      await budgetApi.copy({
        accountBookId: currentBookId,
        sourceYear: copySourceYear,
        sourceMonth: copySourceMonth,
        targetMonths: copyTargets,
      })
      setCopyOpen(false)
      await loadFixedBudgets()
      await loadFreeBudgets()
} catch (e) {
      toast.error(errorMessage(e, '复制预算失败'))
    } finally {
      setCopySaving(false)
    }
  }

  // 批量编辑
  const handleBatchEdit = async () => {
    if (selectedIds.size === 0) return

    const errors: Record<string, string> = {}
    if (!batchEditAmount.trim() && !batchEditCategory && !batchEditRemark.trim() && batchEditTags.length === 0 && !batchEditOwner && !batchEditStartDate && !batchEditEndDate) {
      errors.form = '请至少填写一个要修改的字段'
    }
    if (batchEditAmount.trim() && (isNaN(Number(batchEditAmount)) || Number(batchEditAmount) <= 0)) {
      errors.amount = '请输入有效的金额'
    }
    if (Object.keys(errors).length > 0) { setFieldErrors(errors); return }
    setFieldErrors({})

    setBatchEditSaving(true)
    try {
      const data: any = {}
      if (batchEditAmount.trim()) data.amount = Number(batchEditAmount)
      if (batchEditCategory) data.categoryCode = batchEditCategory
      if (batchEditTags.length > 0) data.tags = batchEditTags
      if (batchEditOwner) data.ownerId = batchEditOwner
      if (batchEditStartDate) data.startDate = batchEditStartDate
      if (batchEditEndDate) data.endDate = batchEditEndDate
      if (batchEditRemark.trim()) data.remark = batchEditRemark.trim()

      await budgetApi.batchUpdate({ ids: Array.from(selectedIds), data })
      setBatchEditOpen(false)
      setSelectedIds(new Set())
      await loadFixedBudgets()
      await loadFreeBudgets()
} catch (e) {
      toast.error(errorMessage(e, '批量更新失败'))
    } finally {
      setBatchEditSaving(false)
    }
  }

  const toggleBatchMonth = (m: number) => {
    setBatchMonths((prev) => prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m].sort())
    clearFieldError('months')
  }

  const toggleCopyTarget = (targetYear: number, targetMonth: number) => {
    setCopyTargets((prev) => {
      const exists = prev.some((t) => t.year === targetYear && t.month === targetMonth)
      if (exists) return prev.filter((t) => !(t.year === targetYear && t.month === targetMonth))
      return [...prev, { year: targetYear, month: targetMonth }]
    })
  }

  const visibleBudgets = useMemo(
    () => tabView === 'FREE' ? filteredFreeBudgets
      : tabView === 'FIXED' ? filteredFixedBudgets
      : [...filteredFixedBudgets, ...filteredFreeBudgets],
    [tabView, filteredFixedBudgets, filteredFreeBudgets],
  )

  const summaryData = useMemo(() => {
    const totalBudget = visibleBudgets.reduce((s, b) => s + b.amount, 0)
    const totalActual = visibleBudgets.reduce((s, b) => s + (b.actualAmount ?? 0), 0)
    return {
      totalBudget,
      totalActual,
      totalRemaining: totalBudget - totalActual,
      totalUsagePercent: totalBudget > 0 ? (totalActual / totalBudget) * 100 : 0,
    }
  }, [visibleBudgets])

  // 维度筛选选项
  const categoryOptions = useMemo(() => {
    const codes = new Set<string>()
    for (const b of [...fixedBudgets, ...freeBudgets]) if (b.categoryCode) codes.add(b.categoryCode)
    return Array.from(codes).map((code) => ({ value: code, label: categoryLabels[code] || code }))
  }, [fixedBudgets, freeBudgets, categoryLabels])

  const tagOptions = useMemo(() => {
    const tags = new Set<string>()
    for (const b of [...fixedBudgets, ...freeBudgets]) for (const t of b.tags || []) tags.add(t)
    return Array.from(tags).map((t) => ({ value: t, label: t }))
  }, [fixedBudgets, freeBudgets])

  const ownerOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const m of members) map.set(m.userId, m.name)
    for (const b of [...fixedBudgets, ...freeBudgets]) {
      if (b.ownerId) map.set(b.ownerId, b.ownerName || '成员')
    }
    return Array.from(map, ([value, label]) => ({ value, label }))
  }, [members, fixedBudgets, freeBudgets])

  // 维度汇总：同一预算会同时计入其涉及的每个维度组（多标签预算计入多个项目）
  const dimensionSummary = useMemo(() => {
    const member = new Map<string, DimensionGroup>()
    const category = new Map<string, DimensionGroup>()
    const project = new Map<string, DimensionGroup>()
    const add = (map: Map<string, DimensionGroup>, key: string, name: string, b: BudgetItem) => {
      const g = map.get(key) ?? { key, name, amount: 0, actual: 0 }
      g.amount += b.amount
      g.actual += b.actualAmount ?? 0
      map.set(key, g)
    }
    for (const b of visibleBudgets) {
      if (b.ownerId) add(member, b.ownerId, b.ownerName || '成员', b)
      if (b.categoryCode) add(category, b.categoryCode, categoryLabels[b.categoryCode] || b.categoryCode, b)
      for (const t of b.tags || []) add(project, t, t, b)
    }
    const sorted = (map: Map<string, DimensionGroup>) =>
      Array.from(map.values()).sort((a, b) => b.amount - a.amount)
    return { member: sorted(member), category: sorted(category), project: sorted(project) }
  }, [visibleBudgets, categoryLabels])

  // 选择勾选
  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleSelectAll = (items: BudgetItem[]) => {
    if (items.length > 0 && items.every((b) => selectedIds.has(b.id))) {
      setSelectedIds(new Set())
    } else {
      setSelectedIds(new Set(items.map((b) => b.id)))
    }
  }

  const renderTable = (items: BudgetItem[], showMonth = true) => (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-[40px]">
            <button
              className="flex h-4 w-4 items-center justify-center rounded border border-border hover:bg-muted"
              onClick={() => toggleSelectAll(items)}
            >
              {items.length > 0 && items.every((b) => selectedIds.has(b.id)) && (
                <Check className="h-3 w-3 text-primary" />
              )}
            </button>
          </TableHead>
          <TableHead className="w-[140px]">名称</TableHead>
          {showMonth && <TableHead className="w-[60px]">月份</TableHead>}
          <TableHead className="w-[70px]">类型</TableHead>
          <TableHead className="w-[220px]">维度</TableHead>
          <TableHead className="text-right w-[100px]">预算额</TableHead>
          <TableHead className="text-right w-[100px]">实际支出</TableHead>
          <TableHead className="w-[200px]">使用进度</TableHead>
          <TableHead className="text-right w-[80px]">操作</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((b) => {
          const actual = b.actualAmount ?? 0
          const percent = b.amount > 0 ? (actual / b.amount) * 100 : 0
          const remaining = b.amount - actual
          return (
            <TableRow key={b.id}>
              <TableCell>
                <button
                  className={cn(
                    'flex h-4 w-4 items-center justify-center rounded border border-border hover:bg-muted',
                    selectedIds.has(b.id) && 'bg-primary border-primary',
                  )}
                  onClick={() => toggleSelect(b.id)}
                >
                  {selectedIds.has(b.id) && <Check className="h-3 w-3 text-white" />}
                </button>
              </TableCell>
              <TableCell className="font-medium">{b.name}</TableCell>
              {showMonth && <TableCell className="text-muted-foreground">{b.month}月</TableCell>}
              <TableCell><BudgetTypeBadge type={b.type as BudgetType} /></TableCell>
              <TableCell><BudgetDimensions budget={b} categoryLabels={categoryLabels} /></TableCell>
              <TableCell className="text-right tabular-nums">¥{b.amount.toFixed(2)}</TableCell>
              <TableCell className="text-right tabular-nums">¥{actual.toFixed(2)}</TableCell>
              <TableCell>
                <UsageBar percent={percent} remaining={remaining} />
              </TableCell>
              <TableCell className="text-right">
                <div className="flex items-center justify-end gap-1">
                  <button className="p-1 hover:bg-muted rounded" onClick={() => setDetailBudget(b)} title="查看明细">
                    <Info size={14} />
                  </button>
                  <button className="p-1 hover:bg-muted rounded" onClick={() => openEdit(b)}>
                    <Pencil size={14} />
                  </button>
                  <button className="p-1 hover:bg-muted rounded text-[#ef4444]" onClick={() => setDeleteTarget(b)}>
                    <Trash2 size={14} />
                  </button>
                </div>
              </TableCell>
            </TableRow>
          )
        })}
        {items.length === 0 && (
          <TableRow>
            <TableCell colSpan={showMonth ? (tabView !== 'FIXED' ? 9 : 8) : 8} className="text-center text-muted-foreground py-8">
              暂无预算数据
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  )

  const renderCards = (items: BudgetItem[], showMonth = true) => (
    <div className="space-y-2">
      {items.map((b) => {
        const actual = b.actualAmount ?? 0
        const percent = b.amount > 0 ? (actual / b.amount) * 100 : 0
        const remaining = b.amount - actual
        return (
          <div key={b.id} className="p-3 rounded-xl border border-border hover:bg-accent/60">
            <div className="flex items-center gap-2 mb-2">
              <button
                className={cn(
                  'flex h-4 w-4 items-center justify-center rounded border border-border shrink-0',
                  selectedIds.has(b.id) && 'bg-primary border-primary',
                )}
                onClick={() => toggleSelect(b.id)}
              >
                {selectedIds.has(b.id) && <Check className="h-3 w-3 text-white" />}
              </button>
              <span className="font-medium text-sm truncate">{b.name}</span>
              {showMonth && <span className="text-xs text-muted-foreground">{b.month}月</span>}
              <BudgetTypeBadge type={b.type as BudgetType} />
              <span className="ml-auto text-sm font-bold tabular-nums">¥{b.amount.toFixed(2)}</span>
            </div>
            <div className="text-xs mb-2">
              <BudgetDimensions budget={b} categoryLabels={categoryLabels} />
              {b.type === 'FREE' && (b.startDate || b.endDate) && (
                <div className="text-[10px] text-muted-foreground mt-1">
                  {b.startDate ? b.startDate.slice(0, 10) : '...'} ~ {b.endDate ? b.endDate.slice(0, 10) : '...'}
                </div>
              )}
            </div>
            <div className="mb-2">
              <UsageBar percent={percent} remaining={remaining} />
            </div>
            <div className="flex items-center justify-end gap-1">
              <button className="p-1 hover:bg-muted rounded" onClick={() => setDetailBudget(b)} title="查看明细">
                <Info size={14} />
              </button>
              <button className="p-1 hover:bg-muted rounded" onClick={() => openEdit(b)}>
                <Pencil size={14} />
              </button>
              <button className="p-1 hover:bg-muted rounded text-[#ef4444]" onClick={() => setDeleteTarget(b)}>
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        )
      })}
      {items.length === 0 && (
        <div className="text-center text-muted-foreground py-8">暂无预算数据</div>
      )}
    </div>
  )

  const renderList = (items: BudgetItem[], showMonth = true) =>
    isMobile ? renderCards(items, showMonth) : renderTable(items, showMonth)

  return (
    <div className="space-y-6 p-6">
      {!currentBookId && (
        <Alert>
          <AlertDescription>请先选择或创建一个账本</AlertDescription>
        </Alert>
      )}

      {/* 工具栏 */}
      <div className="flex flex-wrap items-center gap-3">
        <Tabs value={tabView} onValueChange={(v) => setTabView(v as any)}>
          <TabsList>
            <TabsTrigger value="ALL">全部</TabsTrigger>
            <TabsTrigger value="FIXED">{BUDGET_TYPE_LABELS.FIXED}预算</TabsTrigger>
            <TabsTrigger value="FREE">{BUDGET_TYPE_LABELS.FREE}预算</TabsTrigger>
          </TabsList>
        </Tabs>

        <div className="flex-1" />

        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
          <Input
            aria-label="搜索预算名称"
            className="h-9 pl-8 w-[180px]"
            placeholder="搜索预算名称..."
            value={searchName}
            onChange={(e) => setSearchName(e.target.value)}
          />
        </div>

        {/* 维度筛选 */}
        <Select value={filterCategory || 'all'} onValueChange={(v) => setFilterCategory(v === 'all' ? '' : v)}>
          <SelectTrigger className="h-9 w-[130px]" aria-label="按分类筛选">
            <SelectValue placeholder="全部分类" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部分类</SelectItem>
            {categoryOptions.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={filterTag || 'all'} onValueChange={(v) => setFilterTag(v === 'all' ? '' : v)}>
          <SelectTrigger className="h-9 w-[130px]" aria-label="按标签筛选">
            <SelectValue placeholder="全部标签" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部标签</SelectItem>
            {tagOptions.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select value={filterOwner || 'all'} onValueChange={(v) => setFilterOwner(v === 'all' ? '' : v)}>
          <SelectTrigger className="h-9 w-[130px]" aria-label="按成员筛选">
            <SelectValue placeholder="全部成员" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部成员</SelectItem>
            {ownerOptions.map((o) => (
              <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button variant="outline" size="sm" onClick={() => { setCopySourceYear(year); setCopySourceMonth(month ?? now.getMonth() + 1); setCopyTargets([]); setCopyOpen(true) }}>
          <Copy size={14} className="mr-1" />复制预算
        </Button>
        <Button variant="outline" size="sm" onClick={() => { setFieldErrors({}); setBatchName(''); setBatchType('FIXED'); setBatchAmount(''); setBatchCategory(''); setBatchTags([]); setBatchOwner(''); setBatchStartDate(''); setBatchEndDate(''); setBatchMonths([]); setBatchYear(year); setBatchRemark(''); setBatchOpen(true) }}>
          批量添加
        </Button>
        <Button size="sm" onClick={openCreate}>
          <Plus size={14} className="mr-1" />添加预算
        </Button>
      </div>

      {/* 批量编辑操作栏 */}
      {selectedIds.size > 0 && (
        <div className="flex items-center gap-3 px-4 py-2 bg-muted/50 rounded-lg">
          <span className="text-sm">已选择 {selectedIds.size} 条预算</span>
          <Button size="sm" variant="outline" onClick={() => {
            setFieldErrors({})
            setBatchEditAmount('')
            setBatchEditCategory('')
            setBatchEditTags([])
            setBatchEditOwner('')
            setBatchEditStartDate('')
            setBatchEditEndDate('')
            setBatchEditRemark('')
            setBatchEditOpen(true)
          }}>
            批量编辑
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setSelectedIds(new Set())}>
            取消选择
          </Button>
        </div>
      )}

      {/* 汇总卡片 */}
      {summaryData.totalBudget > 0 && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <Card>
            <CardContent className="pt-6">
              <div className="text-xs text-muted-foreground mb-1">{month ? `${month}月` : '年度'}总预算</div>
              <div className="text-2xl font-bold tabular-nums">¥{summaryData.totalBudget.toFixed(2)}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="text-xs text-muted-foreground mb-1">实际支出</div>
              <div className="text-2xl font-bold tabular-nums">¥{summaryData.totalActual.toFixed(2)}</div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="text-xs text-muted-foreground mb-1">剩余预算</div>
              <div className={`text-2xl font-bold tabular-nums ${summaryData.totalRemaining < 0 ? 'text-[#ef4444]' : 'text-[#22c55e]'}`}>
                ¥{summaryData.totalRemaining.toFixed(2)}
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="pt-6">
              <div className="text-xs text-muted-foreground mb-1">使用率</div>
              <div className={`text-2xl font-bold tabular-nums ${summaryData.totalUsagePercent > 100 ? 'text-[#ef4444]' : summaryData.totalUsagePercent > 80 ? 'text-primary' : 'text-[#22c55e]'}`}>
                {summaryData.totalUsagePercent.toFixed(1)}%
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* 维度汇总 */}
      {!loading && (dimensionSummary.member.length > 0 || dimensionSummary.category.length > 0 || dimensionSummary.project.length > 0) && (
        <div className="space-y-2">
          <h2 className="text-sm font-semibold">维度汇总</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <DimensionSummaryCard title={`按${BUDGET_DIMENSION_LABELS.member}`} groups={dimensionSummary.member} />
            <DimensionSummaryCard title={`按${BUDGET_DIMENSION_LABELS.category}`} groups={dimensionSummary.category} />
            <DimensionSummaryCard title={`按${BUDGET_DIMENSION_LABELS.project}`} groups={dimensionSummary.project} />
          </div>
          <p className="text-[11px] text-muted-foreground">
            同一预算会同时计入其限定的维度；多标签预算会分别计入各标签。
          </p>
        </div>
      )}

      {/* 加载 */}
      {loading && (
        <div className="flex justify-center py-12">
          <Spinner />
        </div>
      )}

      {/* 预算列表 */}
      {!loading && (
        <div className="space-y-6">
          {tabView !== 'FREE' && (
            <div>
              <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
                <PiggyBank size={18} />{BUDGET_TYPE_LABELS.FIXED}预算
              </h2>
              <div className="flex items-center gap-3 mb-3">
                <YearPicker year={year} onChange={setYear} className="w-[104px]" />
                <MonthPicker year={year} month={month} onYearChange={setYear} onChange={setMonth} className="w-[104px]" />
              </div>
              {renderList(filteredFixedBudgets)}
            </div>
          )}
          {tabView !== 'FIXED' && (
            <div>
              <h2 className="text-lg font-semibold mb-3 flex items-center gap-2">
                <TrendingUp size={18} />{BUDGET_TYPE_LABELS.FREE}预算
              </h2>
              <div className="flex items-center gap-3 mb-3">
                <DatePicker
                  value={freeStartDate}
                  onChange={setFreeStartDate}
                  placeholder="起始日期（可选）"
                  compact
                />
                <DatePicker
                  value={freeEndDate}
                  onChange={setFreeEndDate}
                  placeholder="结束日期（可选）"
                  compact
                />
              </div>
              {renderList(filteredFreeBudgets, false)}
            </div>
          )}
        </div>
      )}

      {/* 创建/编辑弹窗 */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogTrigger />
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingBudget ? '编辑预算' : '添加预算'}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>类型</Label>
              <Select value={formType} onValueChange={(v) => { setFormType(v as BudgetType); clearFieldError('dimension') }} disabled={!!editingBudget}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="FIXED">{BUDGET_TYPE_LABELS.FIXED}预算（按自然月统计）</SelectItem>
                  <SelectItem value="FREE">{BUDGET_TYPE_LABELS.FREE}预算（按标签统计，可跨月）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>名称</Label>
              <Input aria-label="名称" value={formName} onChange={(e) => { setFormName(e.target.value); clearFieldError('name') }} placeholder="如：房租、饮食、三亚旅游" className={fieldErrors.name ? 'border-destructive' : undefined} />
              {fieldErrors.name && <p className="mt-1 text-xs text-destructive">{fieldErrors.name}</p>}
            </div>
            <div>
              <Label>金额</Label>
              <Input aria-label="金额" type="number" value={formAmount} onChange={(e) => { setFormAmount(e.target.value); clearFieldError('amount') }} placeholder="预算金额" className={fieldErrors.amount ? 'border-destructive' : undefined} />
              {fieldErrors.amount && <p className="mt-1 text-xs text-destructive">{fieldErrors.amount}</p>}
            </div>

            {/* 维度：分类 / 项目 / 成员，可组合 */}
            <div>
              <Label>{BUDGET_DIMENSION_LABELS.category}（可选）</Label>
              <DictCombobox
                groups={['transaction_category_expense', 'transaction_category_income']}
                value={formCategory}
                onChange={(v) => { setFormCategory(v); clearFieldError('dimension') }}
                placeholder="不限分类"
              />
            </div>
            <div>
              <Label>标签（可选，多标签为或关系）</Label>
              <TagCombobox
                value={formTags}
                onChange={(tags) => { setFormTags(tags); clearFieldError('dimension') }}
                bookId={currentBookId || ''}
                placeholder="不限项目"
              />
            </div>
            <div>
              <Label>{BUDGET_DIMENSION_LABELS.member}（可选）</Label>
              <Select value={formOwner || 'all'} onValueChange={(v) => { setFormOwner(v === 'all' ? '' : v); clearFieldError('dimension') }}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">不限成员</SelectItem>
                  {ownerOptions.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {fieldErrors.dimension && <p className="text-xs text-destructive">{fieldErrors.dimension}</p>}

            {formType === 'FIXED' ? (
              <div>
                <Label>月份</Label>
                <Select value={String(formMonth)} onValueChange={(v) => setFormMonth(Number(v))} disabled={!!editingBudget}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MONTHS.map((m) => (
                      <SelectItem key={m} value={String(m)}>{m}月</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <div className="flex gap-3">
                <div className="flex-1">
                  <Label>统计起始日期（可选）</Label>
                  <DatePicker value={formStartDate} onChange={setFormStartDate} placeholder="选择起始日期" />
                </div>
                <div className="flex-1">
                  <Label>统计结束日期（可选）</Label>
                  <DatePicker value={formEndDate} onChange={setFormEndDate} placeholder="选择结束日期" />
                </div>
              </div>
            )}
            <div>
              <Label>备注（可选）</Label>
              <Input aria-label="备注" value={formRemark} onChange={(e) => setFormRemark(e.target.value)} placeholder="备注" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDialogOpen(false)}>取消</Button>
            <Button onClick={handleSave} disabled={formSaving}>
              {formSaving ? <Spinner /> : editingBudget ? '保存' : '创建'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 批量添加弹窗 */}
      <Dialog open={batchOpen} onOpenChange={setBatchOpen}>
        <DialogTrigger />
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>批量添加预算</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>类型</Label>
              <Select value={batchType} onValueChange={(v) => { setBatchType(v as BudgetType); clearFieldError('dimension') }}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="FIXED">{BUDGET_TYPE_LABELS.FIXED}预算</SelectItem>
                  <SelectItem value="FREE">{BUDGET_TYPE_LABELS.FREE}预算</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label>名称</Label>
              <Input aria-label="名称" value={batchName} onChange={(e) => { setBatchName(e.target.value); clearFieldError('name') }} placeholder="预算名称" className={fieldErrors.name ? 'border-destructive' : undefined} />
              {fieldErrors.name && <p className="mt-1 text-xs text-destructive">{fieldErrors.name}</p>}
            </div>
            <div>
              <Label>金额</Label>
              <Input aria-label="金额" type="number" value={batchAmount} onChange={(e) => { setBatchAmount(e.target.value); clearFieldError('amount') }} className={fieldErrors.amount ? 'border-destructive' : undefined} />
              {fieldErrors.amount && <p className="mt-1 text-xs text-destructive">{fieldErrors.amount}</p>}
            </div>
            <div>
              <Label>{BUDGET_DIMENSION_LABELS.category}（可选）</Label>
              <DictCombobox
                groups={['transaction_category_expense', 'transaction_category_income']}
                value={batchCategory}
                onChange={(v) => { setBatchCategory(v); clearFieldError('dimension') }}
                placeholder="不限分类"
              />
            </div>
            <div>
              <Label>标签（可选，多标签为或关系）</Label>
              <TagCombobox
                value={batchTags}
                onChange={(tags) => { setBatchTags(tags); clearFieldError('dimension') }}
                bookId={currentBookId || ''}
                placeholder="不限项目"
              />
            </div>
            <div>
              <Label>{BUDGET_DIMENSION_LABELS.member}（可选）</Label>
              <Select value={batchOwner || 'all'} onValueChange={(v) => { setBatchOwner(v === 'all' ? '' : v); clearFieldError('dimension') }}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">不限成员</SelectItem>
                  {ownerOptions.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {fieldErrors.dimension && <p className="text-xs text-destructive">{fieldErrors.dimension}</p>}
            {batchType === 'FREE' && (
              <div className="flex gap-3">
                <div className="flex-1">
                  <Label>统计起始日期（可选）</Label>
                  <DatePicker value={batchStartDate} onChange={setBatchStartDate} placeholder="选择起始日期" />
                </div>
                <div className="flex-1">
                  <Label>统计结束日期（可选）</Label>
                  <DatePicker value={batchEndDate} onChange={setBatchEndDate} placeholder="选择结束日期" />
                </div>
              </div>
            )}
            {batchType === 'FIXED' && (
              <>
                <div>
                  <Label>年份</Label>
                  <Select value={String(batchYear)} onValueChange={(v) => setBatchYear(Number(v))}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Array.from({ length: 5 }, (_, i) => now.getFullYear() - 2 + i).map((y) => (
                        <SelectItem key={y} value={String(y)}>{y}年</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>选择月份（可多选）</Label>
                  <div className="grid grid-cols-4 gap-2 mt-2">
                    {MONTHS.map((m) => (
                      <button
                        key={m}
                        className={`py-2 px-3 rounded-lg border text-sm transition-colors ${
                          batchMonths.includes(m)
                            ? 'bg-[#3b82f6] text-white border-[#3b82f6]'
                            : 'border-border hover:bg-muted'
                        }`}
                        onClick={() => toggleBatchMonth(m)}
                      >
                        {m}月
                      </button>
                    ))}
                  </div>
                  {fieldErrors.months && <p className="mt-1 text-xs text-destructive">{fieldErrors.months}</p>}
                </div>
              </>
            )}
            <div>
              <Label>备注（可选）</Label>
              <Input aria-label="备注" value={batchRemark} onChange={(e) => setBatchRemark(e.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBatchOpen(false)}>取消</Button>
            <Button onClick={handleBatchCreate} disabled={batchSaving || (batchType === 'FIXED' && batchMonths.length === 0)}>
              {batchSaving ? <Spinner /> : batchType === 'FREE' ? '创建' : `生成（${batchMonths.length}个月）`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 复制弹窗 */}
      <Dialog open={copyOpen} onOpenChange={setCopyOpen}>
        <DialogTrigger />
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>复制预算</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="flex gap-3 items-end">
              <div className="flex-1">
                <Label>源年份</Label>
                <Select value={String(copySourceYear)} onValueChange={(v) => setCopySourceYear(Number(v))}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Array.from({ length: 5 }, (_, i) => now.getFullYear() - 2 + i).map((y) => (
                      <SelectItem key={y} value={String(y)}>{y}年</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex-1">
                <Label>源月份</Label>
                <Select value={String(copySourceMonth)} onValueChange={(v) => setCopySourceMonth(Number(v))}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MONTHS.map((m) => (
                      <SelectItem key={m} value={String(m)}>{m}月</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div>
              <Label>目标</Label>
              <Select value={String(copyTargetYear)} onValueChange={(v) => setCopyTargetYear(Number(v))}>
                <SelectTrigger className="mb-2">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Array.from({ length: 5 }, (_, i) => now.getFullYear() - 2 + i).map((y) => (
                    <SelectItem key={y} value={String(y)}>{y}年</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="grid grid-cols-4 gap-2 mt-2">
                {MONTHS.map((m) => {
                  const isSelected = copyTargets.some((t) => t.year === copyTargetYear && t.month === m)
                  return (
                    <button
                      key={m}
                      className={`py-2 px-3 rounded-lg border text-sm transition-colors ${
                        isSelected
                          ? 'bg-[#3b82f6] text-white border-[#3b82f6]'
                          : 'border-border hover:bg-muted'
                      }`}
                      onClick={() => toggleCopyTarget(copyTargetYear, m)}
                    >
                      {m}月
                    </button>
                  )
                })}
              </div>
              {copyTargets.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1">
                  {copyTargets.map((t, i) => (
                    <Badge key={i} variant="outline" className="text-xs">
                      {t.year}/{t.month}月
                      <button className="ml-1" onClick={() => toggleCopyTarget(t.year, t.month)}>
                        <Trash2 size={10} />
                      </button>
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCopyOpen(false)}>取消</Button>
            <Button onClick={handleCopy} disabled={copySaving || copyTargets.length === 0}>
              {copySaving ? <Spinner /> : `复制（${copyTargets.length}个目标）`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 批量编辑弹窗 */}
      <Dialog open={batchEditOpen} onOpenChange={setBatchEditOpen}>
        <DialogTrigger />
        <DialogContent>
          <DialogHeader>
            <DialogTitle>批量编辑预算（{selectedIds.size} 条）</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label>金额（留空则不修改）</Label>
              <Input
                aria-label="金额"
                type="number"
                value={batchEditAmount}
                onChange={(e) => { setBatchEditAmount(e.target.value); clearFieldError('amount'); clearFieldError('form') }}
                placeholder="不修改"
                className={fieldErrors.amount ? 'border-destructive' : undefined}
              />
              {fieldErrors.amount && <p className="mt-1 text-xs text-destructive">{fieldErrors.amount}</p>}
            </div>
            <div>
              <Label>{BUDGET_DIMENSION_LABELS.category}（留空则不修改）</Label>
              <DictCombobox
                groups={['transaction_category_expense', 'transaction_category_income']}
                value={batchEditCategory}
                onChange={(v) => { setBatchEditCategory(v); clearFieldError('form') }}
                placeholder="不修改"
              />
            </div>
            <div>
              <Label>标签（留空则不修改）</Label>
              <TagCombobox
                value={batchEditTags}
                onChange={(tags) => { setBatchEditTags(tags); clearFieldError('form') }}
                bookId={currentBookId || ''}
                placeholder="不修改"
              />
            </div>
            <div>
              <Label>{BUDGET_DIMENSION_LABELS.member}（留空则不修改）</Label>
              <Select value={batchEditOwner || 'all'} onValueChange={(v) => { setBatchEditOwner(v === 'all' ? '' : v); clearFieldError('form') }}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">不修改</SelectItem>
                  {ownerOptions.map((o) => (
                    <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex gap-3">
              <div className="flex-1">
                <Label>统计起始日期（留空不修改）</Label>
                <DatePicker value={batchEditStartDate} onChange={(v) => { setBatchEditStartDate(v); clearFieldError('form') }} placeholder="不修改" />
              </div>
              <div className="flex-1">
                <Label>统计结束日期（留空不修改）</Label>
                <DatePicker value={batchEditEndDate} onChange={(v) => { setBatchEditEndDate(v); clearFieldError('form') }} placeholder="不修改" />
              </div>
            </div>
            <div>
              <Label>备注（留空则不修改）</Label>
              <Input
                aria-label="备注"
                value={batchEditRemark}
                onChange={(e) => { setBatchEditRemark(e.target.value); clearFieldError('form') }}
                placeholder="不修改"
              />
            </div>
          </div>
          {fieldErrors.form && <p className="mt-2 text-xs text-destructive">{fieldErrors.form}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setBatchEditOpen(false)}>取消</Button>
            <Button onClick={handleBatchEdit} disabled={batchEditSaving}>
              {batchEditSaving ? <Spinner /> : '确认更新'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认 */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={() => setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除预算</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除预算 &ldquo;{deleteTarget?.name}&rdquo;{deleteTarget?.type === 'FIXED' ? `（${deleteTarget?.year}年${deleteTarget?.month}月）` : ''}吗？此操作不可撤销。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <HoldConfirmButton onConfirm={handleDelete}>删除</HoldConfirmButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 预算明细 */}
      <BudgetDetailSheet
        budget={detailBudget}
        bookId={currentBookId || ''}
        onClose={() => setDetailBudget(null)}
      />
    </div>
  )
}
