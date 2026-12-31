import {
  OPERATION_FIELD_WHITELIST,
  OPERATION_VALUE_LABELS,
  type OperationAction,
  type OperationEntityType,
  type OperationLogChange,
} from '@homibook/core'
import { getRequestContext, type RequestSource } from '../lib/request-context.js'

export type AuditModel = 'record' | 'account' | 'budget' | 'recurringTransaction'

export const AUDIT_MODEL_ENTITY: Record<AuditModel, OperationEntityType> = {
  record: 'RECORD',
  account: 'ACCOUNT',
  budget: 'BUDGET',
  recurringTransaction: 'RECURRING',
}

const ACTOR_NAME_TTL_MS = 5 * 60 * 1000
const actorNameCache = new Map<string, { name: string; at: number }>()

/** 解析操作人名称快照（昵称 > 用户名 > 邮箱），带短期缓存；查询用 raw 以包含已软删用户 */
export async function resolveActorName(client: any, actorId: string): Promise<string> {
  const cached = actorNameCache.get(actorId)
  if (cached && Date.now() - cached.at < ACTOR_NAME_TTL_MS) return cached.name
  let name = actorId
  try {
    const user = await client.user.findUnique({
      where: { id: actorId },
      select: { nickname: true, username: true, email: true },
    })
    if (user) name = user.nickname || user.username || user.email || actorId
  } catch { /* 查询失败退回 id */ }
  actorNameCache.set(actorId, { name, at: Date.now() })
  return name
}

/** 字段值归一化：Date → ISO、tags/scheduleRule JSON 字符串 → 数组/对象，便于比较与展示 */
export function normalizeFieldValue(field: string, value: unknown): unknown {
  if (value === undefined || value === null) return null
  if (value instanceof Date) return value.toISOString()
  if ((field === 'tags' || field === 'scheduleRule') && typeof value === 'string') {
    try { return JSON.parse(value) } catch { return value }
  }
  return value
}

function isEmptyValue(v: unknown): boolean {
  return v === null || v === undefined || (Array.isArray(v) && v.length === 0) || v === ''
}

/** 计算字段级变更（白名单字段）：CREATE 记录新增值，DELETE 记录删除前值，UPDATE 记录前后差异 */
export function computeChanges(
  entityType: OperationEntityType,
  action: OperationAction,
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): OperationLogChange[] {
  const fields = OPERATION_FIELD_WHITELIST[entityType]
  const changes: OperationLogChange[] = []
  if (action === 'CREATE') {
    for (const field of fields) {
      const v = normalizeFieldValue(field, after?.[field])
      if (!isEmptyValue(v)) changes.push({ field, before: null, after: v })
    }
  } else if (action === 'DELETE') {
    for (const field of fields) {
      const v = normalizeFieldValue(field, before?.[field])
      if (!isEmptyValue(v)) changes.push({ field, before: v, after: null })
    }
  } else if (action === 'UPDATE') {
    for (const field of fields) {
      const b = normalizeFieldValue(field, before?.[field])
      const a = normalizeFieldValue(field, after?.[field])
      if (JSON.stringify(b) !== JSON.stringify(a)) changes.push({ field, before: b, after: a })
    }
  }
  return changes
}

function typeLabel(type: unknown): string {
  return OPERATION_VALUE_LABELS.type[String(type)] || String(type ?? '')
}

/** 实体摘要快照（列表展示用，写入时固化，避免后续实体变更导致日志难以理解） */
export function buildEntityLabel(entityType: OperationEntityType, row: Record<string, any> | null | undefined): string | null {
  if (!row) return null
  switch (entityType) {
    case 'RECORD': {
      const date = row.date instanceof Date ? row.date.toISOString().slice(0, 10) : String(row.date ?? '').slice(0, 10)
      const remark = row.remark ? ` · ${String(row.remark).slice(0, 30)}` : ''
      return `${date} ${typeLabel(row.type)} ¥${Number(row.amount ?? 0).toFixed(2)}${remark}`.trim()
    }
    case 'ACCOUNT':
      return String(row.name ?? '')
    case 'BUDGET': {
      const period = row.type === 'FIXED' ? `${row.year}-${String(row.month).padStart(2, '0')}` : '项目'
      return `${row.name ?? ''}（${period}）`
    }
    case 'RECURRING': {
      const name = row.name ? String(row.name) : `${typeLabel(row.type)} ¥${Number(row.amount ?? 0).toFixed(2)}`
      return name
    }
    default:
      return null
  }
}

export interface LogOperationInput {
  accountBookId: string
  action: OperationAction
  entityType: OperationEntityType
  entityId: string
  entityLabel?: string | null
  changes?: OperationLogChange[]
  /** 未传时取当前请求上下文 */
  actorId?: string
  actorName?: string
  source?: RequestSource
  batchId?: string | null
}

/**
 * 写入一条操作日志（失败不影响主流程）。
 * 无操作人（非请求/非系统任务）时不写，避免脚本/种子数据产生噪音日志。
 */
export async function logOperation(client: any, input: LogOperationInput): Promise<void> {
  try {
    const ctx = getRequestContext()
    const actorId = input.actorId ?? ctx?.actorId
    if (!actorId) return
    const actorName = input.actorName ?? ctx?.actorName ?? await resolveActorName(client, actorId)
    const source = input.source ?? ctx?.source ?? 'WEB'
    const batchId = input.batchId !== undefined ? input.batchId : (ctx?.batchId ?? null)
    await client.operationLog.create({
      data: {
        accountBookId: input.accountBookId,
        actorId,
        actorName,
        source,
        action: input.action,
        entityType: input.entityType,
        entityId: input.entityId,
        entityLabel: input.entityLabel ?? null,
        batchId: batchId ?? null,
        changes: input.changes ? JSON.stringify(input.changes) : null,
      },
    })
  } catch {
    // 操作日志写入失败不影响主流程
  }
}
