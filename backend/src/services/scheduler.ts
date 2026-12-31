import cron from 'node-cron'
import { prisma } from '../app.js'
import { BACKUP_SCHEDULES } from '@homibook/core'
import { cleanupExpiredAuditLogs, getLogRetentionDays } from './ai/audit.js'
import { purgeExpiredTrash } from './trash.js'
import { getRequestContext, runWithContext } from '../lib/request-context.js'
import { ALL_BACKUP_MODULES, cleanupAfterScheduledBackup, createSnapshot } from './backup/snapshot.js'
import { syncHolidays } from './holiday-sync.js'
import {
  cleanupEmptyChatSessions,
  cleanupExpiredShareCodes,
  type DataCleanupClient,
} from './data-cleanup.js'
import { computeNextRunAt, ensureBackupDir, readBackupSettings, updateBackupSchedule } from './backup/store.js'
import {
  cleanupExpiredTaskExecutions,
  createTaskCenter,
  expandCronOccurrences,
  type TaskCenter,
  type TaskOutcome,
  type TaskPrisma,
  type TaskUpcomingContext,
  type TaskUpcomingSource,
} from './task-center.js'
import {
  computeNextTrigger,
  getNextOccurrences,
  loadHolidayMap,
} from './recurring-schedule.js'
import { runRecurringTick as runRecurringTickEngine, scheduleInputOf } from './recurring-engine.js'
import { dateTimeKey } from '../lib/date-time.js'

interface CronLike {
  schedule(cronExpression: string, fn: () => void): { stop(): void }
}

let taskCenter: TaskCenter | null = null

/** 固定收支：仅列出有实际待生成条目的未来时间（过滤掉每分钟空检查的 tick） */
async function getUpcomingRecurring(ctx: TaskUpcomingContext): Promise<TaskUpcomingSource[]> {
  const client = ctx.client as any
  const list = await client.recurringTransaction.findMany({ where: { active: true } })
  const holidays = await loadHolidayMap(client)
  const runs: TaskUpcomingSource[] = []
  for (const rt of list) {
    const input = scheduleInputOf(rt)
    const stored = rt.nextGenerateAt ? new Date(rt.nextGenerateAt) : null
    const first = stored && !Number.isNaN(stored.getTime()) && stored.getTime() >= ctx.now.getTime()
      ? stored
      : computeNextTrigger(input, ctx.now, holidays)
    if (!first) continue
    const dates = [first, ...getNextOccurrences(input, first, Math.max(0, ctx.limit - 1), holidays)]
    for (const date of dates.slice(0, ctx.limit)) {
      runs.push({ at: date, label: rt.name || '固定收支' })
    }
  }
  return runs
}

/** 自动备份：仅列出已启用备份档位的实际执行时间 */
function getUpcomingBackup(ctx: TaskUpcomingContext): TaskUpcomingSource[] {
  let settings
  try {
    settings = readBackupSettings()
  } catch {
    return []
  }
  const runs: TaskUpcomingSource[] = []
  for (const preset of BACKUP_SCHEDULES) {
    const state = settings.schedules[preset.key]
    if (!state.enabled) continue
    let first = state.nextRunAt ? new Date(state.nextRunAt) : null
    if (!first || Number.isNaN(first.getTime()) || first.getTime() < ctx.now.getTime()) {
      first = computeNextRunAt(preset.cron, ctx.now)
    }
    if (!first) continue
    const dates = [first, ...expandCronOccurrences(preset.cron, first, Math.max(0, ctx.limit - 1))]
    for (const date of dates.slice(0, ctx.limit)) {
      runs.push({ at: date, label: `${preset.label}定时备份` })
    }
  }
  return runs
}

/** 注册默认任务中心（当前 3 个内置定时任务，后续新任务在此注册） */
function registerDefaultTasks(center: TaskCenter) {
  center.register({
    key: 'recurring.generate',
    name: '固定收支生成',
    description: '每分钟检查并生成到期的固定收支/贷款流水（单条隔离，失败自动重试）',
    group: 'recurring',
    cron: '* * * * *',
    handler: (ctx) => runRecurringTick(ctx.client),
    upcoming: getUpcomingRecurring,
  })
  center.register({
    key: 'backup.auto',
    name: '自动备份',
    description: '每天 03:00 检查每天/每周/每月定时备份是否到点',
    group: 'backup',
    cron: '0 3 * * *',
    handler: () => tickAutoBackup(),
    upcoming: getUpcomingBackup,
  })
  center.register({
    key: 'audit.cleanup',
    name: '历史记录清理',
    description: '每天 03:00 清理过期审计日志、操作日志与定时任务执行历史（按通用设置日志保留天数）',
    group: 'maintenance',
    cron: '0 3 * * *',
    handler: (ctx) => runHistoryCleanup(ctx.client),
  })
  center.register({
    key: 'trash.cleanup',
    name: '回收站过期清理',
    description: '每天 03:30 彻底删除超过保留期的回收站条目（按通用设置回收站保留天数，0 不清理）',
    group: 'maintenance',
    cron: '30 3 * * *',
    handler: () => runTrashCleanup(),
  })
  center.register({
    key: 'holiday.sync',
    name: '节假日同步',
    description: '每月 1 日 04:00 同步当前年份前后一年的节假日/调休数据',
    group: 'maintenance',
    cron: '0 4 1 * *',
    handler: async () => {
      const result = await syncHolidays()
      return { summary: `同步节假日 ${result.imported} 条`, recordsHistory: true }
    },
  })
  center.register({
    key: 'data.cleanup',
    name: '过期数据清理',
    description: '每天 04:00 清理过期分享码与超过 7 天无消息的空会话',
    group: 'maintenance',
    cron: '0 4 * * *',
    handler: async (ctx) => {
      const client = ctx.client as unknown as DataCleanupClient
      const now = new Date()
      const codes = await cleanupExpiredShareCodes(client, now)
      const sessions = await cleanupEmptyChatSessions(client, now)
      return { summary: `清理过期分享码 ${codes} 条、空会话 ${sessions} 条`, recordsHistory: true }
    },
  })
}

/** 获取任务中心单例（路由查询/手动执行与调度器共用） */
export function getTaskCenter(): TaskCenter {
  if (!taskCenter) {
    taskCenter = createTaskCenter({ client: prisma as unknown as TaskPrisma })
    registerDefaultTasks(taskCenter)
  }
  return taskCenter
}

/** 固定收支 tick：处理到期条目与失败重试（单条隔离） */
export async function runRecurringTick(client: any = prisma, now?: Date): Promise<TaskOutcome> {
  // A7 操作日志：定时生成的流水来源记为「自动记账」（手动触发任务中心时保留当前操作人）
  const base = getRequestContext() ?? {}
  const ctx = { ...base, actorId: base.actorId ?? 'system', actorName: base.actorName ?? '系统', source: 'AUTO' as const }
  const stats = await runWithContext(ctx, () => runRecurringTickEngine(client, now))
  if (stats.due === 0 && stats.retried === 0) {
    return { summary: '没有到期的固定收支', recordsHistory: false }
  }
  const parts: string[] = []
  if (stats.generated > 0) parts.push(`生成 ${stats.generated} 条`)
  if (stats.failed > 0) parts.push(`失败 ${stats.failed} 条`)
  if (stats.retried > 0) parts.push(`重试 ${stats.retried} 条`)
  return {
    summary: parts.length > 0 ? parts.join('，') : `检查 ${stats.due} 条到期固定收支`,
    recordsHistory: true,
  }
}

async function runHistoryCleanup(client: TaskPrisma): Promise<TaskOutcome> {
  const retentionDays = await getLogRetentionDays()
  const deletedAudit = await cleanupExpiredAuditLogs(retentionDays)
  const deletedTasks = await cleanupExpiredTaskExecutions(client, new Date(), retentionDays)
  const cutoff = new Date(Date.now() - retentionDays * 86400000)
  const deletedOpLogs = await prisma.operationLog
    .deleteMany({ where: { createdAt: { lt: cutoff } } })
    .then((r) => r.count)
    .catch(() => 0)
  console.log(`[Scheduler] 历史记录清理完成（保留 ${retentionDays} 天），删除审计日志 ${deletedAudit} 条、操作日志 ${deletedOpLogs} 条、任务执行记录 ${deletedTasks} 条`)
  return {
    summary: `清理审计日志 ${deletedAudit} 条、操作日志 ${deletedOpLogs} 条、任务历史 ${deletedTasks} 条（保留 ${retentionDays} 天）`,
    recordsHistory: true,
  }
}

/** 回收站过期清理：物理删除超过保留期的条目（按通用设置「回收站保留天数」，0=不清理） */
async function runTrashCleanup(): Promise<TaskOutcome> {
  const result = await runWithContext({ actorId: 'system', actorName: '系统', source: 'AUTO' }, () => purgeExpiredTrash())
  console.log(`[Scheduler] 回收站过期清理完成：彻底删除 ${result.purged} 条（涉及 ${result.books} 个账本）`)
  return {
    summary: `彻底删除过期回收站条目 ${result.purged} 条`,
    recordsHistory: true,
  }
}

export function startScheduler(client: any = prisma, cronLib: CronLike = cron) {
  // 每天 03:00 检查一次定时备份是否到点（每天/每周/每月各自独立开关，配置改动即时生效）
  ensureBackupDir()
  const backupSettings = readBackupSettings()
  for (const preset of BACKUP_SCHEDULES) {
    const state = backupSettings.schedules[preset.key]
    if (state.enabled && !state.nextRunAt) {
      const next = computeNextRunAt(preset.cron)
      updateBackupSchedule(preset.key, { nextRunAt: next ? dateTimeKey(next) : null })
    }
  }
  // 启动补跑：服务启动时若已有启用档位错过执行时间（nextRunAt <= now），立即补一次
  const startupNow = Date.now()
  const hasOverdueBackup = BACKUP_SCHEDULES.some((preset) => {
    const state = backupSettings.schedules[preset.key]
    if (!state.enabled || !state.nextRunAt) return false
    const next = new Date(state.nextRunAt).getTime()
    return !Number.isNaN(next) && next <= startupNow
  })

  const center = client === prisma
    ? getTaskCenter()
    : (() => {
      const custom = createTaskCenter({ client: client as TaskPrisma })
      registerDefaultTasks(custom)
      return custom
    })()
  center.start(cronLib)
  if (hasOverdueBackup) {
    console.log('[Backup] 检测到已到期的定时备份，启动补跑')
    void center.runTask('backup.auto', 'SCHEDULE').catch((e) => {
      console.error('[Backup] 启动补跑失败:', e)
    })
  }
  console.log('[Scheduler] 定时任务中心已启动')
}

let backupTickRunning = false

/**
 * 定时备份 tick：
 * - 逐个检查每天/每周/每月三个频率，未开启的跳过
 * - 到点后执行一次全量备份，并按该频率的保留份数清理旧快照
 * - 有手动备份/恢复占用时跳过（不推进 nextRunAt，下次检查会补上）
 */
async function tickAutoBackup(): Promise<TaskOutcome> {
  if (backupTickRunning) return { summary: '上一轮自动备份仍在执行', recordsHistory: false }
  backupTickRunning = true
  let completed = 0
  let failed = 0
  try {
    let settings
    try {
      settings = readBackupSettings()
    } catch (e) {
      console.error('[Backup] 读取备份配置失败:', e)
      throw e
    }

    for (const preset of BACKUP_SCHEDULES) {
      const state = settings.schedules[preset.key]
      if (!state.enabled) continue

      const next = state.nextRunAt ? new Date(state.nextRunAt) : null
      if (!next || Number.isNaN(next.getTime())) {
        const computed = computeNextRunAt(preset.cron)
        settings = updateBackupSchedule(preset.key, {
          nextRunAt: computed ? dateTimeKey(computed) : null,
        })
        continue
      }
      if (Date.now() < next.getTime()) continue

      // 先算好下一次，避免备份耗时跨过多个周期
      const computedNext = computeNextRunAt(preset.cron)
      const nextRunAt = computedNext ? dateTimeKey(computedNext) : null

      try {
        const meta = await createSnapshot({
          trigger: 'SCHEDULED',
          schedule: preset.key,
          modules: ALL_BACKUP_MODULES,
          includeAttachments: settings.includeAttachments,
        })
        const cleaned = cleanupAfterScheduledBackup(preset.key, state.retention)
        settings = updateBackupSchedule(preset.key, {
          nextRunAt,
          lastRunAt: meta.createdAt,
          lastResult: { at: meta.createdAt, status: 'SUCCESS' },
        })
        completed++
        console.log(
          `[Backup] ${preset.label}定时备份完成 ${meta.id}（${meta.size} 字节）${cleaned ? `，清理 ${cleaned} 份旧快照` : ''}`,
        )
      } catch (e: any) {
        // 被其他备份/恢复任务占用：不推进周期，下一分钟再试
        if (e?.statusCode === 409) continue
        failed++
        const at = dateTimeKey(new Date())
        settings = updateBackupSchedule(preset.key, {
          nextRunAt,
          lastRunAt: at,
          lastResult: { at, status: 'FAILED', error: e?.message || '未知错误' },
        })
        console.error(`[Backup] ${preset.label}定时备份失败:`, e)
      }
    }
  } finally {
    backupTickRunning = false
  }
  if (completed === 0 && failed === 0) {
    return { summary: '没有到期的自动备份', recordsHistory: false }
  }
  return {
    summary: `执行 ${completed + failed} 个定时备份${failed > 0 ? `，失败 ${failed} 个` : ''}`,
    recordsHistory: true,
  }
}
