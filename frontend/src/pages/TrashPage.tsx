import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import {
  AlertTriangle,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react'
import {
  OPERATION_ENTITY_LABELS,
  TRASH_ENTITY_TYPES,
  errorMessage,
  type TrashEntityType,
  type TrashItem,
  type TrashRef,
  type TrashRestoreConflict,
} from '@homibook/core'
import { trashApi } from '@/api/trash'
import { useBookStore } from '@/stores/book'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { Card, CardContent } from '@/components/ui/card'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'

const TYPE_BADGE_CLASS: Record<TrashEntityType, string> = {
  RECORD: 'bg-blue-500/15 text-blue-700 dark:text-blue-300',
  ACCOUNT: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300',
  BUDGET: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  RECURRING: 'bg-purple-500/15 text-purple-700 dark:text-purple-300',
}

function formatDateTime(value: string): string {
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return value
  return d.toLocaleString('zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  })
}

function remainingText(expiresAt: string | null): string {
  if (!expiresAt) return '不自动清理'
  const diff = new Date(expiresAt).getTime() - Date.now()
  if (diff <= 0) return '即将清理'
  const days = Math.floor(diff / 86400000)
  if (days >= 1) return `剩余 ${days} 天`
  const hours = Math.max(1, Math.floor(diff / 3600000))
  return `剩余 ${hours} 小时`
}

const itemKey = (item: { entityType: string; id: string }) => `${item.entityType}:${item.id}`

export function TrashPage() {
  const currentBookId = useBookStore((s) => s.currentBookId)
  const [items, setItems] = useState<TrashItem[]>([])
  const [retentionDays, setRetentionDays] = useState(30)
  const [loading, setLoading] = useState(false)
  const [filterType, setFilterType] = useState<'ALL' | TrashEntityType>('ALL')
  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)

  // 恢复冲突（关联对象也在回收站）确认弹窗
  const [conflictState, setConflictState] = useState<{ refs: TrashRef[]; conflicts: TrashRestoreConflict[] } | null>(null)
  // 彻底删除确认弹窗
  const [purgeState, setPurgeState] = useState<{ refs: TrashRef[]; emptyAll?: boolean } | null>(null)

  const load = useCallback(async () => {
    if (!currentBookId) {
      setItems([])
      return
    }
    setLoading(true)
    try {
      const res = await trashApi.list(currentBookId, { type: filterType, keyword: keyword || undefined })
      setItems(res.items)
      setRetentionDays(res.retentionDays)
      setSelected((prev) => {
        const valid = new Set(res.items.map(itemKey))
        return new Set([...prev].filter((k) => valid.has(k)))
      })
    } catch (e) {
      toast.error(errorMessage(e, '加载回收站失败'))
    } finally {
      setLoading(false)
    }
  }, [currentBookId, filterType, keyword])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load()
  }, [load])

  const selectedRefs: TrashRef[] = useMemo(
    () => items.filter((i) => selected.has(itemKey(i))).map((i) => ({ entityType: i.entityType, id: i.id })),
    [items, selected],
  )

  const toggleSelect = (item: TrashItem) => {
    setSelected((prev) => {
      const next = new Set(prev)
      const key = itemKey(item)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const allSelected = items.length > 0 && items.every((i) => selected.has(itemKey(i)))
  const toggleSelectAll = () => {
    setSelected(allSelected ? new Set() : new Set(items.map(itemKey)))
  }

  const handleRestore = async (refs: TrashRef[], cascade = false) => {
    if (!currentBookId || refs.length === 0) return
    setBusy(true)
    try {
      const res = await trashApi.restore(currentBookId, refs, cascade)
      const depText = res.restoredDependencies.length > 0 ? `，并连带恢复关联账户 ${res.restoredDependencies.length} 个` : ''
      toast.success(`已恢复 ${res.restored.length} 项${depText}`)
      setConflictState(null)
      setSelected(new Set())
      await load()
    } catch (e: unknown) {
      const err = e as { status?: number; data?: { conflicts?: TrashRestoreConflict[]; requiresCascade?: boolean } }
      const data = err?.data
      if (err?.status === 409 && data?.requiresCascade && data.conflicts?.length) {
        setConflictState({ refs, conflicts: data.conflicts })
      } else {
        toast.error(errorMessage(e, '恢复失败'))
      }
    } finally {
      setBusy(false)
    }
  }

  const handlePurgeConfirm = async () => {
    if (!currentBookId || !purgeState) return
    setBusy(true)
    try {
      if (purgeState.emptyAll) {
        const res = await trashApi.empty(currentBookId)
        toast.success(`已彻底删除 ${res.purgedCount} 项`)
      } else {
        const res = await trashApi.purge(currentBookId, purgeState.refs)
        toast.success(`已彻底删除 ${res.purged.length} 项`)
      }
      setPurgeState(null)
      setSelected(new Set())
      await load()
    } catch (e) {
      toast.error(errorMessage(e, '彻底删除失败'))
    } finally {
      setBusy(false)
    }
  }

  if (!currentBookId) {
    return (
      <Card className="rounded-2xl">
        <CardContent className="flex flex-col items-center justify-center py-12 text-center gap-2">
          <Trash2 size={40} className="opacity-30" />
          <p className="text-base">请先选择或创建账本</p>
          <p className="text-[13px] text-muted-foreground">回收站按账本隔离，在上方下拉菜单中选择账本</p>
        </CardContent>
      </Card>
    )
  }

  return (
    <div>
      {/* 头部说明与操作 */}
      <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Trash2 size={18} /> 回收站
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            误删的流水、账户、预算、固定收支会保留在回收站中
            {retentionDays > 0 ? `，超过 ${retentionDays} 天将自动彻底删除` : '（不自动清理，需手动清空）'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
            <RefreshCw size={14} className={`mr-1 ${loading ? 'animate-spin' : ''}`} /> 刷新
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="text-destructive hover:text-destructive"
            disabled={busy || items.length === 0}
            onClick={() => setPurgeState({ refs: [], emptyAll: true })}
          >
            <XCircle size={14} className="mr-1" /> 清空回收站
          </Button>
        </div>
      </div>

      {/* 筛选 */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <Tabs value={filterType} onValueChange={(v) => setFilterType(v as typeof filterType)}>
          <TabsList>
            <TabsTrigger value="ALL">全部</TabsTrigger>
            {TRASH_ENTITY_TYPES.map((t) => (
              <TabsTrigger key={t} value={t}>{OPERATION_ENTITY_LABELS[t]}</TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="flex items-center gap-2">
          <Input
            value={keywordInput}
            onChange={(e) => setKeywordInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') setKeyword(keywordInput.trim()) }}
            placeholder="搜索名称/备注/金额"
            className="w-56 h-9"
          />
          <Button size="sm" variant="outline" onClick={() => setKeyword(keywordInput.trim())}>
            <Search size={14} className="mr-1" /> 搜索
          </Button>
        </div>
        {selectedRefs.length > 0 && (
          <div className="flex items-center gap-2 ml-auto">
            <span className="text-xs text-muted-foreground">已选 {selectedRefs.length} 项</span>
            <Button size="sm" disabled={busy} onClick={() => void handleRestore(selectedRefs)}>
              <RotateCcw size={14} className="mr-1" /> 批量恢复
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="text-destructive hover:text-destructive"
              disabled={busy}
              onClick={() => setPurgeState({ refs: selectedRefs })}
            >
              <Trash2 size={14} className="mr-1" /> 批量彻底删除
            </Button>
          </div>
        )}
      </div>

      {/* 列表 */}
      {loading && items.length === 0 ? (
        <Spinner className="py-12" />
      ) : items.length === 0 ? (
        <Card className="rounded-2xl">
          <CardContent className="flex flex-col items-center justify-center py-12 text-center gap-2">
            <Trash2 size={40} className="opacity-30" />
            <p className="text-base">回收站是空的</p>
            <p className="text-[13px] text-muted-foreground">删除的流水、账户、预算、固定收支会出现在这里，可随时恢复</p>
          </CardContent>
        </Card>
      ) : (
        <div className="border rounded-xl overflow-hidden">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <input
                    type="checkbox"
                    aria-label="全选"
                    checked={allSelected}
                    onChange={toggleSelectAll}
                    className="align-middle"
                  />
                </TableHead>
                <TableHead className="w-24">类型</TableHead>
                <TableHead>内容</TableHead>
                <TableHead className="w-40">删除时间</TableHead>
                <TableHead className="w-28">删除人</TableHead>
                <TableHead className="w-28">到期</TableHead>
                <TableHead className="w-44 text-right">操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {items.map((item) => {
                const key = itemKey(item)
                return (
                  <TableRow key={key} data-state={selected.has(key) ? 'selected' : undefined}>
                    <TableCell>
                      <input
                        type="checkbox"
                        aria-label={`选择 ${item.label}`}
                        checked={selected.has(key)}
                        onChange={() => toggleSelect(item)}
                        className="align-middle"
                      />
                    </TableCell>
                    <TableCell>
                      <Badge className={`${TYPE_BADGE_CLASS[item.entityType]} border-transparent`}>
                        {OPERATION_ENTITY_LABELS[item.entityType]}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{item.label}</div>
                      {item.summary && <div className="text-xs text-muted-foreground mt-0.5">{item.summary}</div>}
                    </TableCell>
                    <TableCell className="text-xs text-muted-foreground">{formatDateTime(item.deletedAt)}</TableCell>
                    <TableCell className="text-xs">{item.deletedByName || '-'}</TableCell>
                    <TableCell className="text-xs text-muted-foreground">{remainingText(item.expiresAt)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          onClick={() => void handleRestore([{ entityType: item.entityType, id: item.id }])}
                        >
                          <RotateCcw size={13} className="mr-1" /> 恢复
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-destructive hover:text-destructive"
                          disabled={busy}
                          onClick={() => setPurgeState({ refs: [{ entityType: item.entityType, id: item.id }] })}
                        >
                          <Trash2 size={13} />
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}

      {/* 恢复冲突确认弹窗：关联对象也在回收站，确认后连带恢复 */}
      <Dialog open={!!conflictState} onOpenChange={(open) => { if (!open && !busy) setConflictState(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle size={18} className="text-amber-500" /> 需要连带恢复关联对象
            </DialogTitle>
            <DialogDescription>
              以下关联对象也在回收站中，恢复所选内容将同时恢复它们：
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5 max-h-60 overflow-auto">
            {conflictState?.conflicts.map((c) => (
              <div key={`${c.entityType}:${c.id}`} className="flex items-center justify-between text-sm border rounded-lg px-3 py-2">
                <span>
                  <Badge className="mr-2 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-transparent">
                    {OPERATION_ENTITY_LABELS[c.entityType]}
                  </Badge>
                  {c.label}
                </span>
                <span className="text-xs text-muted-foreground">{c.reason}</span>
              </div>
            ))}
          </div>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setConflictState(null)}>取消</Button>
            <Button
              disabled={busy}
              onClick={() => { if (conflictState) void handleRestore(conflictState.refs, true) }}
            >
              {busy ? '恢复中...' : '连带恢复'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 彻底删除确认弹窗 */}
      <Dialog open={!!purgeState} onOpenChange={(open) => { if (!open && !busy) setPurgeState(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle size={18} className="text-destructive" /> {purgeState?.emptyAll ? '清空回收站' : '彻底删除'}
            </DialogTitle>
            <DialogDescription>
              {purgeState?.emptyAll
                ? `将彻底删除回收站中的全部 ${items.length} 项内容，操作不可恢复，确定继续吗？`
                : `将彻底删除选中的 ${purgeState?.refs.length ?? 0} 项内容，操作不可恢复，确定继续吗？`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPurgeState(null)}>取消</Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => void handlePurgeConfirm()}
            >
              {busy ? '删除中...' : '确认彻底删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
