import {
  OPERATION_ENTITY_LABELS,
  OPERATION_FIELD_LABELS,
  type OperationEntityType,
  type OperationLogChange,
  type OperationUndoConflict,
  type OperationUndoResult,
} from '@homibook/core'
import { rawPrisma } from '../lib/prisma.js'
import { currentActorId } from '../lib/request-context.js'
import { buildEntityLabel, computeChanges, logOperation, normalizeFieldValue } from './operation-log.js'
import { refreshAccountBalance } from './record.js'
import { nextGenerateAtFor } from './recurring-engine.js'
import { loadHolidayMap } from './recurring-schedule.js'

const UNDOABLE_ACTIONS = new Set(['CREATE', 'UPDATE', 'DELETE'])

const MODEL_BY_TYPE: Record<string, string> = {
  RECORD: 'record',
  ACCOUNT: 'account',
  BUDGET: 'budget',
  RECURRING: 'recurringTransaction',
}

const DATE_FIELDS = new Set(['date', 'offsetAt', 'startDate', 'endDate', 'loanStartDate'])

export interface UndoLogLike {
  action: string
  entityType?: string
  entityId?: string
  entityLabel?: string | null
  changes?: unknown
  batchId?: string | null
  undoneAt?: unknown
}

export interface UndoUpdateField {
  field: string
  before: unknown
  expectedAfter: unknown
}

export interface EntityUndoPlan {
  entityType: OperationEntityType
  entityId: string
  entityLabel: string | null
  kind: 'create' | 'update' | 'delete'
  fields: UndoUpdateField[]
}

export interface BatchUndoPlan {
  plans: EntityUndoPlan[]
  unsupported: string[]
}

export class OperationUndoConflictError extends Error {
  statusCode = 409
  conflicts: OperationUndoConflict[]

  constructor(message: string, conflicts: OperationUndoConflict[] = []) {
    super(message)
    this.conflicts = conflicts
  }
}

export function isBatchUndoable(logs: UndoLogLike[]): boolean {
  if (logs.length === 0) return false
  if (logs.some((l) => l.undoneAt)) return false
  return logs.every((l) => UNDOABLE_ACTIONS.has(String(l.action)))
}

function parseChanges(raw: unknown): OperationLogChange[] {
  if (Array.isArray(raw)) return raw as OperationLogChange[]
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

/**
 * 按实体合并批次日志，生成撤销计划（纯函数，便于单测）：
 * - CREATE（可含后续 UPDATE，如创建后关联附件）→ 软删除整个实体
 * - DELETE → 从回收站恢复
 * - UPDATE → 每个字段取批次内第一次的 before 作为还原值、最后一次的 after 作为当前值校验依据
 */
export function buildUndoPlans(logs: UndoLogLike[]): BatchUndoPlan {
  const groups = new Map<string, UndoLogLike[]>()
  for (const log of logs) {
    if (!log.entityType || !log.entityId) continue
    const key = `${log.entityType}:${log.entityId}`
    const list = groups.get(key)
    if (list) list.push(log)
    else groups.set(key, [log])
  }

  const plans: EntityUndoPlan[] = []
  const unsupported: string[] = []

  for (const [, rows] of groups) {
    const entityType = rows[0].entityType as OperationEntityType
    const entityId = String(rows[0].entityId)
    const entityLabel = rows[rows.length - 1].entityLabel ?? null
    const actions = new Set(rows.map((r) => String(r.action)))

    if (actions.has('RESTORE') || actions.has('PURGE') || [...actions].some((a) => !UNDOABLE_ACTIONS.has(a))) {
      unsupported.push(`${OPERATION_ENTITY_LABELS[entityType] ?? entityType} ${entityId} 含不可撤销动作`)
      continue
    }

    // 批次内创建（可能随后 update 关联附件等）→ 撤销为删除
    if (actions.has('CREATE') && !actions.has('DELETE') && [...actions].every((a) => a === 'CREATE' || a === 'UPDATE')) {
      plans.push({ entityType, entityId, entityLabel, kind: 'create', fields: [] })
      continue
    }

    if (actions.size === 1 && actions.has('DELETE')) {
      plans.push({ entityType, entityId, entityLabel, kind: 'delete', fields: [] })
      continue
    }

    if (actions.size === 1 && actions.has('UPDATE')) {
      const map = new Map<string, UndoUpdateField>()
      for (const row of rows) {
        for (const change of parseChanges(row.changes)) {
          if (!change || typeof change.field !== 'string') continue
          const existing = map.get(change.field)
          if (existing) existing.expectedAfter = change.after
          else map.set(change.field, { field: change.field, before: change.before, expectedAfter: change.after })
        }
      }
      const fields = [...map.values()]
      if (fields.length > 0) plans.push({ entityType, entityId, entityLabel, kind: 'update', fields })
      continue
    }

    unsupported.push(`${OPERATION_ENTITY_LABELS[entityType] ?? entityType} ${entityId} 的动作组合无法撤销`)
  }

  return { plans, unsupported }
}

/** 操作日志里的归一化值 → Prisma 写库值（日期转 Date、tags/scheduleRule 转 JSON 字符串） */
export function toPrismaFieldValue(field: string, value: unknown): unknown {
  if (field === 'tags') {
    if (Array.isArray(value)) return JSON.stringify(value)
    if (value === null || value === undefined) return '[]'
    return typeof value === 'string' ? value : JSON.stringify(value)
  }
  if (field === 'scheduleRule') {
    if (value === null || value === undefined) return null
    return typeof value === 'string' ? value : JSON.stringify(value)
  }
  if (DATE_FIELDS.has(field)) {
    if (value === null || value === undefined || value === '') return null
    return value instanceof Date ? value : new Date(String(value))
  }
  return value === undefined ? null : value
}

export function buildUndoUpdate(
  entityType: OperationEntityType,
  fields: UndoUpdateField[],
): { data: Record<string, unknown>; attachmentIds: string[] | null } {
  const data: Record<string, unknown> = {}
  let attachmentIds: string[] | null = null
  for (const f of fields) {
    if (entityType === 'RECORD' && f.field === 'attachmentIds') {
      attachmentIds = Array.isArray(f.before) ? f.before.map(String) : []
      continue
    }
    data[f.field] = toPrismaFieldValue(f.field, f.before)
  }
  return { data, attachmentIds }
}

function currentAttachmentIds(row: any): string[] {
  return (row?.recordAttachments ?? [])
    .map((a: any) => a?.id)
    .filter((id: unknown): id is string => typeof id === 'string')
    .sort()
}

function currentNormalizedValue(entityType: OperationEntityType, field: string, row: any): unknown {
  if (entityType === 'RECORD' && field === 'attachmentIds') {
    return normalizeFieldValue(field, currentAttachmentIds(row))
  }
  return normalizeFieldValue(field, row?.[field])
}

function normalizeRowForLog(entityType: OperationEntityType, row: any): any {
  if (!row) return row
  if (entityType === 'RECORD') return { ...row, attachmentIds: currentAttachmentIds(row) }
  return row
}

function fieldLabel(entityType: string, field: string): string {
  const map = OPERATION_FIELD_LABELS[entityType as keyof typeof OPERATION_FIELD_LABELS]
  return map?.[field] ?? field
}

function collectRecordAccounts(row: any, target: Set<string>): void {
  for (const id of [row?.accountId, row?.fromAccountId, row?.toAccountId]) {
    if (id) target.add(id)
  }
}

function conflictLabel(entityType: OperationEntityType, row: any, fallback: string | null, entityId: string): string | null {
  if (fallback) return fallback
  if (row) return buildEntityLabel(entityType, row)
  return entityId
}

/**
 * 按批次撤销一次批量操作。
 *
 * 全部校验先做完再落库：任一实体当前状态与该批次写入后的状态不一致、已撤销、或批次含不可撤销动作时，
 * 整批返回 409（不做部分撤销）。撤销本身写入反向操作日志（UPDATE/RESTORE/DELETE），不进入批次。
 */
export async function undoOperationBatch(bookId: string, batchId: string): Promise<OperationUndoResult> {
  const actorId = currentActorId()
  if (!actorId) {
    throw Object.assign(new Error('未登录，无法撤销'), { statusCode: 401 })
  }

  // 按 batchId 全局读取：若发现跨账本日志则拒绝，避免只撤销了其中一部分
  const logs = await rawPrisma.operationLog.findMany({
    where: { batchId },
    orderBy: { createdAt: 'asc' },
  })
  if (logs.length === 0) {
    throw Object.assign(new Error('操作批次不存在或已过期'), { statusCode: 404 })
  }
  if (logs.some((l) => l.accountBookId !== bookId)) {
    throw Object.assign(new Error('该批次包含其他账本的数据，无法撤销'), { statusCode: 400 })
  }
  if (logs.some((l) => l.undoneAt)) {
    throw new OperationUndoConflictError('该批次已撤销')
  }
  if (!logs.every((l) => UNDOABLE_ACTIONS.has(String(l.action)))) {
    throw new OperationUndoConflictError('该批次包含不可撤销的操作（如恢复或彻底删除）')
  }

  const { plans, unsupported } = buildUndoPlans(logs as UndoLogLike[])
  if (unsupported.length > 0) {
    throw new OperationUndoConflictError(`该批次无法撤销：${unsupported.slice(0, 3).join('；')}`)
  }

  const conflicts: OperationUndoConflict[] = []
  const rows = new Map<string, any>()
  const keyOf = (plan: EntityUndoPlan) => `${plan.entityType}:${plan.entityId}`

  for (const plan of plans) {
    const model = MODEL_BY_TYPE[plan.entityType]
    const row = await (rawPrisma as any)[model].findUnique({
      where: { id: plan.entityId },
      ...(plan.entityType === 'RECORD' ? { include: { recordAttachments: { select: { id: true } } } } : {}),
    })
    rows.set(keyOf(plan), row)
    const label = conflictLabel(plan.entityType, row, plan.entityLabel, plan.entityId)

    if (plan.kind === 'create') {
      if (!row) {
        conflicts.push({ entityType: plan.entityType, entityId: plan.entityId, entityLabel: label, reason: '已不存在（可能已被彻底删除）' })
      } else if (row.deletedAt) {
        conflicts.push({ entityType: plan.entityType, entityId: plan.entityId, entityLabel: label, reason: '已被删除' })
      }
      continue
    }

    if (plan.kind === 'delete') {
      if (!row) {
        conflicts.push({ entityType: plan.entityType, entityId: plan.entityId, entityLabel: label, reason: '已不存在（可能已被彻底删除）' })
      } else if (!row.deletedAt) {
        conflicts.push({ entityType: plan.entityType, entityId: plan.entityId, entityLabel: label, reason: '当前未被删除或已恢复' })
      }
      continue
    }

    // update
    if (!row) {
      conflicts.push({ entityType: plan.entityType, entityId: plan.entityId, entityLabel: label, reason: '已不存在（可能已被彻底删除）' })
      continue
    }
    if (row.deletedAt) {
      conflicts.push({ entityType: plan.entityType, entityId: plan.entityId, entityLabel: label, reason: '已被删除' })
      continue
    }
    for (const f of plan.fields) {
      const cur = currentNormalizedValue(plan.entityType, f.field, row)
      if (JSON.stringify(cur) !== JSON.stringify(f.expectedAfter)) {
        conflicts.push({
          entityType: plan.entityType,
          entityId: plan.entityId,
          entityLabel: label,
          field: f.field,
          reason: `字段「${fieldLabel(plan.entityType, f.field)}」在批量操作后已被修改`,
        })
      }
    }
  }

  // 恢复被删除的流水/固定收支时，关联账户不能仍在回收站（除非同批也恢复该账户）
  const restoringAccountIds = new Set(
    plans.filter((p) => p.kind === 'delete' && p.entityType === 'ACCOUNT').map((p) => p.entityId),
  )
  const accountRefs = new Set<string>()
  for (const plan of plans) {
    if (plan.kind !== 'delete' || (plan.entityType !== 'RECORD' && plan.entityType !== 'RECURRING')) continue
    const row = rows.get(keyOf(plan))
    if (!row) continue
    for (const id of [row.accountId, row.fromAccountId, row.toAccountId]) {
      if (id && !restoringAccountIds.has(id)) accountRefs.add(id)
    }
  }
  if (accountRefs.size > 0) {
    const accounts = await rawPrisma.account.findMany({
      where: { id: { in: [...accountRefs] } },
      select: { id: true, name: true, deletedAt: true },
    })
    const accMap = new Map(accounts.map((a) => [a.id, a]))
    for (const plan of plans) {
      if (plan.kind !== 'delete' || (plan.entityType !== 'RECORD' && plan.entityType !== 'RECURRING')) continue
      const row = rows.get(keyOf(plan))
      if (!row) continue
      for (const id of [...new Set([row.accountId, row.fromAccountId, row.toAccountId].filter(Boolean) as string[])]) {
        if (restoringAccountIds.has(id)) continue
        const acc = accMap.get(id)
        if (!acc || acc.deletedAt) {
          conflicts.push({
            entityType: plan.entityType,
            entityId: plan.entityId,
            entityLabel: conflictLabel(plan.entityType, row, plan.entityLabel, plan.entityId),
            reason: acc?.deletedAt ? `关联账户「${acc.name}」仍在回收站` : '关联账户已不存在',
          })
        }
      }
    }
  }

  // 撤销新建账户 → 删除该账户：同批新建并会被删除的流水/固定收支不算残留引用
  const createdRecordIds = plans.filter((p) => p.kind === 'create' && p.entityType === 'RECORD').map((p) => p.entityId)
  const createdRecurringIds = plans.filter((p) => p.kind === 'create' && p.entityType === 'RECURRING').map((p) => p.entityId)
  for (const plan of plans) {
    if (plan.kind !== 'create' || plan.entityType !== 'ACCOUNT') continue
    const row = rows.get(keyOf(plan))
    if (!row || row.deletedAt) continue
    const recordWhere: any = {
      deletedAt: null,
      OR: [{ accountId: plan.entityId }, { fromAccountId: plan.entityId }, { toAccountId: plan.entityId }],
    }
    if (createdRecordIds.length > 0) recordWhere.id = { notIn: createdRecordIds }
    const recurringWhere: any = {
      deletedAt: null,
      OR: [{ accountId: plan.entityId }, { toAccountId: plan.entityId }],
    }
    if (createdRecurringIds.length > 0) recurringWhere.id = { notIn: createdRecurringIds }
    const [recordCount, recurringCount] = await Promise.all([
      rawPrisma.record.count({ where: recordWhere }),
      rawPrisma.recurringTransaction.count({ where: recurringWhere }),
    ])
    const remaining = recordCount + recurringCount
    if (remaining > 0) {
      conflicts.push({
        entityType: 'ACCOUNT',
        entityId: plan.entityId,
        entityLabel: conflictLabel('ACCOUNT', row, plan.entityLabel, plan.entityId),
        reason: `仍被 ${remaining} 条流水/固定收支引用`,
      })
    }
  }

  if (conflicts.length > 0) {
    const summary = conflicts
      .slice(0, 3)
      .map((c) => `${c.entityLabel || c.entityId}${c.field ? `（${fieldLabel(c.entityType, c.field)}）` : ''}：${c.reason}`)
      .join('；')
    const message = conflicts.length > 3
      ? `无法撤销：${summary} 等 ${conflicts.length} 项`
      : `无法撤销：${summary}`
    throw new OperationUndoConflictError(message, conflicts)
  }

  const needHolidays = plans.some((p) => p.kind === 'delete' && p.entityType === 'RECURRING')
  const holidays = needHolidays ? await loadHolidayMap(rawPrisma as any) : undefined
  const affectedAccounts = new Set<string>()

  const now = new Date()
  const result = await rawPrisma.$transaction(async (tx: any) => {
    const marked = await tx.operationLog.updateMany({
      where: { accountBookId: bookId, batchId, undoneAt: null },
      data: { undoneAt: now, undoneBy: actorId },
    })
    if (marked.count !== logs.length) {
      throw new OperationUndoConflictError('该批次已撤销或状态已变化')
    }

    let restored = 0
    let updated = 0
    let deleted = 0

    // 先恢复被删除的对象，再还原字段/删除新建对象
    const ordered = [...plans].sort((a, b) => (a.kind === 'delete' ? -1 : 0) - (b.kind === 'delete' ? -1 : 0))

    for (const plan of ordered) {
      const model = MODEL_BY_TYPE[plan.entityType]
      const row = rows.get(keyOf(plan))

      if (plan.kind === 'create') {
        await tx[model].update({
          where: { id: plan.entityId },
          data: { deletedAt: now, deletedBy: actorId },
        })
        const normalized = normalizeRowForLog(plan.entityType, row)
        await logOperation(tx, {
          accountBookId: bookId,
          action: 'DELETE',
          entityType: plan.entityType,
          entityId: plan.entityId,
          entityLabel: buildEntityLabel(plan.entityType, normalized),
          changes: computeChanges(plan.entityType, 'DELETE', normalized, null),
          actorId,
          batchId: null,
        })
        deleted++
        if (plan.entityType === 'RECORD') collectRecordAccounts(row, affectedAccounts)
        continue
      }

      if (plan.kind === 'update') {
        const { data, attachmentIds } = buildUndoUpdate(plan.entityType, plan.fields)
        const updateData: any = { ...data }
        if (plan.entityType === 'RECORD' && attachmentIds !== null) {
          const uniqueIds = [...new Set(attachmentIds)]
          if (uniqueIds.length > 0) {
            const found = await tx.recordAttachment.count({ where: { id: { in: uniqueIds } } })
            if (found !== uniqueIds.length) {
              throw new OperationUndoConflictError('要还原的附件已不存在，无法撤销')
            }
          }
          updateData.recordAttachments = { set: uniqueIds.map((id: string) => ({ id })) }
        }
        const updatedRow = await tx[model].update({
          where: { id: plan.entityId },
          data: updateData,
        })
        const changes: OperationLogChange[] = plan.fields
          .map((f) => ({
            field: f.field,
            before: currentNormalizedValue(plan.entityType, f.field, row),
            after: f.before,
          }))
          .filter((c) => JSON.stringify(c.before) !== JSON.stringify(c.after))
        if (changes.length > 0) {
          await logOperation(tx, {
            accountBookId: bookId,
            action: 'UPDATE',
            entityType: plan.entityType,
            entityId: plan.entityId,
            entityLabel: buildEntityLabel(plan.entityType, updatedRow),
            changes,
            actorId,
            batchId: null,
          })
        }
        updated++
        if (plan.entityType === 'RECORD') {
          collectRecordAccounts(row, affectedAccounts)
          collectRecordAccounts(updatedRow, affectedAccounts)
        }
        continue
      }

      // delete → 从回收站恢复
      const data: any = { deletedAt: null, deletedBy: null }
      if (plan.entityType === 'ACCOUNT') data.status = 'ACTIVE'
      if (plan.entityType === 'RECURRING') {
        const next = nextGenerateAtFor(row, now, holidays)
        if (next) data.nextGenerateAt = next
      }
      await tx[model].update({ where: { id: plan.entityId }, data })
      await logOperation(tx, {
        accountBookId: bookId,
        action: 'RESTORE',
        entityType: plan.entityType,
        entityId: plan.entityId,
        entityLabel: buildEntityLabel(plan.entityType, row),
        changes: [],
        actorId,
        batchId: null,
      })
      restored++
      if (plan.entityType === 'RECORD') collectRecordAccounts(row, affectedAccounts)
    }

    return { restored, updated, deleted }
  })

  // 重算余额：排除已被删除的账户
  for (const accId of affectedAccounts) {
    const acc = await rawPrisma.account.findUnique({ where: { id: accId }, select: { deletedAt: true } })
    if (acc && !acc.deletedAt) {
      try {
        await refreshAccountBalance(accId)
      } catch {
        /* ignore */
      }
    }
  }

  return {
    success: true,
    batchId,
    undone: logs.length,
    restored: result.restored,
    updated: result.updated,
    deleted: result.deleted,
  }
}
