import { useCallback, useEffect, useState } from 'react'
import { errorMessage } from '@homibook/core'
import cronstrue from 'cronstrue/i18n'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  tasksApi,
  type TaskExecution,
  type TaskStatus,
  type TaskUpcomingRun,
} from '@/api/tasks'
import { ChevronLeft, ChevronRight, Loader2, Play, RefreshCw } from 'lucide-react'

const HISTORY_PAGE_SIZE = 20
const UPCOMING_LIMIT = 20

function cronLabel(cron: string): string {
  try {
    return cronstrue.toString(cron, { locale: 'zh_CN' })
  } catch {
    return cron
  }
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('zh-CN', { hour12: false })
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`
  return `${Math.floor(ms / 60000)} 分 ${Math.round((ms % 60000) / 1000)} 秒`
}

function toStatus(value: string): 'SUCCESS' | 'FAILED' | undefined {
  return value === 'SUCCESS' || value === 'FAILED' ? value : undefined
}

// 定时任务中心（仅管理员可见）：紧凑任务列表 + 全局执行历史（分页/过滤） + 即将执行
export function TaskCenterSettings() {
  const [tasks, setTasks] = useState<TaskStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [runningKey, setRunningKey] = useState('')

  const [history, setHistory] = useState<TaskExecution[]>([])
  const [historyTotal, setHistoryTotal] = useState(0)
  const [historyPage, setHistoryPage] = useState(1)
  const [historyLoading, setHistoryLoading] = useState(true)
  const [filterTask, setFilterTask] = useState('all')
  const [filterStatus, setFilterStatus] = useState('all')

  const [upcoming, setUpcoming] = useState<TaskUpcomingRun[]>([])
  const [upcomingLoading, setUpcomingLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    Promise.all([
      tasksApi.list(),
      tasksApi.executions({ page: 1, pageSize: HISTORY_PAGE_SIZE }),
      tasksApi.upcoming(UPCOMING_LIMIT),
    ])
      .then(([taskRes, histRes, upRes]) => {
        if (cancelled) return
        setTasks(taskRes.tasks)
        setHistory(histRes.items)
        setHistoryTotal(histRes.total)
        setUpcoming(upRes.upcoming)
      })
      .catch((e) => {
        if (!cancelled) setError(errorMessage(e))
      })
      .finally(() => {
        if (cancelled) return
        setLoading(false)
        setHistoryLoading(false)
        setUpcomingLoading(false)
      })
    return () => { cancelled = true }
  }, [])

  const loadHistory = useCallback(async (page: number, taskKey: string, status: string) => {
    setHistoryLoading(true)
    try {
      const res = await tasksApi.executions({
        page,
        pageSize: HISTORY_PAGE_SIZE,
        taskKey: taskKey === 'all' ? undefined : taskKey,
        status: toStatus(status),
      })
      setHistory(res.items)
      setHistoryTotal(res.total)
      setError('')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setHistoryLoading(false)
    }
  }, [])

  const reloadDashboard = async (page: number, taskKey: string, status: string) => {
    const [taskRes, histRes, upRes] = await Promise.all([
      tasksApi.list(),
      tasksApi.executions({
        page,
        pageSize: HISTORY_PAGE_SIZE,
        taskKey: taskKey === 'all' ? undefined : taskKey,
        status: toStatus(status),
      }),
      tasksApi.upcoming(UPCOMING_LIMIT),
    ])
    setTasks(taskRes.tasks)
    setHistory(histRes.items)
    setHistoryTotal(histRes.total)
    setUpcoming(upRes.upcoming)
  }

  const refreshAll = async () => {
    setRefreshing(true)
    setError('')
    try {
      await reloadDashboard(historyPage, filterTask, filterStatus)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setRefreshing(false)
    }
  }

  const handleRun = async (task: TaskStatus) => {
    setRunningKey(task.key)
    setError('')
    try {
      const exec = await tasksApi.run(task.key)
      if (exec?.status === 'FAILED') {
        setError(`${task.name} 执行失败：${exec.error || '未知错误'}`)
      }
      await reloadDashboard(historyPage, filterTask, filterStatus)
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setRunningKey('')
    }
  }

  const handleTaskFilterChange = (value: string) => {
    setFilterTask(value)
    setHistoryPage(1)
    void loadHistory(1, value, filterStatus)
  }

  const handleStatusFilterChange = (value: string) => {
    setFilterStatus(value)
    setHistoryPage(1)
    void loadHistory(1, filterTask, value)
  }

  const handleHistoryPageChange = (page: number) => {
    setHistoryPage(page)
    void loadHistory(page, filterTask, filterStatus)
  }

  const totalPages = Math.max(1, Math.ceil(historyTotal / HISTORY_PAGE_SIZE))
  const taskNameOf = (key: string) => tasks.find((t) => t.key === key)?.name ?? key

  return (
    <div className="rounded-xl border border-border p-5 space-y-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">
          服务端内置定时任务；可手动运行，并查看执行历史与即将执行计划。
        </p>
        <Button variant="outline" size="sm" onClick={() => void refreshAll()} disabled={refreshing || loading}>
          {refreshing ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
          刷新
        </Button>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* 任务列表（紧凑） */}
      {loading ? (
        <p className="text-sm text-muted-foreground py-2">加载中...</p>
      ) : tasks.length === 0 ? (
        <p className="text-sm text-muted-foreground py-2">暂无定时任务</p>
      ) : (
        <div className="space-y-2">
          {tasks.map((task) => {
            const last = task.lastExecution
            const busy = task.running || runningKey === task.key
            return (
              <div
                key={task.key}
                className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium truncate" title={task.description ?? undefined}>
                      {task.name}
                    </span>
                    {task.running && <Badge variant="secondary" className="text-[10px]">运行中</Badge>}
                  </div>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    {cronLabel(task.cron)}
                    {last ? (
                      <>
                        {' · '}最近：
                        <span className={last.status === 'FAILED' ? 'text-destructive' : ''}>
                          {last.status === 'SUCCESS' ? '成功' : '失败'} {formatTime(last.startedAt)}
                        </span>
                        {last.summary ? ` · ${last.summary}` : ''}
                        {last.error ? ` · ${last.error}` : ''}
                      </>
                    ) : (
                      ' · 暂无执行记录'
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void handleRun(task)}
                    disabled={busy || runningKey !== ''}
                  >
                    {runningKey === task.key
                      ? <Loader2 size={13} className="animate-spin" />
                      : <Play size={13} />}
                    立即运行
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 执行历史 */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">执行历史</h3>
          <div className="flex items-center gap-2">
            <Select value={filterTask} onValueChange={handleTaskFilterChange}>
              <SelectTrigger className="h-8 w-[140px] text-xs" aria-label="按任务过滤">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-card border-border">
                <SelectItem value="all">全部任务</SelectItem>
                {tasks.map((task) => (
                  <SelectItem key={task.key} value={task.key}>{task.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select value={filterStatus} onValueChange={handleStatusFilterChange}>
              <SelectTrigger className="h-8 w-[100px] text-xs" aria-label="按结果过滤">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-card border-border">
                <SelectItem value="all">全部结果</SelectItem>
                <SelectItem value="SUCCESS">成功</SelectItem>
                <SelectItem value="FAILED">失败</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {historyLoading ? (
          <p className="text-sm text-muted-foreground py-2">加载中...</p>
        ) : history.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center border border-dashed border-border rounded-lg">
            暂无执行记录
          </p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <div className="min-w-[640px]">
              <div className="grid grid-cols-[130px_minmax(0,1fr)_64px_68px_minmax(0,1.6fr)] gap-2 border-b border-border bg-muted/50 px-3 py-2 text-[11px] text-muted-foreground">
                <span>时间</span>
                <span>任务</span>
                <span>结果</span>
                <span>耗时</span>
                <span>摘要 / 错误</span>
              </div>
              {history.map((h) => (
                <div
                  key={h.id}
                  className="grid grid-cols-[130px_minmax(0,1fr)_64px_68px_minmax(0,1.6fr)] items-start gap-2 border-b border-border/60 px-3 py-2 text-xs last:border-b-0"
                >
                  <span className="whitespace-nowrap text-muted-foreground">{formatTime(h.startedAt)}</span>
                  <span className="truncate" title={h.taskKey}>
                    {taskNameOf(h.taskKey)}
                    <span className="ml-1 text-[10px] text-muted-foreground">
                      {h.trigger === 'MANUAL' ? '手动' : '定时'}
                    </span>
                  </span>
                  <Badge
                    variant={h.status === 'SUCCESS' ? 'default' : 'destructive'}
                    className="w-fit text-[10px] px-1.5 py-0"
                  >
                    {h.status === 'SUCCESS' ? '成功' : '失败'}
                  </Badge>
                  <span className="text-muted-foreground tabular-nums">{formatDuration(h.durationMs)}</span>
                  <span className={h.error ? 'text-destructive break-words' : 'break-words'}>
                    {h.error || h.summary || '—'}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>共 {historyTotal} 条</span>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="outline"
              className="h-7 w-7 p-0"
              aria-label="上一页"
              disabled={historyPage <= 1 || historyLoading}
              onClick={() => handleHistoryPageChange(historyPage - 1)}
            >
              <ChevronLeft size={14} />
            </Button>
            <span>第 {historyPage} / {totalPages} 页</span>
            <Button
              size="sm"
              variant="outline"
              className="h-7 w-7 p-0"
              aria-label="下一页"
              disabled={historyPage >= totalPages || historyLoading}
              onClick={() => handleHistoryPageChange(historyPage + 1)}
            >
              <ChevronRight size={14} />
            </Button>
          </div>
        </div>
      </section>

      {/* 即将执行 */}
      <section className="space-y-3">
        <h3 className="text-sm font-semibold">
          即将执行
          <span className="ml-1.5 text-xs font-normal text-muted-foreground">
            （未来 {UPCOMING_LIMIT} 次实际执行）
          </span>
        </h3>
        {upcomingLoading ? (
          <p className="text-sm text-muted-foreground py-2">加载中...</p>
        ) : upcoming.length === 0 ? (
          <p className="text-sm text-muted-foreground py-4 text-center border border-dashed border-border rounded-lg">
            暂无即将执行的任务
          </p>
        ) : (
          <div className="grid gap-1.5 sm:grid-cols-2">
            {upcoming.map((u, idx) => (
              <div
                key={`${u.taskKey}-${u.at}-${idx}`}
                className="flex items-center gap-3 rounded-lg border border-border/60 px-3 py-2 text-xs"
              >
                <span className="whitespace-nowrap text-muted-foreground tabular-nums">
                  {formatTime(u.at)}
                </span>
                <span className="truncate" title={u.label ? `${u.taskName} · ${u.label}` : u.taskName}>
                  {u.label ? `${u.taskName} · ${u.label}` : u.taskName}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  )
}
