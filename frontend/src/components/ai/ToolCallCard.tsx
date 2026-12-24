import { cn } from '@/lib/utils'
import { markSubmitted, isSubmitted } from '@/lib/ai-submit';
import { getToolDisplayName } from '@/lib/tool-names'
import type { ToolCallEntry, SuggestionOption } from '@/stores/chat'
import { useChatStore, useSessionView, getSessionView } from '@/stores/chat'
import { ACCOUNT_TYPE_LABELS, BUDGET_TYPE_LABELS, resolveToolCallStatus, isAwaitingUserAction, accountLabel, isMultiOwnerAccounts, normalizeSuggestionQuestions, type ChartData } from '@homibook/core';


import { RECORD_TYPE_LABELS, RECORD_TYPE_TEXT_CLASS, RECORD_TYPE_BADGE_CLASS } from '@/lib/record-type'
import { settingsApi } from '@/api/settings'
import { useBookStore } from '@/stores/book'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Wrench, CheckCircle2, XCircle, Loader2, HelpCircle, ChevronDown, MessageSquareMore, AlertTriangle, ExternalLink } from 'lucide-react'
import { useState, useEffect, useMemo, useRef } from 'react'
import { ImportPreviewInteractive, type ImportPreviewData } from './ImportPreviewInteractive'
import { ImportConfirmCard } from './ImportConfirmCard'
import { ChartCard } from './ChartCard'
import * as React from "react";

interface Props {
  toolCall: ToolCallEntry
  /** 所属消息之后已有新对话:卡片按「已过期」处理(后端也会 409) */
  stale?: boolean
}

// ---- ConfirmPreview 类型 ----

type ConfirmPreviewType = 'records-table' | 'record-changes' | 'budget-card' | 'generic'

interface PreviewCell {
  text: string
  highlight?: boolean
  color?: 'green' | 'red'
}

interface ConfirmPreview {
  type: ConfirmPreviewType
  title: string
  description?: string
  columns?: string[]
  rows?: PreviewCell[][]
  changes?: {
    id: string
    date: string
    /** 这条流水的辨识摘要(账户 · 分类 · 类型 金额 · 备注);老数据可能没有 */
    summary?: string
    fields: { label: string; before: string; after: string }[]
  }[]
  budgetFields?: { label: string; value: string }[]
  text?: string
}

function parsePreview(preview?: string): ConfirmPreview | null {
  if (!preview) return null
  try {
    return JSON.parse(preview) as ConfirmPreview
  } catch {
    return null
  }
}

// ---- 结构化结果渲染:把 AI 工具返回数据渲染为可读表格/摘要(替代 JSON 倾倒) ----

const CATEGORY_DICT_GROUPS = ['transaction_category_income', 'transaction_category_expense', 'transaction_category_transfer']
let categoryDictCache: Map<string, string> | null = null
let categoryDictPromise: Promise<Map<string, string>> | null = null

function loadCategoryDict(): Promise<Map<string, string>> {
  if (!categoryDictPromise) {
    categoryDictPromise = Promise.all(CATEGORY_DICT_GROUPS.map((g) => settingsApi.getDictionary(g)))
      .then((lists) => {
        const m = new Map<string, string>()
        for (const list of lists) for (const item of list) m.set(item.code, item.label)
        categoryDictCache = m
        return m
      })
      .catch(() => new Map<string, string>())
  }
  return categoryDictPromise
}

/** 分类编码 → 名称(字典未加载完成或无匹配时回退显示编码) */
function useCategoryLabels(): Map<string, string> {
  const [labels, setLabels] = useState<Map<string, string>>(() => categoryDictCache ?? new Map())
  useEffect(() => {
    if (categoryDictCache) return
    let mounted = true
    loadCategoryDict().then((m) => { if (mounted) setLabels(m) })
    return () => { mounted = false }
  }, [])
  return labels
}

function categoryText(labels: Map<string, string>, code?: string | null): string {
  if (!code) return '-'
  return labels.get(code) || code
}

interface ToolRecord {
  type?: string
  amount?: number
  date?: string
  accountName?: string
  categoryCode?: string | null
  payer?: string | null
  remark?: string | null
}

/** 收支类型徽标(中文 + 语义色) */
function RecordTypeBadge({ type }: { type?: string }) {
  const t = type || ''
  return (
    <span className={cn('inline-block px-1.5 rounded text-[10px] leading-4 whitespace-nowrap', RECORD_TYPE_BADGE_CLASS[t] || 'bg-muted text-muted-foreground')}>
      {RECORD_TYPE_LABELS[t] || type || '-'}
    </span>
  )
}

/** 语义色金额(收入 +/支出 -/转账无符号) */
function RecordAmount({ type, amount }: { type?: string; amount?: number }) {
  const t = type || ''
  const sign = type === 'INCOME' ? '+' : type === 'EXPENSE' ? '-' : ''
  return <span className={cn('font-medium whitespace-nowrap', RECORD_TYPE_TEXT_CLASS[t] || '')}>{sign}{(amount ?? 0).toFixed(2)}</span>
}

/** 单条记录摘要(创建/更新结果) */
function RecordSummary({ record, actionLabel, labels }: { record: ToolRecord; actionLabel: string; labels: Map<string, string> }) {
  return (
    <div className="mt-1.5 space-y-1 text-xs">
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400 font-medium"><CheckCircle2 size={12} />{actionLabel}</span>
        <RecordTypeBadge type={record.type} />
        <RecordAmount type={record.type} amount={record.amount} />
      </div>
      <div className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-0.5">
        <span>{record.date || '-'}</span>
        <span>账户: {record.accountName || '-'}</span>
        <span>分类: {categoryText(labels, record.categoryCode)}</span>
        {record.payer && <span>交易方: {record.payer}</span>}
      </div>
      {record.remark && <div className="text-muted-foreground">备注: {record.remark}</div>}
    </div>
  )
}

/** 记录列表表格(查询/批量创建结果) */
function RecordTable({ records, labels }: { records: ToolRecord[]; labels: Map<string, string> }) {
  return (
    <div className="overflow-x-auto"><Table>
      <TableHeader>
        <TableRow className="bg-muted/50 hover:bg-muted/50">
          <TableHead className="text-xs">日期</TableHead>
          <TableHead className="text-xs">类型</TableHead>
          <TableHead className="text-xs text-right">金额</TableHead>
          <TableHead className="text-xs">账户</TableHead>
          <TableHead className="text-xs">分类</TableHead>
          <TableHead className="text-xs">说明</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {records.map((r, i) => (
          <TableRow key={i} className="hover:bg-accent/50">
            <TableCell className="text-xs whitespace-nowrap">{r.date || '-'}</TableCell>
            <TableCell className="text-xs"><RecordTypeBadge type={r.type} /></TableCell>
            <TableCell className="text-xs text-right"><RecordAmount type={r.type} amount={r.amount} /></TableCell>
            <TableCell className="text-xs whitespace-nowrap max-w-24 truncate">{r.accountName || '-'}</TableCell>
            <TableCell className="text-xs whitespace-nowrap max-w-24 truncate">{categoryText(labels, r.categoryCode)}</TableCell>
            <TableCell className="text-xs text-muted-foreground max-w-36 truncate">{r.remark || r.payer || '-'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table></div>
  )
}

/** 预算列表表格 */
function BudgetTable({ budgets, labels }: { budgets: any[]; labels: Map<string, string> }) {
  return (
    <div className="overflow-x-auto"><Table>
      <TableHeader>
        <TableRow className="bg-muted/50 hover:bg-muted/50">
          <TableHead className="text-xs">名称</TableHead>
          <TableHead className="text-xs">类型</TableHead>
          <TableHead className="text-xs">周期</TableHead>
          <TableHead className="text-xs text-right">金额</TableHead>
          <TableHead className="text-xs text-right">已用</TableHead>
          <TableHead className="text-xs text-right">剩余</TableHead>
          <TableHead className="text-xs text-right">进度</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {budgets.map((b, i) => (
          <TableRow key={i} className="hover:bg-accent/50">
            <TableCell className="text-xs whitespace-nowrap max-w-24 truncate">{b.name || categoryText(labels, b.categoryCode)}</TableCell>
            <TableCell className="text-xs">{budgetTypeLabel(b.type)}</TableCell>
            <TableCell className="text-xs whitespace-nowrap">{b.year}年{b.month ? `${b.month}月` : '全年'}</TableCell>
            <TableCell className="text-xs text-right">{(b.amount ?? 0).toFixed(2)}</TableCell>
            <TableCell className="text-xs text-right">{(b.used ?? 0).toFixed(2)}</TableCell>
            <TableCell className={cn('text-xs text-right', (b.remaining ?? 0) < 0 && 'text-red-600 dark:text-red-400')}>{(b.remaining ?? 0).toFixed(2)}</TableCell>
            <TableCell className={cn('text-xs text-right', (b.percentage ?? 0) > 100 && 'text-red-600 dark:text-red-400')}>{b.percentage ?? 0}%</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table></div>
  )
}

// 账户/预算类型标签单一来源 @homibook/core(此前本地手抄,与设置页文案漂移)
const accountTypeLabel = (t?: string) => (ACCOUNT_TYPE_LABELS as Record<string, string>)[t ?? ''] || t || '-'
const budgetTypeLabel = (t?: string) => (BUDGET_TYPE_LABELS as Record<string, string>)[t ?? ''] || t || '-'

/** 账户列表表格 */
function AccountTable({ accounts, totalBalance }: { accounts: any[]; totalBalance?: number }) {
  // 多归属人账本下同名账户(如各人的「微信」)要靠归属人区分
  const multiOwner = isMultiOwnerAccounts(accounts)
  return (
    <div className="space-y-1">
      {totalBalance != null && (
        <div className="text-xs text-muted-foreground">共 {accounts.length} 个账户 · 总余额 <span className="font-medium text-foreground">{totalBalance.toFixed(2)}</span></div>
      )}
      <div className="overflow-x-auto"><Table>
        <TableHeader>
          <TableRow className="bg-muted/50 hover:bg-muted/50">
            <TableHead className="text-xs">账户</TableHead>
            <TableHead className="text-xs">类型</TableHead>
            <TableHead className="text-xs text-right">余额</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {accounts.map((a, i) => (
            <TableRow key={i} className="hover:bg-accent/50">
              <TableCell className="text-xs whitespace-nowrap">{accountLabel(a, multiOwner)}</TableCell>
              <TableCell className="text-xs text-muted-foreground">{accountTypeLabel(a.type)}</TableCell>
              <TableCell className={cn('text-xs text-right font-medium', (a.balance ?? 0) < 0 && 'text-red-600 dark:text-red-400')}>{(a.balance ?? 0).toFixed(2)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table></div>
    </div>
  )
}

/** 单条预算摘要(设置预算结果) */
function BudgetSummary({ budget, labels }: { budget: any; labels: Map<string, string> }) {
  return (
    <div className="mt-1.5 space-y-1 text-xs">
      <div className="flex items-center gap-2">
        <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400 font-medium"><CheckCircle2 size={12} />已设置</span>
        <span className="font-medium">{budget.name || categoryText(labels, budget.categoryCode)}</span>
        <span className="text-muted-foreground">{budgetTypeLabel(budget.type)} · {budget.year}年{budget.month ? `${budget.month}月` : '全年'}</span>
      </div>
      <div className="text-muted-foreground">金额: <span className="font-medium text-foreground">{(budget.amount ?? 0).toFixed(2)}</span></div>
    </div>
  )
}

function cellColorClass(color?: 'green' | 'red') {
  if (color === 'green') return 'text-green-600 dark:text-green-400'
  if (color === 'red') return 'text-red-600 dark:text-red-400'
  return ''
}

/** 读图过程提示:save_image_content 不落库(历史不会出现),当轮只给一行轻量状态 */
export function SaveImageHint({ status }: { status: ToolCallEntry['status'] }) {
  const failed = status === 'error'
  const done = status === 'success'
  return (
    <div className="flex items-center gap-1.5 py-0.5 text-xs text-muted-foreground">
      {failed ? <XCircle size={12} className="text-destructive" />
        : done ? <CheckCircle2 size={12} />
          : <Loader2 size={12} className="animate-spin" />}
      <span>{failed ? '图片内容读取失败' : done ? '已读取图片内容' : '正在读取图片内容…'}</span>
    </div>
  )
}

export function ToolCallCard({ toolCall, stale }: Props) {
  const [expanded, setExpanded] = useState(false)

  const isPreviewImport = toolCall.toolName === 'preview_import'
  const isConfirmImport = toolCall.toolName === 'confirm_import'
  // 图表工具直接展示图表内容，隐藏普通工具卡头部；参数折叠箭头移至底部
  const isChartTool = toolCall.toolName === 'render_chart'

  // 只有 mode=preview 时显示交互卡片，analyze 模式等同查询工具直接返回数据
  const args = typeof toolCall.args === 'object' && toolCall.args != null ? toolCall.args as Record<string, unknown> : null

  // 从历史记录加载时 status 可能为 'pending'（旧数据快照），状态推断单一来源在 core
  const { effectiveStatus, effectiveSuggestion, isExpired: statusExpired, expiredMessage: statusExpiredMessage } = useMemo(() => resolveToolCallStatus(toolCall), [toolCall])
  // 历史消息上的待确认卡片:之后已产生新对话 → 与「重载后过期」同处理,
  // 后端 /confirm 同样会返回 409(避免上下文按分支错序)。
  // 只对「等待用户动作」的工具生效:查询类工具没有待确认动作,不该展示过期提示。
  const awaitingAction =
    effectiveStatus === 'confirming' || effectiveStatus === 'suggesting' || effectiveStatus === 'switching'
  const isExpired = statusExpired || (!!stale && awaitingAction)
  const expiredMessage = stale && awaitingAction
    ? '该操作已过期（之后已有新的对话），请重新发起'
    : statusExpiredMessage

  const isInteractivePreview = isPreviewImport && args?.mode === 'preview'
  const confirmResult = isConfirmImport && effectiveStatus === 'success' ? ((toolCall.result as any)?.data ?? null) : null
  const isConfirmCard = confirmResult && (confirmResult.mode === 'confirm_preview' || confirmResult.imported != null)

  const [confirmError, setConfirmError] = useState(false)

  const handleConfirm = (approved: boolean) => {
    const { currentBookId } = useBookStore.getState()
    if (!currentBookId) return
    markSubmitted(toolCall.toolCallId)
    setConfirmError(false)
    // 保持 submitted 标记，防止重复提交；块状态变为 pending 后 ConfirmPreviewView 会卸载
    useChatStore.getState().confirmAndContinue(currentBookId, toolCall.toolCallId, approved)
  }

  const showArgs = toolCall.args != null
  const showResult = effectiveStatus === 'success' && toolCall.result != null
  const showError = effectiveStatus === 'error'

  // 结构化结果渲染:按工具类型映射到可读表格/摘要(未知工具回退 JSON dump)
  // summary = 操作结果简报(始终显示);table = 数据表格(展开后显示)
  const labels = useCategoryLabels()
  const structuredResult = useMemo<{ summary?: React.ReactNode; table?: React.ReactNode } | null>(() => {
    if (!showResult || typeof toolCall.result !== 'object' || toolCall.result === null) return null
    const raw = toolCall.result as any
    const rd = raw?.data ?? raw
    switch (toolCall.toolName) {
      case 'create_record':
        return rd?.type ? { summary: <RecordSummary record={rd} actionLabel="已创建" labels={labels} /> } : null
      case 'update_record':
        return rd?.type ? { summary: <RecordSummary record={rd} actionLabel="已更新" labels={labels} /> } : null
      case 'delete_record':
        return rd?.deleted ? { summary: <div className="mt-1.5 flex items-center gap-1 text-xs text-green-600 dark:text-green-400"><CheckCircle2 size={12} />已删除该记录</div> } : null
      case 'query_records':
        return Array.isArray(rd?.records) ? {
          table: (
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">共 <span className="font-medium text-foreground">{rd.totalCount ?? rd.records.length}</span> 条 · 合计 <span className="font-medium text-foreground">{(rd.totalAmount ?? 0).toFixed(2)}</span>{rd.records.length > 50 && '（仅展示前 50 条）'}</div>
              <RecordTable records={rd.records.slice(0, 50)} labels={labels} />
            </div>
          ),
        } : null
      case 'batch_create_records':
        return Array.isArray(rd?.records) ? {
          table: (
            <div className="space-y-1">
              <div className="text-xs text-muted-foreground">已创建 <span className="font-medium text-foreground">{rd.created ?? rd.records.length}</span> 条记录</div>
              <RecordTable records={rd.records.slice(0, 50)} labels={labels} />
            </div>
          ),
        } : null
      case 'query_budgets':
        return Array.isArray(rd?.budgets) ? { table: <BudgetTable budgets={rd.budgets} labels={labels} /> } : null
      case 'query_accounts':
        return Array.isArray(rd?.accounts) ? { table: <AccountTable accounts={rd.accounts} totalBalance={rd.totalBalance} /> } : null
      case 'query_categories':
        return Array.isArray(rd?.categories) ? {
          table: (
            <div className="overflow-x-auto"><Table>
              <TableHeader>
                <TableRow className="bg-muted/50 hover:bg-muted/50">
                  <TableHead className="text-xs">分类</TableHead>
                  <TableHead className="text-xs">类型</TableHead>
                  <TableHead className="text-xs">编码</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rd.categories.map((c: any, i: number) => (
                  <TableRow key={i} className="hover:bg-accent/50">
                    <TableCell className="text-xs">{c.name}</TableCell>
                    <TableCell className="text-xs"><RecordTypeBadge type={c.type} /></TableCell>
                    <TableCell className="text-xs font-mono text-muted-foreground">{c.code}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table></div>
          ),
        } : null
      case 'set_budget':
        return rd?.year != null ? { summary: <BudgetSummary budget={rd} labels={labels} /> } : null
      case 'render_chart':
        return rd?.chartType ? { summary: <ChartCard data={rd as ChartData} labels={labels} /> } : null
      default:
        return null
    }
  }, [toolCall, labels, showResult])

  // 交互式预览：成功但未完成导入 → 琥珀色
  const isImportPending = isInteractivePreview && effectiveStatus === 'success' && !(toolCall.result as any)?.data?.confirmed

  return (
    <div className={cn(
      'rounded-xl border px-3 py-2 text-xs',
      effectiveStatus === 'pending' && 'border-blue-500/30 bg-blue-500/10',
      effectiveStatus === 'error' && 'border-red-500/30 bg-red-500/10',
      effectiveStatus === 'confirming' && 'border-amber-500/30 bg-amber-500/10',
      isImportPending && 'border-amber-500/30 bg-amber-500/10',
      effectiveStatus === 'success' && !isImportPending && 'border-green-500/30 bg-green-500/10',
      effectiveStatus === 'suggesting' && 'border-violet-500/30 bg-violet-500/10',
      effectiveStatus === 'switching' && 'border-emerald-500/30 bg-emerald-500/10',
    )}>
      {/* 可点击头部（图表工具隐藏主体，仅保留右侧参数折叠箭头） */}
      {isChartTool ? (
        <div className="flex items-center justify-end gap-2">
          {effectiveStatus === 'pending' && (
            <span className="flex items-center gap-1.5 text-muted-foreground mr-auto">
              <Loader2 size={14} className="animate-spin text-blue-500" />
              <span>正在生成图表…</span>
            </span>
          )}
          {showArgs && (
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground transition-colors"
              aria-label={expanded ? '收起参数' : '展开参数'}
              onClick={() => setExpanded(!expanded)}
            >
              <ChevronDown size={12} className={cn('transition-transform', expanded && 'rotate-180')} />
            </button>
          )}
        </div>
      ) : (
        <button
          className="flex items-center gap-2 w-full text-left"
          onClick={() => setExpanded(!expanded)}
        >
          {effectiveStatus === 'pending' && <Loader2 size={14} className="animate-spin text-blue-500" />}
          {isImportPending && <HelpCircle size={14} className="text-amber-500" />}
          {effectiveStatus === 'success' && !isImportPending && <CheckCircle2 size={14} className="text-green-500" />}
          {effectiveStatus === 'error' && <XCircle size={14} className="text-red-500" />}
          {effectiveStatus === 'confirming' && <HelpCircle size={14} className="text-amber-500" />}
          {effectiveStatus === 'suggesting' && <MessageSquareMore size={14} className="text-violet-500" />}
          {effectiveStatus === 'switching' && <HelpCircle size={14} className="text-emerald-500" />}
          <Wrench size={14} className="text-muted-foreground" />
          <span className="font-medium">{getToolDisplayName(toolCall.toolName)}</span>
          {toolCall.durationMs != null && (
            <span className="text-muted-foreground ml-auto">{toolCall.durationMs}ms</span>
          )}
          {showArgs && (
            <ChevronDown size={12} className={cn('transition-transform', expanded && 'rotate-180')} />
          )}
        </button>
      )}

      {/* 折叠内容：仅参数（交互内容始终可见，与 confirming/suggesting 一致） */}
      {expanded && showArgs && (
        <div className="mt-1.5">
          <span className="text-muted-foreground text-[10px] uppercase tracking-wide">参数</span>
          <pre className="text-xs bg-background rounded p-1.5 max-h-24 overflow-auto mt-0.5">
            {typeof toolCall.args === 'string'
              ? toolCall.args
              : JSON.stringify(toolCall.args, null, 2)}
          </pre>
        </div>
      )}

      {/* 错误信息 —— 始终可见 */}
      {showError && (
        <div className="mt-1.5 text-red-600 dark:text-red-400">
          {typeof toolCall.result === 'object' && (toolCall.result as any)?.error
            ? (toolCall.result as any).error
            : '执行失败'}
        </div>
      )}

      {/* preview_import 交互卡片（带映射时始终可见） */}
      {isInteractivePreview && showResult && (
        <div className="mt-2">
          {(() => {
            const result = toolCall.result as any
            const previewData: ImportPreviewData = result.data ?? result
            const source = (toolCall.args as any)?.source || previewData.source || ''
            const accountBookId = previewData.accountBookId
            return accountBookId
              ? <ImportPreviewInteractive data={previewData} source={source} accountBookId={accountBookId} toolCallId={toolCall.toolCallId} aiArgs={toolCall.args as any} />
              : <FallbackJson data={result} />
          })()}
        </div>
      )}

      {/* confirm_import 交互卡片（展示导入确认预览或导入结果） */}
      {isConfirmCard && showResult && (
        <div className="mt-2">
          <ImportConfirmCard data={confirmResult} toolCallId={toolCall.toolCallId} />
        </div>
      )}

      {/* web_search 结果 */}
      {toolCall.toolName === 'web_search' && showResult && expanded && (
        <div className="mt-1.5 space-y-1.5">
          {(() => {
            const data = (toolCall.result as any)?.data
            if (!data?.results?.length) return <span className="text-muted-foreground">无搜索结果</span>
            return data.results.map((r: any, i: number) => (
              <div key={i} className="border rounded-lg p-2 bg-background">
                <a href={r.url} target="_blank" rel="noopener noreferrer" className="flex items-start gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline">
                  <ExternalLink size={11} className="mt-0.5 shrink-0" />
                  <span>{r.title}</span>
                </a>
                {r.snippet && <p className="text-[11px] text-muted-foreground mt-1 line-clamp-2">{r.snippet}</p>}
              </div>
            ))
          })()}
        </div>
      )}

      {/* read_webpage 结果 */}
      {toolCall.toolName === 'read_webpage' && showResult && expanded && (
        <div className="mt-1.5 space-y-1.5">
          {(() => {
            const data = (toolCall.result as any)?.data
            if (!data) return <span className="text-muted-foreground">无内容</span>
            return (
              <>
                <a href={data.url} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline">
                  <ExternalLink size={11} className="shrink-0" />
                  <span className="truncate">{data.title || data.url}</span>
                </a>
                <div className="text-[11px] text-muted-foreground bg-background rounded p-2 border max-h-40 overflow-y-auto whitespace-pre-wrap leading-relaxed">
                  {data.content}
                </div>
              </>
            )
          })()}
        </div>
      )}

      {/* 结构化结果:操作简报(始终显示) + 数据表格(展开后显示) */}
      {structuredResult?.summary}
      {structuredResult?.table && expanded && <div className="mt-1.5">{structuredResult.table}</div>}

      {/* 其他工具结果(无结构化渲染时兜底) -- 折叠内 */}
      {!isInteractivePreview && !isConfirmCard && toolCall.toolName !== 'web_search' && toolCall.toolName !== 'read_webpage' && !structuredResult && showResult && expanded && (
        <div className="mt-1.5">
          <span className="text-muted-foreground text-[10px] uppercase tracking-wide">结果</span>
          <div className="mt-0.5 text-muted-foreground">
            {typeof toolCall.result === 'string'
              ? toolCall.result
              : JSON.stringify(toolCall.result, null, 2)}
          </div>
        </div>
      )}

      {/* 历史数据过期提示 —— 始终可见 */}
      {isExpired && (
        <div className={cn(
          'mt-2 flex items-center gap-1.5 text-[11px]',
          effectiveStatus === 'error' ? 'text-red-600 dark:text-red-400' : 'text-amber-600',
        )}>
          <AlertTriangle size={12} />
          <span>{expiredMessage || '此操作在重新加载后已过期，请重新发起请求'}</span>
        </div>
      )}

      {/* 批量确认计数器：导入预览/确认导入卡的状态是 success（不是 confirming），必须一并纳入，
          否则「等待全部确认 · 剩余 N 个」永远不显示 */}
      {(effectiveStatus === 'confirming' || effectiveStatus === 'suggesting' || effectiveStatus === 'switching'
        || isInteractivePreview || isConfirmCard) && <BatchIndicator toolCallId={toolCall.toolCallId} />}

      {/* 确认按钮 —— 始终可见 */}
      {(effectiveStatus === 'confirming' || (isExpired && toolCall.preview)) && (
        <>
          {/* 过期时整块置灰并禁用交互:确认/拒绝按钮不再可点 */}
          <div className={isExpired ? 'pointer-events-none opacity-50 select-none' : ''}>
            <ConfirmPreviewView
              preview={toolCall.preview}
              toolName={toolCall.toolName}
              onConfirm={handleConfirm}
              submitted={isSubmitted(toolCall.toolCallId)}
            />
          </div>
          {confirmError && (
            <div className="flex items-center gap-1.5 text-red-600 dark:text-red-400 text-xs mt-1">
              <XCircle size={12} />
              <span>此操作已过期，请重新发起请求</span>
            </div>
          )}
        </>
      )}

      {/* 建议选择 UI —— 始终可见 */}
      {effectiveStatus === 'suggesting' && effectiveSuggestion && (
        <SuggestionView
          suggestion={effectiveSuggestion}
          toolCallId={toolCall.toolCallId}
          expired={isExpired}
        />
      )}

      {/* 切换账本 UI —— 始终可见 */}
      {effectiveStatus === 'switching' && (
        <SwitchBookView
          toolCallId={toolCall.toolCallId}
          expired={isExpired}
        />
      )}
    </div>
  )
}

// ---- 确认预览渲染 ----

function ConfirmPreviewView({
  preview: rawPreview,
  toolName,
  onConfirm,
  submitted,
}: {
  preview?: string
  toolName?: string
  onConfirm: (approved: boolean) => void
  submitted: boolean
}) {
  const preview = parsePreview(rawPreview)

  return (
    <div className="mt-2 space-y-2">
      <p className="font-medium text-sm">{preview?.title || '需要确认此操作'}</p>
      {preview?.description && (
        <p className="text-muted-foreground">{preview.description}</p>
      )}

      {/* records-table 类型 */}
      {preview?.type === 'records-table' && preview.columns && preview.rows && (
        <div className="rounded border overflow-hidden">
          <div className="overflow-x-auto"><Table>
            <TableHeader>
              <TableRow>
                {preview.columns.map((col) => (
                  <TableHead key={col} className="text-[11px] px-1.5 py-1">{col}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.rows.map((row, ri) => (
                <TableRow key={ri}>
                  {row.map((cell, ci) => (
                    <TableCell key={ci} className={cn('px-1.5 py-1 text-[11px]', cellColorClass(cell.color), cell.highlight && 'font-bold')}>
                      {cell.text}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table></div>
        </div>
      )}

      {/* record-changes 类型 */}
      {preview?.type === 'record-changes' && preview.changes && (
        <div className="space-y-2">
          {preview.changes.map((ch) => (
            <div key={ch.id} className="rounded border overflow-hidden">
              {/* 标题行:日期 + 辨识摘要 —— 批量修改常是同日、同分类的一批,只给日期看不出改的是哪一条。
                  两者都没有时(如修改账户/固定收支,信息在卡片描述里)不渲染,避免留一条空灰条 */}
              {(ch.date || ch.summary) && (
                <div className="bg-muted/30 px-2 py-1 text-[11px] text-muted-foreground flex flex-wrap items-center gap-x-2">
                  {ch.date ? <span>日期: {ch.date}</span> : null}
                  {ch.summary ? <span className="text-foreground/80">{ch.summary}</span> : null}
                </div>
              )}
              <table className="w-full text-[11px]">
                <tbody>
                  {ch.fields.map((f) => (
                    <tr key={f.label} className="border-t">
                      <td className="px-2 py-1 text-muted-foreground w-16">{f.label}</td>
                      <td className="px-2 py-1 text-red-500 line-through">{f.before}</td>
                      <td className="px-1 py-1 text-muted-foreground">→</td>
                      <td className="px-2 py-1 text-green-600 dark:text-green-400 font-medium">{f.after}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      {/* budget-card 类型 */}
      {preview?.type === 'budget-card' && preview.budgetFields && (
        <div className="rounded border p-2 space-y-1">
          {preview.budgetFields.map((f) => (
            <div key={f.label} className="flex gap-2 text-[11px]">
              <span className="text-muted-foreground w-16 shrink-0">{f.label}</span>
              <span className="font-medium">{f.value}</span>
            </div>
          ))}
        </div>
      )}

      {/* generic 或解析失败：JSON 渲染为表格。
          text 为空时不再渲染 —— 这类卡片(「未能执行」)把原因放在 description 里,
          若仍走 here 会拿整个 preview 对象当数据源,渲染出 type/title/description 这类内部字段 */}
      {(!preview || preview.type === 'generic') && preview?.text !== '' && (
        <GenericPreview raw={rawPreview || ''} toolName={toolName} />
      )}

      <div className="flex gap-2">
        <Button size="sm" variant="default" disabled={submitted} onClick={() => onConfirm(true)}>
          {submitted ? <Loader2 size={12} className="animate-spin mr-1" /> : null}
          {submitted ? '提交中...' : '确认'}
        </Button>
        <Button size="sm" variant="outline" disabled={submitted} onClick={() => onConfirm(false)}>
          拒绝
        </Button>
      </div>
    </div>
  )
}

// ---- 建议选择组件 ----

type QuestionDef = { question: string; field: string; options: (string | SuggestionOption)[]; allowCustom: boolean; multiple?: boolean }

function SuggestionView({
  suggestion,
  toolCallId,
  expired,
}: {
  suggestion: { questions: QuestionDef[] }
  toolCallId: string
  expired?: boolean
}) {
  // 历史消息里可能是模型写出的 <label>/<value> 标签文本,渲染前统一归一化
  const questions = normalizeSuggestionQuestions(suggestion.questions)
  /** 每个问题已选中的选项(单选也存数组,多选共用同一套逻辑) */
  const [selectedOption, setSelectedOption] = useState<Record<string, string[]>>({})
  const [customInputs, setCustomInputs] = useState<Record<string, string>>({})
  const [submitted, setSubmitted] = useState(false)
  const submittingRef = useRef(false)

  /** 切换选项:单选替换,多选增删 */
  const toggleOption = (q: QuestionDef, value: string) => {
    setSelectedOption((prev) => {
      const cur = prev[q.field] || []
      if (!q.multiple) return { ...prev, [q.field]: [value] }
      return {
        ...prev,
        [q.field]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value],
      }
    })
  }

  /** 取某题答案:多选返回数组,单选返回字符串 */
  const getValue = (q: QuestionDef): string | string[] => {
    const picked = selectedOption[q.field] || []
    const values = picked.filter((v) => v !== '__custom__')
    if (picked.includes('__custom__')) {
      const custom = (customInputs[q.field] || '').trim()
      if (custom) values.push(custom)
    }
    return q.multiple ? values : (values[0] ?? '')
  }

  const allFilled = questions.every((q) => {
    const v = getValue(q)
    return Array.isArray(v) ? v.length > 0 : !!v
  })

  const handleSubmit = () => {
    if (!allFilled || submittingRef.current || isSubmitted(toolCallId)) return
    const { currentBookId } = useBookStore.getState()
    if (!currentBookId) return
    const values: Record<string, string | string[]> = {}
    for (const q of questions) {
      values[q.field] = getValue(q)
    }
    markSubmitted(toolCallId)
    submittingRef.current = true
    setSubmitted(true)
    useChatStore.getState().respondToSuggestion(currentBookId, toolCallId, values)
  }

  return (
    <div className="mt-2 space-y-3">
      {questions.map((q, qi) => {
        const picked = selectedOption[q.field] || []
        const customVal = customInputs[q.field] || ''

        return (
          <div key={q.field}>
            <p className="font-medium text-sm mb-1">
              {questions.length > 1 && <span className="text-muted-foreground">{qi + 1}. </span>}
              {q.question}
              {q.multiple && <span className="ml-1 text-[10px] font-normal text-violet-500">（可多选）</span>}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {q.options.map((opt) => {
                const label = typeof opt === 'string' ? opt : (opt?.label || opt?.name || opt?.description || JSON.stringify(opt))
                const value = typeof opt === 'string' ? opt : (opt?.value || opt?.code || label)
                return (
                <Button
                  key={value}
                  size="sm"
                  variant={picked.includes(value) ? 'default' : 'outline'}
                  // Button 默认 whitespace-nowrap:长选项会撑破卡片(浮窗里尤其明显),
                  // 这里允许换行并限制不超过父容器宽度
                  className="text-xs h-auto min-h-7 max-w-full whitespace-normal break-words text-left leading-snug py-1"
                  onClick={() => toggleOption(q, value)}
                >
                  {label}
                </Button>
              )})}
            </div>
            {q.allowCustom && (
              <div className="flex items-center gap-2 mt-1">
                <Button
                  size="sm"
                  variant={picked.includes('__custom__') ? 'default' : 'outline'}
                  className="text-xs h-7"
                  onClick={() => toggleOption(q, '__custom__')}
                >
                  自定义
                </Button>
                {picked.includes('__custom__') && (
                  <input
                    className="flex-1 border rounded px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-violet-400"
                    placeholder="输入自定义内容..."
                    value={customVal}
                    onChange={(e) => setCustomInputs((prev) => ({ ...prev, [q.field]: e.target.value }))}
                    autoFocus
                  />
                )}
              </div>
            )}
          </div>
        )
      })}
      {expired && (
        <div className="flex items-center gap-1.5 text-amber-600 text-xs">
          <AlertTriangle size={12} />
          <span>此操作在重新加载后已过期，请在聊天输入框中直接回复你的选择</span>
        </div>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="default"
          disabled={!allFilled || expired || submitted}
          onClick={handleSubmit}
        >
          提交
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={expired || submitted}
          onClick={() => {
            const { currentBookId } = useBookStore.getState()
            if (currentBookId) {
              useChatStore.getState().respondToSuggestion(currentBookId, toolCallId, null)
            }
          }}
        >
          取消
        </Button>
      </div>
    </div>
  )
}

function SwitchBookView({
  toolCallId,
  expired,
}: {
  toolCallId: string
  expired?: boolean
}) {
  const [bookId, setBookId] = useState<string>('')
  const [submitted, setSubmitted] = useState(false)
  const submittingRef = useRef(false)

  // 从 toolCall result 获取账本列表
  const parentMsg = getSessionView().messages.find(m =>
    m.role === 'assistant' && m.blocks.some(b =>
      b.type === 'tool-call' && b.toolCallId === toolCallId
    )
  )
  const toolBlock = parentMsg?.blocks.find(b => b.type === 'tool-call' && b.toolCallId === toolCallId)
  const books: { id: string; name: string; role: string; memberCount: number; isCurrent: boolean }[] =
    (toolBlock?.type === 'tool-call' ? (toolBlock.result as any)?.books : undefined) || []
  // 已提交(isSubmitted 标记)或决定已暂存(decisionData)后锁定选择,不可再修改
  const locked = submitted || isSubmitted(toolCallId) || (toolBlock?.type === 'tool-call' && toolBlock.decisionData != null)

  const handleSwitch = () => {
    if (locked || !bookId) return
    markSubmitted(toolCallId)
    submittingRef.current = true
    setSubmitted(true)
    const { currentBookId: cid } = useBookStore.getState()
    if (!cid) return
    // 只提交决定；前端账本切换统一在批量提交发起时同步(decideTool)，避免暂存期间前后端状态不一致
    useChatStore.getState().switchBook(cid, toolCallId, bookId)
  }

  return (
    <div className="mt-2 space-y-3">
      <p className="text-sm font-medium">选择要切换的账本：</p>
      <div className="flex flex-wrap gap-2">
        {books.map((book) => (
          <button
            key={book.id}
            className={`px-3 py-2 rounded-lg border text-sm text-left transition-colors ${
              bookId === book.id
                ? 'border-emerald-500 bg-emerald-500/15 ring-1 ring-emerald-500'
                : book.isCurrent
                  ? 'border-emerald-500/40 bg-emerald-500/10'
                  : 'border-border hover:border-emerald-400/60 bg-card'
            }`}
            onClick={() => setBookId(book.id)}
            disabled={expired || locked}
          >
            <div className="font-medium">{book.name}</div>
            <div className="text-xs text-muted-foreground">
              {book.role === 'owner' ? '归属人' : book.role === 'admin' ? '管理员' : '成员'}
              {book.isCurrent && <span className="text-emerald-600 dark:text-emerald-400 ml-1">· 当前</span>}
            </div>
            <div className="text-xs text-muted-foreground">{book.memberCount} 位成员</div>
          </button>
        ))}
      </div>
      {locked && !expired && (
        <div className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400 text-xs">
          <CheckCircle2 size={12} />
          <span>已选择目标账本，等待提交处理</span>
        </div>
      )}
      {expired && (
        <div className="flex items-center gap-1.5 text-amber-600 text-xs">
          <AlertTriangle size={12} />
          <span>切换操作已过期，请在聊天输入框中直接说明要切换的账本</span>
        </div>
      )}
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="default"
          disabled={!bookId || expired || locked}
          onClick={handleSwitch}
        >
          {locked ? '已选择' : '切换到此账本'}
        </Button>
      </div>
    </div>
  )
}

function toTableData(raw: string): { keys: string[]; rows: Record<string, string>[] } | null {
  try {
    // generic 类型的确认预览，实际数据在 text 字段中
    const outer = JSON.parse(raw)
    const inner = outer?.text ? (typeof outer.text === 'string' ? JSON.parse(outer.text) : outer.text) : outer

    if (Array.isArray(inner) && inner.length > 0 && typeof inner[0] === 'object' && inner[0] !== null) {
      const keys = Object.keys(inner[0])
      const rows = inner.map((item: any) => {
        const row: Record<string, string> = {}
        for (const k of keys) {
          const v = item[k]
          row[k] = typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')
        }
        return row
      })
      return { keys, rows }
    }
    if (typeof inner === 'object' && inner !== null && !Array.isArray(inner)) {
      const keys = Object.keys(inner)
      const rows = [Object.fromEntries(keys.map(k => [k, typeof inner[k] === 'object' ? JSON.stringify(inner[k]) : String(inner[k] ?? '')]))]
      return { keys, rows }
    }
    return null
  } catch {
    return null
  }
}

function GenericPreview({ raw, toolName }: { raw: string; toolName?: string }) {
  const table = useMemo(() => toTableData(raw), [raw])

  if (!table) {
    return <pre className="text-xs bg-background rounded p-1.5 max-h-24 overflow-auto">{raw}</pre>
  }

  return (
    <div className="rounded border overflow-hidden max-h-48 overflow-auto">
      <div className="overflow-x-auto"><Table>
        <TableHeader>
          <TableRow>
            {table.keys.map((key) => (
              <TableHead key={key} className="text-[11px] px-1.5 py-1 whitespace-nowrap">{fieldLabel(key, toolName)}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {table.rows.map((row, ri) => (
            <TableRow key={ri}>
              {table.keys.map((key) => (
                <TableCell key={key} className="px-1.5 py-1 text-[11px] max-w-[200px] truncate">
                  {row[key]}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table></div>
    </div>
  )
}

// 字段名称映射（英文 key → 中文描述）
const FIELD_LABELS: Record<string, string> = {
  name: '名称',
  type: '类型',
  amount: '金额',
  date: '日期',
  remark: '备注',
  payer: '交易方',
  tags: '标签',
  cron: '触发时间',
  active: '启用',
  id: 'ID',
  ids: 'ID 列表',
  recurringType: '周期类型',
  accountId: '账户',
  toAccountId: '目标账户',
  categoryCode: '分类编码',
  loanTotalAmount: '贷款总额',
  loanInterestRate: '年利率',
  loanInterestMethod: '还款方式',
  loanStartDate: '开始日期',
  loanTermMonths: '期数',
  currency: '货币',
  initialBalance: '初始余额',
  accountNo: '账号',
  bankName: '银行名称',
  visibility: '可见性',
  status: '状态',
  balanceAfter: '调整后余额',
  year: '年份',
  month: '月份',
  months: '月份列表',
  startDate: '开始日期',
  endDate: '结束日期',
  sourceYear: '源年份',
  sourceMonth: '源月份',
  targetMonths: '目标月份',
  bookId: '账本',
  ownerId: '归属人',
  generateAll: '生成全部',
}

function BatchIndicator({ toolCallId }: { toolCallId: string }) {
  const messages = useSessionView().messages
  const parentMsg = messages.find(m =>
    m.role === 'assistant' && m.blocks.some(b =>
      b.type === 'tool-call' && b.toolCallId === toolCallId
    )
  )
  // 待决定状态：confirming(待确认)/suggesting(待选择)/switching(待选账本)，
  // 以及还没点过的导入预览/确认导入卡（口径与 store 的提交判断共用 isAwaitingUserAction）
  const cards = (parentMsg?.blocks.filter(b => b.type === 'tool-call') || []) as ToolCallEntry[]
  const remaining = cards.filter(b => isAwaitingUserAction(b)).length
  // 同一条消息里有多张需要用户操作的卡时**始终**显示进度：否则点完第一张提示就消失
  // （那时 decisions 还没提交，用户会以为按钮没反应）
  const total = cards.filter(b => isAwaitingUserAction(b) || b.decided).length
  if (remaining === 0 || total <= 1) return null
  return (
    <div className="flex items-center gap-1.5 text-xs text-amber-600 mt-1">
      <span>等待全部确认 · 剩余 {remaining} 个</span>
    </div>
  )
}

function fieldLabel(key: string, _toolName?: string): string {
  return FIELD_LABELS[key] || key
}

function FallbackJson({ data }: { data: any }) {
  return <pre className="text-[10px] bg-background rounded p-1.5 max-h-48 overflow-auto">{JSON.stringify(data, null, 2)}</pre>
}
