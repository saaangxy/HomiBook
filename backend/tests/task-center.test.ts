import { describe, expect, it } from 'vitest'
import {
  cleanupExpiredTaskExecutions,
  createTaskCenter,
  type CronSchedulerLike,
  type TaskPrisma,
} from '../src/services/task-center.js'

interface FakeStore {
  executions: any[]
  seq: number
}

function createFakeClient(): { client: TaskPrisma; store: FakeStore } {
  const store: FakeStore = { executions: [], seq: 0 }

  const matches = (e: any, where?: any) => {
    if (!where) return true
    if (where.taskKey && e.taskKey !== where.taskKey) return false
    if (where.status && e.status !== where.status) return false
    if (where.createdAt?.lt && !(e.createdAt.getTime() < where.createdAt.lt.getTime())) return false
    return true
  }

  const sortedDesc = () => [...store.executions]
    .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime())

  const client = {
    taskExecution: {
      create: async ({ data }: any) => {
        const row = {
          ...data,
          id: `exec-${++store.seq}`,
          createdAt: new Date(data.finishedAt),
        }
        store.executions.push(row)
        return row
      },
      findFirst: async ({ where, orderBy }: any) => {
        const rows = store.executions
          .filter((e) => matches(e, where))
          .sort((a, b) => (orderBy?.startedAt === 'desc'
            ? b.startedAt.getTime() - a.startedAt.getTime()
            : a.startedAt.getTime() - b.startedAt.getTime()))
        return rows[0] ?? null
      },
      findMany: async ({ where, take, skip }: any) => {
        const rows = sortedDesc().filter((e) => matches(e, where))
        const start = typeof skip === 'number' ? skip : 0
        return typeof take === 'number' ? rows.slice(start, start + take) : rows.slice(start)
      },
      count: async ({ where }: any) => store.executions.filter((e) => matches(e, where)).length,
      deleteMany: async ({ where }: any) => {
        const cutoff: Date | undefined = where?.createdAt?.lt
        if (!cutoff) return { count: 0 }
        const before = store.executions.length
        store.executions = store.executions.filter((e) => e.createdAt.getTime() >= cutoff.getTime())
        return { count: before - store.executions.length }
      },
    },
  } as unknown as TaskPrisma

  return { client, store }
}

function makeCenter(client: TaskPrisma, nowFn: () => Date) {
  const logs: unknown[] = []
  const center = createTaskCenter({
    client,
    now: nowFn,
    log: (msg, err) => { logs.push([msg, err]) },
  })
  return { center, logs }
}

const MINUTE = 60_000

describe('任务中心：调度与执行记录', () => {
  it('到点触发任务，recordsHistory=false 的任务不写执行记录', async () => {
    const { client, store } = createFakeClient()
    let current = new Date('2026-12-21T10:00:00')
    const { center } = makeCenter(client, () => current)
    let aCalls = 0
    let bCalls = 0
    center.register({
      key: 'task.a', name: 'A', group: 'test', cron: '* * * * *',
      handler: () => { aCalls++; return { summary: 'A 完成', recordsHistory: true } },
    })
    center.register({
      key: 'task.b', name: 'B', group: 'test', cron: '* * * * *',
      handler: () => { bCalls++; return { summary: '无动作', recordsHistory: false } },
    })

    await center.tick(current)
    expect(aCalls).toBe(0)
    expect(bCalls).toBe(0)

    current = new Date(current.getTime() + MINUTE)
    await center.tick(current)
    expect(aCalls).toBe(1)
    expect(bCalls).toBe(1)
    expect(store.executions).toHaveLength(1)
    expect(store.executions[0]).toMatchObject({
      taskKey: 'task.a',
      trigger: 'SCHEDULE',
      status: 'SUCCESS',
      summary: 'A 完成',
    })

    // 同一时刻再次 tick 不应重复触发
    await center.tick(current)
    expect(aCalls).toBe(1)
  })

  it('手动运行即使无业务动作也写入执行记录', async () => {
    const { client, store } = createFakeClient()
    const current = new Date('2026-12-21T10:00:00')
    const { center } = makeCenter(client, () => current)
    center.register({
      key: 'task.noop', name: '空任务', group: 'test', cron: '0 3 * * *',
      handler: () => ({ recordsHistory: false }),
    })

    const record = await center.runTask('task.noop')
    expect(record).toMatchObject({
      taskKey: 'task.noop',
      trigger: 'MANUAL',
      status: 'SUCCESS',
      summary: '执行完成（无待处理项）',
    })
    expect(store.executions).toHaveLength(1)
  })

  it('任务失败时记录 FAILED，且不影响其他任务', async () => {
    const { client, store } = createFakeClient()
    let current = new Date('2026-12-21T10:00:00')
    const { center } = makeCenter(client, () => current)
    center.register({
      key: 'task.bad', name: '失败任务', group: 'test', cron: '* * * * *',
      handler: () => { throw new Error('boom') },
    })
    center.register({
      key: 'task.good', name: '正常任务', group: 'test', cron: '* * * * *',
      handler: () => ({ summary: 'ok', recordsHistory: true }),
    })

    await center.tick(current)
    current = new Date(current.getTime() + MINUTE)
    await center.tick(current)

    const bad = store.executions.find((e) => e.taskKey === 'task.bad')
    const good = store.executions.find((e) => e.taskKey === 'task.good')
    expect(bad).toMatchObject({ status: 'FAILED', error: 'boom', trigger: 'SCHEDULE' })
    expect(good).toMatchObject({ status: 'SUCCESS', summary: 'ok' })
  })
})

describe('任务中心：单飞与启停', () => {
  it('同一任务运行中再次手动触发返回 409，定时触发跳过', async () => {
    const { client, store } = createFakeClient()
    let current = new Date('2026-12-21T10:00:00')
    const { center } = makeCenter(client, () => current)
    let release: () => void = () => {}
    let markStarted: () => void = () => {}
    let calls = 0
    const gate = new Promise<void>((resolve) => { release = resolve })
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    center.register({
      key: 'task.slow', name: '慢任务', group: 'test', cron: '* * * * *',
      handler: async () => {
        calls++
        markStarted()
        await gate
        return { summary: '完成', recordsHistory: true }
      },
    })

    await center.tick(current)
    current = new Date(current.getTime() + MINUTE)
    const dueTick = center.tick(current)
    await started

    await expect(center.runTask('task.slow')).rejects.toMatchObject({ statusCode: 409 })
    // 运行中定时 tick 不会再次调用 handler
    current = new Date(current.getTime() + MINUTE)
    await center.tick(current)
    expect(calls).toBe(1)

    release()
    await dueTick
    expect(store.executions.filter((e) => e.taskKey === 'task.slow')).toHaveLength(1)
  })

  it('内置任务固定启用；未知任务返回 404', async () => {
    const { client } = createFakeClient()
    const current = new Date('2026-12-21T10:00:00')
    const { center } = makeCenter(client, () => current)
    center.register({
      key: 'task.a', name: 'A', group: 'test', cron: '* * * * *',
      handler: () => ({ recordsHistory: true }),
    })

    const snapshot = (await center.listTasks(current)).find((t) => t.key === 'task.a')
    expect(snapshot?.enabled).toBe(true)

    await expect(center.runTask('missing')).rejects.toMatchObject({ statusCode: 404 })
    await expect(center.listExecutions('missing')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('start 使用统一分钟 tick 并可用 stop 停止', () => {
    const { client } = createFakeClient()
    const { center } = makeCenter(client, () => new Date('2026-12-21T10:00:00'))
    const scheduled: Array<{ expr: string; fn: () => void; stopped: boolean }> = []
    const cronLib: CronSchedulerLike = {
      schedule(expr, fn) {
        const entry = { expr, fn, stopped: false }
        scheduled.push(entry)
        return { stop: () => { entry.stopped = true } }
      },
    }
    center.register({ key: 'task.a', name: 'A', group: 'test', cron: '* * * * *', handler: () => {} })
    center.start(cronLib, new Date('2026-12-21T10:00:00'))
    center.start(cronLib, new Date('2026-12-21T10:00:00'))
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0].expr).toBe('* * * * *')
    center.stop()
    expect(scheduled[0].stopped).toBe(true)
  })
})

describe('任务中心：状态查询', () => {
  it('listTasks 返回上次执行与下次运行时间，listExecutions 倒序并限制条数', async () => {
    const { client } = createFakeClient()
    let current = new Date('2026-12-21T10:00:00')
    const { center } = makeCenter(client, () => current)
    let calls = 0
    center.register({
      key: 'task.a', name: 'A', description: '描述', group: 'test', cron: '* * * * *',
      handler: () => {
        calls++
        return { summary: `第 ${calls} 次`, recordsHistory: true }
      },
    })

    await center.tick(current)
    for (let i = 0; i < 3; i++) {
      current = new Date(current.getTime() + MINUTE)
      await center.tick(current)
    }

    const tasks = await center.listTasks(current)
    expect(tasks).toHaveLength(1)
    expect(tasks[0]).toMatchObject({
      key: 'task.a', name: 'A', description: '描述', enabled: true, running: false,
    })
    expect(tasks[0].nextRunAt).toBe(new Date(current.getTime() + MINUTE).toISOString())
    expect(tasks[0].lastExecution?.summary).toBe('第 3 次')

    const all = await center.listExecutions('task.a', 10)
    expect(all).toHaveLength(3)
    expect(all[0].summary).toBe('第 3 次')
    expect(all[2].summary).toBe('第 1 次')

    const limited = await center.listExecutions('task.a', 2)
    expect(limited).toHaveLength(2)
  })

  it('全局执行历史支持分页与按任务/结果过滤', async () => {
    const { client } = createFakeClient()
    let current = new Date('2026-12-21T10:00:00')
    const { center } = makeCenter(client, () => current)
    center.register({
      key: 'task.ok', name: '成功任务', group: 'test', cron: '0 3 * * *',
      handler: () => ({ summary: '成功', recordsHistory: true }),
    })
    center.register({
      key: 'task.bad', name: '失败任务', group: 'test', cron: '0 3 * * *',
      handler: () => { throw new Error('boom') },
    })

    for (let i = 0; i < 3; i++) {
      await center.runTask('task.ok')
      current = new Date(current.getTime() + MINUTE)
      await center.runTask('task.bad')
      current = new Date(current.getTime() + MINUTE)
    }

    const page1 = await center.listAllExecutions({ page: 1, pageSize: 2 })
    expect(page1.total).toBe(6)
    expect(page1.items).toHaveLength(2)
    expect(page1.page).toBe(1)
    expect(page1.pageSize).toBe(2)
    expect(page1.items[0].taskKey).toBe('task.bad')

    const page2 = await center.listAllExecutions({ page: 2, pageSize: 2 })
    expect(page2.items).toHaveLength(2)
    expect(new Date(page2.items[0].startedAt).getTime()).toBeLessThan(new Date(page1.items[1].startedAt).getTime())

    const failed = await center.listAllExecutions({ page: 1, pageSize: 20, status: 'FAILED' })
    expect(failed.total).toBe(3)
    expect(failed.items.every((item) => item.status === 'FAILED')).toBe(true)

    const onlyOk = await center.listAllExecutions({ page: 1, pageSize: 20, taskKey: 'task.ok' })
    expect(onlyOk.total).toBe(3)
    expect(onlyOk.items.every((item) => item.taskKey === 'task.ok')).toBe(true)
  })
})

describe('任务中心：即将执行与历史清理', () => {
  it('即将执行按实际执行来源合并排序，过滤空检查任务', async () => {
    const { client, store } = createFakeClient()
    const current = new Date('2026-12-21T10:00:00')
    const { center } = makeCenter(client, () => current)

    // 每小时的检查任务为空（无实际工作）→ 不进入列表
    center.register({
      key: 'task.check', name: '检查任务', group: 'test', cron: '* * * * *',
      handler: () => {},
      upcoming: () => [],
    })
    // 每天 03:00 的实际任务，按 cron 展开
    center.register({
      key: 'task.daily', name: '每日任务', group: 'test', cron: '0 3 * * *',
      handler: () => {},
    })
    // 自定义实际执行时间
    center.register({
      key: 'task.custom', name: '自定义任务', group: 'test', cron: '0 0 1 1 *',
      handler: () => {},
      upcoming: ({ now }) => [
        { at: new Date(now.getTime() + 30 * MINUTE), label: '明细 A' },
        { at: new Date(now.getTime() + 60 * MINUTE) },
      ],
    })

    const upcoming = await center.getUpcoming(4, current)
    expect(upcoming).toHaveLength(4)
    expect(upcoming.map((u) => u.taskKey)).toEqual(['task.custom', 'task.custom', 'task.daily', 'task.daily'])
    expect(upcoming[0]).toMatchObject({ label: '明细 A' })
    expect(new Date(upcoming[2].at).getTime()).toBe(new Date(2026, 11, 22, 3, 0, 0).getTime())
    expect(new Date(upcoming[3].at).getTime()).toBe(new Date(2026, 11, 23, 3, 0, 0).getTime())

    const more = await center.getUpcoming(10, current)
    expect(more).toHaveLength(10)
    expect(more.some((u) => u.taskKey === 'task.check')).toBe(false)
    expect(more.every((u, i) => i === 0 || new Date(u.at).getTime() >= new Date(more[i - 1].at).getTime())).toBe(true)
    expect(store.executions).toHaveLength(0)
  })

  it('清理任务执行历史只保留最近 7 天', async () => {
    const { client, store } = createFakeClient()
    const now = new Date('2026-12-21T10:00:00')
    const makeRow = (id: string, createdAt: Date) => ({
      id, taskKey: 'task.a', trigger: 'SCHEDULE', status: 'SUCCESS',
      summary: null, error: null, startedAt: createdAt, finishedAt: createdAt,
      durationMs: 1, createdAt,
    })
    store.executions.push(
      makeRow('old-8d', new Date(now.getTime() - 8 * 86400000)),
      makeRow('old-7d-1h', new Date(now.getTime() - 7 * 86400000 - 3600000)),
      makeRow('fresh', new Date(now.getTime() - 6 * 86400000)),
    )

    const deleted = await cleanupExpiredTaskExecutions(client, now)
    expect(deleted).toBe(2)
    expect(store.executions.map((e) => e.id)).toEqual(['fresh'])
  })
})
