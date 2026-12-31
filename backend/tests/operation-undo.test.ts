import { describe, expect, it } from 'vitest'
import {
  buildUndoPlans,
  buildUndoUpdate,
  isBatchUndoable,
  toPrismaFieldValue,
  type UndoLogLike,
} from '../src/services/operation-undo.js'
import { executeToolWithContext } from '../src/services/ai/runtime/run-tool.js'
import { currentBatchId, currentSource } from '../src/lib/request-context.js'

const changes = (list: Array<{ field: string; before: unknown; after: unknown }>) => JSON.stringify(list)

describe('operation-undo 纯逻辑', () => {
  it('isBatchUndoable：仅 CREATE/UPDATE/DELETE 且未撤销的批次可撤销', () => {
    expect(isBatchUndoable([{ action: 'UPDATE' }, { action: 'DELETE' }])).toBe(true)
    expect(isBatchUndoable([{ action: 'RESTORE' }])).toBe(false)
    expect(isBatchUndoable([{ action: 'PURGE' }])).toBe(false)
    expect(isBatchUndoable([{ action: 'UPDATE', undoneAt: '2026-12-31T00:00:00.000Z' }])).toBe(false)
    expect(isBatchUndoable([])).toBe(false)
  })

  it('UPDATE 批次：每字段取首次 before 还原、最后 after 校验；同实体多条日志合并', () => {
    const logs: UndoLogLike[] = [
      {
        action: 'UPDATE', entityType: 'RECORD', entityId: 'r1', entityLabel: '支出 ¥10.00',
        changes: changes([{ field: 'amount', before: 10, after: 20 }, { field: 'remark', before: '旧', after: '新' }]),
      },
      {
        action: 'UPDATE', entityType: 'RECORD', entityId: 'r1', entityLabel: '支出 ¥20.00',
        changes: changes([{ field: 'amount', before: 20, after: 30 }]),
      },
    ]
    const { plans, unsupported } = buildUndoPlans(logs)
    expect(unsupported).toEqual([])
    expect(plans).toHaveLength(1)
    expect(plans[0]).toMatchObject({ entityType: 'RECORD', entityId: 'r1', kind: 'update' })
    expect(plans[0].fields).toEqual([
      { field: 'amount', before: 10, expectedAfter: 30 },
      { field: 'remark', before: '旧', expectedAfter: '新' },
    ])
  })

  it('去重合并批次：保留记录还原字段 + 被合并记录从回收站恢复', () => {
    const logs: UndoLogLike[] = [
      {
        action: 'UPDATE', entityType: 'RECORD', entityId: 'keep', entityLabel: '支出 ¥10.00',
        changes: changes([{ field: 'attachmentIds', before: ['a1'], after: ['a1', 'a2'] }]),
      },
      { action: 'DELETE', entityType: 'RECORD', entityId: 'dup', entityLabel: '支出 ¥10.00', changes: '[]' },
    ]
    const { plans, unsupported } = buildUndoPlans(logs)
    expect(unsupported).toEqual([])
    expect(plans.map((p) => [p.entityId, p.kind])).toEqual([['keep', 'update'], ['dup', 'delete']])
  })

  it('批量新建后追加附件（CREATE + UPDATE）仍按新建撤销；CREATE+DELETE 组合不支持', () => {
    const createWithUpdate: UndoLogLike[] = [
      { action: 'CREATE', entityType: 'RECORD', entityId: 'r1' },
      { action: 'UPDATE', entityType: 'RECORD', entityId: 'r1', changes: changes([{ field: 'attachmentIds', before: [], after: ['a1'] }]) },
    ]
    expect(buildUndoPlans(createWithUpdate)).toMatchObject({
      unsupported: [],
      plans: [{ entityType: 'RECORD', entityId: 'r1', kind: 'create' }],
    })

    const mixed: UndoLogLike[] = [
      { action: 'CREATE', entityType: 'RECORD', entityId: 'r1' },
      { action: 'DELETE', entityType: 'RECORD', entityId: 'r1' },
    ]
    expect(buildUndoPlans(mixed).unsupported.length).toBeGreaterThan(0)
  })

  it('字段值转换：日期/平账时间转 Date，tags 转 JSON，空值落空', () => {
    const d = toPrismaFieldValue('date', '2026-12-31T00:00:00.000Z') as Date
    expect(d instanceof Date).toBe(true)
    expect(d.toISOString()).toBe('2026-12-31T00:00:00.000Z')
    expect(toPrismaFieldValue('offsetAt', null)).toBeNull()
    expect(toPrismaFieldValue('tags', ['餐饮', '聚餐'])).toBe('["餐饮","聚餐"]')
    expect(toPrismaFieldValue('tags', [])).toBe('[]')
    expect(toPrismaFieldValue('scheduleRule', { unit: 'month', interval: 1 })).toBe('{"unit":"month","interval":1}')
    expect(toPrismaFieldValue('remark', null)).toBeNull()
  })

  it('buildUndoUpdate：attachmentIds 单独走关系 set，不混进标量 data', () => {
    const { data, attachmentIds } = buildUndoUpdate('RECORD', [
      { field: 'amount', before: 10, expectedAfter: 20 },
      { field: 'attachmentIds', before: ['a1'], expectedAfter: ['a1', 'a2'] },
    ])
    expect(data).toEqual({ amount: 10 })
    expect(attachmentIds).toEqual(['a1'])
  })
})

describe('AI 工具执行上下文（确认续流路径共用）', () => {
  it('批量工具带 source=AI 与 batchId；单条工具仅 source=AI', async () => {
    const seen: Array<{ name: string; source: string; batchId?: string }> = []
    const makeTool = (name: string) => ({
      name,
      execute: async () => {
        // 模拟真实工具：多次 await 之后上下文仍应保持（Prisma 查询在 await 间执行）
        await new Promise((resolve) => setTimeout(resolve, 1))
        seen.push({ name, source: currentSource(), batchId: currentBatchId() })
        return { ok: true }
      },
    })
    await executeToolWithContext(makeTool('batch_update_records') as any, {}, { userId: 'u1', accountBookId: 'b1' } as any)
    await executeToolWithContext(makeTool('update_record') as any, {}, { userId: 'u1', accountBookId: 'b1' } as any)

    expect(seen[0].source).toBe('AI')
    expect(seen[0].batchId).toBeTruthy()
    expect(seen[1].source).toBe('AI')
    expect(seen[1].batchId).toBeUndefined()
    // 同一批次内的多次调用拥有独立批次号，不会串批
    const another: string[] = []
    const multiTool = {
      name: 'batch_delete_records',
      execute: async () => {
        another.push(currentBatchId() || '')
        return null
      },
    }
    await executeToolWithContext(multiTool as any, {}, { userId: 'u1', accountBookId: 'b1' } as any)
    expect(another[0]).toBeTruthy()
    expect(another[0]).not.toBe(seen[0].batchId)
  })
})
