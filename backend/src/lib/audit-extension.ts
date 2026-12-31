import type { OperationAction, OperationEntityType } from '@homibook/core'
import { getRequestContext } from './request-context.js'
import {
  AUDIT_MODEL_ENTITY,
  buildEntityLabel,
  computeChanges,
  logOperation,
  type AuditModel,
} from '../services/operation-log.js'

/**
 * A7 操作日志：Prisma 查询扩展（与软删扩展同层）。
 *
 * - 拦截 create / update / updateMany / upsert，用 rawPrisma 读取变更前快照，做字段级 diff
 * - 变更后状态直接由 query 返回值 / args.data 推导（不依赖事务内二次查询，避免事务隔离与连接死锁）
 * - 软删除/恢复统一走 updateMany 设置 deletedAt，由 deletedAt 状态跃迁识别为 DELETE / RESTORE
 * - 白名单字段外的内部字段（updatedAt、account.balance、nextGenerateAt 等）变化不记日志
 * - 快照与日志写入都走未扩展的 rawPrisma，避免递归
 */

function snapshotInclude(model: AuditModel) {
  return model === 'record' ? { recordAttachments: { select: { id: true } } } : undefined
}

function normalizeRow(model: AuditModel, row: any): any {
  if (!row) return null
  if (model === 'record') {
    const { recordAttachments, ...rest } = row
    const attachmentIds = Array.isArray(recordAttachments)
      ? recordAttachments.map((a: any) => a.id).sort()
      : rest.attachmentIds
    return { ...rest, attachmentIds }
  }
  return row
}

/** 对流水附件的 set/connect/disconnect 关系操作应用到 attachmentIds 数组 */
function applyAttachmentOps(model: AuditModel, base: any, data: any): any {
  if (model !== 'record' || !data || typeof data !== 'object') return base
  const rel = data.recordAttachments
  if (!rel || typeof rel !== 'object') return base
  let ids: string[] = Array.isArray(base?.attachmentIds) ? [...base.attachmentIds] : []
  if (Array.isArray(rel.set)) ids = rel.set.map((x: any) => x.id).filter(Boolean)
  if (Array.isArray(rel.connect)) {
    for (const c of rel.connect) if (c?.id && !ids.includes(c.id)) ids.push(c.id)
  }
  if (Array.isArray(rel.disconnect)) {
    const removed = new Set(rel.disconnect.map((x: any) => x?.id).filter(Boolean))
    ids = ids.filter((id) => !removed.has(id))
  }
  return { ...base, attachmentIds: ids.sort() }
}

/** 把 update 的 data（标量字段）合并到 before 上，得到变更后的字段快照 */
function applyUpdateData(model: AuditModel, before: any, data: any): any {
  const after: any = { ...(before ?? {}) }
  if (data && typeof data === 'object') {
    for (const [key, value] of Object.entries(data)) {
      if (key === 'recordAttachments') continue
      if (value === undefined) continue
      // updateMany 支持 increment/decrement 等原子操作；非日期普通对象不做直接赋值
      if (value && typeof value === 'object' && !(value instanceof Date) && !Array.isArray(value) && !('set' in (value as any))) {
        const op = value as Record<string, number>
        if (typeof op.increment === 'number' && typeof after[key] === 'number') {
          after[key] = after[key] + op.increment
        } else if (typeof op.decrement === 'number' && typeof after[key] === 'number') {
          after[key] = after[key] - op.decrement
        }
        continue
      }
      after[key] = value
    }
  }
  return applyAttachmentOps(model, after, data)
}

async function fetchOne(client: any, model: AuditModel, id: string): Promise<any | null> {
  if (!id) return null
  try {
    const row = await client[model].findUnique({ where: { id }, include: snapshotInclude(model) })
    return normalizeRow(model, row)
  } catch {
    return null
  }
}

function hasActor(): boolean {
  return !!getRequestContext()?.actorId
}

async function writeAudit(
  client: any,
  model: AuditModel,
  action: OperationAction,
  before: any | null,
  after: any | null,
): Promise<void> {
  const entityType: OperationEntityType = AUDIT_MODEL_ENTITY[model]
  const row = after ?? before
  const accountBookId = row?.accountBookId
  if (!accountBookId || !row?.id) return
  const changes = computeChanges(entityType, action, before, after)
  if (action === 'UPDATE' && changes.length === 0) return
  await logOperation(client, {
    accountBookId,
    action,
    entityType,
    entityId: String(row.id),
    entityLabel: buildEntityLabel(entityType, row),
    changes,
  })
}

async function writeTransition(client: any, model: AuditModel, before: any, after: any): Promise<void> {
  if (!before || !after) return
  let action: OperationAction = 'UPDATE'
  if (!before.deletedAt && after.deletedAt) action = 'DELETE'
  else if (before.deletedAt && !after.deletedAt) action = 'RESTORE'
  await writeAudit(client, model, action, before, after)
}

/** 为指定模型构造操作日志查询扩展（client 为未扩展的 rawPrisma） */
export function createAuditQuery(model: AuditModel, client: any) {
  return {
    async create({ args, query }: any) {
      const result = await query(args)
      if (!hasActor() || !result?.id) return result
      // create 返回完整行时直接用；带 select 时用 args.data + 返回值兜底（事务内不依赖二次查询）
      const dataFallback = { ...(args?.data ?? {}), ...result }
      const hasFullRow = result.accountBookId !== undefined
      const after = hasFullRow
        ? applyAttachmentOps(model, normalizeRow(model, result), args?.data)
        : applyAttachmentOps(model, normalizeRow(model, dataFallback), args?.data)
      await writeAudit(client, model, 'CREATE', null, after)
      return result
    },
    async update({ args, query }: any) {
      const active = hasActor()
      const id = args?.where?.id as string | undefined
      const before = active && id ? await fetchOne(client, model, id) : null
      const result = await query(args)
      if (!active) return result
      const hasFullRow = result?.accountBookId !== undefined
      let after: any
      if (hasFullRow) {
        after = normalizeRow(model, result)
        // update 未带 include 时返回值不含附件关系：沿用变更前附件，再叠加本次关系操作
        if (model === 'record' && result.recordAttachments === undefined && before) {
          after = { ...after, attachmentIds: before.attachmentIds }
        }
        after = applyAttachmentOps(model, after, args?.data)
      } else {
        after = applyUpdateData(model, before, args?.data)
      }
      await writeTransition(client, model, before, after)
      return result
    },
    async updateMany({ args, query }: any) {
      const active = hasActor()
      let beforeRows: any[] = []
      if (active) {
        try {
          const rows = await client[model].findMany({ where: args.where, include: snapshotInclude(model) })
          beforeRows = rows.map((r: any) => normalizeRow(model, r))
        } catch {
          beforeRows = []
        }
      }
      const result = await query(args)
      if (!active || beforeRows.length === 0) return result
      for (const before of beforeRows) {
        const after = applyUpdateData(model, before, args?.data)
        await writeTransition(client, model, before, after)
      }
      return result
    },
    async upsert({ args, query }: any) {
      const active = hasActor()
      const id = args?.where?.id as string | undefined
      const before = active && id ? await fetchOne(client, model, id) : null
      const result = await query(args)
      if (!active) return result
      const after = normalizeRow(model, { ...(args?.create ?? {}), ...result })
      if (!before) await writeAudit(client, model, 'CREATE', null, after)
      else await writeTransition(client, model, before, after)
      return result
    },
  }
}
