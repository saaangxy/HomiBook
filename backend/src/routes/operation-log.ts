import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import {
  OPERATION_ACTIONS,
  OPERATION_ACTION_LABELS,
  OPERATION_ENTITY_LABELS,
  OPERATION_ENTITY_TYPES,
  OPERATION_SOURCES,
  OPERATION_SOURCE_LABELS,
  type OperationLogChange,
  type OperationLogGroup,
  type OperationLogItem,
} from '@homibook/core'
import { prisma, rawPrisma } from '../app.js'
import { authenticate, assertIsMember } from '../middleware/auth.js'
import { zSchema } from '../lib/schema-helpers.js'
import { dayStart, dayEnd } from '../lib/date-time.js'
import {
  isBatchUndoable,
  OperationUndoConflictError,
  undoOperationBatch,
} from '../services/operation-undo.js'

const ACCOUNT_FIELDS = new Set(['accountId', 'fromAccountId', 'toAccountId'])
const MAX_SCAN_ROWS = 5000

function parseLogRow(row: any): OperationLogItem {
  let changes: OperationLogChange[] = []
  try {
    changes = row.changes ? JSON.parse(row.changes) : []
  } catch {
    changes = []
  }
  return {
    id: row.id,
    accountBookId: row.accountBookId,
    actorId: row.actorId,
    actorName: row.actorName ?? null,
    source: row.source,
    action: row.action,
    entityType: row.entityType,
    entityId: row.entityId,
    entityLabel: row.entityLabel ?? null,
    batchId: row.batchId ?? null,
    changes: Array.isArray(changes) ? changes : [],
    undoneAt: row.undoneAt instanceof Date ? row.undoneAt.toISOString() : (row.undoneAt ? String(row.undoneAt) : null),
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  }
}

/** 把变更里的账户/归属人/分类 id 解析成名称，便于详情展示（查询含已软删对象） */
async function resolveReferenceValues(items: OperationLogItem[]): Promise<OperationLogItem[]> {
  const accountIds = new Set<string>()
  const userIds = new Set<string>()
  const categoryCodes = new Set<string>()
  for (const item of items) {
    if (item.entityType !== 'RECORD' && item.entityType !== 'RECURRING') continue
    for (const c of item.changes) {
      for (const v of [c.before, c.after]) {
        if (typeof v !== 'string' || !v) continue
        if (ACCOUNT_FIELDS.has(c.field)) accountIds.add(v)
        else if (c.field === 'ownerId') userIds.add(v)
        else if (c.field === 'categoryCode') categoryCodes.add(v)
      }
    }
  }
  if (accountIds.size === 0 && userIds.size === 0 && categoryCodes.size === 0) return items

  const [accounts, users, dicts] = await Promise.all([
    accountIds.size > 0
      ? rawPrisma.account.findMany({ where: { id: { in: [...accountIds] } }, select: { id: true, name: true } })
      : Promise.resolve([]),
    userIds.size > 0
      ? rawPrisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, nickname: true, username: true, email: true } })
      : Promise.resolve([]),
    categoryCodes.size > 0
      ? rawPrisma.dictionary.findMany({ where: { code: { in: [...categoryCodes] } }, select: { code: true, label: true } })
      : Promise.resolve([]),
  ])
  const accMap = new Map(accounts.map((a) => [a.id, a.name]))
  const userMap = new Map(users.map((u) => [u.id, u.nickname || u.username || u.email]))
  const catMap = new Map<string, string>()
  for (const d of dicts) if (!catMap.has(d.code)) catMap.set(d.code, d.label)

  const resolve = (map: Map<string, string>, v: unknown) =>
    (typeof v === 'string' && map.has(v) ? map.get(v)! : v)

  return items.map((item) => ({
    ...item,
    changes: item.changes.map((c) => {
      if (ACCOUNT_FIELDS.has(c.field)) return { ...c, before: resolve(accMap, c.before), after: resolve(accMap, c.after) }
      if (c.field === 'ownerId') return { ...c, before: resolve(userMap, c.before), after: resolve(userMap, c.after) }
      if (c.field === 'categoryCode') return { ...c, before: resolve(catMap, c.before), after: resolve(catMap, c.after) }
      return c
    }),
  }))
}

/** 按 batchId 归组：批次显示摘要行，单条日志独立成组 */
function groupLogs(items: OperationLogItem[]): OperationLogGroup[] {
  const map = new Map<string, OperationLogItem[]>()
  for (const item of items) {
    const key = item.batchId ? `batch:${item.batchId}` : `single:${item.id}`
    const list = map.get(key)
    if (list) list.push(item)
    else map.set(key, [item])
  }
  const groups: OperationLogGroup[] = []
  for (const [key, list] of map) {
    const sorted = [...list].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
    const newest = sorted[sorted.length - 1]
    const batchId = key.startsWith('batch:') ? newest.batchId : null
    const sourceLabel = OPERATION_SOURCE_LABELS[newest.source as keyof typeof OPERATION_SOURCE_LABELS] || newest.source
    let summary: string
    if (batchId) {
      const actions = [...new Set(sorted.map((i) => OPERATION_ACTION_LABELS[i.action as keyof typeof OPERATION_ACTION_LABELS] || i.action))]
      const entities = [...new Set(sorted.map((i) => OPERATION_ENTITY_LABELS[i.entityType as keyof typeof OPERATION_ENTITY_LABELS] || i.entityType))]
      summary = `${newest.actorName || '未知用户'} · ${sourceLabel} · ${actions.join('/')}${entities.join('/')} ${sorted.length} 条`
    } else {
      const actionLabel = OPERATION_ACTION_LABELS[newest.action as keyof typeof OPERATION_ACTION_LABELS] || newest.action
      const entityLabel = OPERATION_ENTITY_LABELS[newest.entityType as keyof typeof OPERATION_ENTITY_LABELS] || newest.entityType
      summary = `${actionLabel}${entityLabel}`
    }
    const undone = sorted.some((i) => !!i.undoneAt)
    groups.push({
      batchId,
      items: sorted,
      summary,
      createdAt: newest.createdAt,
      actorName: newest.actorName,
      source: newest.source,
      action: newest.action,
      entityType: newest.entityType,
      count: sorted.length,
      undoable: !!batchId && !undone && isBatchUndoable(sorted),
      undone,
    })
  }
  groups.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
  return groups
}

export async function operationLogRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // 操作日志列表（按账本隔离；支持实体类型/动作/来源/操作人/日期/关键词筛选；按 batchId 归组）
  app.get('/', {
    schema: {
      description: '获取操作日志列表（按批次归组，支持筛选与分页）',
      tags: ['操作日志'],
      querystring: zSchema(z.object({
        bookId: z.string().min(1),
        entityType: z.enum(OPERATION_ENTITY_TYPES).optional(),
        action: z.enum(OPERATION_ACTIONS).optional(),
        source: z.enum(OPERATION_SOURCES).optional(),
        actorId: z.string().optional(),
        dateFrom: z.string().optional(),
        dateTo: z.string().optional(),
        keyword: z.string().optional(),
        page: z.coerce.number().int().min(1).optional(),
        pageSize: z.coerce.number().int().min(1).max(100).optional(),
      })),
    },
  }, async (req, reply) => {
    const q = req.query as {
      bookId: string
      entityType?: string
      action?: string
      source?: string
      actorId?: string
      dateFrom?: string
      dateTo?: string
      keyword?: string
      page?: number
      pageSize?: number
    }
    const userId = (req as any).user.id as string
    try {
      await assertIsMember(q.bookId, userId)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }

    const where: any = { accountBookId: q.bookId }
    if (q.entityType) where.entityType = q.entityType
    if (q.action) where.action = q.action
    if (q.source) where.source = q.source
    if (q.actorId) where.actorId = q.actorId
    if (q.dateFrom || q.dateTo) {
      where.createdAt = {}
      if (q.dateFrom) where.createdAt.gte = dayStart(q.dateFrom)
      if (q.dateTo) where.createdAt.lte = dayEnd(q.dateTo)
    }
    if (q.keyword?.trim()) {
      const kw = q.keyword.trim()
      where.OR = [
        { entityLabel: { contains: kw } },
        { actorName: { contains: kw } },
        { entityId: kw },
      ]
    }

    const rows = await prisma.operationLog.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: MAX_SCAN_ROWS,
    })
    const items = await resolveReferenceValues(rows.map(parseLogRow))
    const groups = groupLogs(items)
    const page = q.page && q.page > 0 ? q.page : 1
    const pageSize = q.pageSize && q.pageSize > 0 ? q.pageSize : 20
    const start = (page - 1) * pageSize
    return {
      groups: groups.slice(start, start + pageSize),
      total: groups.length,
      page,
      pageSize,
    }
  })

  // 批次明细（展开批次摘要时按需加载完整条目）
  app.get('/batch/:batchId', {
    schema: {
      description: '获取指定批次的操作日志明细',
      tags: ['操作日志'],
      params: zSchema(z.object({ batchId: z.string().min(1) })),
      querystring: zSchema(z.object({ bookId: z.string().min(1) })),
    },
  }, async (req, reply) => {
    const { batchId } = req.params as { batchId: string }
    const { bookId } = req.query as { bookId: string }
    const userId = (req as any).user.id as string
    try {
      await assertIsMember(bookId, userId)
    } catch (e: any) {
      return reply.status(e.statusCode || 403).send({ message: e.message })
    }
    const rows = await prisma.operationLog.findMany({
      where: { accountBookId: bookId, batchId },
      orderBy: { createdAt: 'asc' },
    })
    const items = await resolveReferenceValues(rows.map(parseLogRow))
    return { items }
  })

  // A8 批量操作撤销：按批次反向还原（整批原子；冲突或不可撤销返回 409）
  app.post('/undo', {
    schema: {
      description: '撤销一个批量操作批次（按批次日志反向还原，冲突或不可撤销时整批拒绝）',
      tags: ['操作日志'],
      body: zSchema(z.object({
        bookId: z.string().min(1),
        batchId: z.string().min(1),
      })),
    },
  }, async (req, reply) => {
    const { bookId, batchId } = req.body as { bookId: string; batchId: string }
    const userId = (req as any).user.id as string
    try {
      await assertIsMember(bookId, userId)
      return await undoOperationBatch(bookId, batchId)
    } catch (e: any) {
      if (e instanceof OperationUndoConflictError) {
        return reply.status(409).send({ message: e.message, conflicts: e.conflicts })
      }
      return reply.status(e?.statusCode || 500).send({ message: e?.message || '撤销失败' })
    }
  })
}
