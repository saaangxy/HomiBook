import { Fragment, useCallback, useEffect, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  History,
  RefreshCw,
  RotateCcw,
  Search,
} from 'lucide-react'
import {
  OPERATION_ACTIONS,
  OPERATION_ACTION_LABELS,
  OPERATION_ENTITY_LABELS,
  OPERATION_ENTITY_TYPES,
  OPERATION_FIELD_LABELS,
  OPERATION_SOURCES,
  OPERATION_SOURCE_LABELS,
  OPERATION_VALUE_LABELS,
  errorMessage,
  type OperationLogChange,
  type OperationLogGroup,
  type OperationLogItem,
} from '@homibook/core'
import { toast } from 'sonner'
import { operationLogApi } from '@/api/operation-log'
import { useBookStore } from '@/stores/book'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { Card, CardContent } from '@/components/ui/card'
import { DatePicker } from '@/components/ui/date-picker'
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'

const ACTION_BADGE_CLASS: Record<string, string> = {
  CREATE: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  UPDATE: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
  DELETE: 'bg-red-500/15 text-red-700 dark:text-red-300',
  RESTORE: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  PURGE: 'bg-zinc-500/15 text-zinc-700 dark:text-zinc-300',
}

const DATE_FIELDS = new Set(['date', 'startDate', 'endDate', 'loanStartDate'])

function formatDateTime(value: string): string {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  })
}

function formatChangeValue(field: string, value: unknown): string {
  if (value === null || value === undefined || value === '') return '（空）'
  if (field === 'offsetAt') return value ? '已平账' : '未平账'
  if (field === 'active') return value === true || value === 'true' ? '启用' : '停用'
  if (field === 'attachmentIds' && Array.isArray(value)) return value.length > 0 ? `${value.length} 个附件` : '无'
  if (DATE_FIELDS.has(field) && typeof value === 'string') {
    const d = new Date(value)
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' })
    }
  }
  const labelMap = OPERATION_VALUE_LABELS[field]
  if (labelMap && typeof value === 'string' && labelMap[value]) return labelMap[value]
  if (Array.isArray(value)) {
    if (field === 'tags') return value.length > 0 ? value.join('、') : '无'
    return value.join(', ')
  }
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

function fieldLabel(entityType: string, field: string): string {
  const map = OPERATION_FIELD_LABELS[entityType as keyof typeof OPERATION_FIELD_LABELS]
  return map?.[field] ?? field
}

function ChangeList({ entityType, changes }: { entityType: string; changes: OperationLogChange[] }) {
  if (!changes || changes.length === 0) {
    return <span className="text-xs text-muted-foreground">无字段变更</span>
  }
  return (
    <div className="space-y-1">
      {changes.map((c, idx) => (
        <div key={`${c.field}-${idx}`} className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted-foreground shrink-0">{fieldLabel(entityType, c.field)}：</span>
          <span className="line-through text-muted-foreground break-all">
            {formatChangeValue(c.field, c.before)}
          </span>
          <span className="text-muted-foreground">→</span>
          <span className="font-medium break-all">
            {formatChangeValue(c.field, c.after)}
          </span>
        </div>
      ))}
    </div>
  )
}

function ItemDetailRow({ item }: { item: OperationLogItem }) {
  return (
    <div className="flex flex-col gap-1.5 px-4 py-3 border-t bg-muted/30 first:border-t-0">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted-foreground">{formatDateTime(item.createdAt)}</span>
        <Badge className={`${ACTION_BADGE_CLASS[item.action] ?? ''} border-transparent`}>
          {OPERATION_ACTION_LABELS[item.action as keyof typeof OPERATION_ACTION_LABELS] ?? item.action}
        </Badge>
        <Badge variant="secondary">{OPERATION_ENTITY_LABELS[item.entityType as keyof typeof OPERATION_ENTITY_LABELS] ?? item.entityType}</Badge>
        <span className="font-medium">{item.entityLabel || item.entityId}</span>
      </div>
      <ChangeList entityType={item.entityType} changes={item.changes} />
    </div>
  )
}

export function OperationLogPage() {
  const currentBookId = useBookStore((s) => s.currentBookId)
  const [groups, setGroups] = useState<OperationLogGroup[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const pageSize = 20
  const [loading, setLoading] = useState(false)

  // 筛选条件
  const [entityType, setEntityType] = useState('ALL')
  const [action, setAction] = useState('ALL')
  const [source, setSource] = useState('ALL')
  const [dateFrom, setDateFrom] = useState('')
  const [dateTo, setDateTo] = useState('')
  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')

  // 展开的组（单条直接展开显示变更；批次展开显示明细）
  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const groupKey = (g: OperationLogGroup, idx: number) => g.batchId ? `batch:${g.batchId}` : `single:${g.items[0]?.id ?? idx}`

  const load = useCallback(async (targetPage: number) => {
    if (!currentBookId) {
      setGroups([])
      setTotal(0)
      return
    }
    setLoading(true)
    try {
      const res = await operationLogApi.list({
        bookId: currentBookId,
        entityType: entityType === 'ALL' ? undefined : entityType,
        action: action === 'ALL' ? undefined : action,
        source: source === 'ALL' ? undefined : source,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        keyword: keyword || undefined,
        page: targetPage,
        pageSize,
      })
      setGroups(res.groups)
      setTotal(res.total)
      setPage(res.page)
    } catch (e) {
      toast.error(errorMessage(e, '加载操作日志失败'))
    } finally {
      setLoading(false)
    }
  }, [currentBookId, entityType, action, source, dateFrom, dateTo, keyword])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load(1)
  }, [load])

  const handleReset = () => {
    setEntityType('ALL'); setAction('ALL'); setSource('ALL')
    setDateFrom(''); setDateTo(''); setKeywordInput(''); setKeyword('')
  }

  const toggleExpand = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize))

  if (!currentBookId) {
    return (
      <Card className="rounded-2xl">
        <CardContent className="flex flex-col items-center justify-center py-12 text-center gap-2">
          <History size={40} className="opacity-30" />
          <p className="text-base">请先选择或创建账本</p>
          <p className="text-[13px] text-muted-foreground">操作日志按账本隔离，在上方下拉菜单中选择账本</p>
        </CardContent>
      </Card>
    )
  }

  return (
    <div>
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <History size={18} /> 操作日志
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            记录流水、账户、预算、固定收支的新增/修改/删除/恢复/彻底删除，含字段级变更对比（Web / App / AI / 导入 / 自动记账）
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => void load(page)} disabled={loading}>
          <RefreshCw size={14} className={`mr-1 ${loading ? 'animate-spin' : ''}`} /> 刷新
        </Button>
      </div>

      {/* 筛选区 */}
      <div className="border rounded-xl p-4 mb-4 flex flex-wrap items-center gap-3">
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground whitespace-nowrap">对象</span>
          <Select value={entityType} onValueChange={setEntityType}>
            <SelectTrigger className="w-28 h-9 bg-background border-border"><SelectValue /></SelectTrigger>
            <SelectContent className="bg-card border-border">
              <SelectItem value="ALL">全部</SelectItem>
              {OPERATION_ENTITY_TYPES.map((t) => (
                <SelectItem key={t} value={t}>{OPERATION_ENTITY_LABELS[t]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground whitespace-nowrap">动作</span>
          <Select value={action} onValueChange={setAction}>
            <SelectTrigger className="w-28 h-9 bg-background border-border"><SelectValue /></SelectTrigger>
            <SelectContent className="bg-card border-border">
              <SelectItem value="ALL">全部</SelectItem>
              {OPERATION_ACTIONS.map((a) => (
                <SelectItem key={a} value={a}>{OPERATION_ACTION_LABELS[a]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground whitespace-nowrap">来源</span>
          <Select value={source} onValueChange={setSource}>
            <SelectTrigger className="w-28 h-9 bg-background border-border"><SelectValue /></SelectTrigger>
            <SelectContent className="bg-card border-border">
              <SelectItem value="ALL">全部</SelectItem>
              {OPERATION_SOURCES.map((s) => (
                <SelectItem key={s} value={s}>{OPERATION_SOURCE_LABELS[s]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground whitespace-nowrap">开始</span>
          <DatePicker value={dateFrom} onChange={setDateFrom} placeholder="开始日期" className="w-36" />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground whitespace-nowrap">结束</span>
          <DatePicker value={dateTo} onChange={setDateTo} placeholder="结束日期" className="w-36" />
        </div>
        <div className="flex items-center gap-2">
          <Input
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') setKeyword(keywordInput.trim()) }}
            placeholder="搜索内容/操作人"
            className="w-44 h-9"
          />
          <Button size="sm" onClick={() => setKeyword(keywordInput.trim())} disabled={loading}>
            <Search size={14} className="mr-1" /> 查询
          </Button>
          <Button size="sm" variant="outline" onClick={handleReset} disabled={loading}>
            <RotateCcw size={14} className="mr-1" /> 重置
          </Button>
        </div>
      </div>

      {/* 列表 */}
      {loading && groups.length === 0 ? (
        <Spinner className="py-12" />
      ) : groups.length === 0 ? (
        <Card className="rounded-2xl">
          <CardContent className="flex flex-col items-center justify-center py-12 text-center gap-2">
            <History size={40} className="opacity-30" />
            <p className="text-base">暂无操作日志</p>
            <p className="text-[13px] text-muted-foreground">对流水、账户、预算、固定收支的增删改会记录在这里</p>
          </CardContent>
        </Card>
      ) : (
        <div className="border rounded-xl overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead className="w-40">时间</TableHead>
                <TableHead>操作</TableHead>
                <TableHead className="w-32">操作人</TableHead>
                <TableHead className="w-24">来源</TableHead>
                <TableHead className="w-28">对象</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {groups.map((group, idx) => {
                const key = groupKey(group, idx)
                const isOpen = expanded.has(key)
                const single = !group.batchId && group.items.length === 1
                const preview = single ? group.items[0] : null
                return (
                  <Fragment key={key}>
                    <TableRow className="cursor-pointer" onClick={() => toggleExpand(key)}>
                      <TableCell>
                        {isOpen
                          ? <ChevronDown size={15} className="text-muted-foreground" />
                          : <ChevronRight size={15} className="text-muted-foreground" />}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground whitespace-nowrap">
                        {formatDateTime(group.createdAt)}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {group.batchId ? (
                            <Badge variant="secondary">{group.summary}</Badge>
                          ) : (
                            <>
                              <Badge className={`${ACTION_BADGE_CLASS[group.action] ?? ''} border-transparent`}>
                                {OPERATION_ACTION_LABELS[group.action as keyof typeof OPERATION_ACTION_LABELS] ?? group.action}
                              </Badge>
                              {preview && <span className="text-sm">{preview.entityLabel || preview.entityId}</span>}
                            </>
                          )}
                        </div>
                        {single && preview && (
                          <div className="mt-1">
                            <ChangeList entityType={preview.entityType} changes={preview.changes} />
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-xs">{group.actorName || '-'}</TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {OPERATION_SOURCE_LABELS[group.source as keyof typeof OPERATION_SOURCE_LABELS] ?? group.source}
                      </TableCell>
                      <TableCell className="text-xs text-muted-foreground">
                        {OPERATION_ENTITY_LABELS[group.entityType as keyof typeof OPERATION_ENTITY_LABELS] ?? group.entityType}
                        {group.count > 1 ? ` ×${group.count}` : ''}
                      </TableCell>
                    </TableRow>
                    {isOpen && (
                      <TableRow>
                        <TableCell colSpan={6} className="p-0">
                          {group.items.map((item) => (
                            <ItemDetailRow key={item.id} item={item} />
                          ))}
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {/* 分页 */}
      {total > pageSize && (
        <div className="flex items-center justify-center gap-2 mt-4 text-sm">
          <Button variant="outline" size="sm" disabled={page <= 1 || loading} onClick={() => void load(page - 1)}>
            上一页
          </Button>
          <span className="text-xs text-muted-foreground">第 {page} / {totalPages} 页（共 {total} 条）</span>
          <Button variant="outline" size="sm" disabled={page >= totalPages || loading} onClick={() => void load(page + 1)}>
            下一页
          </Button>
        </div>
      )}
    </div>
  )
}
