import {
  OPERATION_VALUE_LABELS,
  type OperationEntityType,
  type TrashEntityType,
  type TrashItem,
  type TrashRestoreConflict,
} from '@homibook/core'
import { rawPrisma } from '../app.js'
import { cleanupOrphanAttachments } from './attachment.js'
import { refreshAccountBalance } from './record.js'
import { nextGenerateAtFor } from './recurring-engine.js'
import { loadHolidayMap } from './recurring-schedule.js'
import { logOperation } from './operation-log.js'

const TRASH_RETENTION_KEY = 'trashRetentionDays'
const DEFAULT_RETENTION_DAYS = 30

const MODEL_BY_TYPE: Record<TrashEntityType, string> = {
  RECORD: 'record',
  ACCOUNT: 'account',
  BUDGET: 'budget',
  RECURRING: 'recurringTransaction',
}

/** 回收站保留天数：SystemConfig.trashRetentionDays，默认 30，0 表示不自动清理 */
export async function getTrashRetentionDays(): Promise<number> {
  const config = await rawPrisma.systemConfig.findUnique({ where: { key: TRASH_RETENTION_KEY } })
  if (!config?.value) return DEFAULT_RETENTION_DAYS
  try {
    const parsed = parseInt(JSON.parse(config.value), 10)
    if (Number.isNaN(parsed)) return DEFAULT_RETENTION_DAYS
    return Math.max(0, parsed)
  } catch {
    return DEFAULT_RETENTION_DAYS
  }
}

export async function setTrashRetentionDays(days: number): Promise<void> {
  const value = JSON.stringify(Math.max(0, Math.floor(days)))
  await rawPrisma.systemConfig.upsert({
    where: { key: TRASH_RETENTION_KEY },
    create: { key: TRASH_RETENTION_KEY, value },
    update: { value },
  })
}

function typeLabel(type: unknown): string {
  return OPERATION_VALUE_LABELS.type[String(type)] || String(type ?? '')
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function trashLabel(entityType: TrashEntityType, row: any): { label: string; summary: string } {
  switch (entityType) {
    case 'RECORD': {
      const date = row.date instanceof Date ? row.date.toISOString().slice(0, 10) : String(row.date ?? '').slice(0, 10)
      const label = `${typeLabel(row.type)} ¥${Number(row.amount ?? 0).toFixed(2)}`
      const summary = [date, row.remark, row.payer].filter(Boolean).join(' · ')
      return { label, summary }
    }
    case 'ACCOUNT': {
      const label = String(row.name ?? '')
      const summary = [typeLabel(row.type), row.accountNo].filter(Boolean).join(' · ')
      return { label, summary }
    }
    case 'BUDGET': {
      const label = String(row.name ?? '')
      const period = row.type === 'FIXED' ? `${row.year}-${pad2(row.month)}` : '项目'
      const summary = `${period} · ¥${Number(row.amount ?? 0).toFixed(2)}`
      return { label, summary }
    }
    case 'RECURRING': {
      const label = row.name ? String(row.name) : `${typeLabel(row.type)} ¥${Number(row.amount ?? 0).toFixed(2)}`
      const summary = `${typeLabel(row.type)} ¥${Number(row.amount ?? 0).toFixed(2)}${row.active ? '' : ' · 已停用'}`
      return { label, summary }
    }
  }
}

function resolveUserName(user: { nickname?: string | null; username?: string | null; email?: string | null } | undefined): string | null {
  if (!user) return null
  return user.nickname || user.username || user.email || null
}

export interface TrashListFilter {
  type?: TrashEntityType | 'ALL'
  keyword?: string
}

export interface TrashListResult {
  items: TrashItem[]
  retentionDays: number
}

export async function listTrash(bookId: string, filter: TrashListFilter = {}): Promise<TrashListResult> {
  const retentionDays = await getTrashRetentionDays()
  const types: TrashEntityType[] = filter.type && filter.type !== 'ALL'
    ? [filter.type]
    : ['RECORD', 'ACCOUNT', 'BUDGET', 'RECURRING']

  const rawItems: Array<{ entityType: TrashEntityType; row: any }> = []
  for (const entityType of types) {
    const model = MODEL_BY_TYPE[entityType]
    const rows = await (rawPrisma as any)[model].findMany({
      where: { accountBookId: bookId, deletedAt: { not: null } },
      orderBy: { deletedAt: 'desc' },
    })
    for (const row of rows) rawItems.push({ entityType, row })
  }

  // 删除人名称映射
  const deletedByIds = [...new Set(rawItems.map((i) => i.row.deletedBy).filter(Boolean))] as string[]
  const users = deletedByIds.length > 0
    ? await rawPrisma.user.findMany({
      where: { id: { in: deletedByIds } },
      select: { id: true, nickname: true, username: true, email: true },
    })
    : []
  const userNameMap = new Map(users.map((u) => [u.id, resolveUserName(u)]))

  const keyword = filter.keyword?.trim().toLowerCase()
  const items: TrashItem[] = []
  for (const { entityType, row } of rawItems) {
    const { label, summary } = trashLabel(entityType, row)
    if (keyword && !`${label} ${summary}`.toLowerCase().includes(keyword)) continue
    const deletedAt = row.deletedAt instanceof Date ? row.deletedAt : new Date(row.deletedAt)
    const expiresAt = retentionDays > 0
      ? new Date(deletedAt.getTime() + retentionDays * 86400000).toISOString()
      : null
    items.push({
      entityType,
      id: row.id,
      accountBookId: row.accountBookId,
      label,
      summary,
      deletedAt: deletedAt.toISOString(),
      deletedBy: row.deletedBy ?? null,
      deletedByName: row.deletedBy ? (userNameMap.get(row.deletedBy) ?? null) : null,
      expiresAt,
    })
  }
  items.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : -1))
  return { items, retentionDays }
}

export interface TrashRef {
  entityType: TrashEntityType
  id: string
}

export interface TrashRestoreResult {
  restored: TrashRef[]
  restoredDependencies: TrashRef[]
}

export class TrashConflictError extends Error {
  statusCode = 409
  conflicts: TrashRestoreConflict[]
  constructor(conflicts: TrashRestoreConflict[]) {
    super('存在关联对象在回收站，需要确认后连带恢复')
    this.conflicts = conflicts
  }
}

async function loadTrashRows(bookId: string, refs: TrashRef[]): Promise<Array<{ ref: TrashRef; row: any }>> {
  const result: Array<{ ref: TrashRef; row: any }> = []
  for (const ref of refs) {
    const model = MODEL_BY_TYPE[ref.entityType]
    const row = await (rawPrisma as any)[model].findUnique({ where: { id: ref.id } })
    if (!row || row.accountBookId !== bookId || !row.deletedAt) {
      throw Object.assign(new Error('回收站条目不存在或已恢复/已彻底删除'), { statusCode: 404 })
    }
    result.push({ ref, row })
  }
  return result
}

/** 收集条目引用的已删除账户（排除同批已选中的账户） */
async function collectAccountConflicts(
  rows: Array<{ ref: TrashRef; row: any }>,
  selectedAccountIds: Set<string>,
): Promise<{ conflicts: TrashRestoreConflict[]; accounts: any[] }> {
  const accountIds = new Set<string>()
  for (const { ref, row } of rows) {
    if (ref.entityType === 'RECORD') {
      for (const id of [row.accountId, row.fromAccountId, row.toAccountId]) {
        if (id && !selectedAccountIds.has(id)) accountIds.add(id)
      }
    } else if (ref.entityType === 'RECURRING') {
      for (const id of [row.accountId, row.toAccountId]) {
        if (id && !selectedAccountIds.has(id)) accountIds.add(id)
      }
    }
  }
  if (accountIds.size === 0) return { conflicts: [], accounts: [] }
  const accounts = await rawPrisma.account.findMany({
    where: { id: { in: [...accountIds] }, deletedAt: { not: null } },
  })
  const conflicts: TrashRestoreConflict[] = accounts.map((acc) => ({
    entityType: 'ACCOUNT' as const,
    id: acc.id,
    label: acc.name,
    reason: '关联账户在回收站',
  }))
  return { conflicts, accounts }
}

async function logRestore(entityType: TrashEntityType, row: any, label?: string): Promise<void> {
  await logOperation(rawPrisma, {
    accountBookId: row.accountBookId,
    action: 'RESTORE',
    entityType: entityType as OperationEntityType,
    entityId: row.id,
    entityLabel: label ?? trashLabel(entityType, row).label,
    changes: [],
  })
}

/**
 * 从回收站恢复。
 * - 引用了仍在回收站的账户时：未带 cascade 抛 TrashConflictError(409 + 冲突清单)，确认后 cascade=true 连带恢复账户
 * - 恢复流水后重算涉及账户余额
 * - 恢复固定收支不补生成删除期间的期次：nextGenerateAt 重算为从现在起的下一期
 */
export async function restoreTrash(
  bookId: string,
  refs: TrashRef[],
  opts: { cascade?: boolean } = {},
): Promise<TrashRestoreResult> {
  const rows = await loadTrashRows(bookId, refs)
  const selectedAccountIds = new Set(rows.filter((r) => r.ref.entityType === 'ACCOUNT').map((r) => r.ref.id))
  const { conflicts, accounts } = await collectAccountConflicts(rows, selectedAccountIds)
  if (conflicts.length > 0 && !opts.cascade) {
    throw new TrashConflictError(conflicts)
  }

  const restoredDependencies: TrashRef[] = []
  // 先恢复账户依赖
  for (const acc of accounts) {
    await rawPrisma.account.update({
      where: { id: acc.id },
      data: { deletedAt: null, deletedBy: null, status: 'ACTIVE' },
    })
    await logRestore('ACCOUNT', acc, acc.name)
    restoredDependencies.push({ entityType: 'ACCOUNT', id: acc.id })
  }

  // 恢复本体：账户优先，其余按传入顺序
  const ordered = [...rows].sort((a, b) => (a.ref.entityType === 'ACCOUNT' ? -1 : 0) - (b.ref.entityType === 'ACCOUNT' ? -1 : 0))
  const restored: TrashRef[] = []
  const affectedAccounts = new Set<string>()
  let holidays: Awaited<ReturnType<typeof loadHolidayMap>> | null = null

  for (const { ref, row } of ordered) {
    const model = MODEL_BY_TYPE[ref.entityType]
    if (ref.entityType === 'RECURRING') {
      if (!holidays) holidays = await loadHolidayMap(rawPrisma as any)
      const next = nextGenerateAtFor(row, new Date(), holidays)
      await (rawPrisma as any)[model].update({
        where: { id: ref.id },
        data: { deletedAt: null, deletedBy: null, ...(next ? { nextGenerateAt: next } : {}) },
      })
    } else {
      await (rawPrisma as any)[model].update({
        where: { id: ref.id },
        data: { deletedAt: null, deletedBy: null, ...(ref.entityType === 'ACCOUNT' ? { status: 'ACTIVE' } : {}) },
      })
    }
    await logRestore(ref.entityType, row)
    restored.push(ref)

    if (ref.entityType === 'RECORD') {
      for (const accId of [row.accountId, row.fromAccountId, row.toAccountId]) {
        if (accId) affectedAccounts.add(accId)
      }
    }
  }

  // 重算余额：排除已恢复但账户仍处于删除态的情况（理论上 cascade 已恢复）
  for (const accId of affectedAccounts) {
    const acc = await rawPrisma.account.findUnique({ where: { id: accId }, select: { deletedAt: true } })
    if (acc && !acc.deletedAt) {
      try { await refreshAccountBalance(accId) } catch { /* ignore */ }
    }
  }

  return { restored, restoredDependencies }
}

async function assertAccountPurgeable(account: any): Promise<void> {
  const or = [{ accountId: account.id }, { fromAccountId: account.id }, { toAccountId: account.id }]
  const [recordCount, recurringCount] = await Promise.all([
    rawPrisma.record.count({ where: { OR: or } }),
    rawPrisma.recurringTransaction.count({ where: { OR: [{ accountId: account.id }, { toAccountId: account.id }] } }),
  ])
  const total = recordCount + recurringCount
  if (total > 0) {
    throw Object.assign(
      new Error(`账户「${account.name}」仍被 ${total} 条流水/固定收支引用（含回收站），请先彻底删除相关内容`),
      { statusCode: 400 },
    )
  }
}

async function logPurge(entityType: TrashEntityType, row: any, label?: string): Promise<void> {
  await logOperation(rawPrisma, {
    accountBookId: row.accountBookId,
    action: 'PURGE',
    entityType: entityType as OperationEntityType,
    entityId: row.id,
    entityLabel: label ?? trashLabel(entityType, row).label,
    changes: [],
  })
}

export interface TrashPurgeResult {
  purged: TrashRef[]
  deletedAttachments: number
}

/**
 * 彻底删除回收站条目（物理删除，不可恢复）。
 * - 先处理流水/预算/固定收支，最后处理账户（避免同批里账户被流水引用误拦）
 * - 流水彻底删除后清理不再被任何流水/聊天引用的附件（含文件）
 * - 账户仍被活跃或回收站中的流水/固定收支引用时拒绝
 */
export async function purgeTrash(
  bookId: string,
  refs: TrashRef[],
  opts: { skipErrors?: boolean } = {},
): Promise<TrashPurgeResult> {
  const ordered = [...refs].sort((a, b) => (a.entityType === 'ACCOUNT' ? 1 : 0) - (b.entityType === 'ACCOUNT' ? 1 : 0))
  const purged: TrashRef[] = []
  const attachmentIds: string[] = []

  for (const ref of ordered) {
    const model = MODEL_BY_TYPE[ref.entityType]
    try {
      const row = await (rawPrisma as any)[model].findUnique({
        where: { id: ref.id },
        ...(ref.entityType === 'RECORD' ? { include: { recordAttachments: { select: { id: true } } } } : {}),
      })
      if (!row || row.accountBookId !== bookId || !row.deletedAt) continue

      if (ref.entityType === 'ACCOUNT') {
        await assertAccountPurgeable(row)
      }
      if (ref.entityType === 'RECORD') {
        for (const att of row.recordAttachments ?? []) attachmentIds.push(att.id)
      }
      await (rawPrisma as any)[model].delete({ where: { id: ref.id } })
      await logPurge(ref.entityType, row)
      purged.push(ref)
    } catch (e) {
      if (!opts.skipErrors) throw e
      console.error('[Trash] 彻底删除失败:', ref.entityType, ref.id, e)
    }
  }

  let deletedAttachments = 0
  if (attachmentIds.length > 0) {
    const res = await cleanupOrphanAttachments(attachmentIds)
    deletedAttachments = res.deletedRecords
  }
  return { purged, deletedAttachments }
}

export async function emptyTrash(bookId: string): Promise<{ purgedCount: number; deletedAttachments: number }> {
  const { items } = await listTrash(bookId)
  const refs: TrashRef[] = items.map((i) => ({ entityType: i.entityType, id: i.id }))
  if (refs.length === 0) return { purgedCount: 0, deletedAttachments: 0 }
  const res = await purgeTrash(bookId, refs)
  return { purgedCount: res.purged.length, deletedAttachments: res.deletedAttachments }
}

/** 定时清理：物理删除超过保留期的回收站条目（trashRetentionDays=0 时不清理） */
export async function purgeExpiredTrash(): Promise<{ purged: number; books: number }> {
  const days = await getTrashRetentionDays()
  if (days <= 0) return { purged: 0, books: 0 }
  const cutoff = new Date(Date.now() - days * 86400000)

  const bookIds = new Set<string>()
  for (const entityType of ['RECORD', 'ACCOUNT', 'BUDGET', 'RECURRING'] as TrashEntityType[]) {
    const rows = await (rawPrisma as any)[MODEL_BY_TYPE[entityType]].findMany({
      where: { deletedAt: { lt: cutoff } },
      select: { accountBookId: true },
    })
    for (const r of rows) bookIds.add(r.accountBookId)
  }

  let purged = 0
  let books = 0
  for (const bookId of bookIds) {
    const refs: TrashRef[] = []
    for (const entityType of ['RECORD', 'ACCOUNT', 'BUDGET', 'RECURRING'] as TrashEntityType[]) {
      const rows = await (rawPrisma as any)[MODEL_BY_TYPE[entityType]].findMany({
        where: { accountBookId: bookId, deletedAt: { lt: cutoff } },
        select: { id: true },
      })
      for (const r of rows) refs.push({ entityType, id: r.id })
    }
    if (refs.length === 0) continue
    const res = await purgeTrash(bookId, refs, { skipErrors: true })
    purged += res.purged.length
    books++
  }
  return { purged, books }
}
