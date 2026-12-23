import { CronExpressionParser } from 'cron-parser'

import { dateTimeKey } from '../lib/date-time.js'

export type TaskTrigger = 'SCHEDULE' | 'MANUAL'
export type TaskRunStatus = 'SUCCESS' | 'FAILED'

/** 任务执行结果：summary 展示摘要；recordsHistory=false 表示本次无需记录（分钟级 tick 无业务动作） */
export interface TaskOutcome {
  summary?: string
  recordsHistory?: boolean
}

export interface TaskUpcomingContext {
  client: TaskPrisma
  now: Date
  limit: number
}

export interface TaskUpcomingSource {
  at: Date
  /** 可选明细文案（如固定收支名称、备份档位） */
  label?: string
}

export interface TaskUpcomingRun {
  at: string
  taskKey: string
  taskName: string
  label: string | null
}

export interface TaskDef {
  key: string
  name: string
  description?: string
  group: string
  /** 5 段 cron 表达式，按服务器本地时区 */
  cron: string
  handler: (ctx: TaskContext) => Promise<TaskOutcome | void> | TaskOutcome | void
  /**
   * 该任务实际会执行业务动作的未来触发时间（用于「即将执行」列表）。
   * 不提供时按 cron 展开；提供后可过滤掉仅做检查的 tick（无实际工作时不返回）。
   */
  upcoming?: (ctx: TaskUpcomingContext) => Promise<TaskUpcomingSource[]> | TaskUpcomingSource[]
}

export interface TaskContext {
  client: TaskPrisma
  now: Date
  trigger: TaskTrigger
}

export interface CronSchedulerLike {
  schedule(cronExpression: string, fn: () => void): { stop(): void }
}

export interface TaskPrisma {
  taskExecution: {
    create(args: any): Promise<any>
    findFirst(args: any): Promise<any>
    findMany(args: any): Promise<any[]>
    count(args: any): Promise<number>
    deleteMany(args: any): Promise<{ count: number }>
  }
}

export interface TaskExecutionView {
  id: string
  taskKey: string
  trigger: TaskTrigger
  status: TaskRunStatus
  summary: string | null
  error: string | null
  startedAt: string
  finishedAt: string
  durationMs: number
  createdAt: string
}

export interface TaskSnapshot {
  key: string
  name: string
  description: string | null
  group: string
  cron: string
  enabled: boolean
  running: boolean
  nextRunAt: string | null
  lastExecution: TaskExecutionView | null
}

export interface TaskCenterOptions {
  client: TaskPrisma
  now?: () => Date
  log?: (message: string, error?: unknown) => void
}

export interface ExecutionQuery {
  page: number
  pageSize: number
  taskKey?: string
  status?: TaskRunStatus
}

export interface TaskExecutionPage {
  items: TaskExecutionView[]
  total: number
  page: number
  pageSize: number
}

export interface TaskCenter {
  register(def: TaskDef): void
  start(cronLib: CronSchedulerLike, at?: Date): void
  stop(): void
  /** 检查所有到期任务并并发触发；返回 Promise 便于测试等待完成 */
  tick(at?: Date): Promise<void>
  runTask(key: string, trigger?: TaskTrigger): Promise<TaskExecutionView | null>
  listTasks(at?: Date): Promise<TaskSnapshot[]>
  listExecutions(key: string, limit?: number): Promise<TaskExecutionView[]>
  listAllExecutions(query: ExecutionQuery): Promise<TaskExecutionPage>
  getUpcoming(limit?: number, at?: Date): Promise<TaskUpcomingRun[]>
}

export const TASK_CENTER_MINUTE_CRON = '* * * * *'
/** 任务执行历史默认保留天数（实际由通用设置「日志保留」统一配置） */
export const TASK_HISTORY_RETENTION_DAYS = 7

/** 清理过期的任务执行历史，返回删除条数 */
export async function cleanupExpiredTaskExecutions(
  client: TaskPrisma,
  now: Date = new Date(),
  retentionDays: number = TASK_HISTORY_RETENTION_DAYS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 86400000)
  const result = await client.taskExecution.deleteMany({ where: { createdAt: { lt: cutoff } } })
  return result?.count ?? 0
}

/** 从 from 之后按 cron 展开 limit 次触发时间（from 本身不算） */
export function expandCronOccurrences(cron: string, from: Date, limit: number): Date[] {
  const out: Date[] = []
  if (limit <= 0) return out
  try {
    const interval = CronExpressionParser.parse(cron, { currentDate: from })
    while (out.length < limit) {
      out.push(interval.next().toDate())
    }
  } catch {
    return out
  }
  return out
}

function computeNextRun(cron: string, from: Date): Date | null {
  try {
    return CronExpressionParser.parse(cron, { currentDate: from }).next().toDate()
  } catch {
    return null
  }
}

function toExecutionView(row: any): TaskExecutionView {
  return {
    id: row.id,
    taskKey: row.taskKey,
    trigger: row.trigger,
    status: row.status,
    summary: row.summary ?? null,
    error: row.error ?? null,
    startedAt: dateTimeKey(row.startedAt),
    finishedAt: dateTimeKey(row.finishedAt),
    durationMs: row.durationMs,
    createdAt: dateTimeKey(row.createdAt),
  }
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/**
 * 轻量任务中心（单进程）：
 * - 统一分钟 tick 调度各任务 cron
 * - 每个任务单飞（同一任务不会重叠执行）
 * - 任务间错误隔离；执行结果持久化到 TaskExecution
 * - 内置任务固定启用，管理员可手动执行
 */
export function createTaskCenter(options: TaskCenterOptions): TaskCenter {
  const { client } = options
  const now = options.now ?? (() => new Date())
  const log = options.log ?? ((message: string, error?: unknown) => {
    if (error !== undefined) console.error(message, error)
    else console.log(message)
  })

  const tasks = new Map<string, TaskDef>()
  const states = new Map<string, { running: boolean; nextRunAt: Date | null; lastCheckedAt: Date | null }>()
  let timer: { stop(): void } | null = null

  const getState = (key: string) => {
    let state = states.get(key)
    if (!state) {
      state = { running: false, nextRunAt: null, lastCheckedAt: null }
      states.set(key, state)
    }
    return state
  }

  const requireTask = (key: string) => {
    const def = tasks.get(key)
    if (!def) throw Object.assign(new Error(`任务不存在: ${key}`), { statusCode: 404 })
    return def
  }

  async function persistExecution(data: {
    taskKey: string
    trigger: TaskTrigger
    status: TaskRunStatus
    summary: string | null
    error: string | null
    startedAt: Date
    finishedAt: Date
    durationMs: number
  }): Promise<TaskExecutionView | null> {
    try {
      const created = await client.taskExecution.create({ data })
      return toExecutionView(created)
    } catch (e) {
      log(`[TaskCenter] 写入执行记录失败: ${data.taskKey}`, e)
      return null
    }
  }

  async function executeTask(def: TaskDef, trigger: TaskTrigger, at: Date): Promise<TaskExecutionView | null> {
    const state = getState(def.key)
    if (state.running) {
      if (trigger === 'MANUAL') {
        throw Object.assign(new Error('任务正在执行中，请稍后再试'), { statusCode: 409 })
      }
      return null
    }
    state.running = true
    const startedAt = now()
    try {
      const outcome: TaskOutcome = (await def.handler({ client, now: at, trigger })) ?? {}
      const finishedAt = now()
      const shouldRecord = trigger === 'MANUAL' || outcome.recordsHistory !== false
      if (!shouldRecord) return null
      const summary = outcome.summary ?? (trigger === 'MANUAL' ? '执行完成（无待处理项）' : null)
      return await persistExecution({
        taskKey: def.key,
        trigger,
        status: 'SUCCESS',
        summary,
        error: null,
        startedAt,
        finishedAt,
        durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
      })
    } catch (e) {
      const finishedAt = now()
      log(`[TaskCenter] 任务执行失败: ${def.key}`, e)
      return await persistExecution({
        taskKey: def.key,
        trigger,
        status: 'FAILED',
        summary: null,
        error: errorText(e),
        startedAt,
        finishedAt,
        durationMs: Math.max(0, finishedAt.getTime() - startedAt.getTime()),
      })
    } finally {
      state.running = false
    }
  }

  async function tick(at: Date = now()): Promise<void> {
    const pending: Promise<TaskExecutionView | null>[] = []
    for (const def of tasks.values()) {
      const state = getState(def.key)
      state.lastCheckedAt = at
      const dueAt = state.nextRunAt ?? computeNextRun(def.cron, at)
      state.nextRunAt = dueAt
      if (dueAt === null || at.getTime() < dueAt.getTime()) continue
      state.nextRunAt = computeNextRun(def.cron, at)
      if (state.running) continue
      pending.push(executeTask(def, 'SCHEDULE', at))
    }
    if (pending.length > 0) await Promise.allSettled(pending)
  }

  return {
    register(def: TaskDef) {
      tasks.set(def.key, def)
      getState(def.key)
    },

    start(cronLib: CronSchedulerLike, at: Date = now()) {
      if (timer) return
      for (const def of tasks.values()) {
        const state = getState(def.key)
        state.nextRunAt = computeNextRun(def.cron, at)
      }
      timer = cronLib.schedule(TASK_CENTER_MINUTE_CRON, () => {
        void tick()
      })
    },

    stop() {
      timer?.stop()
      timer = null
    },

    tick,

    async runTask(key: string, trigger: TaskTrigger = 'MANUAL') {
      const def = requireTask(key)
      const state = getState(key)
      if (state.running) {
        throw Object.assign(new Error('任务正在执行中，请稍后再试'), { statusCode: 409 })
      }
      return executeTask(def, trigger, now())
    },

    async listTasks(at: Date = now()): Promise<TaskSnapshot[]> {
      const result: TaskSnapshot[] = []
      for (const def of tasks.values()) {
        const state = getState(def.key)
        const last = typeof client.taskExecution.findFirst === 'function'
          ? await client.taskExecution.findFirst({
            where: { taskKey: def.key },
            orderBy: { startedAt: 'desc' },
          })
          : null
        const next = state.nextRunAt ?? computeNextRun(def.cron, at)
        result.push({
          key: def.key,
          name: def.name,
          description: def.description ?? null,
          group: def.group,
          cron: def.cron,
          enabled: true,
          running: state.running,
          nextRunAt: next ? dateTimeKey(next) : null,
          lastExecution: last ? toExecutionView(last) : null,
        })
      }
      return result
    },

    async listExecutions(key: string, limit = 20): Promise<TaskExecutionView[]> {
      requireTask(key)
      const safeLimit = Math.min(100, Math.max(1, limit))
      if (typeof client.taskExecution.findMany !== 'function') return []
      const rows = await client.taskExecution.findMany({
        where: { taskKey: key },
        orderBy: { startedAt: 'desc' },
        take: safeLimit,
      })
      return rows.map(toExecutionView)
    },

    async listAllExecutions(query: ExecutionQuery): Promise<TaskExecutionPage> {
      const page = Math.max(1, Math.floor(query.page || 1))
      const pageSize = Math.min(100, Math.max(1, Math.floor(query.pageSize || 20)))
      const where: Record<string, unknown> = {}
      if (query.taskKey) where.taskKey = query.taskKey
      if (query.status) where.status = query.status
      const [rows, total] = await Promise.all([
        client.taskExecution.findMany({
          where,
          orderBy: { startedAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        typeof client.taskExecution.count === 'function'
          ? client.taskExecution.count({ where })
          : Promise.resolve(0),
      ])
      return {
        items: rows.map(toExecutionView),
        total,
        page,
        pageSize,
      }
    },

    async getUpcoming(limit = 20, at: Date = now()): Promise<TaskUpcomingRun[]> {
      const safeLimit = Math.min(50, Math.max(1, limit))
      const all: Array<{ at: Date; taskKey: string; taskName: string; label: string | null }> = []
      for (const def of tasks.values()) {
        let sources: TaskUpcomingSource[] = []
        try {
          if (def.upcoming) {
            sources = await def.upcoming({ client, now: at, limit: safeLimit })
          } else {
            sources = expandCronOccurrences(def.cron, at, safeLimit).map((date) => ({ at: date }))
          }
        } catch (e) {
          log(`[TaskCenter] 计算即将执行失败: ${def.key}`, e)
          continue
        }
        for (const source of sources) {
          const date = new Date(source.at)
          if (Number.isNaN(date.getTime())) continue
          all.push({
            at: date,
            taskKey: def.key,
            taskName: def.name,
            label: source.label ?? null,
          })
        }
      }
      all.sort((a, b) => a.at.getTime() - b.at.getTime())
      return all.slice(0, safeLimit).map((item) => ({
        at: dateTimeKey(item.at),
        taskKey: item.taskKey,
        taskName: item.taskName,
        label: item.label,
      }))
    },
  }
}
