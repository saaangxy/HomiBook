import { useState, useEffect } from 'react'
import { cn } from '@/lib/utils'
import { markSubmitted, isSubmitted, clearSubmitted } from '@/lib/ai-submit'
import { ACCOUNT_TYPE_LABELS, type AccountType } from '@/api/account'
import {
  accountLabel, isMultiOwnerAccounts, adoptSuggestedAccountResolutions, computeImportProgress, initAccountResolutions,
  RECORD_TYPE_LABELS, TYPE_TO_GROUP as coreTypeToGroup, type AccountResolution,
  initCategoryResolutionEntries,
  toAccountResolutionPayload, toCategoryResolutionPayload, toUnrecognizedResolutionPayload,
  applyUnrecognizedAccountDefaults, collectPendingAccountNames, matchImportOwnerMember,
  type CategoryResolutionEntry, type UnrecognizedResolutionDraft,
} from '@homibook/core'


import { RECORD_TYPE_TEXT_CLASS } from '@/lib/record-type'
import { useChatStore } from '@/stores/chat'
import { importExportApi } from '@/api/import-export'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { Badge } from '@/components/ui/badge'
import { CheckCircle2, ChevronDown, Loader2, Search } from 'lucide-react'

// ---- 类型 ----

interface ParsedRow {
  rowIndex: number
  date: string
  type: string
  amount: number
  accountName: string
  /** 服务端给出的「映射后账户名」(源账户名 → 目标名);前端仅作兜底 */
  mappedAccountName?: string | null
  accountId?: string | null
  toAccountName?: string | null
  mappedToAccountName?: string | null
  toAccountId?: string | null
  categoryCode?: string | null
  categoryLabel?: string | null
  mappedCategoryCode?: string | null
  mappedCategoryLabel?: string | null
  payer?: string | null
  remark?: string
  tags?: string[]
  ownerName?: string | null
  ownerId?: string | null
}

interface UnmatchedAccount {
  csvName: string
  suggestedType: string
  suggestedName: string
  bankName?: string
  accountNo?: string
  candidates?: { id: string; name: string }[]
  aiResolution?: { sourceAccountName: string; action: 'existing' | 'create'; targetAccountId?: string; targetAccountName?: string; accountType?: string }
}

interface UnmatchedCategory {
  sourceCategory: string
  suggestedCode: string | null
  types: string[]
  aiTargetCode?: string
  aiRecordType?: string
  payerContains?: string
  descriptionContains?: string
}

interface DictEntry {
  code: string
  label: string
  group: string
}

export interface ImportPreviewData {
  source?: string
  mode?: string
  confirmed?: boolean
  records?: ParsedRow[]
  unrecognizedRecords?: ParsedRow[]
  /** 缺转入账户的转账行(通用表格/缺目标账户列时出现):由「需处理」逐行指定或新建转入账户 */
  missingToTransfers?: ParsedRow[]
  /** 账本成员(归属人映射候选) */
  members?: { id: string; name: string; email?: string | null }[]
  /** 归属人列自动/规则匹配结果:来源归属人名 → 成员 id */
  ownerMatched?: Record<string, string>
  /** 归属人列里未匹配到成员的名称 */
  unmatchedOwners?: { sourceOwnerName: string; rowCount: number }[]
  unmatchedAccounts?: UnmatchedAccount[]
  unmatchedCategories?: UnmatchedCategory[]
  allDictItems?: DictEntry[]
  accountMappingNames?: Record<string, string>
  /** 「将新建」的账户(源账户名 → 目标名),由 preview_import 回报 */
  newAccountCreations?: { sourceAccountName: string; name: string; type: string }[]
  accounts?: { id: string; name: string; type: string; ownerId?: string; ownerName?: string }[]
  accountBookId?: string
  mappedCategories?: { sourceCategory: string; sourceLabel: string; targetCode: string; targetLabel: string }[]
  stats?: { totalLines: number; parsedRows: number; skippedRows: number; unrecognizedCount: number; errors: string[] }
}

// ---- 常量 ----

const TYPE_LABELS: Record<string, string> = { ...RECORD_TYPE_LABELS, UNKNOWN: '未知' }

/** ISO(UTC) → 本地 YYYY-MM-DD HH:mm(直接展示原值会显示 UTC 时间,与记录列表口径不一致) */
function formatLocalMinute(value: string): string {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return (value || '').replace('T', ' ').slice(0, 16)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const TYPE_COLORS = RECORD_TYPE_TEXT_CLASS
// 收支类型 → 字典组映射统一来自 @homibook/core
const TYPE_TO_GROUP = coreTypeToGroup
const GROUP_HEADING: Record<string, string> = {
  transaction_category_expense: '支出分类',
  transaction_category_income: '收入分类',
  transaction_category_transfer: '转账分类',
}

interface AIAccountResolution {
  sourceAccountName: string
  action: 'existing' | 'create'
  targetAccountId?: string
  targetAccountName?: string
  accountType?: string
}

interface AICategoryResolution {
  sourceCategory: string
  targetCategoryCode: string
  recordType?: string
  payerContains?: string
  descriptionContains?: string
}

interface Props {
  data: ImportPreviewData
  source: string
  accountBookId: string
  toolCallId?: string
  aiArgs?: {
    attachmentId?: string
    accountResolutions?: AIAccountResolution[]
    categoryResolutions?: AICategoryResolution[]
    /** 通用 CSV/Excel 字段映射(由助手在 preview_import 里传入) */
    columnMapping?: Record<string, string>
    typeMapping?: Record<string, string>
    headerRow?: number
    /** 无类型列时的整表固定类型(不传则按金额正负推断) */
    fixedType?: string
  }
}

/** 缺转入账户转账的目标账户草稿 */
type TransferTargetState =
  | { kind: 'existing'; accountId: string }
  | { kind: 'pendingNew'; name: string; type: string }
  | { kind: 'customNew'; name: string; type: string }

export function ImportPreviewInteractive({ data, accountBookId, toolCallId, aiArgs }: Props) {
  const stats = data.stats
  const records = data.records || []
  const unrecognizedRecords = data.unrecognizedRecords || []
  /** 缺转入账户的转账行(逐行/批量指定已有账户或新建转入账户) */
  const missingToTransfers = data.missingToTransfers || []
  const accounts = data.accounts || []
  const multiOwnerAccounts = isMultiOwnerAccounts(accounts)
  const allDictItems = data.allDictItems || []
  const isConfirmed = !!data.confirmed
  const submitted = isSubmitted(toolCallId)
  // 服务端裁决拒绝时(工具结果带 error)视为未提交:按钮保持可用,原因随工具结果一并展示
  const toolError = (data as { error?: string } | undefined)?.error
  const showSubmitted = submitted && !isConfirmed && !toolError

  // ---- 状态 ----
  const [tab, setTab] = useState<'records' | 'unmatchedAccounts' | 'unmatchedCategories' | 'unrecognized'>('records')

  // 账户解析(类型来自 @homibook/core;统一策略见 core initAccountResolutions)
  // 惰性初始值:挂载时算一次,之后全部由用户交互覆盖(等价于原先"只跑一次"的 effect 初始化)
  const [accountResolutions, setAccountResolutions] = useState<Record<string, AccountResolution>>(
    () => initAccountResolutions(data.unmatchedAccounts || [], aiArgs?.accountResolutions),
  )

  // 分类解析 - 数组结构，复制/删除/更新全部操作此字段(直接从后端映射规则构建)
  interface CategoryResolution { id: string; sourceCategory: string; type: string; targetCode: string; save: boolean; payerContains: string; descriptionContains: string; unmatchedRowCount?: number }
  // 每种收支类型一条；UNKNOWN 不建（交给「需手动处理」区块），跨类型建议值会被 dictItems 校验置空
  const [categoryResolutions, setCategoryResolutions] = useState<CategoryResolution[]>(() =>
    initCategoryResolutionEntries((data.unmatchedCategories || []).filter(uc => !!uc.sourceCategory?.trim()), {
      // AI 卡片的「保存」同时是提交开关（见 toCategoryResolutionPayload 的 onlySaved），默认必须为 true
      saveByDefault: true,
      dictItems: allDictItems,
    }).map((e, i) => ({
      id: String(i),
      sourceCategory: e.sourceCategory,
      type: e.recordType || '',
      targetCode: e.targetCode,
      save: e.save,
      payerContains: e.payerContains,
      descriptionContains: e.descriptionContains,
      unmatchedRowCount: e.unmatchedRowCount,
    })),
  )

  // 未识别记录解析(toAccountId 仅在类型为「转账」时使用)
  const [unrecognizedResolutions, setUnrecognizedResolutions] = useState<Record<number, UnrecognizedResolutionDraft>>(() => {
    const unresRes: Record<number, UnrecognizedResolutionDraft> = {}
    for (const r of data.unrecognizedRecords || []) {
      unresRes[r.rowIndex] = { type: '', accountId: r.accountId || accounts[0]?.id || '', toAccountId: r.toAccountId || '', categoryCode: r.mappedCategoryCode || r.categoryCode || '' }
    }
    return unresRes
  })

  // 未识别行「同意跳过」需用户显式勾选(门禁见 core canProceedImport)
  const [agreeSkipUnrecognized, setAgreeSkipUnrecognized] = useState(false)

  // 缺转入账户的转账行:逐行指定/新建转入目标账户
  const [transferResolutions, setTransferResolutions] = useState<Record<number, TransferTargetState>>({})
  const [batchTransferValue, setBatchTransferValue] = useState('__none__')
  const [batchNewName, setBatchNewName] = useState('')
  const [batchNewType, setBatchNewType] = useState('OTHER')

  // 归属人列映射:来源归属人名 → 成员 id 或 '__default__'(不按列分配)
  const [ownerResolutions, setOwnerResolutions] = useState<Record<string, string>>({})
  const ownerMembers = data.members || []
  const ownerMatched = data.ownerMatched || {}
  const ownerNames = [...new Set(
    [...records, ...unrecognizedRecords].map(r => (r.ownerName || '').trim()).filter(Boolean),
  )]
  const ownerSelectValue = (name: string) => {
    const chosen = ownerResolutions[name]
    if (chosen) return chosen
    const matched = ownerMatched[name]
    if (matched !== undefined) return matched === '' ? '__default__' : matched
    return matchImportOwnerMember(name, ownerMembers) ?? ''
  }
  const unresolvedOwnerCount = ownerNames.filter(name => !ownerSelectValue(name)).length
  // 覆盖数据里需要提交全部归属人决议(含 AI 已解析的),否则用户只改一项时会丢掉 AI 的其余决议
  const buildOwnerResolutions = () => {
    const out: { sourceOwnerName: string; targetOwnerId?: string; useDefault?: boolean }[] = []
    for (const name of ownerNames) {
      const v = ownerSelectValue(name)
      if (v === '__default__') out.push({ sourceOwnerName: name, useDefault: true })
      else if (v) out.push({ sourceOwnerName: name, targetOwnerId: v })
    }
    return out
  }

  // 分类弹出框
  const [comboOpen, setComboOpen] = useState<string | null>(null)
  const [categorySearch, setCategorySearch] = useState('')

  const [confirmError, setConfirmError] = useState<string | null>(null)
  // 正在向服务端校验(与手动向导「下一步」同一道裁决)
  const [checking, setChecking] = useState(false)

  // 后端在 /confirm 返回后设置 confirmed:true，前端据此清除提交标记（按钮已切换为「已确认」）
  useEffect(() => {
    if (data?.confirmed) clearSubmitted(toolCallId)
  }, [data?.confirmed, toolCallId])

  // ---- 计算 ----
  // 本次将新建的账户(与已有账户同名的已排除):「需手动处理」行的账户下拉可选它们
  const pendingAccountNames = collectPendingAccountNames(accountResolutions, accounts.map(a => a.name))
  const unrecognizedAccountOptions = [
    ...accounts.map(a => ({ value: a.id, label: a.name })),
    ...pendingAccountNames.map(name => ({ value: name, label: `新建：${name}` })),
  ]

  // ---- 缺转入账户的转账:已新建目标账户的类型、选择值编解码与批量应用 ----
  const pendingNewAccountTypes: Record<string, string> = {}
  for (const res of Object.values(accountResolutions)) {
    if (res.action === 'create' && res.name && !(res.name in pendingNewAccountTypes)) pendingNewAccountTypes[res.name] = res.type
  }
  const transferSelectValue = (t?: TransferTargetState) =>
    !t ? '__none__' : t.kind === 'existing' ? `id:${t.accountId}` : t.kind === 'pendingNew' ? `pending:${t.name}` : '__new__'
  const targetFromSelectValue = (value: string): TransferTargetState | null => {
    if (value.startsWith('id:')) return { kind: 'existing', accountId: value.slice(3) }
    if (value.startsWith('pending:')) {
      const name = value.slice(8)
      return { kind: 'pendingNew', name, type: pendingNewAccountTypes[name] || 'OTHER' }
    }
    if (value === '__new__') return { kind: 'customNew', name: '', type: 'OTHER' }
    return null
  }
  const updateTransferTarget = (rowIndex: number, value: string) => {
    const target = targetFromSelectValue(value)
    setTransferResolutions(prev => {
      const next = { ...prev }
      if (target) next[rowIndex] = target
      else delete next[rowIndex]
      return next
    })
  }
  const applyTransferTargetToAll = (target: TransferTargetState) => {
    setTransferResolutions(prev => {
      const next = { ...prev }
      for (const r of missingToTransfers) next[r.rowIndex] = target
      return next
    })
  }
  const handleBatchTransferSelect = (value: string) => {
    setBatchTransferValue(value)
    if (value === '__new__' || value === '__none__') return
    const target = targetFromSelectValue(value)
    if (target) applyTransferTargetToAll(target)
  }
  const isTransferTargetResolved = (t?: TransferTargetState) =>
    !!t && (t.kind === 'existing' ? !!t.accountId : !!t.name.trim())
  const buildTransferResolutions = () => Object.entries(transferResolutions).flatMap(([rowIndex, t]) => {
    const idx = Number(rowIndex)
    if (t.kind === 'existing') return t.accountId ? [{ rowIndex: idx, toAccountId: t.accountId }] : []
    const name = t.name.trim()
    return name ? [{ rowIndex: idx, toAccountName: name, toAccountType: t.type || 'OTHER' }] : []
  })

  // 未识别行的有效决议:未手选账户的行按「本行源账户在上方账户映射中的结果」带入默认账户
  const effectiveUnrecognizedResolutions = applyUnrecognizedAccountDefaults(
    unrecognizedResolutions, unrecognizedRecords, accountResolutions,
  )

  // 导入进度(待处理/已映射/将跳过;口径统一在 core computeImportProgress,与手动向导/AI 移动端卡一致)
  const progress = computeImportProgress({
    unmatchedAccounts: data.unmatchedAccounts || [],
    accountResolutions,
    categoryResolutions: categoryResolutions.map(cr => ({ sourceCategory: cr.sourceCategory, targetCode: cr.targetCode })),
    unrecognizedRecords,
    unrecognizedResolutions: effectiveUnrecognizedResolutions,
  })
  // 放行判定在服务端:点确认后由 confirm_import 裁决,未决原因经 confirmError 回显
  // 「记录」tab 只展示正常记录:未识别行只在「需处理」tab 出现,避免同一条流水在两个 tab 各出现一次

  /**
   * 账户列展示「映射后账户名」(与手动向导确认页同口径):
   * 用户当前决议 → 将新建的目标名 → 服务端映射名 → 回退原始 CSV 名。
   */
  const accountNameOf = (row: ParsedRow) => {
    const res = row.accountName ? accountResolutions[row.accountName] : undefined
    if (res?.action === 'create' && res.name) return res.name
    if (res?.action === 'existing' && res.accountId) {
      const acc = accounts.find(a => a.id === res.accountId)
      if (acc) return accountLabel(acc, multiOwnerAccounts)
    }
    const created = (data.newAccountCreations || []).find(c => c.sourceAccountName === row.accountName)
    if (created) return created.name
    if (row.mappedAccountName) return row.mappedAccountName
    return (row.accountName && data.accountMappingNames?.[row.accountName]) || row.accountName || '-'
  }

  /** 目标账户列(与账户列同口径) */
  const toAccountNameOf = (row: ParsedRow) => {
    if (!row.toAccountName) return '-'
    const res = accountResolutions[row.toAccountName]
    if (res?.action === 'create' && res.name) return res.name
    if (res?.action === 'existing' && res.accountId) {
      const acc = accounts.find(a => a.id === res.accountId)
      if (acc) return accountLabel(acc, multiOwnerAccounts)
    }
    const created = (data.newAccountCreations || []).find(c => c.sourceAccountName === row.toAccountName)
    if (created) return created.name
    if (row.mappedToAccountName) return row.mappedToAccountName
    return data.accountMappingNames?.[row.toAccountName] || row.toAccountName
  }

  /** 原始分类列:账单里的源分类(标签优先,回退编码) */
  const rawCategoryOf = (row: ParsedRow) =>
    row.categoryLabel || row.categoryCode || '-'

  /** 系统分类列:实际会写入的分类(映射结果优先,与手动向导确认页同口径) */
  const mappedCategoryOf = (row: ParsedRow) =>
    row.mappedCategoryLabel || row.mappedCategoryCode || '-'

  const tabs = [
    { key: 'records' as const, label: `记录 (${records.length})` },
    { key: 'unmatchedAccounts' as const, label: `未匹配账户 (${(data.unmatchedAccounts || []).length})` },
    { key: 'unmatchedCategories' as const, label: `未匹配分类 (${categoryResolutions.length})` },
    { key: 'unrecognized' as const, label: `需处理 (${unrecognizedRecords.length + missingToTransfers.length + unresolvedOwnerCount})` },
  ]

  // ---- 分类弹出框过滤 ----
  const getFilteredDictItems = (type: string) => {
    const group = TYPE_TO_GROUP[type]
    const items = group ? allDictItems.filter(d => d.group === group) : allDictItems
    if (!categorySearch) return items
    const s = categorySearch.toLowerCase()
    return items.filter(d => d.label.toLowerCase().includes(s) || d.code.toLowerCase().includes(s))
  }

  const groupedDictItems = (type: string) => {
    const items = getFilteredDictItems(type)
    const groups = new Map<string, DictEntry[]>()
    for (const d of items) {
      const list = groups.get(d.group) || []
      list.push(d)
      groups.set(d.group, list)
    }
    return groups
  }

  // 已确认:后端只回执「用户已确认」(不再重发整套预览数据),这里收起明细,只保留状态行
  if (isConfirmed) {
    return (
      <div className="flex items-center gap-2 text-xs text-[#22c55e] py-1">
        <CheckCircle2 size={14} />
        <span>已确认，等待导入...</span>
      </div>
    )
  }

  // ---- 渲染 ----
  return (
    <div className="space-y-2">
      {/* 统计摘要 */}
      {stats && (
        <div className="grid grid-cols-3 gap-1 text-[10px]">
          <div className="px-1.5 py-0.5 text-center">
            <span className="text-muted-foreground">待处理 </span>
            <span className="font-medium">{progress.pending}</span>
          </div>
          <div className="px-1.5 py-0.5 text-center">
            <span className="text-muted-foreground">已映射 </span>
            <span className="font-medium">{progress.mapped}</span>
          </div>
          <div className="px-1.5 py-0.5 text-center">
            <span className="text-muted-foreground">将跳过 </span>
            <span className="font-medium">{progress.willSkip}</span>
          </div>
        </div>
      )}

      {/* 错误详情 */}
      {stats?.errors && stats.errors.length > 0 && (
        <details className="text-[10px]">
          <summary className="text-muted-foreground cursor-pointer">跳过/错误详情 ({stats.errors.length})</summary>
          <ul className="list-disc pl-4 text-muted-foreground mt-0.5">
            {stats.errors.map((e, i) => <li key={i}>{e}</li>)}
          </ul>
        </details>
      )}

      {/* Tab 切换 */}
      <div className="flex gap-1 border-b">
        {tabs.map(t => (
          <button
            key={t.key}
            className={cn(
              'text-[10px] px-2 py-0.5 border-b-2 -mb-px transition-colors',
              tab === t.key ? 'border-primary font-medium' : 'border-transparent text-muted-foreground',
            )}
            onClick={() => setTab(t.key)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* 记录列表 */}
      {tab === 'records' && (
        <>
          <div className="rounded border overflow-hidden max-h-64 overflow-y-auto">
          <table className="w-full text-[10px]">
            <thead className="bg-muted/30 sticky top-0">
              {/* 列与手动向导确认页对齐:日期/类型/金额/账户/目标账户/交易方/原始分类/系统分类/备注 */}
              <tr>
                <th className="px-1 py-0.5 text-left">日期</th>
                <th className="px-1 py-0.5 text-left">类型</th>
                <th className="px-1 py-0.5 text-right">金额</th>
                <th className="px-1 py-0.5 text-left">账户</th>
                <th className="px-1 py-0.5 text-left">目标账户</th>
                <th className="px-1 py-0.5 text-left">交易方</th>
                <th className="px-1 py-0.5 text-left">原始分类</th>
                <th className="px-1 py-0.5 text-left">系统分类</th>
                <th className="px-1 py-0.5 text-left">备注</th>
              </tr>
            </thead>
            <tbody>
              {records.map((r, i) => {
                const displayDate = (() => {
                  try {
                    const d = new Date(r.date)
                    if (isNaN(d.getTime())) return r.date
                    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
                  } catch { return r.date }
                })()
                return (
                <tr key={i} className="border-t">
                  <td className="px-1 py-0.5">{displayDate}</td>
                  <td className={cn('px-1 py-0.5', TYPE_COLORS[r.type])}>{TYPE_LABELS[r.type] || r.type}</td>
                  <td className="px-1 py-0.5 text-right">{r.amount.toFixed(2)}</td>
                  <td className="px-1 py-0.5 max-w-24 truncate">{accountNameOf(r)}</td>
                  <td className="px-1 py-0.5 max-w-20 truncate">{toAccountNameOf(r)}</td>
                  <td className="px-1 py-0.5 max-w-16 truncate">{r.payer || '-'}</td>
                  <td className="px-1 py-0.5 max-w-20 truncate">{rawCategoryOf(r)}</td>
                  <td className="px-1 py-0.5 max-w-20 truncate">{mappedCategoryOf(r)}</td>
                  <td className="px-1 py-0.5 text-muted-foreground max-w-24 truncate">{r.remark || '-'}</td>
                </tr>
              )})}
            </tbody>
          </table>
        </div>
        </>
      )}

      {/* 未匹配账户 */}
      {tab === 'unmatchedAccounts' && (
        <div className="space-y-2">
          {(data.unmatchedAccounts || []).length === 0 ? (
            <p className="text-muted-foreground text-xs">全部账户已匹配</p>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">
                  同一银行账户可能有多个名称变体，设为相同名称即可合并
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 text-[10px] shrink-0"
                  onClick={() => setAccountResolutions(prev => adoptSuggestedAccountResolutions(data.unmatchedAccounts || [], prev))}
                >
                  全部采纳建议
                </Button>
              </div>
              <div className="space-y-1.5">
                {(data.unmatchedAccounts || []).map(ua => {
                  const res = accountResolutions[ua.csvName]
                  return (
                    <div key={ua.csvName} className="flex items-center gap-2 p-2 rounded-lg bg-muted/50">
                      <span className="text-xs font-medium min-w-[80px] max-w-[100px] truncate">{ua.csvName}</span>
                      {!res && <Badge variant="destructive" className="text-[10px] shrink-0">待选择</Badge>}
                      {res?.isDefault && <Badge variant="secondary" className="text-[10px] shrink-0">建议</Badge>}
                      {res?.action === 'create' ? (
                        <>
                          <Input
                            aria-label="账号名称"
                            className="h-7 text-xs bg-background flex-1"
                            value={res.name}
                            onChange={(e) => setAccountResolutions(prev => ({ ...prev, [ua.csvName]: { ...res, name: e.target.value } }))}
                          />
                          <Select
                            value={res.type}
                            onValueChange={(v) => setAccountResolutions(prev => ({ ...prev, [ua.csvName]: { ...res, type: v } }))}
                          >
                            <SelectTrigger className="h-7 text-xs w-24 bg-background">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {(Object.entries(ACCOUNT_TYPE_LABELS) as [AccountType, string][]).map(([k, v]) => (
                                <SelectItem key={k} value={k} className="text-xs">{v}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Badge variant="secondary" className="text-[10px] shrink-0">新建</Badge>
                        </>
                      ) : (
                        <>
                          <Select
                            value={res?.action === 'existing' ? res.accountId : ''}
                            onValueChange={(v) => setAccountResolutions(prev => ({ ...prev, [ua.csvName]: { action: 'existing', accountId: v } }))}
                          >
                            <SelectTrigger className="h-7 text-xs flex-1 bg-background">
                              <SelectValue placeholder="选择已有账户..." />
                            </SelectTrigger>
                            <SelectContent>
                              {(ua.candidates?.length ? ua.candidates : accounts).map(a => (
                                <SelectItem key={a.id} value={a.id} className="text-xs">{accountLabel(a, multiOwnerAccounts)}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          <Badge variant="secondary" className="text-[10px] shrink-0">已有</Badge>
                        </>
                      )}
                      <Button
                        variant="ghost" size="sm" className="text-[10px] text-muted-foreground h-7 shrink-0"
                        onClick={() => {
                          if (res?.action === 'create') {
                            setAccountResolutions(prev => ({ ...prev, [ua.csvName]: { action: 'existing', accountId: accounts[0]?.id || '' } }))
                          } else {
                            setAccountResolutions(prev => ({ ...prev, [ua.csvName]: { action: 'create', name: ua.suggestedName, type: ua.suggestedType } }))
                          }
                        }}
                      >
                        切换
                      </Button>
                    </div>
                  )
                })}
              </div>
            </>
          )}
        </div>
      )}

      {/* 未匹配分类 */}
      {tab === 'unmatchedCategories' && (
        <div className="space-y-2">
          {categoryResolutions.length === 0 ? (
            <p className="text-muted-foreground text-xs">全部分类已映射</p>
          ) : (
            (() => {
              const grouped = Map.groupBy(categoryResolutions, cr => cr.type)
              return (
                <div className="space-y-2">
                  {[...grouped.entries()].map(([type, items]) => (
                    <div key={type}>
                      <div className="flex items-center gap-2 mb-1">
                        <Badge className={cn('text-[10px]', type === 'EXPENSE' ? 'bg-[#ef4444]/15 text-[#ef4444]' : type === 'INCOME' ? 'bg-[#22c55e]/15 text-[#22c55e]' : 'bg-[#3b82f6]/15 text-[#3b82f6]')}>
                          {TYPE_LABELS[type]}
                        </Badge>
                        <span className="text-[10px] text-muted-foreground">{items.length} 项</span>
                      </div>
                      <div className="space-y-1">
                        {items.map(cr => {
                          const updateCr = (patch: Partial<CategoryResolution>) =>
                            setCategoryResolutions(prev => prev.map(e => e.id === cr.id ? { ...e, ...patch } : e))

                          return (
                            <div key={cr.id} className={cn('flex items-center gap-1.5 p-1.5 rounded bg-muted/30', cr.unmatchedRowCount ? 'border border-orange-400/50 bg-orange-500/5' : '')}>
                              <div className="min-w-[50px] max-w-[70px] shrink-0">
                                <div className="text-[10px] font-medium truncate" title={cr.sourceCategory}>{cr.sourceCategory}</div>
                                {cr.unmatchedRowCount ? (
                                  <div className="text-[9px] leading-tight text-orange-500">{cr.unmatchedRowCount} 行未覆盖</div>
                                ) : null}
                              </div>
                              <Input
                                aria-label="交易方正则"
                                className="h-6 text-[10px] w-[80px]"
                                placeholder="交易方正则"
                                value={cr.payerContains}
                                onChange={(e) => updateCr({ payerContains: e.target.value })}
                              />
                              <Input
                                className="h-6 text-[10px] w-[80px]"
                                aria-label="说明正则"
                                placeholder="说明正则"
                                value={cr.descriptionContains}
                                onChange={(e) => updateCr({ descriptionContains: e.target.value })}
                              />
                              <span className="text-[10px] text-muted-foreground">→</span>
                              <Popover open={comboOpen === cr.id} onOpenChange={(open) => { setComboOpen(open ? cr.id : null); setCategorySearch('') }}>
                                <PopoverTrigger asChild>
                                  <Button variant="outline" className="h-6 text-[10px] px-1.5 flex-1 justify-between min-w-[80px]">
                                    <span className={cr.targetCode ? '' : 'text-muted-foreground'}>
                                      {cr.targetCode ? (allDictItems.find(d => d.code === cr.targetCode)?.label || cr.targetCode) : '选择分类...'}
                                    </span>
                                    <ChevronDown size={10} />
                                  </Button>
                                </PopoverTrigger>
                                <PopoverContent className="w-[260px] p-0" align="start">
                                  <div className="flex items-center border-b px-2 py-1.5">
                                    <Search size={12} className="text-muted-foreground mr-1" />
                                    <input
                                      data-embedded-input=""
                                      className="flex-1 text-xs bg-transparent outline-none"
                                      placeholder="搜索分类..."
                                      value={categorySearch}
                                      onChange={(e) => setCategorySearch(e.target.value)}
                                    />
                                  </div>
                                  <div className="max-h-48 overflow-y-auto p-1">
                                    {[...groupedDictItems(type).entries()].map(([group, items]) => (
                                      <div key={group}>
                                        <p className="text-[10px] text-muted-foreground px-2 py-0.5 font-medium">
                                          {GROUP_HEADING[group] || group}
                                        </p>
                                        {items.map(d => (
                                          <button
                                            key={d.code}
                                            className="flex items-center gap-1.5 w-full text-left px-2 py-1 text-xs hover:bg-muted rounded"
                                            onClick={() => { updateCr({ targetCode: d.code }); setComboOpen(null); setCategorySearch('') }}
                                          >
                                            <CheckCircle2 size={12} className={cr.targetCode === d.code ? 'text-[#22c55e]' : 'text-transparent'} />
                                            <span>{d.label}</span>
                                          </button>
                                        ))}
                                      </div>
                                    ))}
                                    {getFilteredDictItems(type).length === 0 && (
                                      <p className="text-[10px] text-muted-foreground text-center py-2">无匹配结果</p>
                                    )}
                                  </div>
                                </PopoverContent>
                              </Popover>
                              <label className="flex items-center gap-0.5 text-[10px] shrink-0 cursor-pointer">
                                <input
                                  type="checkbox"
                                  className="size-3"
                                  checked={cr.save}
                                  onChange={(e) => updateCr({ save: e.target.checked })}
                                />
                                保存
                              </label>
                              <Button
                                variant="ghost" size="sm" className="text-[10px] h-6 px-1 shrink-0"
                                onClick={() => {
                                  const newId = String(Date.now())
                                  setCategoryResolutions(prev => [...prev, { ...cr, id: newId, payerContains: '', descriptionContains: '', unmatchedRowCount: undefined }])
                                }}
                              >
                                复制
                              </Button>
                              <Button
                                variant="ghost" size="sm" className="text-[10px] h-6 px-1 text-red-500 shrink-0"
                                onClick={() => setCategoryResolutions(prev => prev.filter(e => e.id !== cr.id))}
                              >
                                ×
                              </Button>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              )
            })()
          )}
        </div>
      )}

      {/* 未识别记录 / 缺转入账户的转账 */}
      {tab === 'unrecognized' && (
        <div className="space-y-1.5 max-h-64 overflow-y-auto">
          {ownerNames.length > 0 && (
            <div className="space-y-1">
              <div className="flex items-center gap-1.5 text-[10px]">
                <span className={`font-medium ${unresolvedOwnerCount > 0 ? 'text-orange-500' : 'text-[#22c55e]'}`}>
                  归属人映射 ({ownerNames.length})
                </span>
                <span className="text-muted-foreground">账单归属人名称 → 账本成员(按行写入记录归属人)</span>
              </div>
              {ownerNames.map(name => {
                const value = ownerSelectValue(name)
                return (
                  <div key={name} className="flex items-center gap-1.5 p-1.5 rounded border border-border text-[10px]">
                    <span className="min-w-[70px] truncate font-medium">{name}</span>
                    <Select value={value} onValueChange={(v) => setOwnerResolutions(prev => ({ ...prev, [name]: v }))}>
                      <SelectTrigger className="h-7 text-[10px] flex-1">
                        <SelectValue placeholder="选择归属人" />
                      </SelectTrigger>
                      <SelectContent>
                        {ownerMembers.map(m => (
                          <SelectItem key={m.id} value={m.id} className="text-xs">{m.name}</SelectItem>
                        ))}
                        <SelectItem value="__default__" className="text-xs">默认归属人（不按列分配）</SelectItem>
                      </SelectContent>
                    </Select>
                    {value === '__default__' ? (
                      <span className="text-[10px] text-muted-foreground shrink-0">默认</span>
                    ) : value ? (
                      <CheckCircle2 size={12} className="text-[#22c55e] shrink-0" />
                    ) : (
                      <span className="text-[10px] text-orange-500 shrink-0">未设置</span>
                    )}
                  </div>
                )
              })}
            </div>
          )}
          {missingToTransfers.length > 0 && (
            <div className="space-y-2">
              <div className="rounded-lg border border-border/70 bg-muted/30 p-2 space-y-1.5">
                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px]">
                  <span className="font-medium text-orange-500">转账缺少转入账户 ({missingToTransfers.length})</span>
                  <span className="text-muted-foreground">可逐行指定，或批量设置</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Select value={batchTransferValue} onValueChange={handleBatchTransferSelect}>
                    <SelectTrigger className="h-7 text-[10px] w-36">
                      <SelectValue placeholder="批量设置转入账户" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__" className="text-xs">-</SelectItem>
                      {accounts.map(a => (
                        <SelectItem key={a.id} value={`id:${a.id}`} className="text-xs">{accountLabel(a, multiOwnerAccounts)}</SelectItem>
                      ))}
                      {pendingAccountNames.map(name => (
                        <SelectItem key={`pending:${name}`} value={`pending:${name}`} className="text-xs">新建：{name}</SelectItem>
                      ))}
                      <SelectItem value="__new__" className="text-xs">＋ 新建账户…</SelectItem>
                    </SelectContent>
                  </Select>
                  {batchTransferValue === '__new__' && (
                    <>
                      <Input
                        aria-label="批量新建转入账户名称"
                        className="h-7 text-[10px] w-28"
                        placeholder="新账户名称"
                        value={batchNewName}
                        onChange={(e) => setBatchNewName(e.target.value)}
                      />
                      <Select value={batchNewType} onValueChange={setBatchNewType}>
                        <SelectTrigger className="h-7 text-[10px] w-24">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(Object.entries(ACCOUNT_TYPE_LABELS) as [AccountType, string][]).map(([k, v]) => (
                            <SelectItem key={k} value={k} className="text-xs">{v}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Button
                        size="sm"
                        variant="outline"
                        className="h-7 text-[10px] px-2"
                        disabled={!batchNewName.trim()}
                        onClick={() => {
                          const name = batchNewName.trim()
                          if (name) applyTransferTargetToAll({ kind: 'customNew', name, type: batchNewType })
                        }}
                      >
                        应用到全部
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {missingToTransfers.map(r => {
                const t = transferResolutions[r.rowIndex]
                const resolved = isTransferTargetResolved(t)
                const detailText = [r.payer, r.remark].filter(Boolean).join(' · ')
                return (
                  <div key={r.rowIndex} className={cn(
                    'rounded border p-2 space-y-1.5 text-[10px]',
                    resolved ? 'border-[#22c55e]/30 bg-[#22c55e]/5' : 'border-orange-400/40 bg-orange-500/10',
                  )}>
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="shrink-0 tabular-nums text-muted-foreground">{formatLocalMinute(r.date)}</span>
                      <span className="shrink-0 w-16 text-right font-mono font-medium">{r.amount.toFixed(2)}</span>
                      <span className="shrink-0 max-w-[110px] truncate font-medium" title={r.accountName}>{r.accountName || '-'}</span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground" title={detailText}>{detailText || '-'}</span>
                      {resolved ? (
                        <span className="shrink-0 inline-flex items-center gap-0.5 rounded bg-[#22c55e]/15 px-1.5 py-0.5 text-[9px] font-medium text-[#22c55e]">
                          <CheckCircle2 size={10} /> 已设置
                        </span>
                      ) : (
                        <span className="shrink-0 rounded bg-orange-500/15 px-1.5 py-0.5 text-[9px] font-medium text-orange-500">未设置</span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="shrink-0 text-muted-foreground">转入账户</span>
                      <Select value={transferSelectValue(t)} onValueChange={(v) => updateTransferTarget(r.rowIndex, v)}>
                        <SelectTrigger className="h-7 text-[10px] w-44 bg-background">
                          <SelectValue placeholder="选择转入账户" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__" className="text-xs">-</SelectItem>
                          {accounts.map(a => (
                            <SelectItem key={a.id} value={`id:${a.id}`} className="text-xs">{accountLabel(a, multiOwnerAccounts)}</SelectItem>
                          ))}
                          {pendingAccountNames.map(name => (
                            <SelectItem key={`pending:${name}`} value={`pending:${name}`} className="text-xs">新建：{name}</SelectItem>
                          ))}
                          <SelectItem value="__new__" className="text-xs">＋ 新建账户…</SelectItem>
                        </SelectContent>
                      </Select>
                      {t?.kind === 'customNew' && (
                        <>
                          <Input
                            aria-label="新转入账户名称"
                            className="h-7 text-[10px] w-32 bg-background"
                            placeholder="新账户名称"
                            value={t.name}
                            onChange={(e) => setTransferResolutions(prev => ({ ...prev, [r.rowIndex]: { ...t, name: e.target.value } }))}
                          />
                          <Select
                            value={t.type}
                            onValueChange={(v) => setTransferResolutions(prev => ({ ...prev, [r.rowIndex]: { ...t, type: v } }))}
                          >
                            <SelectTrigger className="h-7 text-[10px] w-24 bg-background">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {(Object.entries(ACCOUNT_TYPE_LABELS) as [AccountType, string][]).map(([k, v]) => (
                                <SelectItem key={k} value={k} className="text-xs">{v}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
          {progress.willSkip > 0 && (
            <label className="flex items-center gap-1.5 text-[10px] cursor-pointer">
              <input
                type="checkbox"
                checked={agreeSkipUnrecognized}
                onChange={(e) => setAgreeSkipUnrecognized(e.target.checked)}
              />
              同意跳过未设置的 {progress.willSkip} 条记录
            </label>
          )}
          {unrecognizedRecords.length === 0 ? (
            <p className="text-muted-foreground text-xs">无未识别记录</p>
          ) : (
            unrecognizedRecords.map(r => {
              // 有效决议:未手选账户的行已按上方账户映射带入默认值
              const res = effectiveUnrecognizedResolutions[r.rowIndex] || { type: '', accountId: '', categoryCode: '', toAccountId: '' }
              // 转账还要有转入账户才算设置完成
              const isResolved = !!res.type && !!res.accountId && (res.type !== 'TRANSFER' || !!res.toAccountId)
              const updateRes = (patch: Partial<UnrecognizedResolutionDraft>) =>
                setUnrecognizedResolutions(prev => {
                  const cur = prev[r.rowIndex] || { type: '', accountId: '', categoryCode: '', toAccountId: '' }
                  // 手选账户后不再被上方映射覆盖(accountTouched)
                  return { ...prev, [r.rowIndex]: { ...cur, ...patch, ...(patch.accountId !== undefined ? { accountTouched: true } : {}) } }
                })

              return (
                <div key={r.rowIndex} className={cn(
                  'flex flex-wrap items-center gap-1.5 p-1.5 rounded border text-[10px]',
                  isResolved ? 'border-[#22c55e]/30 bg-[#22c55e]/5' : 'border-orange-400/40 bg-orange-500/10',
                )}>
                  <span className="min-w-[70px]">{formatLocalMinute(r.date)}</span>
                  <span className="min-w-[60px] text-right font-mono">{r.amount.toFixed(2)}</span>
                  <span className="min-w-[60px] truncate">{r.accountName}</span>
                  <span className="min-w-[50px] truncate text-muted-foreground">{r.payer || '-'}</span>
                  <span className="min-w-[60px] truncate text-muted-foreground">{r.remark || '-'}</span>
                  <Select value={res.type || '__none__'} onValueChange={(v) => updateRes({ type: v === '__none__' ? '' : v, categoryCode: '' })}>
                    <SelectTrigger className="h-7 text-[10px] w-20">
                      <SelectValue placeholder="类型" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__" className="text-xs">-</SelectItem>
                      <SelectItem value="EXPENSE" className="text-xs">支出</SelectItem>
                      <SelectItem value="INCOME" className="text-xs">收入</SelectItem>
                      <SelectItem value="TRANSFER" className="text-xs">转账</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select value={res.accountId || '__none__'} onValueChange={(v) => updateRes({ accountId: v === '__none__' ? '' : v })}>
                    <SelectTrigger className="h-7 text-[10px] w-28">
                      <SelectValue placeholder={res.type === 'TRANSFER' ? '转出账户' : '账户'} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__" className="text-xs">-</SelectItem>
                      {unrecognizedAccountOptions.map(o => <SelectItem key={o.value} value={o.value} className="text-xs">{o.label}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  {/* 转账必须指定转入账户(否则会落成没有收款方的转账);候选排除已选的转出账户 */}
                  {res.type === 'TRANSFER' ? (
                    <Select value={res.toAccountId || '__none__'} onValueChange={(v) => updateRes({ toAccountId: v === '__none__' ? '' : v })}>
                      <SelectTrigger className="h-7 text-[10px] w-28">
                        <SelectValue placeholder="转入账户" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__" className="text-xs">-</SelectItem>
                        {unrecognizedAccountOptions.filter(o => o.value !== res.accountId).map(o => <SelectItem key={o.value} value={o.value} className="text-xs">{o.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  ) : null}
                  <Select value={res.categoryCode || '__none__'} onValueChange={(v) => updateRes({ categoryCode: v === '__none__' ? '' : v })}>
                    <SelectTrigger className="h-7 text-[10px] w-28">
                      <SelectValue placeholder="分类" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__" className="text-xs">-</SelectItem>
                      {(res.type ? allDictItems.filter(d => d.group === TYPE_TO_GROUP[res.type]) : allDictItems).map(d => (
                        <SelectItem key={d.code} value={d.code} className="text-xs">{d.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {isResolved ? <CheckCircle2 size={12} className="text-[#22c55e] shrink-0" /> : <span className="text-[10px] text-orange-500 shrink-0">未设置</span>}
                  {/* 账户没有可选项(无已有账户、无将新建账户):提示去账户映射配置 */}
                  {unrecognizedAccountOptions.length === 0 && (
                    <span className="w-full text-[10px] text-orange-500">
                      请先在上方账户映射中为「{r.accountName || '该账户'}」配置账户
                    </span>
                  )}
                </div>
              )
            })
          )}
        </div>
      )}

      {/* 操作栏 */}
      <div className="border-t pt-2 space-y-1.5">
        {confirmError && (
          <div className="text-xs text-[#ef4444] bg-red-500/10 border border-red-500/30 rounded p-2">
            {confirmError}
          </div>
        )}

        <div className="flex items-center gap-2">
          <Button
            size="sm"
            className="flex-1 text-xs"
            disabled={showSubmitted || checking}
            onClick={async () => {
              if (!toolCallId) return
              setConfirmError(null)
              setChecking(true)
              try {
                if (toolCallId) {
                  const overrides: Record<string, unknown> = {}
                  // 覆盖数据的 key = 账单附件的 attachmentId(后端 storeImportOverrides 按它取)
                  const attachmentId = aiArgs?.attachmentId
                  if (attachmentId) overrides.attachmentId = attachmentId

                  // 账户映射：只提交完整项（existing 需 accountId，create 需 name+type）
                  const userAccountResolutions = toAccountResolutionPayload(accountResolutions, { onlyComplete: true })
                  if (userAccountResolutions.length > 0) overrides.accountResolutions = userAccountResolutions

                  // 分类映射：AI 卡片只提交勾了「保存」的项
                  const categoryEntries: CategoryResolutionEntry[] = categoryResolutions.map(cr => ({
                    sourceCategory: cr.sourceCategory,
                    recordType: cr.type,
                    targetCode: cr.targetCode,
                    save: cr.save,
                    payerContains: cr.payerContains,
                    descriptionContains: cr.descriptionContains,
                  }))
                  const userCategoryResolutions = toCategoryResolutionPayload(categoryEntries, { onlySaved: true })
                  if (userCategoryResolutions.length > 0) overrides.categoryResolutions = userCategoryResolutions

                  // 未识别行：只提交完整处置（转账必须有转入账户）
                  const userUnrecognizedResolutions = toUnrecognizedResolutionPayload(effectiveUnrecognizedResolutions, { onlyComplete: true })
                  if (userUnrecognizedResolutions.length > 0) overrides.unrecognizedResolutions = userUnrecognizedResolutions

                  // 缺转入账户的转账：逐行指定的已有账户/新建目标账户
                  const userTransferResolutions = buildTransferResolutions()
                  if (userTransferResolutions.length > 0) overrides.transferResolutions = userTransferResolutions
                  const unresolvedTransfers = missingToTransfers.filter(r => !isTransferTargetResolved(transferResolutions[r.rowIndex])).length

                  // 归属人映射:用户显式选择的归属人(成员 id 或默认归属人)
                  const userOwnerResolutions = buildOwnerResolutions()
                  if (userOwnerResolutions.length > 0) overrides.ownerResolutions = userOwnerResolutions

                  // 服务端裁决(与手动向导「下一步」同一道校验):未通过就停在卡片上,不执行导入
                  const check = await importExportApi.checkImport({
                    accountBookId,
                    attachmentId: attachmentId || '',
                    confirmSkipUnrecognized: agreeSkipUnrecognized,
                    accountResolutions: userAccountResolutions,
                    categoryResolutions: userCategoryResolutions,
                    unrecognizedResolutions: userUnrecognizedResolutions,
                    transferResolutions: userTransferResolutions,
                    ownerResolutions: userOwnerResolutions,
                    // 通用 CSV/Excel/PDF:带上助手的字段映射,服务端重新解析账单需要它
                    ...(aiArgs?.columnMapping ? { columnMapping: aiArgs.columnMapping } : {}),
                    ...(aiArgs?.typeMapping ? { typeMapping: aiArgs.typeMapping } : {}),
                    ...(aiArgs?.headerRow != null ? { headerRow: aiArgs.headerRow } : {}),
                    ...(aiArgs?.fixedType ? { fixedType: aiArgs.fixedType } : {}),
                  })
                  if (!check.canProceed) {
                    setConfirmError(check.blockReasons.join('；') || '服务端校验未通过')
                    // 仍有未匹配分类时优先带用户到分类页签;否则未识别行/缺转入账户未处理时带到「需处理」
                    if ((check.unmatchedCategoryCount ?? 0) > 0) setTab('unmatchedCategories')
                    else if (unresolvedTransfers > 0 || unresolvedOwnerCount > 0 || (check.skippedUnrecognized > 0 && !agreeSkipUnrecognized)) setTab('unrecognized')
                    return
                  }

                  markSubmitted(toolCallId)
                  useChatStore.getState().confirmAndContinue(
                    accountBookId,
                    toolCallId,
                    true,
                    Object.keys(overrides).length > 0 ? overrides : undefined,
                  )
                }
                // 成功：保持 submitted 标记，按钮禁用+spinner，防止重复点击
                // 后端返回 confirmed:true 后，isConfirmed 切换为「已确认」并移除按钮
              } catch (err) {
                setConfirmError(err instanceof Error ? err.message : '校验或确认失败')
                clearSubmitted(toolCallId) // 出错复位，允许重试
              } finally {
                setChecking(false)
              }
            }}
          >
            {showSubmitted ? <Loader2 size={12} className="animate-spin mr-1" /> : null}
            {showSubmitted ? '提交中...' : '确认无误，继续导入'}
          </Button>
          {/* 取消这张账单：approved=false → 模型收到「用户拒绝了此操作」，不会为它调 confirm_import */}
          <Button
            size="sm"
            variant="outline"
            className="text-xs shrink-0"
            disabled={submitted}
            onClick={() => {
              if (!toolCallId) return
              markSubmitted(toolCallId)
              useChatStore.getState().confirmAndContinue(accountBookId, toolCallId, false)
            }}
          >
            取消
          </Button>
        </div>
      </div>
    </div>
  )
}
