import { useState, useRef, useEffect } from 'react';
import {
  Dialog, DialogTrigger, DialogContent, DialogHeader, DialogTitle, DialogFooter, } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, } from '@/components/ui/select'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import {
  Table, TableHeader, TableBody, TableRow, TableHead, TableCell, } from '@/components/ui/table'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { StepTrack } from '@/components/ui/step-track'
import { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider } from '@/components/ui/tooltip'
import { importExportApi, type UnmatchedAccount, type UnmatchedCategory, type ParsedImportRow, type DictEntry, type ImportPreviewResult } from '@/api/import-export'
import { ACCOUNT_TYPE_LABELS, type AccountItem, type AccountType } from '@/api/account'
import { RECORD_TYPE_LABELS as TYPE_LABELS, RECORD_TYPE_TEXT_CLASS as TYPE_COLORS, RECORD_TYPE_CONTAINER_CLASS } from '@/lib/record-type';
import {
  accountLabel, isMultiOwnerAccounts, errorMessage, IMPORT_COLUMN_FIELDS, adoptSuggestedAccountResolutions,
  autoDetectColumns, computeImportProgress, detectTypeValues, autoDetectTypeMapping, initAccountResolutions,
  matchAccountInPool, type AccountResolution,
  buildCategoryResolutionKey, findBestCategoryResolution, initCategoryResolutionDrafts, initUnrecognizedResolutionDrafts,
  toAccountResolutionPayload, toCategoryResolutionEntries, toCategoryResolutionPayload,
  toUnrecognizedResolutionPayload, applyUnrecognizedAccountDefaults, collectPendingAccountNames,
  matchImportOwnerMember,
  type CategoryResolutionDraft, type UnrecognizedResolutionDraft,
} from '@homibook/core';



import { bookApi, type BookMember } from '@/api/book'
import { useAuthStore } from '@/stores/auth'
import { Upload, FileText, CheckCircle, AlertCircle, ArrowLeft, ArrowRight, ChevronDown } from 'lucide-react'
import dayjs from 'dayjs'
import * as React from "react";

interface ImportDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  bookId: string
  accounts: AccountItem[]
  dictCodes: DictEntry[]
  onImportComplete: () => void
}

type Step = 'source' | 'upload' | 'columnMapping' | 'preview' | 'confirm' | 'result'

const SOURCE_LABELS: Record<string, string> = {
  alipay: '支付宝',
  wechat: '微信',
  jd: '京东',
  csv: '其他文件',
}

const IMPORT_STEP_LABELS = ['选择来源', '上传文件', '列映射', '预览数据', '确认导入', '导入完成']
const IMPORT_STEP_INDEX: Record<Step, number> = {
  source: 0,
  upload: 1,
  columnMapping: 2,
  preview: 3,
  confirm: 4,
  result: 5,
}

const STEP_ORDER: Step[] = ['source', 'upload', 'columnMapping', 'preview', 'confirm', 'result']

function ImportStepHeader({ title, step }: { title: string; step: Step }) {
  return (
    <DialogHeader className="shrink-0 border-b border-border px-6 py-3 pr-10">
      <DialogTitle>{title}</DialogTitle>
      <StepTrack steps={IMPORT_STEP_LABELS} current={IMPORT_STEP_INDEX[step]} className="pt-1" />
    </DialogHeader>
  )
}


const TYPE_BG: Record<string, string> = RECORD_TYPE_CONTAINER_CLASS

// 记录类型 → 字典分组映射
const TYPE_TO_GROUP: Record<string, string> = {
  EXPENSE: 'transaction_category_expense',
  INCOME: 'transaction_category_income',
  TRANSFER: 'transaction_category_transfer',
}

const GROUP_HEADING: Record<string, string> = {
  transaction_category_expense: '支出分类',
  transaction_category_income: '收入分类',
  transaction_category_transfer: '转账分类',
}

/** 确认页记录行的公共形状:导入记录 + 未识别记录合并展示(_accountName / _toAccountName 为展示字段) */
interface ConfirmRow {
  date: string
  type: string
  amount: number
  accountId?: string | null
  toAccountId?: string | null
  categoryCode?: string | null
  payer?: string | null
  remark?: string | null
  tags?: string[]
  ownerId?: string | null
  _accountName?: string | null
  _toAccountName?: string | null
}

/** 缺转入账户转账的目标账户草稿(与 AI 预览卡同形) */
type TransferTargetState =
  | { kind: 'existing'; accountId: string }
  | { kind: 'pendingNew'; name: string; type: string }
  | { kind: 'customNew'; name: string; type: string }

/** 未映射分类行:后端返回的 UnmatchedCategory 与「手动添加」项(带 id)的公共形状 */
interface UnmatchedCategoryRow {
  id?: number
  sourceCategory: string
  types: string[]
  /** 仍未命中任何规则的记录数 / 该分类是否已有规则(提示"规则未覆盖全部行") */
  unmatchedRowCount?: number
  hasRules?: boolean
  sameNameWrongGroup?: boolean
}

/** 剥掉确认页展示字段(_accountName / _toAccountName):只给记录列表看,不进提交给后端的 payload */
function toPayloadRecord<T extends object>(r: T): Omit<T, '_accountName' | '_toAccountName'> {
  const out = { ...r } as Record<string, unknown>
  delete out._accountName
  delete out._toAccountName
  return out as Omit<T, '_accountName' | '_toAccountName'>
}

function TrucCell({ text, title, maxW = 'max-w-[100px]', className = '' }: { text: string | null | undefined; title?: string | null; maxW?: string; className?: string }) {
  const display = text || '-'
  // title 用于"显示映射后名称、悬停看原始名"的场景(缺省与显示值相同)
  const tip = title || display
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={`truncate block ${maxW} ${className}`}>{display}</span>
      </TooltipTrigger>
      <TooltipContent side="top" className="max-w-[300px] text-xs break-all">{tip}</TooltipContent>
    </Tooltip>
  )
}

export function ImportDialog({ open, onOpenChange, bookId, accounts, dictCodes, onImportComplete }: ImportDialogProps) {
  const [step, setStep] = useState<Step>('source')
  // 步骤切换方向:决定内容区是从右滑入(下一步)还是从左滑入(上一步)
  const [stepDir, setStepDir] = useState<'next' | 'prev'>('next')
  const [source, setSource] = useState<string>('alipay')
  const [file, setFile] = useState<File | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  // 预览数据
  const [previewRecords, setPreviewRecords] = useState<ParsedImportRow[]>([])
  const [unmatchedAccounts, setUnmatchedAccounts] = useState<UnmatchedAccount[]>([])
  const [unmatchedCategories, setUnmatchedCategories] = useState<UnmatchedCategory[]>([])
  const [allDictItems, setAllDictItems] = useState<DictEntry[]>(dictCodes)
  const [stats, setStats] = useState<{ totalRows: number; parsedRows: number; skippedRows: number; errors: string[] } | null>(null)
  const [accountMappings, setAccountMappings] = useState<Record<string, string>>({})

  // 用户的选择(账户解析类型与初始化统一来自 @homibook/core)
  const [accountResolutions, setAccountResolutions] = useState<Record<string, AccountResolution>>({})
  const [categoryResolutions, setCategoryResolutions] = useState<Record<string, CategoryResolutionDraft>>({})
  const [showAllRecords, setShowAllRecords] = useState(false)
  const [filterCategory, setFilterCategory] = useState('')
  const [filterType, setFilterType] = useState('')
  const [filterAccount, setFilterAccount] = useState('')
  const [filterCategoryOpen, setFilterCategoryOpen] = useState(false)
  const [filterCategorySearch, setFilterCategorySearch] = useState('')
  const [comboOpen, setComboOpen] = useState<string | null>(null) // 当前打开的 combobox 对应的 sourceCategory
  const [categorySearch, setCategorySearch] = useState('')

  // 手动管理未映射分类：复制/删除
  const [extraUnmatched, setExtraUnmatched] = useState<Array<{ id: number; sourceCategory: string; types: string[] }>>([])
  const [nextExtraId, setNextExtraId] = useState(1)
  const [removedKeys, setRemovedKeys] = useState<Record<string, boolean>>({})

  // 无法自动识别的记录（不计收支未知类型）
  const [unrecognizedRecords, setUnrecognizedRecords] = useState<ParsedImportRow[]>([])
  // toAccountId(转入账户)仅在类型为「转账」时使用
  const [unrecognizedResolutions, setUnrecognizedResolutions] = useState<Record<number, UnrecognizedResolutionDraft>>({})
  // 未识别行「同意跳过」需用户显式勾选(门禁见 core canProceedImport)
  const [agreeSkipUnrecognized, setAgreeSkipUnrecognized] = useState(false)

  // 缺转入账户的转账行(需在「需处理」逐行指定或新建转入目标账户)
  const [missingToTransfers, setMissingToTransfers] = useState<ParsedImportRow[]>([])
  const [transferResolutions, setTransferResolutions] = useState<Record<number, TransferTargetState>>({})
  const [batchTransferValue, setBatchTransferValue] = useState('__none__')
  const [batchNewName, setBatchNewName] = useState('')
  const [batchNewType, setBatchNewType] = useState('OTHER')

  // 归属人列映射:来源归属人名 → 成员 id 或 '__default__'(不按列分配)
  const [ownerResolutions, setOwnerResolutions] = useState<Record<string, string>>({})
  // 服务端按「规则/自动匹配」解析出的归属人结果(来源名 → 成员 id)
  const [ownerMatched, setOwnerMatched] = useState<Record<string, string>>({})
  // 服务端下发的账本成员(与本地拉取的 bookMembers 合并使用)
  const [previewMembers, setPreviewMembers] = useState<{ id: string; name: string; email?: string | null }[]>([])

  // 结果
  const [importResult, setImportResult] = useState<{ imported: number; accountsCreated: number } | null>(null)

  // 导入归属人（空 = 当前用户）
  const [selectedOwnerId, setSelectedOwnerId] = useState('__self__')
  const [bookMembers, setBookMembers] = useState<BookMember[]>([])
  const currentUserId = useAuthStore((s) => s.user?.id || '')
  // 实际归属人 ID（__self__ 表示当前用户）
  const effectiveOwnerId = selectedOwnerId === '__self__' ? currentUserId : selectedOwnerId
  // 归属人名下的活跃账户池（确认导入时改归属人后，候选/匹配切换到对应归属人的账户）
  const ownerPool = accounts.filter((a) => a.status === 'ACTIVE' && (!effectiveOwnerId || a.ownerId === effectiveOwnerId))
  const multiOwnerAccounts = isMultiOwnerAccounts(accounts)

  // 切换归属人后：把已选的已有账户/后端预解析的账户重映射到归属人名下同名账户
  const handleOwnerChange = (ownerId: string) => {
    setSelectedOwnerId(ownerId)
    const targetId = ownerId === '__self__' ? currentUserId : ownerId
    const pool = accounts.filter((a) => a.status === 'ACTIVE' && (!targetId || a.ownerId === targetId))
    // 重算未匹配项中已选的"已有账户"
    const next: typeof accountResolutions = {}
    for (const [key, res] of Object.entries(accountResolutions)) {
      if (res.action === 'existing' && res.accountId) {
        const prev = accounts.find((a) => a.id === res.accountId)
        const rematched = prev ? matchAccountInPool(prev.name, pool) : null
        next[key] = rematched ? { action: 'existing', accountId: rematched.id } : { action: 'existing', accountId: '' }
      } else {
        next[key] = res
      }
    }
    setAccountResolutions(next)
    // 归属人会改变服务端裁决(账户池不同):按新归属人 + 新决议重新裁决
    void runServerCheck({ ownerId, accountResolutions: next })
  }

  // 通用CSV列映射
  const [csvHeaders, setCsvHeaders] = useState<string[]>([])
  const [csvSampleData, setCsvSampleData] = useState<Record<string, string>[]>([])
  const [csvTotalRows, setCsvTotalRows] = useState(0)
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({})
  const [typeMapping, setTypeMapping] = useState<Record<string, string>>({})
  const [csvTypeValues, setCsvTypeValues] = useState<string[]>([])
  const [headerRow, setHeaderRow] = useState<number | undefined>(undefined)
  /** 无收支类型列时的整表固定类型；'' = 按金额正负推断(负数支出/正数收入) */
  const [fixedType, setFixedType] = useState('')

  const fileInputRef = useRef<HTMLInputElement>(null)
  // 拖拽文件到上传框时的高亮
  const [dragOver, setDragOver] = useState(false)

  // 加载当前账本成员
  useEffect(() => {
    if (open && bookId) {
      bookApi.listMembers(bookId).then(setBookMembers).catch(() => {})
    }
  }, [open, bookId])

  const reset = () => {
    setStep('source')
    setStepDir('next')
    setSource('alipay')
    setFile(null)
    setLoading(false)
    setError('')
    setPreviewRecords([])
    setUnmatchedAccounts([])
    setUnmatchedCategories([])
    setAllDictItems(dictCodes)
    setStats(null)
    setAccountResolutions({})
    setCategoryResolutions({})
    setComboOpen(null)
    setCategorySearch('')
    setShowAllRecords(false)
    setFilterCategory('')
    setFilterType('')
    setFilterAccount('')
    setFilterCategoryOpen(false)
    setFilterCategorySearch('')
    setExtraUnmatched([])
    setNextExtraId(1)
    setRemovedKeys({})
    setUnrecognizedRecords([])
    setUnrecognizedResolutions({})
    setAgreeSkipUnrecognized(false)
    setMissingToTransfers([])
    setTransferResolutions({})
    setBatchTransferValue('__none__')
    setBatchNewName('')
    setBatchNewType('OTHER')
    setOwnerResolutions({})
    setOwnerMatched({})
    setPreviewMembers([])
    setImportResult(null)
    setCsvHeaders([])
    setCsvSampleData([])
    setCsvTotalRows(0)
    setColumnMapping({})
    setTypeMapping({})
    setCsvTypeValues([])
    setAccountMappings({})
    setHeaderRow(undefined)
    setFixedType('')
    setSelectedOwnerId('__self__')
  }

  const handleClose = () => {
    reset()
    onOpenChange(false)
  }

  /** 按步骤顺序切换并记录方向，供内容区滑入动画区分「下一步 / 上一步」 */
  const goStep = (next: Step) => {
    setStepDir(STEP_ORDER.indexOf(next) >= STEP_ORDER.indexOf(step) ? 'next' : 'prev')
    setStep(next)
  }

  /** 选择 / 拖拽共用:先按来源校验扩展名,再落到同一个 file 状态 */
  const acceptFile = (f: File | undefined) => {
    if (!f) return
    const okExt = source === 'wechat' ? /\.xlsx?$/i : source === 'csv' ? /\.(csv|xlsx?|pdf)$/i : /\.csv$/i
    if (!okExt.test(f.name)) {
      setError(`请选择 ${source === 'wechat' ? '.xlsx' : source === 'csv' ? '.csv / .xls / .xlsx / .pdf' : '.csv'} 文件`)
      return
    }
    setError('')
    setFile(f)
  }

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    acceptFile(e.target.files?.[0])
    // 清空以便重选同一文件(校验不通过后重选时不会再触发 change)
    e.target.value = ''
  }

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    acceptFile(e.dataTransfer.files?.[0])
  }

  // CSV 文件分析（第一步上传）
  const handleAnalyze = async () => {
    if (!file || !bookId) return
    setLoading(true)
    setError('')
    try {
      const result = await importExportApi.analyzeCsv(file)
      setCsvHeaders(result.headers.filter(h => h !== ''))
      setCsvSampleData(result.sampleRows)
      setCsvTotalRows(result.totalRows)
      // 优先采用服务端 autoSuggestedMapping(与 AI analyze 同口径:伪类型列不给 type 建议、余额列不当 account)
      const detected: Record<string, string> = (result.columnMapping as Record<string, string> | undefined) ?? (autoDetectColumns(result.headers) as Record<string, string>)
      setColumnMapping(detected)
      if (detected.type) {
        const typeVals = detectTypeValues(detected.type, result.sampleRows)
        setCsvTypeValues(typeVals)
        setTypeMapping((result.typeMapping as Record<string, string> | undefined) ?? autoDetectTypeMapping(typeVals) as Record<string, string>)
      } else {
        setCsvTypeValues([])
        setTypeMapping({})
      }
      goStep('columnMapping')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  // 解析结果初始化:「需处理」里的缺转入账户转账行
  const initTransferTargets = (result: ImportPreviewResult) => {
    setMissingToTransfers(result.missingToTransfers || [])
    setTransferResolutions({})
    setBatchTransferValue('__none__')
    setBatchNewName('')
    setBatchNewType('OTHER')
    setOwnerResolutions({})
    setOwnerMatched(result.ownerMatched || {})
    setPreviewMembers(result.members || [])
  }

  // CSV 带映射解析（第二步）
  const handleParseWithMapping = async () => {
    if (!file || !bookId) return
    setLoading(true)
    setError('')
    try {
      const result = await importExportApi.preview(file, source, bookId, columnMapping, typeMapping, headerRow, fixedType || undefined)
      setPreviewRecords(result.records)
      setUnmatchedAccounts(result.unmatchedAccounts)
      setUnmatchedCategories(result.unmatchedCategories)
      setAllDictItems(result.allDictItems)
      setStats(result.stats)
      setUnrecognizedRecords(result.unrecognizedRecords)
      setAccountMappings(result.accountMappings || {})
      initTransferTargets(result)

      // 初始化账户选择(统一策略见 core initAccountResolutions)
      setAccountResolutions(initAccountResolutions(result.unmatchedAccounts))

      // 初始化分类映射（dictItems 用于校验建议值是否属于该收支类型的字典组）
      setCategoryResolutions(initCategoryResolutionDrafts(result.unmatchedCategories, {
        saveByDefault: false,
        dictItems: result.allDictItems,
      }))

      // 初始化无法识别记录的处理
      setUnrecognizedResolutions(initUnrecognizedResolutionDrafts(result.unrecognizedRecords))

      setComboOpen(null)
      setCategorySearch('')
      setShowAllRecords(false)
      setFilterCategory('')
      setFilterType('')
      setFilterAccount('')
      setExtraUnmatched([])
      setNextExtraId(1)
      setRemovedKeys({})

      goStep('preview')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  const handleParse = async () => {
    if (!file || !bookId) return
    setLoading(true)
    setError('')
    try {
      const result = await importExportApi.preview(file, source, bookId)
      setPreviewRecords(result.records)
      setUnmatchedAccounts(result.unmatchedAccounts)
      setUnmatchedCategories(result.unmatchedCategories)
      setAllDictItems(result.allDictItems)
      setStats(result.stats)
      setAccountMappings(result.accountMappings || {})
      initTransferTargets(result)

      // 初始化账户选择(统一策略见 core initAccountResolutions)
      setAccountResolutions(initAccountResolutions(result.unmatchedAccounts))

      // 初始化分类映射（按 sourceCategory::type 复合键，不同类型独立映射）
      setCategoryResolutions(initCategoryResolutionDrafts(result.unmatchedCategories, {
        saveByDefault: false,
        dictItems: result.allDictItems,
      }))

      // 初始化无法识别的记录
      setUnrecognizedRecords(result.unrecognizedRecords || [])
      const unresRes: Record<number, { type: string; accountId: string; categoryCode: string; toAccountId: string }> = {}
      const dictCodeSet = new Set((result.allDictItems || []).map(d => d.code))
      for (const r of result.unrecognizedRecords || []) {
        unresRes[r.rowIndex] = {
          type: '',
          accountId: r.accountId || accounts[0]?.id || '',
          // 后端已解析出的转入账户预填(转账行)
          toAccountId: r.toAccountId || '',
          // 只预填字典里的 code:源分类名(如「娱乐」)会被当成"已选好",
          // 提交时又被 /import 的严格校验以「分类不在字典中」拒掉
          categoryCode: r.mappedCategoryCode || (r.categoryCode && dictCodeSet.has(r.categoryCode) ? r.categoryCode : ''),
        }
      }
      setUnrecognizedResolutions(unresRes)

      goStep('preview')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  // 建议新建名(已归一)去重后的账户数:同一张卡的多个 CSV 变体将合并为同一个账户
  const distinctSuggestedAccounts = new Set(
    unmatchedAccounts.map(ua => ua.suggestedName?.trim() || ua.csvName),
  ).size

  // 本次将新建的账户(与已有账户同名的已排除):「需手动处理」行的账户下拉可选它们
  const pendingAccountNames = collectPendingAccountNames(accountResolutions, ownerPool.map(a => a.name))
  const unrecognizedAccountOptions = [
    ...ownerPool.map(a => ({ value: a.id, label: accountLabel(a, multiOwnerAccounts) })),
    ...pendingAccountNames.map(name => ({ value: name, label: `新建：${name}` })),
  ]
  // 未识别行的有效决议:未手选账户的行按「本行源账户在上方账户映射中的结果」补默认账户
  const effectiveUnrecognizedResolutions = applyUnrecognizedAccountDefaults(
    unrecognizedResolutions, unrecognizedRecords, accountResolutions,
  )

  // ---- 缺转入账户的转账:逐行/批量指定转入目标账户(与 AI 预览卡同口径) ----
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
  // 行是否已有转入目标:本次指定 / 上方账户映射已处理 / 归属人账户池有同名账户
  const isTransferRowResolved = (r: ParsedImportRow) => {
    if (isTransferTargetResolved(transferResolutions[r.rowIndex])) return true
    const name = r.toAccountName
    if (!name) return false
    const ar = accountResolutions[name]
    if (ar?.action === 'existing') return !!ar.accountId
    if (ar?.action === 'create') return !!ar.name.trim()
    return ownerPool.some(a => a.name === name) || pendingAccountNames.includes(name)
  }
  const buildTransferResolutions = () => Object.entries(transferResolutions).flatMap(([rowIndex, t]) => {
    // 只提交仍缺转入账户的行(账户映射改动后行可能已解决)
    const idx = Number(rowIndex)
    if (!missingToTransfers.some(r => r.rowIndex === idx)) return []
    if (t.kind === 'existing') return t.accountId ? [{ rowIndex: idx, toAccountId: t.accountId }] : []
    const name = t.name.trim()
    return name ? [{ rowIndex: idx, toAccountName: name, toAccountType: t.type || 'OTHER' }] : []
  })
  const unresolvedTransferCount = missingToTransfers.filter(r => !isTransferRowResolved(r)).length

  // ---- 归属人列映射(账单归属人名称 → 账本成员) ----
  const ownerMemberOptions = (() => {
    const map = new Map<string, { id: string; name: string; email?: string | null }>()
    for (const m of previewMembers) map.set(m.id, m)
    for (const m of bookMembers) {
      if (!map.has(m.userId)) map.set(m.userId, { id: m.userId, name: m.user.nickname || m.user.email || '', email: m.user.email })
    }
    return [...map.values()]
  })()
  const ownerNames = [...new Set(
    [...previewRecords, ...unrecognizedRecords].map(r => (r.ownerName || '').trim()).filter(Boolean),
  )]
  const ownerRowCounts = new Map<string, number>()
  for (const r of [...previewRecords, ...unrecognizedRecords]) {
    const name = (r.ownerName || '').trim()
    if (name) ownerRowCounts.set(name, (ownerRowCounts.get(name) || 0) + 1)
  }
  const ownerSelectValue = (sourceOwnerName: string) => {
    const chosen = ownerResolutions[sourceOwnerName]
    if (chosen) return chosen
    const matched = ownerMatched[sourceOwnerName]
    if (matched !== undefined) return matched === '' ? '__default__' : matched
    return matchImportOwnerMember(sourceOwnerName, ownerMemberOptions) || ''
  }
  const unresolvedOwnerCount = ownerNames.filter(name => !ownerSelectValue(name)).length
  const buildOwnerResolutions = () => Object.entries(ownerResolutions).flatMap(([sourceOwnerName, v]) => {
    if (v === '__default__') return [{ sourceOwnerName, useDefault: true }]
    return v ? [{ sourceOwnerName, targetOwnerId: v }] : []
  })
  const resolveRecordOwnerId = (ownerName?: string | null): string | undefined => {
    const name = (ownerName || '').trim()
    if (!name) return undefined
    const chosen = ownerResolutions[name]
    if (chosen === '__default__') return undefined // 回退整批归属人
    if (chosen) return chosen
    if (ownerMatched[name] !== undefined) return ownerMatched[name] || undefined
    return matchImportOwnerMember(name, ownerMemberOptions) || undefined
  }
  const defaultOwnerName = selectedOwnerId === '__self__'
    ? '本人'
    : (bookMembers.find(m => m.userId === selectedOwnerId)?.user.nickname
      || bookMembers.find(m => m.userId === selectedOwnerId)?.user.email
      || ownerMemberOptions.find(m => m.id === selectedOwnerId)?.name
      || selectedOwnerId)

  // 导入进度(待处理/已映射/将跳过;口径统一在 core computeImportProgress)
  const progress = computeImportProgress({
    unmatchedAccounts,
    accountResolutions,
    // 每个「源分类 × 收支类型」一条决议,需全部选好才算该分类已映射
    // 只统计有明确收支类型的分类:类型未识别的记录走「需手动处理」区块(那里才能选类型+分类)
    categoryResolutions: unmatchedCategories.flatMap(uc =>
      uc.types.filter(type => type !== 'UNKNOWN').map(type => ({
        sourceCategory: uc.sourceCategory,
        targetCode: categoryResolutions[buildCategoryResolutionKey(uc.sourceCategory, type)]?.targetCode,
      })),
    ),
    unrecognizedRecords,
    unrecognizedResolutions: effectiveUnrecognizedResolutions,
  })
  // 注:第一步的放行判定已收敛到服务端(见 goConfirm 的 canProceed),此处 progress 仅用于展示

  // 服务端裁决结果(唯一标准):canProceed + 逐条原因;第一步「下一步」与第二步「确认导入」都用它
  const [serverCheck, setServerCheck] = useState<{ canProceed: boolean; reasons: string[]; finalCount: number; skippedCount: number } | null>(null)
  const [checking, setChecking] = useState(false)

  /**
   * 让服务端按当前决议裁决 —— 「能否继续」的唯一来源(前端不再自行判定)。
   * override 用于归属人切换:那时 state 还没更新,必须显式传入新的归属人与决议。
   */
  const runServerCheck = async (override?: {
    ownerId?: string
    accountResolutions?: Record<string, AccountResolution>
  }): Promise<boolean> => {
    if (!file || !bookId) return false
    setServerCheck(null)
    setChecking(true)
    const effectiveOwner = override?.ownerId ?? selectedOwnerId
    const ownerId = effectiveOwner === '__self__' ? undefined : effectiveOwner
    const accountRes = toAccountResolutionPayload(override?.accountResolutions ?? accountResolutions)
    const catRes = toCategoryResolutionPayload(toCategoryResolutionEntries(categoryResolutions))
    const unrecRes = toUnrecognizedResolutionPayload(effectiveUnrecognizedResolutions)

    try {
      const res = await importExportApi.preview(file, source, bookId, columnMapping, typeMapping, headerRow, fixedType || undefined, {
        ownerId,
        accountResolutions: accountRes,
        categoryResolutions: catRes,
        unrecognizedResolutions: unrecRes,
        transferResolutions: buildTransferResolutions(),
        ownerResolutions: buildOwnerResolutions(),
        confirmSkipUnrecognized: agreeSkipUnrecognized,
      })
      // 服务端裁决是唯一标准:它放行才进入第二步,否则留在当前步并把原因逐条展示
      setServerCheck({
        canProceed: res.canProceed ?? false,
        reasons: res.blockReasons ?? [],
        finalCount: res.finalRecords?.length ?? 0,
        skippedCount: res.skipped?.unrecognized ?? 0,
      })
      return res.canProceed ?? false
    } catch (e) {
      // 拿不到服务端裁决时不放行(不使用本地兜底判定),提示重试
      setServerCheck({
        canProceed: false,
        reasons: [errorMessage(e) || '服务端校验失败，请重试'],
        finalCount: 0,
        skippedCount: 0,
      })
      return false
    } finally {
      setChecking(false)
    }
  }

  /** 「下一步」:服务端裁决通过才进入第二步 */
  const goConfirm = async () => {
    if (!(await runServerCheck())) return
    setFilterType('')
    setFilterCategory('')
    setFilterAccount('')
    goStep('confirm')
  }

  /** 唯一标准 = 服务端裁决:未拿到结果或明确不放行都视为阻断 */
  const serverBlocked = !serverCheck || !serverCheck.canProceed

  const buildImportData = () => {
    // 构建账户创建列表（合并同名账户）
    const rawCreations = unmatchedAccounts
      .filter(ua => accountResolutions[ua.csvName]?.action === 'create')
      .map(ua => {
        const res = accountResolutions[ua.csvName] as { action: 'create'; name: string; type: string }
        return {
          csvNames: [ua.csvName],
          name: res.name,
          type: res.type,
          bankName: ua.bankName,
          accountNo: ua.accountNo,
        }
      })

    // 按 name 合并
    const mergedByName = new Map<string, typeof rawCreations[0]>()
    for (const c of rawCreations) {
      const existing = mergedByName.get(c.name)
      if (existing) {
        existing.csvNames.push(...c.csvNames)
      } else {
        mergedByName.set(c.name, { ...c, csvNames: [...c.csvNames] })
      }
    }
    // 「需处理」里新建的转入目标账户(不成对写账户映射规则,csvName 置空)
    const transferNewCreations = new Map<string, { name: string; type: string }>()
    for (const [rowIndex, t] of Object.entries(transferResolutions)) {
      if (t.kind === 'existing') continue
      if (!missingToTransfers.some(r => r.rowIndex === Number(rowIndex))) continue
      const name = t.name.trim()
      if (!name || mergedByName.has(name) || transferNewCreations.has(name)) continue
      transferNewCreations.set(name, { name, type: t.type || 'OTHER' })
    }
    const accountCreations = [
      ...Array.from(mergedByName.values()).map(c => ({
        csvName: c.csvNames.join(', '),
        name: c.name,
        type: c.type,
        bankName: c.bankName,
        accountNo: c.accountNo,
        ownerId: effectiveOwnerId || undefined,
      })),
      ...Array.from(transferNewCreations.values()).map(c => ({
        csvName: '',
        name: c.name,
        type: c.type,
        ownerId: effectiveOwnerId || undefined,
      })),
    ]

    // 分类决议条目(复合键已解析):保存规则与记录分类共用同一份
    const categoryEntries = toCategoryResolutionEntries(categoryResolutions)

    // 构建分类映射保存列表
    const savedMappings = toCategoryResolutionPayload(categoryEntries, { onlySaved: true })
      .filter((m) => !removedKeys[m.sourceCategory])
    const mappingSet = new Map<string, typeof savedMappings[number]>()
    for (const m of savedMappings) {
      const dedupeKey = `${m.sourceCategory}||${m.payerContains || ''}||${m.descriptionContains || ''}||${m.recordType || ''}`
      mappingSet.set(dedupeKey, m)
    }
    const newMappings = Array.from(mappingSet.values())

    // 按匹配分数找最佳映射（口径与后端 findBestMapping 一致）
    const findBestResolution = (sourceCategory: string, recordType: string, payer: string | null, remark: string): string | null =>
      findBestCategoryResolution(categoryEntries, { sourceCategory, recordType, payer, remark })

    // 构建记录列表
    const records = previewRecords.map(r => {
      // 用户/AI 决议优先：第一步「已匹配的账户」被改动时,覆盖后端预解析的 accountId
      let accountId = ''
      if (r.accountName) {
        const res = accountResolutions[r.accountName]
        if (res?.action === 'existing') accountId = res.accountId
        else if (res?.action === 'create') accountId = res.name
      }
      // 改归属人后：后端按本人预解析的账户重映射到归属人名下同名账户
      if (!accountId && r.accountId) {
        const acc = accounts.find(a => a.id === r.accountId)
        accountId = acc ? (matchAccountInPool(acc.name, ownerPool)?.id || r.accountId) : r.accountId
      }
      if (!accountId && r.accountName) {
        const existing = matchAccountInPool(r.accountName, ownerPool)
        accountId = existing?.id || r.accountName
      }

      // 同上:决议优先,再回退后端预解析的 toAccountId
      let toAccountId: string | undefined
      // 「需处理」里对缺转入账户转账的逐行指定优先
      const transferTarget = r.type === 'TRANSFER' && missingToTransfers.some(m => m.rowIndex === r.rowIndex)
        ? transferResolutions[r.rowIndex]
        : undefined
      if (transferTarget?.kind === 'existing' && transferTarget.accountId) {
        toAccountId = transferTarget.accountId
      } else if (transferTarget && transferTarget.kind !== 'existing' && transferTarget.name.trim()) {
        toAccountId = transferTarget.name.trim()
      }
      if (!toAccountId && r.toAccountName) {
        const res = accountResolutions[r.toAccountName]
        if (res?.action === 'existing') toAccountId = res.accountId
        else if (res?.action === 'create') toAccountId = res.name
      }
      if (!toAccountId && r.toAccountId) {
        const acc = accounts.find(a => a.id === r.toAccountId)
        toAccountId = acc ? (matchAccountInPool(acc.name, ownerPool)?.id || r.toAccountId) : r.toAccountId
      }
      if (!toAccountId && r.toAccountName) {
        toAccountId = matchAccountInPool(r.toAccountName, ownerPool)?.id || r.toAccountName
      }

      // 用户前端配置的条件化映射优先于后端通用映射
      const userResolution = r.categoryCode ? findBestResolution(r.categoryCode, r.type, r.payer, r.remark) : null
      const categoryCode = userResolution
        || r.mappedCategoryCode
        || r.categoryCode
        || null

      return {
        date: r.date,
        type: r.type,
        amount: r.amount,
        accountId,
        toAccountId,
        categoryCode,
        payer: r.payer,
        remark: r.remark,
        tags: r.tags,
        // 归属人列按行分配优先;未指定/显式默认则回退整批归属人
        ownerId: resolveRecordOwnerId(r.ownerName) || (selectedOwnerId === '__self__' ? undefined : (selectedOwnerId || undefined)),
        // 保留原始信息供确认页展示
        _accountName: r.accountName,
        _toAccountName: r.toAccountName,
      }
    })

    // 未识别行的账户是用户在预览页现选的,ID → 展示名要单独解析
    const unrecognizedAccountName = (id?: string) => {
      if (!id) return undefined
      const a = accounts.find(x => x.id === id)
      return a ? accountLabel(a, multiOwnerAccounts) : id
    }

    const resolvedUnrecognized = unrecognizedRecords
      .filter(r => {
        const res = effectiveUnrecognizedResolutions[r.rowIndex]
        // 转账必须指定转入账户,否则该行仍算未设置(跳过)
        return res?.type && res?.accountId && (res.type !== 'TRANSFER' || !!res.toAccountId)
      })
      .map(r => {
        const res = effectiveUnrecognizedResolutions[r.rowIndex]
        return {
          date: r.date,
          type: res.type,
          amount: r.amount,
          accountId: res.accountId,
          toAccountId: res.type === 'TRANSFER' ? res.toAccountId : undefined,
          categoryCode: res.categoryCode || r.mappedCategoryCode || r.categoryCode || null,
          payer: r.payer,
          remark: r.remark,
          tags: r.tags,
          ownerId: resolveRecordOwnerId(r.ownerName) || (selectedOwnerId === '__self__' ? undefined : (selectedOwnerId || undefined)),
          // 确认页的记录列表按 _accountName / _toAccountName 展示账户列;
          // 不在这里解析成名称,转账行的「账户 / 目标账户」会显示成「-」(提交前会被剥掉)
          _accountName: unrecognizedAccountName(res.accountId),
          _toAccountName: res.type === 'TRANSFER' ? unrecognizedAccountName(res.toAccountId) : undefined,
        }
      })

    // 构建账户映射保存列表
    const accountIdToName = new Map(accounts.map(a => [a.id, a.name]))
    for (const c of accountCreations) {
      accountIdToName.set(c.name, c.name)
    }
    const accountMappingSet = new Map<string, { sourceAccountName: string; targetAccountName: string }>()
    for (const r of records) {
      const csvName = r._accountName
      if (!csvName) continue
      const targetName = accountIdToName.get(r.accountId) || r.accountId
      if (targetName === csvName) continue
      const key = `${csvName}||${targetName}`
      if (!accountMappingSet.has(key)) {
        accountMappingSet.set(key, { sourceAccountName: csvName, targetAccountName: targetName })
      }
    }
    const newAccountMappings = Array.from(accountMappingSet.values())

    // 归属人映射规则:只保存用户显式指定的成员映射(「默认归属人」不落规则)
    const newOwnerMappings = Object.entries(ownerResolutions).flatMap(([sourceOwnerName, v]) =>
      v && v !== '__default__' ? [{ sourceOwnerName, targetOwnerId: v }] : [],
    )

    return { accountCreations, newMappings, newAccountMappings, newOwnerMappings, records, resolvedUnrecognized }
  }

  // F 项:「仅保存规则(本次不导入)」—— 复用设置页的保存接口(已做归一化)
  const [rulesSaved, setRulesSaved] = useState(false)
  const handleSaveRulesOnly = async () => {
    const { newMappings, newAccountMappings, newOwnerMappings } = buildImportData()
    if (newMappings.length === 0 && newAccountMappings.length === 0 && newOwnerMappings.length === 0) {
      setError('当前没有需要保存的新规则')
      return
    }
    setLoading(true)
    setError('')
    try {
      if (newMappings.length > 0) {
        await importExportApi.saveMappings(newMappings.map(m => ({ ...m, source })))
      }
      if (newAccountMappings.length > 0) {
        await importExportApi.saveAccountMappings(newAccountMappings.map(m => ({ ...m, source })))
      }
      if (newOwnerMappings.length > 0) {
        await importExportApi.saveOwnerMappings(newOwnerMappings.map(m => ({ ...m, source })))
      }
      setRulesSaved(true)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  const handleImport = async () => {
    setLoading(true)
    setError('')
    try {
      const { accountCreations, newMappings, newAccountMappings, newOwnerMappings, records, resolvedUnrecognized } = buildImportData()
      const allRecords = [...records, ...resolvedUnrecognized].map(toPayloadRecord)

      const result = await importExportApi.import({
        accountBookId: bookId,
        source,
        records: allRecords,
        accountCreations,
        newMappings,
        newAccountMappings,
        newOwnerMappings,
        // 跳过的未识别行数 + 显式确认(服务端前置校验要求)
        skippedUnrecognized: progress.willSkip,
        confirmSkipUnrecognized: agreeSkipUnrecognized,
      })

      setImportResult({ imported: result.imported, accountsCreated: result.accountsCreated })
      goStep('result')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setLoading(false)
    }
  }

  const handleFinish = () => {
    handleClose()
    onImportComplete()
  }

  const filteredRecords = previewRecords.filter(r => {
    if (filterCategory && r.categoryCode !== filterCategory) return false
    if (filterType && r.type !== filterType) return false
    if (filterAccount && r.accountName !== filterAccount) return false
    return true
  })
  const displayRecords = showAllRecords ? filteredRecords : filteredRecords.slice(0, 20)

  const uniqueCategories = [...new Set(previewRecords.map(r => r.categoryCode).filter(Boolean))] as string[]
  const uniqueTypes = [...new Set(previewRecords.map(r => r.type))]
  const uniqueAccounts = [...new Set(previewRecords.map(r => r.accountName).filter(Boolean))] as string[]

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogTrigger />
      {/* 标题与底部按钮固定，仅中间内容区滚动 */}
      <DialogContent className="max-w-5xl max-h-[90vh] flex flex-col gap-0 overflow-hidden p-0">
        {/* 按步骤重新挂载内容区：下一步从右滑入、上一步从左滑入 */}
        <div
          key={step}
          className={`flex flex-1 min-h-0 flex-col ${stepDir === 'prev' ? 'import-step-prev' : 'import-step-next'}`}
        >
        {/* Step 1: 选择来源 */}
        {step === 'source' && (
          <>
            <ImportStepHeader title="导入流水" step="source" />
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">选择导入来源</p>
              {[
                { key: 'alipay', label: '支付宝', desc: '支持支付宝交易明细导出CSV (.csv)', disabled: false },
                { key: 'wechat', label: '微信', desc: '支持微信支付账单导出Excel (.xlsx)', disabled: false },
                { key: 'jd', label: '京东', desc: '支持京东交易流水导出CSV (.csv)', disabled: false },
                { key: 'csv', label: '其他文件', desc: '支持 CSV / Excel / PDF 文件（PDF 需为文字层表格），需配置列映射', disabled: false },
              ].map(item => (
                <button
                  key={item.key}
                  disabled={item.disabled}
                  onClick={() => !item.disabled && setSource(item.key)}
                  className={`flex items-center gap-4 p-4 rounded-xl border-2 text-left transition-colors ${
                    source === item.key && !item.disabled
                      ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                      : 'border-border hover:border-primary/30'
                  } ${item.disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'}`}
                >
                  <div className={`w-10 h-10 rounded-lg flex items-center justify-center ${
                    item.disabled ? 'bg-muted' : 'bg-primary'
                  }`}>
                    <FileText size={20} className={item.disabled ? 'text-muted-foreground' : 'text-primary-foreground'} />
                  </div>
                  <div className="flex-1">
                    <p className="font-medium text-sm">{item.label}</p>
                    <p className={`text-xs mt-0.5 ${source === item.key && !item.disabled ? 'text-primary-foreground/80' : 'text-muted-foreground'}`}>{item.desc}</p>
                  </div>
                  {source === item.key && !item.disabled && (
                    <CheckCircle size={20} className="text-primary-foreground" />
                  )}
                </button>
              ))}
            </div>
            <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
              <Button variant="outline" onClick={handleClose}>取消</Button>
              <Button
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
                onClick={() => goStep('upload')}
              >
                下一步 <ArrowRight size={16} />
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Step 2: 上传文件 */}
        {step === 'upload' && (
          <>
            <ImportStepHeader title={`上传${SOURCE_LABELS[source]}交易明细`} step="upload" />
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 flex flex-col gap-4">
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}
              <input
                ref={fileInputRef}
                type="file"
                accept={source === 'wechat' ? '.xlsx' : source === 'csv' ? '.csv,.xls,.xlsx,.pdf' : '.csv'}
                onChange={handleFileChange}
                className="hidden"
              />
              <div
                onClick={() => fileInputRef.current?.click()}
                onDragOver={(e) => {
                  e.preventDefault()
                  e.dataTransfer.dropEffect = 'copy'
                  setDragOver(true)
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={handleFileDrop}
                className={`border-2 border-dashed rounded-xl p-12 text-center cursor-pointer transition-colors ${
                  dragOver
                    ? 'border-primary bg-primary/10'
                    : file ? 'border-primary/50 bg-primary/5' : 'border-border hover:border-primary/30 hover:bg-muted/50'
                }`}
              >
                {file ? (
                  <div className="flex flex-col items-center gap-2">
                    <div className="w-12 h-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center">
                      <FileText size={24} />
                    </div>
                    <p className="text-sm font-medium">{file.name}</p>
                    <p className="text-xs text-muted-foreground">{(file.size / 1024).toFixed(1)} KB</p>
                    <Button
                      variant="link"
                      size="sm"
                      onClick={(e) => { e.stopPropagation(); setFile(null) }}
                      className="text-muted-foreground text-xs"
                    >
                      重新选择
                    </Button>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-2">
                    <Upload size={32} className="text-muted-foreground" />
                    <p className="text-sm font-medium">点击选择或拖拽 {source === 'wechat' ? 'Excel' : source === 'csv' ? 'CSV / Excel / PDF' : 'CSV'} 文件到此处</p>
                    <p className="text-xs text-muted-foreground">支持 {source === 'wechat' ? '.xlsx' : source === 'csv' ? '.csv / .xls / .xlsx / .pdf' : '.csv'} 格式，最大 10MB</p>
                  </div>
                )}
              </div>
            </div>
            <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
              <Button variant="outline" onClick={() => goStep('source')}>
                <ArrowLeft size={16} /> 上一步
              </Button>
              <Button
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
                onClick={source === 'csv' ? handleAnalyze : handleParse}
                disabled={!file || loading}
              >
                {loading ? <Spinner /> : '开始解析'}
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Step 2.5: 列映射 (仅CSV) */}
        {step === 'columnMapping' && (
          <>
            <ImportStepHeader title="配置列映射 - 其他文件" step="columnMapping" />
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 flex flex-col gap-4">
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <FileText size={14} />
                <span>{file?.name}</span>
                <span>·</span>
                <span>{csvTotalRows} 行数据</span>
                <span>·</span>
                <span>{csvHeaders.length} 列</span>
              </div>

              {/* 表头行号调整 */}
              <div className="flex items-center gap-2">
                <label className="text-xs text-muted-foreground whitespace-nowrap">表头行号</label>
                <Input
                  type="number"
                  min={1}
                  placeholder="自动检测"
                  value={headerRow ?? ''}
                  onChange={(e) => {
                    const v = e.target.value
                    setHeaderRow(v ? Math.max(1, parseInt(v) || 1) : undefined)
                  }}
                  className="h-8 text-xs w-24"
                />
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 text-xs"
                  disabled={loading}
                  onClick={async () => {
                    if (!file || !bookId) return
                    setLoading(true)
                    setError('')
                    try {
                      const result = await importExportApi.analyzeCsv(file, headerRow)
                      setCsvHeaders(result.headers.filter(h => h !== ''))
                      setCsvSampleData(result.sampleRows)
                      setCsvTotalRows(result.totalRows)
                      const detected: Record<string, string> = (result.columnMapping as Record<string, string> | undefined) ?? (autoDetectColumns(result.headers) as Record<string, string>)
                      setColumnMapping(detected)
                      if (detected.type) {
                        const typeVals = detectTypeValues(detected.type, result.sampleRows)
                        setCsvTypeValues(typeVals)
                        setTypeMapping((result.typeMapping as Record<string, string> | undefined) ?? autoDetectTypeMapping(typeVals) as Record<string, string>)
                      } else {
                        setCsvTypeValues([])
                        setTypeMapping({})
                      }
                    } catch (e) {
                      setError(errorMessage(e))
                    } finally {
                      setLoading(false)
                    }
                  }}
                >
                  {loading ? <Spinner /> : '重新分析'}
                </Button>
              </div>

              {/* 列映射表 */}
              <div>
                <p className="text-sm font-medium mb-2">系统字段映射（<span className="text-red-400">*</span> 必填）</p>
                <div className="border rounded-lg overflow-hidden">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/50 hover:bg-muted/50">
                        <TableHead className="text-xs py-2 w-28">系统字段</TableHead>
                        <TableHead className="text-xs py-2">文件列名</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {IMPORT_COLUMN_FIELDS.map(field => (
                        <TableRow key={field.key}>
                          <TableCell className="text-xs py-2 font-medium">
                            {field.label}
                            {field.required && <span className="text-red-400 ml-0.5">*</span>}
                          </TableCell>
                          <TableCell className="text-xs py-2">
                            <Select
                              value={columnMapping[field.key] || ''}
                              onValueChange={(v) => {
                                const newMapping = { ...columnMapping }
                                if (v === '' || v === '__none__') {
                                  delete newMapping[field.key]
                                } else {
                                  newMapping[field.key] = v
                                }
                                setColumnMapping(newMapping)
                                if (field.key === 'type') {
                                  if (v && v !== '__none__') {
                                    const typeVals = detectTypeValues(v, csvSampleData)
                                    setCsvTypeValues(typeVals)
                                    setTypeMapping(autoDetectTypeMapping(typeVals) as Record<string, string>)
                                  } else {
                                    setCsvTypeValues([])
                                    setTypeMapping({})
                                  }
                                }
                              }}
                            >
                              <SelectTrigger className="h-8 text-xs w-full bg-background">
                                <SelectValue placeholder="选择列..." />
                              </SelectTrigger>
                              <SelectContent className="bg-card border-border max-h-56">
                                {!field.required && (
                                  <SelectItem value="__none__" className="text-xs text-muted-foreground">不映射</SelectItem>
                                )}
                                {csvHeaders.map(h => (
                                  <SelectItem key={h} value={h} className="text-xs">{h}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </div>

              {/* 无类型列:整表固定类型 或 按金额正负推断 */}
              {!columnMapping.type && (
                <div>
                  <p className="text-sm font-medium mb-2">收支类型（未映射类型列）</p>
                  <div className="flex items-center gap-3">
                    <Select
                      value={fixedType || '__sign__'}
                      onValueChange={(v) => setFixedType(v === '__sign__' ? '' : v)}
                    >
                      <SelectTrigger className="h-8 text-xs w-64 bg-background">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-card border-border">
                        <SelectItem value="__sign__" className="text-xs">按金额正负推断（负数=支出，正数=收入）</SelectItem>
                        <SelectItem value="EXPENSE" className="text-xs">整表固定为支出</SelectItem>
                        <SelectItem value="INCOME" className="text-xs">整表固定为收入</SelectItem>
                        <SelectItem value="TRANSFER" className="text-xs">整表固定为转账</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1.5">
                    表格没有收支类型列时：金额带负号（如 -24.81）可直接按正负推断；若金额全为正数且都是支出，请选择「整表固定为支出」
                  </p>
                </div>
              )}

              {/* 类型值映射 */}
              {csvTypeValues.length > 0 && columnMapping.type && (
                <div>
                  <p className="text-sm font-medium mb-2">收支类型值映射</p>
                  <p className="text-xs text-muted-foreground mb-2">
                    将文件中"{columnMapping.type}"列的值映射到系统收支类型
                  </p>
                  <div className="space-y-2">
                    {csvTypeValues.map(csvVal => (
                      <div key={csvVal} className="flex items-center gap-3 p-2 rounded-lg bg-muted/50">
                        <span className="text-sm font-medium min-w-[80px]">{csvVal}</span>
                        <span className="text-xs text-muted-foreground">→</span>
                        <Select
                          value={typeMapping[csvVal] || ''}
                          onValueChange={(v) => setTypeMapping({ ...typeMapping, [csvVal]: v })}
                        >
                          <SelectTrigger className="h-8 text-xs w-24 bg-background">
                            <SelectValue placeholder="选择" />
                          </SelectTrigger>
                          <SelectContent className="bg-card border-border">
                            <SelectItem value="EXPENSE" className={`text-xs ${TYPE_COLORS.EXPENSE}`}>支出</SelectItem>
                            <SelectItem value="INCOME" className={`text-xs ${TYPE_COLORS.INCOME}`}>收入</SelectItem>
                            <SelectItem value="TRANSFER" className={`text-xs ${TYPE_COLORS.TRANSFER}`}>转账</SelectItem>
                          </SelectContent>
                        </Select>
                        {!typeMapping[csvVal] && (
                          <span className="text-xs text-orange-500">未映射</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* 数据预览 */}
              {csvSampleData.length > 0 && (
                <div>
                  <p className="text-sm font-medium mb-2">数据预览（前 {csvSampleData.length} 行）</p>
                  <div className="border rounded-lg overflow-hidden max-h-48 overflow-auto">
                    <div className="overflow-x-auto">
                      <Table>
                        <TableHeader>
                          <TableRow className="bg-muted/50 hover:bg-muted/50">
                            {csvHeaders.map(h => (
                              <TableHead key={h} className="text-xs whitespace-nowrap py-2 px-3">
                                {h}
                              </TableHead>
                            ))}
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {csvSampleData.map((row, i) => (
                            <TableRow key={i} className="hover:bg-accent/50">
                              {csvHeaders.map(h => (
                                <TableCell key={h} className="text-xs py-2 px-3 whitespace-nowrap">
                                  {row[h] || '-'}
                                </TableCell>
                              ))}
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                </div>
              )}
            </div>
            <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
              <Button variant="outline" onClick={() => goStep('upload')} disabled={loading}>
                <ArrowLeft size={16} /> 上一步
              </Button>
              <Button
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
                onClick={handleParseWithMapping}
                disabled={
                  !columnMapping.date || !columnMapping.amount ||
                  loading
                }
              >
                {loading ? <Spinner /> : '开始解析'}
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Step 3: 预览 */}
        {step === 'preview' && (
          <>
            <ImportStepHeader title="预览数据" step="preview" />
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 flex flex-col gap-4">
              {error && (
                <Alert variant="destructive">
                  <AlertDescription>{error}</AlertDescription>
                </Alert>
              )}

              {/* 统计摘要 */}
              {stats && (
                <div className="grid grid-cols-3 gap-3">
                  <div className="rounded-lg bg-muted p-3 text-center">
                    <p className="text-2xl font-semibold text-[#ef4444]">{progress.pending + unresolvedTransferCount + unresolvedOwnerCount}</p>
                    <p className="text-xs text-muted-foreground mt-1">待处理</p>
                  </div>
                  <div className="rounded-lg bg-muted p-3 text-center">
                    <p className="text-2xl font-semibold text-green-600 dark:text-green-400">{progress.mapped}</p>
                    <p className="text-xs text-muted-foreground mt-1">已映射</p>
                  </div>
                  <div className="rounded-lg bg-muted p-3 text-center">
                    <p className="text-2xl font-semibold text-amber-600">{progress.willSkip}</p>
                    <p className="text-xs text-muted-foreground mt-1">将跳过</p>
                  </div>
                </div>
              )}

              {/* 错误列表 */}
              {stats && stats.errors.length > 0 && (
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
                    查看 {stats.errors.length} 条跳过详情
                  </summary>
                  <ul className="mt-2 space-y-1 text-muted-foreground">
                    {stats.errors.map((e, i) => <li key={i}>{e}</li>)}
                  </ul>
                </details>
              )}

              {/* 已匹配账户（映射规则/名称命中自动匹配；可在此改映射,改动会作为本次导入的决议） */}
              {Object.keys(accountMappings).length > 0 && (
                <div>
                  <p className="text-sm font-medium mb-1">
                    <CheckCircle size={14} className="inline text-green-500 mr-1" />
                    已匹配的账户 ({Object.keys(accountMappings).length})
                  </p>
                  <div className="space-y-1 mb-3">
                    {Object.entries(accountMappings).map(([csvName, targetName]) => {
                      const overridden = accountResolutions[csvName]
                      const matchedId = ownerPool.find(a => a.name === targetName)?.id ?? ''
                      return (
                        <div key={csvName} className="flex items-center gap-2 p-2 rounded-lg bg-green-500/10 border border-green-500/20 text-xs">
                          <span className="font-medium min-w-[100px]">{csvName}</span>
                          <span className="text-muted-foreground">→</span>
                          <Select
                            value={overridden?.action === 'existing' ? overridden.accountId : matchedId}
                            onValueChange={(v) => setAccountResolutions({ ...accountResolutions, [csvName]: { action: 'existing', accountId: v } })}
                          >
                            <SelectTrigger className="h-7 text-xs flex-1 bg-background">
                              <SelectValue placeholder={targetName} />
                            </SelectTrigger>
                            <SelectContent className="bg-card border-border">
                              {ownerPool.map(a => (
                                <SelectItem key={a.id} value={a.id} className="text-xs">{accountLabel(a, multiOwnerAccounts)}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {overridden ? (
                            <Badge variant="secondary" className="text-[10px] shrink-0">已改</Badge>
                          ) : (
                            <CheckCircle size={12} className="text-green-500 shrink-0" />
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* 未匹配账户 */}
              {unmatchedAccounts.length > 0 && (
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <p className="text-sm font-medium">
                      <AlertCircle size={14} className="inline text-yellow-500 mr-1" />
                      未匹配的账户 ({unmatchedAccounts.length})
                      {distinctSuggestedAccounts < unmatchedAccounts.length && (
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          归一后 {distinctSuggestedAccounts} 个账户
                        </span>
                      )}
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      onClick={() => setAccountResolutions(adoptSuggestedAccountResolutions(unmatchedAccounts, accountResolutions))}
                    >
                      全部采纳建议
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground mb-2">
                    同一银行账户可能有多个名称变体（如"农业银行储蓄卡"和"中国农业银行"），设为相同名称即可合并为一个账户
                  </p>
                  <div className="space-y-2">
                    {unmatchedAccounts.map(ua => {
                      const res = accountResolutions[ua.csvName]
                      return (
                        <div key={ua.csvName} className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                          <span className="text-sm font-medium min-w-[100px]">{ua.csvName}</span>
                          {!res && <Badge variant="destructive" className="text-[10px]">待选择</Badge>}
                          {res?.isDefault && <Badge variant="secondary" className="text-[10px]">建议</Badge>}
                          {res?.action === 'create' ? (
                            <>
                              <Input
                                className="h-8 text-xs bg-background flex-1"
                                value={res.name}
                                onChange={(e) => setAccountResolutions({ ...accountResolutions, [ua.csvName]: { ...res, name: e.target.value } })}
                              />
                              <Select
                                value={res.type}
                                onValueChange={(v) => setAccountResolutions({ ...accountResolutions, [ua.csvName]: { ...res, type: v } })}
                              >
                                <SelectTrigger className="h-8 text-xs w-28 bg-background">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent className="bg-card border-border">
                                  {(Object.entries(ACCOUNT_TYPE_LABELS) as [AccountType, string][]).map(([k, v]) => (
                                    <SelectItem key={k} value={k} className="text-xs">{v}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Badge variant="secondary" className="text-xs">新建</Badge>
                            </>
                          ) : (
                            <>
                              <Select
                                value={res?.action === 'existing' ? res.accountId : ''}
                                onValueChange={(v) => setAccountResolutions({ ...accountResolutions, [ua.csvName]: { action: 'existing', accountId: v } })}
                              >
                                <SelectTrigger className="h-8 text-xs flex-1 bg-background">
                                  <SelectValue placeholder="选择已有账户..." />
                                </SelectTrigger>
                                <SelectContent className="bg-card border-border">
                                  {(ua.candidates?.length ? ua.candidates : ownerPool).map(a => (
                                    <SelectItem key={a.id} value={a.id} className="text-xs">{accountLabel(a, multiOwnerAccounts)}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                              <Badge variant="secondary" className="text-xs">已有</Badge>
                            </>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-xs text-muted-foreground"
                            onClick={() => {
                              if (res?.action === 'create') {
                                setAccountResolutions({ ...accountResolutions, [ua.csvName]: { action: 'existing', accountId: accounts[0]?.id || '' } })
                              } else {
                                setAccountResolutions({ ...accountResolutions, [ua.csvName]: { action: 'create', name: ua.suggestedName, type: ua.suggestedType } })
                              }
                            }}
                          >
                            切换
                          </Button>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* 未映射分类 */}
              {(unmatchedCategories.length > 0 || extraUnmatched.length > 0) && (() => {
                // 合并并过滤(手动添加项带 id,两者取公共形状)
                const allUnmatched: UnmatchedCategoryRow[] = [
                  // 只保留有明确收支类型的分类:纯 UNKNOWN 分类在「需手动处理」里处置,不在此处(否则标题有数字却无行)
                  ...unmatchedCategories.filter(uc => !removedKeys[uc.sourceCategory] && uc.types.some(t => t !== 'UNKNOWN')),
                  ...extraUnmatched.filter(eu => !removedKeys[`e${eu.id}`]),
                ]
                if (allUnmatched.length === 0) return null
                // 按类型分组
                const grouped = new Map<string, typeof allUnmatched>()
                for (const uc of allUnmatched) {
                  for (const t of uc.types) {
                    // 类型未识别的记录走「需手动处理」,这里只按明确收支类型分组
                    if (t === 'UNKNOWN') continue
                    const list = grouped.get(t) || []
                    list.push(uc)
                    grouped.set(t, list)
                  }
                }
                return (
                <div>
                  <p className="text-sm font-medium mb-2">
                    <AlertCircle size={14} className="inline text-yellow-500 mr-1" />
                    未映射的分类 ({allUnmatched.length})
                  </p>
                  <div className="space-y-3">
                    {(['EXPENSE', 'INCOME', 'TRANSFER'] as const).map(type => {
                      const items = grouped.get(type)
                      if (!items || items.length === 0) return null
                      return (
                      <div key={type}>
                        <Badge variant="outline" className={`text-[11px] mb-1.5 px-2 py-0.5 ${TYPE_BG[type]} ${TYPE_COLORS[type]}`}>
                          {TYPE_LABELS[type]}（{items.length}）
                        </Badge>
                        <div className="space-y-2">
                          {items.map(uc => {
                            const extraId = uc.id
                            const compositeKey = extraId ? `${uc.sourceCategory}::${type}::e${extraId}` : `${uc.sourceCategory}::${type}`
                            const cr = categoryResolutions[compositeKey]
                            const selectedItem = allDictItems.find(d => d.code === cr?.targetCode)
                            const allowedGroups = [TYPE_TO_GROUP[type]].filter(Boolean)
                            const filteredItems = allDictItems.filter(d => allowedGroups.includes(d.group))
                            const updateCr = (patch: Partial<typeof cr>) => setCategoryResolutions({
                              ...categoryResolutions,
                              [compositeKey]: { ...cr, targetCode: cr?.targetCode ?? '', save: cr?.save ?? false, payerContains: cr?.payerContains ?? '', descriptionContains: cr?.descriptionContains ?? '', ...patch },
                            })
                            return (
                            <div key={compositeKey} className={`flex items-center gap-2 p-3 rounded-lg flex-wrap ${(uc.unmatchedRowCount ?? 0) > 0 ? 'bg-orange-500/10 border border-orange-500/40' : 'bg-muted/50'}`}>
                              <span className="text-sm min-w-[72px]">{uc.sourceCategory}</span>
                              {(uc.unmatchedRowCount ?? 0) > 0 && (
                                <Badge variant="outline" className="text-[10px] border-orange-500/60 text-orange-500" title={uc.hasRules ? '已有映射规则但未覆盖该分类的全部行，请补充兜底规则或调整条件' : undefined}>
                                  {uc.unmatchedRowCount} 行未覆盖{uc.hasRules ? ' · 已有规则未覆盖全部' : ''}
                                </Badge>
                              )}
                              {uc.sameNameWrongGroup && (
                                <Badge variant="outline" className="text-[10px] border-orange-500/60 text-orange-500">
                                  同名分类不在当前收支类型分组，请重新选择目标分类
                                </Badge>
                              )}
                              <Input
                                placeholder="交易方正则"
                                value={cr?.payerContains || ''}
                                onChange={(e) => updateCr({ payerContains: e.target.value })}
                                className="h-8 text-xs w-[110px] bg-background"
                              />
                              <Input
                                placeholder="说明正则"
                                value={cr?.descriptionContains || ''}
                                onChange={(e) => updateCr({ descriptionContains: e.target.value })}
                                className="h-8 text-xs w-[110px] bg-background"
                              />
                              <span className="text-xs text-muted-foreground">→</span>
                              <Popover open={comboOpen === compositeKey} onOpenChange={(o) => { setComboOpen(o ? compositeKey : null); setCategorySearch('') }} modal={true}>
                                <PopoverTrigger asChild>
                                  <Button variant="outline" size="sm" className="h-8 text-xs flex-1 min-w-[140px] justify-between bg-background font-normal">
                                    {selectedItem ? (
                                      <span>{selectedItem.label}</span>
                                    ) : (
                                      <span className="text-muted-foreground">选择系统分类…</span>
                                    )}
                                    <ChevronDown size={12} className="ml-1 shrink-0 opacity-50" />
                                  </Button>
                                </PopoverTrigger>
                                <PopoverContent className="w-[260px] p-2" align="start" onOpenAutoFocus={(e) => e.preventDefault()}>
                                  <Input
                                    placeholder="搜索分类..."
                                    value={categorySearch}
                                    onChange={(e) => setCategorySearch(e.target.value)}
                                    className="h-8 text-xs mb-2"
                                  />
                                  <div className="max-h-56 overflow-y-auto">
                                    {(() => {
                                      const groups = allowedGroups.length > 0 ? allowedGroups : ['transaction_category_expense', 'transaction_category_income', 'transaction_category_transfer']
                                      const baseItems = allowedGroups.length > 0 ? filteredItems : allDictItems
                                      const searchResults = baseItems.filter(d =>
                                        !categorySearch || d.label.includes(categorySearch) || d.code.includes(categorySearch)
                                      )
                                      if (searchResults.length === 0) {
                                        return <div className="text-xs py-4 text-center text-muted-foreground">无匹配分类</div>
                                      }
                                      return groups.map(g => {
                                        const items = searchResults.filter(d => d.group === g)
                                        if (items.length === 0) return null
                                        return (
                                          <div key={g} className="mb-1">
                                            <div className="text-[11px] text-muted-foreground px-2 py-0.5 font-medium">{GROUP_HEADING[g]}</div>
                                            {items.map(d => (
                                              <button
                                                key={d.code}
                                                className={`flex items-center gap-1.5 w-full text-left px-2 py-1.5 text-xs rounded hover:bg-accent ${cr?.targetCode === d.code ? 'bg-accent' : ''}`}
                                                onClick={() => { updateCr({ targetCode: d.code }); setComboOpen(null); setCategorySearch('') }}
                                              >
                                                <CheckCircle size={12} className={cr?.targetCode === d.code ? 'text-[#22c55e]' : 'text-transparent'} />
                                                {d.label}
                                              </button>
                                            ))}
                                          </div>
                                        )
                                      })
                                    })()}
                                  </div>
                                </PopoverContent>
                              </Popover>
                              <label className="flex items-center gap-1 text-xs text-muted-foreground cursor-pointer whitespace-nowrap">
                                <input
                                  type="checkbox"
                                  checked={cr?.save ?? false}
                                  onChange={(e) => updateCr({ save: e.target.checked })}
                                  className="rounded"
                                />
                                保存
                              </label>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="h-7 text-xs text-muted-foreground hover:text-foreground"
                                onClick={() => {
                                  const newId = nextExtraId
                                  setNextExtraId(newId + 1)
                                  setExtraUnmatched([...extraUnmatched, { id: newId, sourceCategory: uc.sourceCategory, types: [type] }])
                                  const key = `${uc.sourceCategory}::${type}::e${newId}`
                                  const orig = categoryResolutions[compositeKey]
                                  setCategoryResolutions({ ...categoryResolutions, [key]: { targetCode: '', save: false, payerContains: orig?.payerContains || '', descriptionContains: orig?.descriptionContains || '' } })
                                }}
                                title="复制"
                              >
                                复制
                              </Button>
                              {extraId !== undefined && (
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 w-7 p-0 text-xs text-muted-foreground hover:text-red-500"
                                  onClick={() => setRemovedKeys({ ...removedKeys, [`e${extraId}`]: true })}
                                  title="删除"
                                >
                                  ×
                                </Button>
                              )}
                            </div>
                          )})}
                        </div>
                      </div>
                    )})}
                  </div>
                </div>
              )})()}

              {/* 归属人列映射:账单里的归属人名称 → 账本成员 */}
              {ownerNames.length > 0 && (
                <div>
                  <p className="text-sm font-medium mb-1">
                    <AlertCircle size={14} className={`inline mr-1 ${unresolvedOwnerCount > 0 ? 'text-yellow-500' : 'text-green-500'}`} />
                    归属人映射 ({ownerNames.length})
                  </p>
                  <p className="text-xs text-muted-foreground mb-2">
                    为账单「归属人」列的名称指定账本成员(按行写入记录归属人);名称与成员昵称/邮箱一致时会自动匹配
                  </p>
                  <div className="space-y-2">
                    {ownerNames.map(name => {
                      const value = ownerSelectValue(name)
                      return (
                        <div key={name} className="flex items-center gap-3 p-3 rounded-lg bg-muted/50">
                          <span className="text-sm font-medium min-w-[100px]">{name}</span>
                          <span className="text-xs text-muted-foreground shrink-0">{ownerRowCounts.get(name) || 0} 行</span>
                          <Select
                            value={value}
                            onValueChange={(v) => setOwnerResolutions({ ...ownerResolutions, [name]: v })}
                          >
                            <SelectTrigger className="h-8 text-xs flex-1 bg-background">
                              <SelectValue placeholder="选择归属人..." />
                            </SelectTrigger>
                            <SelectContent className="bg-card border-border max-h-48">
                              {ownerMemberOptions.map(m => (
                                <SelectItem key={m.id} value={m.id} className="text-xs">{m.name}</SelectItem>
                              ))}
                              <SelectItem value="__default__" className="text-xs">默认归属人（不按列分配）</SelectItem>
                            </SelectContent>
                          </Select>
                          {value === '__default__' ? (
                            <Badge variant="secondary" className="text-[10px] shrink-0">默认</Badge>
                          ) : value ? (
                            <Badge variant="secondary" className="text-[10px] shrink-0">{ownerResolutions[name] ? '已指定' : '已匹配'}</Badge>
                          ) : (
                            <Badge variant="destructive" className="text-[10px] shrink-0">待指定</Badge>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* 转账缺少转入账户:逐行指定或批量设置转入目标账户 */}
              {missingToTransfers.length > 0 && (
                <div>
                  <p className="text-sm font-medium mb-1">
                    <AlertCircle size={14} className="inline text-orange-500 mr-1" />
                    转账缺少转入账户 ({missingToTransfers.length})
                  </p>
                  <div className="flex flex-wrap items-center gap-2 mb-2 text-xs">
                    <span className="text-muted-foreground">逐行指定，或批量设置：</span>
                    <Select value={batchTransferValue} onValueChange={handleBatchTransferSelect}>
                      <SelectTrigger className="h-8 text-xs w-44 bg-background">
                        <SelectValue placeholder="批量设置转入账户" />
                      </SelectTrigger>
                      <SelectContent className="bg-card border-border max-h-48">
                        <SelectItem value="__none__" className="text-xs">-</SelectItem>
                        {ownerPool.map(a => (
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
                          className="h-8 text-xs w-32 bg-background"
                          placeholder="新账户名称"
                          value={batchNewName}
                          onChange={(e) => setBatchNewName(e.target.value)}
                        />
                        <Select value={batchNewType} onValueChange={setBatchNewType}>
                          <SelectTrigger className="h-8 text-xs w-28 bg-background">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent className="bg-card border-border">
                            {(Object.entries(ACCOUNT_TYPE_LABELS) as [AccountType, string][]).map(([k, v]) => (
                              <SelectItem key={k} value={k} className="text-xs">{v}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs"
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
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {missingToTransfers.map(r => {
                      const t = transferResolutions[r.rowIndex]
                      const resolved = isTransferRowResolved(r)
                      return (
                        <div key={r.rowIndex} className={`flex flex-wrap items-center gap-2 p-3 rounded-lg border text-xs ${resolved ? 'border-[#22c55e]/30 bg-[#22c55e]/5' : 'border-orange-400/40 bg-orange-500/10'}`}>
                          <span className="font-mono whitespace-nowrap text-muted-foreground">{new Date(r.date).toLocaleDateString('zh-CN')}</span>
                          <span className="font-mono whitespace-nowrap">{r.amount.toFixed(2)}</span>
                          <TrucCell text={r.accountName} maxW="max-w-[80px]" />
                          <span className="text-muted-foreground">→</span>
                          <TrucCell text={r.toAccountName} maxW="max-w-[80px]" className="text-muted-foreground" />
                          <TrucCell text={r.payer} maxW="max-w-[70px]" className="text-muted-foreground" />
                          <TrucCell text={r.remark} maxW="max-w-[120px]" className="text-muted-foreground" />
                          <Select value={transferSelectValue(t)} onValueChange={(v) => updateTransferTarget(r.rowIndex, v)}>
                            <SelectTrigger className="h-8 text-xs w-40 shrink-0 bg-background">
                              <SelectValue placeholder="选择转入账户" />
                            </SelectTrigger>
                            <SelectContent className="bg-card border-border max-h-48">
                              <SelectItem value="__none__" className="text-xs">-</SelectItem>
                              {ownerPool.map(a => (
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
                                className="h-8 text-xs w-28 bg-background"
                                placeholder="新账户名称"
                                value={t.name}
                                onChange={(e) => setTransferResolutions(prev => ({ ...prev, [r.rowIndex]: { ...t, name: e.target.value } }))}
                              />
                              <Select
                                value={t.type}
                                onValueChange={(v) => setTransferResolutions(prev => ({ ...prev, [r.rowIndex]: { ...t, type: v } }))}
                              >
                                <SelectTrigger className="h-8 text-xs w-28 bg-background">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent className="bg-card border-border">
                                  {(Object.entries(ACCOUNT_TYPE_LABELS) as [AccountType, string][]).map(([k, v]) => (
                                    <SelectItem key={k} value={k} className="text-xs">{v}</SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </>
                          )}
                          {resolved ? (
                            <CheckCircle size={14} className="text-[#22c55e] shrink-0" />
                          ) : (
                            <span className="text-[10px] text-orange-500 shrink-0">未设置</span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* 无法自动识别的记录 */}
              {unrecognizedRecords.length > 0 && (
                <div>
                  <p className="text-sm font-medium mb-2">
                    <AlertCircle size={14} className="inline text-orange-500 mr-1" />
                    需手动处理的记录 ({unrecognizedRecords.length})
                  </p>
                  <p className="text-xs text-muted-foreground mb-2">
                    以下记录无法自动识别类型，请手动设置类型、账户和分类后导入；类型选「转账」时还需指定转入账户。未设置的记录将被跳过。
                  </p>
                  {progress.willSkip > 0 && (
                    <label className="flex items-center gap-2 text-xs mb-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={agreeSkipUnrecognized}
                        onChange={(e) => setAgreeSkipUnrecognized(e.target.checked)}
                      />
                      同意跳过未设置的 {progress.willSkip} 条记录
                    </label>
                  )}
                  <div className="space-y-2 max-h-64 overflow-y-auto">
                    {unrecognizedRecords.map(r => {
                      // 有效决议:未手选账户的行已按上方账户映射带入默认值
                      const res = effectiveUnrecognizedResolutions[r.rowIndex]
                      // 转账还要有转入账户才算设置完成
                      const isResolved = !!res?.type && !!res?.accountId && (res.type !== 'TRANSFER' || !!res.toAccountId)
                      const updateRes = (patch: Partial<typeof res>) => {
                        const cur = unrecognizedResolutions[r.rowIndex] || { type: '', accountId: '', categoryCode: '', toAccountId: '' }
                        setUnrecognizedResolutions({
                          ...unrecognizedResolutions,
                          // 手选账户后不再被上方映射覆盖(accountTouched)
                          [r.rowIndex]: { ...cur, ...patch, ...(patch.accountId !== undefined ? { accountTouched: true } : {}) },
                        })
                      }
                      // 按类型筛选可选分类
                      const resolvedType = res?.type
                      const allowedGroup = resolvedType ? TYPE_TO_GROUP[resolvedType] : null
                      const filteredCategories = allowedGroup
                        ? allDictItems.filter(d => d.group === allowedGroup)
                        : allDictItems
                      return (
                        <div key={r.rowIndex} className={`flex flex-wrap items-center gap-2 p-3 rounded-lg border text-xs ${isResolved ? 'border-[#22c55e]/30 bg-[#22c55e]/5' : 'border-orange-400/40 bg-orange-500/10'}`}>
                          <span className="font-mono whitespace-nowrap text-muted-foreground">{new Date(r.date).toLocaleDateString('zh-CN')}</span>
                          <span className="font-mono whitespace-nowrap">{r.amount.toFixed(2)}</span>
                          <TrucCell text={r.accountName} maxW="max-w-[60px]" />
                          <TrucCell text={r.payer} maxW="max-w-[60px]" className="text-muted-foreground" />
                          <TrucCell text={r.remark} maxW="max-w-[120px]" className="text-muted-foreground" />
                          <Select value={res?.type || ''} onValueChange={(v) => updateRes({ type: v, categoryCode: '' })}>
                            <SelectTrigger className="h-8 text-xs w-20 shrink-0 bg-background">
                              <SelectValue placeholder="类型" />
                            </SelectTrigger>
                            <SelectContent className="bg-card border-border">
                              <SelectItem value="EXPENSE" className="text-xs">支出</SelectItem>
                              <SelectItem value="INCOME" className="text-xs">收入</SelectItem>
                              <SelectItem value="TRANSFER" className="text-xs">转账</SelectItem>
                            </SelectContent>
                          </Select>
                          <Select value={res?.accountId || ''} onValueChange={(v) => updateRes({ accountId: v })}>
                            <SelectTrigger className="h-8 text-xs w-28 shrink-0 bg-background">
                              <SelectValue placeholder={res?.type === 'TRANSFER' ? '转出账户' : '选择账户'} />
                            </SelectTrigger>
                            <SelectContent className="bg-card border-border max-h-48">
                              {unrecognizedAccountOptions.map(o => (
                                <SelectItem key={o.value} value={o.value} className="text-xs">{o.label}</SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {/* 转账必须指定转入账户(否则会落成没有收款方的转账);候选排除已选的转出账户 */}
                          {res?.type === 'TRANSFER' ? (
                            <Select value={res?.toAccountId || ''} onValueChange={(v) => updateRes({ toAccountId: v })}>
                              <SelectTrigger className="h-8 text-xs w-28 shrink-0 bg-background">
                                <SelectValue placeholder="转入账户" />
                              </SelectTrigger>
                              <SelectContent className="bg-card border-border max-h-48">
                                {unrecognizedAccountOptions.filter(o => o.value !== res?.accountId).map(o => (
                                  <SelectItem key={o.value} value={o.value} className="text-xs">{o.label}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          ) : null}
                          <Select value={res?.categoryCode || ''} onValueChange={(v) => updateRes({ categoryCode: v })}>
                            <SelectTrigger className="h-8 text-xs w-32 shrink-0 bg-background">
                              <SelectValue placeholder="选择分类" />
                            </SelectTrigger>
                            <SelectContent className="bg-card border-border max-h-48">
                              {filteredCategories.map(d => (
                                <SelectItem key={d.code} value={d.code} className="text-xs">
                                  {d.label}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                          {isResolved ? (
                            <CheckCircle size={14} className="text-[#22c55e] shrink-0" />
                          ) : (
                            <span className="text-[10px] text-orange-500 shrink-0">未设置</span>
                          )}
                          {/* 账户没有可选项(无已有账户、无将新建账户):提示去上方账户映射配置 */}
                          {unrecognizedAccountOptions.length === 0 && (
                            <span className="w-full text-[10px] text-orange-500">
                              请先在上方账户映射中为「{r.accountName || '该账户'}」配置账户
                            </span>
                          )}
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}

              {/* 预览记录表 */}
              {previewRecords.length > 0 && (
                <div>
                  <div className="flex items-center gap-2 mb-2 flex-wrap">
                    <p className="text-sm font-medium">记录预览（{filteredRecords.length}条{filteredRecords.length !== previewRecords.length ? ` / 共${previewRecords.length}条` : ''}）</p>
                    <div className="flex items-center gap-1.5 ml-auto">
                      <Select value={filterType || 'all'} onValueChange={(v) => setFilterType(v === 'all' ? '' : v)}>
                        <SelectTrigger className="h-7 text-xs w-20 bg-background">
                          <SelectValue placeholder="类型" />
                        </SelectTrigger>
                        <SelectContent className="bg-card border-border">
                          <SelectItem value="all" className="text-xs">全部类型</SelectItem>
                          {uniqueTypes.map(t => (
                            <SelectItem key={t} value={t} className="text-xs">{TYPE_LABELS[t] || t}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <Popover open={filterCategoryOpen} onOpenChange={(o) => { setFilterCategoryOpen(o); if (!o) setFilterCategorySearch('') }} modal={true}>
                        <PopoverTrigger asChild>
                          <Button variant="outline" size="sm" className="h-7 text-xs w-28 justify-between bg-background font-normal">
                            <span className={filterCategory ? '' : 'text-muted-foreground'}>
                              {filterCategory || '原始分类'}
                            </span>
                            <ChevronDown size={12} className="opacity-50" />
                          </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-52 p-2" align="start" onOpenAutoFocus={(e) => e.preventDefault()}>
                          <Input
                            placeholder="搜索分类..."
                            value={filterCategorySearch}
                            onChange={(e) => setFilterCategorySearch(e.target.value)}
                            className="h-8 text-xs mb-2"
                          />
                          <div className="max-h-48 overflow-y-auto">
                            {(() => {
                              const filtered = filterCategorySearch
                                ? uniqueCategories.filter(c => c.toLowerCase().includes(filterCategorySearch.toLowerCase()))
                                : uniqueCategories
                              return (
                                <>
                                  <button
                                    className={`flex items-center gap-1.5 w-full text-left px-2 py-1.5 text-xs rounded hover:bg-accent ${!filterCategory ? 'bg-accent' : ''}`}
                                    onClick={() => { setFilterCategory(''); setFilterCategoryOpen(false) }}
                                  >
                                    <CheckCircle size={12} className={!filterCategory ? 'text-[#22c55e]' : 'text-transparent'} />
                                    全部分类
                                  </button>
                                  {filtered.map(c => (
                                    <button
                                      key={c}
                                      className={`flex items-center gap-1.5 w-full text-left px-2 py-1.5 text-xs rounded hover:bg-accent ${filterCategory === c ? 'bg-accent' : ''}`}
                                      onClick={() => { setFilterCategory(c); setFilterCategoryOpen(false) }}
                                    >
                                      <CheckCircle size={12} className={filterCategory === c ? 'text-[#22c55e]' : 'text-transparent'} />
                                      {c}
                                    </button>
                                  ))}
                                </>
                              )
                            })()}
                          </div>
                        </PopoverContent>
                      </Popover>
                      <Select value={filterAccount || 'all'} onValueChange={(v) => setFilterAccount(v === 'all' ? '' : v)}>
                        <SelectTrigger className="h-7 text-xs w-28 bg-background">
                          <SelectValue placeholder="账户" />
                        </SelectTrigger>
                        <SelectContent className="bg-card border-border max-h-48">
                          <SelectItem value="all" className="text-xs">全部账户</SelectItem>
                          {uniqueAccounts.map(a => (
                            <SelectItem key={a} value={a} className="text-xs">{a}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                  <TooltipProvider>
                    <div className="border rounded-lg overflow-hidden max-h-64 overflow-y-auto">
                      <div className="overflow-x-auto">
                        <Table>
                          <TableHeader>
                            <TableRow className="bg-muted/50 hover:bg-muted/50">
                              <TableHead className="text-xs whitespace-nowrap py-2">类型</TableHead>
                              <TableHead className="text-xs whitespace-nowrap py-2">日期</TableHead>
                              <TableHead className="text-xs whitespace-nowrap py-2">金额</TableHead>
                              <TableHead className="text-xs whitespace-nowrap py-2">账户</TableHead>
                              <TableHead className="text-xs whitespace-nowrap py-2">目标账户</TableHead>
                              <TableHead className="text-xs whitespace-nowrap py-2">交易方</TableHead>
                              <TableHead className="text-xs whitespace-nowrap py-2">原始分类</TableHead>
                              <TableHead className="text-xs whitespace-nowrap py-2">系统分类</TableHead>
                              <TableHead className="text-xs whitespace-nowrap py-2">说明</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {displayRecords.map((r, i) => (
                              <TableRow key={i} className="hover:bg-accent/50">
                                <TableCell className={`text-xs font-medium py-2 whitespace-nowrap ${TYPE_COLORS[r.type]}`}>
                                  {TYPE_LABELS[r.type]}
                                </TableCell>
                                <TableCell className="text-xs py-2 whitespace-nowrap">
                                  {dayjs(r.date).format('YYYY-MM-DD HH:mm:ss')}
                                </TableCell>
                                <TableCell className="text-xs py-2 font-mono whitespace-nowrap">
                                  {r.amount.toFixed(2)}
                                </TableCell>
                                <TableCell className={`text-xs py-2 ${r.accountId ? '' : 'text-yellow-500'}`}>
                                  <TrucCell text={r.accountName} maxW="max-w-[80px]" />
                                </TableCell>
                                <TableCell className="text-xs py-2 text-muted-foreground">
                                  <TrucCell text={r.toAccountName} maxW="max-w-[80px]" />
                                </TableCell>
                                <TableCell className="text-xs py-2 text-muted-foreground">
                                  <TrucCell text={r.payer} maxW="max-w-[80px]" />
                                </TableCell>
                                <TableCell className={`text-xs py-2 ${r.categoryCode ? 'text-yellow-500' : 'text-muted-foreground'}`}>
                                  <TrucCell text={r.categoryCode} maxW="max-w-[80px]" />
                                </TableCell>
                                <TableCell className={`text-xs py-2 ${r.mappedCategoryCode ? 'text-green-500' : 'text-muted-foreground'}`}>
                                  <TrucCell text={r.mappedCategoryCode} maxW="max-w-[80px]" />
                                </TableCell>
                                <TableCell className="text-xs py-2 text-muted-foreground">
                                  <TrucCell text={r.remark} maxW="max-w-[150px]" />
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                    </div>
                  </TooltipProvider>
                  {filteredRecords.length > 20 && (
                    <button
                      className="text-xs text-primary mt-2 hover:underline"
                      onClick={() => setShowAllRecords(!showAllRecords)}
                    >
                      {showAllRecords ? '收起' : `查看全部 ${filteredRecords.length} 条`}
                    </button>
                  )}
                </div>
              )}
            </div>
            {checking && (
              <p className="shrink-0 text-xs text-muted-foreground px-6 py-1">正在向服务端校验…</p>
            )}
            {!checking && serverCheck && !serverCheck.canProceed && (
              <p className="shrink-0 text-xs text-destructive px-6 py-1">{serverCheck.reasons.join('；')}</p>
            )}
            <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
              <Button variant="outline" onClick={() => goStep(source === 'csv' ? 'columnMapping' : 'upload')} disabled={loading}>
                <ArrowLeft size={16} /> 上一步
              </Button>
              <Button
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
                onClick={goConfirm}
                disabled={checking}
              >
                下一步：确认导入
                <ArrowRight size={16} />
              </Button>
            </DialogFooter>
          </>
        )}

        {/* Step 4: 确认导入 */}
        {step === 'confirm' && (() => {
          const { accountCreations, records, resolvedUnrecognized } = buildImportData()
          const allRecordCount = records.length + resolvedUnrecognized.length
          const incomeCount = records.filter(r => r.type === 'INCOME').length + resolvedUnrecognized.filter(r => r.type === 'INCOME').length
          const expenseCount = records.filter(r => r.type === 'EXPENSE').length + resolvedUnrecognized.filter(r => r.type === 'EXPENSE').length
          const transferCount = records.filter(r => r.type === 'TRANSFER').length + resolvedUnrecognized.filter(r => r.type === 'TRANSFER').length
          const incomeSum = records.filter(r => r.type === 'INCOME').reduce((s, r) => s + r.amount, 0) + resolvedUnrecognized.filter(r => r.type === 'INCOME').reduce((s, r) => s + r.amount, 0)
          const expenseSum = records.filter(r => r.type === 'EXPENSE').reduce((s, r) => s + r.amount, 0) + resolvedUnrecognized.filter(r => r.type === 'EXPENSE').reduce((s, r) => s + r.amount, 0)
          const transferSum = records.filter(r => r.type === 'TRANSFER').reduce((s, r) => s + r.amount, 0) + resolvedUnrecognized.filter(r => r.type === 'TRANSFER').reduce((s, r) => s + r.amount, 0)
          return (
            <>
              <ImportStepHeader title="确认导入" step="confirm" />
              <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 space-y-4">
                {error && (
                  <Alert variant="destructive">
                    <AlertDescription>{error}</AlertDescription>
                  </Alert>
                )}

                {/* 账户创建概览 */}
                {accountCreations.length > 0 && (
                  <div>
                    <p className="text-sm font-medium mb-2">将创建 {accountCreations.length} 个新账户：</p>
                    {/* 账户多时表格自身滚动,避免把整个弹窗撑高 */}
                    <div className="border rounded-lg overflow-y-auto max-h-[260px]">
                      <Table>
                        <TableHeader>
                          <TableRow className="bg-muted/50 hover:bg-muted/50">
                            <TableHead className="text-xs">账户名称</TableHead>
                            <TableHead className="text-xs">类型</TableHead>
                            <TableHead className="text-xs">CSV 原始名</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {accountCreations.map((ac, i) => (
                            <TableRow key={i}>
                              <TableCell className="text-sm py-2">{ac.name}</TableCell>
                              <TableCell className="text-xs py-2">{ACCOUNT_TYPE_LABELS[ac.type as AccountType] || ac.type}</TableCell>
                              <TableCell className="text-xs text-muted-foreground py-2">{ac.csvName || '-'}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </div>
                )}

                {/* 归属人选择:有归属人列映射时仅作为默认归属人(不覆盖预览阶段按行映射) */}
                <div className="space-y-1 mb-4">
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-medium whitespace-nowrap">
                      {ownerNames.length > 0 ? '默认归属人：' : '归属人：'}
                    </span>
                    <Select value={selectedOwnerId} onValueChange={handleOwnerChange}>
                      <SelectTrigger className="h-8 text-xs w-48">
                        <SelectValue placeholder="本人（默认）" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__self__" className="text-xs">本人（默认）</SelectItem>
                        {bookMembers.map(m => (
                          <SelectItem key={m.userId} value={m.userId} className="text-xs">
                            {m.user.nickname || m.user.email}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  {ownerNames.length > 0 && (
                    <p className="text-xs text-muted-foreground">
                      仅用于未指定归属人的记录与新建账户，不会覆盖预览阶段设置的归属人映射
                    </p>
                  )}
                </div>

                {/* 流水概览 */}
                <div>
                  <p className="text-sm font-medium mb-2">将导入 {allRecordCount} 条流水记录：</p>
                  <div className="grid grid-cols-3 gap-3 mb-3">
                    <div className="border rounded-lg p-3 text-center">
                      <p className="text-xs text-muted-foreground">收入</p>
                      <p className={`text-sm font-semibold ${TYPE_COLORS.INCOME}`}>{incomeCount} 条</p>
                      <p className={`text-xs ${TYPE_COLORS.INCOME}`}>¥{incomeSum.toFixed(2)}</p>
                    </div>
                    <div className="border rounded-lg p-3 text-center">
                      <p className="text-xs text-muted-foreground">支出</p>
                      <p className={`text-sm font-semibold ${TYPE_COLORS.EXPENSE}`}>{expenseCount} 条</p>
                      <p className={`text-xs ${TYPE_COLORS.EXPENSE}`}>¥{expenseSum.toFixed(2)}</p>
                    </div>
                    <div className="border rounded-lg p-3 text-center">
                      <p className="text-xs text-muted-foreground">转账</p>
                      <p className={`text-sm font-semibold ${TYPE_COLORS.TRANSFER}`}>{transferCount} 条</p>
                      <p className={`text-xs ${TYPE_COLORS.TRANSFER}`}>¥{transferSum.toFixed(2)}</p>
                    </div>
                  </div>

                  {/* 全部记录预览 */}
                  {(() => {
                    // 账户列展示「映射后账户名」,原始 CSV 名放进 tooltip;筛选下拉也按展示名。
                    // 「将新建」的账户还没有 id,行里带的是目标名/原始 CSV 名,故再查一层 sourceAccountName → 目标名。
                    // 展示名带归属人:多成员账本下同名账户(如各人的「微信」)在确认表与筛选项里要靠它区分
                    const accountNameById = new Map([...accounts, ...ownerPool].map(a => [a.id, accountLabel(a, multiOwnerAccounts)]))
                    const ownerNameById = new Map(ownerMemberOptions.map(m => [m.id, m.name]))
                    const createdNameByCsvName = new Map<string, string>()
                    for (const ac of accountCreations) {
                      for (const sn of ac.csvName.split(', ')) createdNameByCsvName.set(sn, ac.name)
                      createdNameByCsvName.set(ac.name, ac.name)
                    }
                    const labelOf = (idOrName?: string | null, csvName?: string | null) =>
                      accountNameById.get(idOrName ?? '')
                      ?? createdNameByCsvName.get(idOrName ?? '')
                      ?? createdNameByCsvName.get(csvName ?? '')
                      ?? idOrName
                      ?? csvName
                      ?? ''
                    const accountLabelOf = (r: ConfirmRow) => labelOf(r.accountId, r._accountName)
                    const allRecords: ConfirmRow[] = [...records, ...resolvedUnrecognized]
                    const cfTypes = [...new Set(allRecords.map(r => r.type))]
                    const cfCategories = [...new Set(allRecords.map(r => r.categoryCode).filter(Boolean))] as string[]
                    const cfAccounts = [...new Set(allRecords.map(accountLabelOf).filter(Boolean))] as string[]
                    const filteredConfirm = allRecords.filter(r => {
                      if (filterType && r.type !== filterType) return false
                      if (filterCategory && r.categoryCode !== filterCategory) return false
                      if (filterAccount && accountLabelOf(r) !== filterAccount) return false
                      return true
                    })
                    return (
                      <>
                        <div className="flex items-center gap-2 mb-2 flex-wrap">
                          <p className="text-sm font-medium">记录列表（{filteredConfirm.length}条{filteredConfirm.length !== allRecords.length ? ` / 共${allRecords.length}条` : ''}）</p>
                          <div className="flex items-center gap-1.5 ml-auto">
                            <Select value={filterType || 'all'} onValueChange={(v) => setFilterType(v === 'all' ? '' : v)}>
                              <SelectTrigger className="h-7 text-xs w-20 bg-background">
                                <SelectValue placeholder="类型" />
                              </SelectTrigger>
                              <SelectContent className="bg-card border-border">
                                <SelectItem value="all" className="text-xs">全部类型</SelectItem>
                                {cfTypes.map(t => (
                                  <SelectItem key={t} value={t} className="text-xs">{TYPE_LABELS[t] || t}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            <Popover open={filterCategoryOpen} onOpenChange={(o) => { setFilterCategoryOpen(o); if (!o) setFilterCategorySearch('') }} modal={true}>
                              <PopoverTrigger asChild>
                                <Button variant="outline" size="sm" className="h-7 text-xs w-28 justify-between bg-background font-normal">
                                  <span className={filterCategory ? '' : 'text-muted-foreground'}>
                                    {filterCategory || '分类'}
                                  </span>
                                  <ChevronDown size={12} className="opacity-50" />
                                </Button>
                              </PopoverTrigger>
                              <PopoverContent className="w-52 p-2" align="start" onOpenAutoFocus={(e) => e.preventDefault()}>
                                <Input
                                  placeholder="搜索分类..."
                                  value={filterCategorySearch}
                                  onChange={(e) => setFilterCategorySearch(e.target.value)}
                                  className="h-8 text-xs mb-2"
                                />
                                <div className="max-h-48 overflow-y-auto">
                                  <button
                                    className={`flex items-center gap-1.5 w-full text-left px-2 py-1.5 text-xs rounded hover:bg-accent ${!filterCategory ? 'bg-accent' : ''}`}
                                    onClick={() => { setFilterCategory(''); setFilterCategoryOpen(false) }}
                                  >
                                    <CheckCircle size={12} className={!filterCategory ? 'text-[#22c55e]' : 'text-transparent'} />
                                    全部分类
                                  </button>
                                  {cfCategories
                                    .filter(c => !filterCategorySearch || c.toLowerCase().includes(filterCategorySearch.toLowerCase()))
                                    .map(c => (
                                      <button
                                        key={c}
                                        className={`flex items-center gap-1.5 w-full text-left px-2 py-1.5 text-xs rounded hover:bg-accent ${filterCategory === c ? 'bg-accent' : ''}`}
                                        onClick={() => { setFilterCategory(c); setFilterCategoryOpen(false) }}
                                      >
                                        <CheckCircle size={12} className={filterCategory === c ? 'text-[#22c55e]' : 'text-transparent'} />
                                        {c}
                                      </button>
                                    ))}
                                </div>
                              </PopoverContent>
                            </Popover>
                            <Select value={filterAccount || 'all'} onValueChange={(v) => setFilterAccount(v === 'all' ? '' : v)}>
                              <SelectTrigger className="h-7 text-xs w-24 bg-background">
                                <SelectValue placeholder="账户" />
                              </SelectTrigger>
                              <SelectContent className="bg-card border-border max-h-48">
                                <SelectItem value="all" className="text-xs">全部账户</SelectItem>
                                {cfAccounts.map(a => (
                                  <SelectItem key={a} value={a} className="text-xs">{a}</SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </div>
                        </div>
                        <div className="border rounded-lg overflow-hidden max-h-80 overflow-y-auto">
                          <div className="overflow-x-auto">
                          <Table>
                            <TableHeader>
                              <TableRow className="bg-muted/50 hover:bg-muted/50">
                                <TableHead className="text-xs whitespace-nowrap py-2">日期</TableHead>
                                <TableHead className="text-xs whitespace-nowrap py-2">类型</TableHead>
                                <TableHead className="text-xs whitespace-nowrap py-2">金额</TableHead>
                                <TableHead className="text-xs whitespace-nowrap py-2 min-w-[160px]">账户</TableHead>
                                <TableHead className="text-xs whitespace-nowrap py-2 min-w-[100px]">目标账户</TableHead>
                                <TableHead className="text-xs whitespace-nowrap py-2">归属人</TableHead>
                                <TableHead className="text-xs whitespace-nowrap py-2">交易方</TableHead>
                                <TableHead className="text-xs whitespace-nowrap py-2">分类</TableHead>
                                <TableHead className="text-xs whitespace-nowrap py-2">备注</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {filteredConfirm.map((r, i) => (
                                <TableRow key={i} className="hover:bg-accent/50">
                                  <TableCell className="text-xs py-2 whitespace-nowrap">
                                    {dayjs(r.date).format('YYYY-MM-DD HH:mm:ss')}
                                  </TableCell>
                                  <TableCell className={`text-xs font-medium py-2 whitespace-nowrap ${TYPE_COLORS[r.type] || ''}`}>
                                    {TYPE_LABELS[r.type] || r.type}
                                  </TableCell>
                                  <TableCell className="text-xs py-2 font-mono whitespace-nowrap">
                                    {r.amount.toFixed(2)}
                                  </TableCell>
                                  <TableCell className="text-xs py-2">
                                    <TrucCell
                                      text={labelOf(r.accountId, r._accountName)}
                                      title={r._accountName}
                                      maxW="max-w-[220px]"
                                    />
                                  </TableCell>
                                  <TableCell className="text-xs py-2 text-muted-foreground">
                                    <TrucCell
                                      text={labelOf(r.toAccountId, r._toAccountName)}
                                      title={r._toAccountName}
                                      maxW="max-w-[140px]"
                                    />
                                  </TableCell>
                                  <TableCell className="text-xs py-2">
                                    <TrucCell
                                      text={r.ownerId ? (ownerNameById.get(r.ownerId) || r.ownerId) : defaultOwnerName}
                                      maxW="max-w-[80px]"
                                    />
                                  </TableCell>
                                  <TableCell className="text-xs py-2 text-muted-foreground">
                                    <TrucCell text={r.payer} maxW="max-w-[80px]" />
                                  </TableCell>
                                  <TableCell className="text-xs py-2 text-muted-foreground">
                                    <TrucCell text={r.categoryCode} maxW="max-w-[80px]" />
                                  </TableCell>
                                  <TableCell className="text-xs py-2 text-muted-foreground">
                                    <TrucCell text={r.remark} maxW="max-w-[150px]" />
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                          </div>
                        </div>
                      </>
                    )
                  })()}
                </div>
              </div>
              {checking ? (
                <p className="shrink-0 text-xs text-muted-foreground px-6 py-1">正在按当前决议向服务端复核…</p>
              ) : serverBlocked ? (
                <p className="shrink-0 text-xs text-destructive px-6 py-1">
                  {serverCheck?.reasons.join('；') || '服务端未放行，请返回修改'}
                </p>
              ) : (serverCheck?.skippedCount ?? 0) > 0 ? (
                <p className="shrink-0 text-xs text-amber-600 px-6 py-1">本次将跳过 {serverCheck?.skippedCount ?? 0} 条未识别记录</p>
              ) : null}
              <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
                <Button variant="outline" onClick={() => goStep('preview')} disabled={loading}>
                  <ArrowLeft size={16} /> 返回修改
                </Button>
                <Button variant="outline" onClick={handleSaveRulesOnly} disabled={loading}>
                  {rulesSaved ? '规则已保存' : '仅保存规则'}
                </Button>
                <Button
                  className="bg-primary hover:bg-primary/90 text-primary-foreground"
                  onClick={handleImport}
                  disabled={loading || checking || serverBlocked}
                >
                  {loading ? <Spinner /> : `确认导入 ${allRecordCount} 条记录`}
                </Button>
              </DialogFooter>
            </>
          )
        })()}

        {/* Step 5: 结果 */}
        {step === 'result' && (
          <>
            <ImportStepHeader title="导入完成" step="result" />
            <div className="flex-1 min-h-0 overflow-y-auto px-6 py-4 flex flex-col items-center justify-center gap-4">
              {/* 成功动效：圆徽弹出 + 勾选描边 + 光环扩散 + 星光闪烁 */}
              <div className="import-success flex flex-col items-center gap-5 py-2">
                <div className="relative flex h-28 w-28 items-center justify-center">
                  <span className="import-success-ring absolute inset-0 rounded-full border-2 border-[#22c55e]/30" />
                  <span className="import-success-ring import-success-ring-delay absolute inset-0 rounded-full border-2 border-[#22c55e]/20" />
                  <span className="import-success-sparkle -left-1 top-3 h-2 w-2" />
                  <span className="import-success-sparkle import-success-sparkle-delay -right-1 top-7 h-1.5 w-1.5" />
                  <span className="import-success-sparkle import-success-sparkle-delay-2 -left-1 bottom-6 h-1.5 w-1.5" />
                  <span className="import-success-sparkle import-success-sparkle-delay-2 right-0 bottom-2 h-2 w-2" />
                  <div className="import-success-badge relative flex h-20 w-20 items-center justify-center rounded-full bg-[#22c55e] text-white shadow-lg shadow-[#22c55e]/30">
                    <svg
                      viewBox="0 0 52 52"
                      className="h-12 w-12"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path className="import-success-path" d="M14 27.5 L22.5 36 L38 18" />
                    </svg>
                  </div>
                </div>
                {importResult && (
                  <div className="import-success-text text-center space-y-1">
                    <p className="text-lg font-semibold">成功导入 {importResult.imported} 条记录</p>
                    {importResult.accountsCreated > 0 && (
                      <p className="text-sm text-muted-foreground">同时创建了 {importResult.accountsCreated} 个新账户</p>
                    )}
                  </div>
                )}
              </div>
            </div>
            <DialogFooter className="shrink-0 border-t border-border px-6 py-4">
              <Button
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
                onClick={handleFinish}
              >
                完成
              </Button>
            </DialogFooter>
          </>
        )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
