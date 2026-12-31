import { describe, expect, it } from 'vitest'
import {
  buildEntityLabel,
  computeChanges,
  normalizeFieldValue,
} from '../src/services/operation-log.js'
import { trashLabel } from '../src/services/trash.js'
import { currentBatchId, currentSource, getRequestContext, patchRequestContext, runWithSource } from '../src/lib/request-context.js'

describe('operation-log 字段级 diff', () => {
  it('normalizeFieldValue：Date 转 ISO、tags JSON 字符串转数组、空值归一为 null', () => {
    const d = new Date('2026-12-31T00:00:00.000Z')
    expect(normalizeFieldValue('date', d)).toBe('2026-12-31T00:00:00.000Z')
    expect(normalizeFieldValue('tags', '["a","b"]')).toEqual(['a', 'b'])
    expect(normalizeFieldValue('amount', undefined)).toBeNull()
    expect(normalizeFieldValue('remark', null)).toBeNull()
  })

  it('CREATE：只记录白名单内非空字段，before 为 null', () => {
    const changes = computeChanges('RECORD', 'CREATE', null, {
      type: 'EXPENSE',
      amount: 30,
      remark: '午饭',
      tags: '[]',
      accountId: 'acc1',
      attachmentIds: [],
      updatedAt: new Date(),
    })
    expect(changes).toEqual([
      { field: 'type', before: null, after: 'EXPENSE' },
      { field: 'amount', before: null, after: 30 },
      { field: 'remark', before: null, after: '午饭' },
      { field: 'accountId', before: null, after: 'acc1' },
    ])
  })

  it('UPDATE：只输出真正变化的字段（含数组/日期/空值变化）', () => {
    const before = {
      type: 'EXPENSE',
      amount: 30,
      date: new Date('2026-12-01T00:00:00.000Z'),
      tags: '["餐饮"]',
      remark: '午饭',
      offsetAt: null,
    }
    const after = {
      type: 'EXPENSE',
      amount: 35,
      date: new Date('2026-12-02T00:00:00.000Z'),
      tags: '["餐饮","聚餐"]',
      remark: '午饭',
      offsetAt: new Date('2026-12-31T00:00:00.000Z'),
    }
    const changes = computeChanges('RECORD', 'UPDATE', before, after)
    expect(changes).toEqual([
      { field: 'amount', before: 30, after: 35 },
      { field: 'date', before: '2026-12-01T00:00:00.000Z', after: '2026-12-02T00:00:00.000Z' },
      { field: 'tags', before: ['餐饮'], after: ['餐饮', '聚餐'] },
      { field: 'offsetAt', before: null, after: '2026-12-31T00:00:00.000Z' },
    ])
  })

  it('UPDATE：内部字段（balance/updatedAt/nextGenerateAt）变化不产生变更', () => {
    const before = { name: '招行', balance: 100, updatedAt: new Date('2026-12-01'), status: 'ACTIVE' }
    const after = { name: '招行', balance: 80, updatedAt: new Date('2026-12-02'), status: 'ACTIVE' }
    expect(computeChanges('ACCOUNT', 'UPDATE', before, after)).toEqual([])
  })

  it('DELETE：记录删除前白名单字段值，after 为 null', () => {
    const changes = computeChanges('BUDGET', 'DELETE', { name: '餐饮预算', amount: 1000, year: 2026, month: 12, tags: '[]' }, null)
    expect(changes).toEqual([
      { field: 'name', before: '餐饮预算', after: null },
      { field: 'year', before: 2026, after: null },
      { field: 'month', before: 12, after: null },
      { field: 'amount', before: 1000, after: null },
    ])
  })

  it('RESTORE：无字段变更', () => {
    expect(computeChanges('RECORD', 'RESTORE', { amount: 1 }, { amount: 1 })).toEqual([])
  })

  it('buildEntityLabel：生成可读摘要快照', () => {
    expect(buildEntityLabel('RECORD', {
      type: 'EXPENSE', amount: 30, date: new Date('2026-12-31T00:00:00.000Z'), remark: '午饭',
    })).toBe('2026-12-31 支出 ¥30.00 · 午饭')
    expect(buildEntityLabel('ACCOUNT', { name: '支付宝' })).toBe('支付宝')
    expect(buildEntityLabel('BUDGET', { name: '餐饮', type: 'FIXED', year: 2026, month: 3 })).toBe('餐饮（2026-03）')
    expect(buildEntityLabel('RECURRING', { name: '', type: 'INCOME', amount: 5000 })).toBe('收入 ¥5000.00')
  })
})

describe('trashLabel 回收站条目摘要', () => {
  it('流水：类型+金额 + 日期/备注/交易方', () => {
    expect(trashLabel('RECORD', {
      type: 'EXPENSE', amount: 12.5, date: new Date('2026-12-30T00:00:00.000Z'), remark: '早餐', payer: '包子铺',
    })).toEqual({ label: '支出 ¥12.50', summary: '2026-12-30 · 早餐 · 包子铺' })
  })

  it('预算：月度带年月、项目显示「项目」', () => {
    expect(trashLabel('BUDGET', { name: '餐饮', type: 'FIXED', year: 2026, month: 1, amount: 500 }))
      .toEqual({ label: '餐饮', summary: '2026-01 · ¥500.00' })
    expect(trashLabel('BUDGET', { name: '旅行', type: 'FREE', year: 2026, month: 0, amount: 3000 }))
      .toEqual({ label: '旅行', summary: '项目 · ¥3000.00' })
  })

  it('账户/固定收支', () => {
    expect(trashLabel('ACCOUNT', { name: '招行', type: 'BANK_DEBIT', accountNo: '1234' }))
      .toEqual({ label: '招行', summary: '借记卡 · 1234' })
    expect(trashLabel('RECURRING', { name: '房租', type: 'EXPENSE', amount: 2000, active: false }))
      .toEqual({ label: '房租', summary: '支出 ¥2000.00 · 已停用' })
  })
})

describe('request-context 请求上下文', () => {
  it('runWithSource 临时覆盖来源与批次，继承操作人，执行后恢复', () => {
    expect(getRequestContext()).toBeUndefined()
    expect(currentSource()).toBe('WEB')
    expect(currentBatchId()).toBeUndefined()

    const inner = runWithSource('IMPORT', () => {
      patchRequestContext({ actorId: 'u1' })
      return runWithSource('AI', () => ({
        source: currentSource(),
        actorId: getRequestContext()?.actorId,
        batchId: currentBatchId(),
      }), 'batch-1')
    }, 'import-batch')

    expect(inner).toEqual({ source: 'AI', actorId: 'u1', batchId: 'batch-1' })
    expect(getRequestContext()).toBeUndefined()
  })
})
