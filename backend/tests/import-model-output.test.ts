import { describe, expect, it } from 'vitest'
import { compactImportModelOutput } from '../src/services/ai/tools/import-model-result.js'
import { splitResultBatches } from '../src/services/ai/chat/sse.js'

describe('compactImportModelOutput', () => {
  const previewData = {
    source: 'csv',
    mode: 'preview',
    records: Array.from({ length: 300 }, (_, i) => ({ rowIndex: i + 1, remark: 'x' })),
    unrecognizedRecords: [],
    missingToTransfers: [{ rowIndex: 1 }],
    unmatchedAccounts: [{ csvName: '微信' }],
    unmatchedCategories: [{ sourceCategory: '餐饮美食', types: ['EXPENSE'], suggestedCode: '餐饮', aiTargetCode: '餐饮', aiRecordType: 'EXPENSE', payerContains: '美团', descriptionContains: '', unmatchedRowCount: 1, sameNameWrongGroup: false, hasRules: true }],
    unmatchedOwners: [],
    members: [{ id: 'u1', name: '我' }],
    ownerMatched: {},
    allDictItems: [{ code: '餐饮', label: '餐饮', group: 'transaction_category_expense' }],
    accounts: [{ id: 'a1', name: '微信', type: 'WECHAT' }],
    accountBookId: 'book1',
    accountMappingNames: { 微信: '微信' },
    newAccountCreations: [],
    stats: { totalLines: 300, parsedRows: 300, skippedRows: 0, unrecognizedCount: 0, errors: [] },
  }

  it('preview 结果: 去掉 records 明细, 保留摘要与分类/账户清单', () => {
    const compact = compactImportModelOutput('preview_import', { success: true, data: previewData })
    expect(compact.data.records).toBeUndefined()
    expect(compact.data.missingToTransfers).toBeUndefined()
    expect(compact.data.recordCount).toBe(300)
    expect(compact.data.missingToTransferCount).toBe(1)
    expect(compact.data.unmatchedCategories).toEqual([
      { sourceCategory: '餐饮美食', types: ['EXPENSE'], suggestedCode: '餐饮', aiTargetCode: '餐饮', aiRecordType: 'EXPENSE', payerContains: '美团', unmatchedRowCount: 1, hasRules: true },
    ])
    expect(compact.data.allDictItems).toHaveLength(1)
    expect(compact.data.message).toContain('等待用户确认')
  })

  it('confirm_preview 结果: 去掉 records, 保留裁决结果', () => {
    const data = { mode: 'confirm_preview', source: 'csv', attachmentId: 'att1', records: new Array(300).fill({}), stats: { totalRecords: 300 }, canProceed: true, blockReasons: [], skippedUnrecognized: 0, accountsToCreate: [], ownerId: 'u1', owners: [], accountBookId: 'book1' }
    const compact = compactImportModelOutput('confirm_import', { success: true, data })
    expect(compact.data.records).toBeUndefined()
    expect(compact.data.canProceed).toBe(true)
    expect(compact.data.stats).toEqual({ totalRecords: 300 })
    expect(compact.data.mode).toBe('confirm_preview')
  })

  it('其他结果原样返回', () => {
    const analyze = { success: true, data: { mode: 'analyze', categorySamples: [] } }
    expect(compactImportModelOutput('preview_import', analyze)).toBe(analyze)
    const imported = { success: true, data: { imported: 10 } }
    expect(compactImportModelOutput('confirm_import', imported)).toBe(imported)
  })
})

describe('splitResultBatches', () => {
  it('拆分超长数组并返回被拆分的字段名(未拆分数组不重复累加)', () => {
    const records = Array.from({ length: 120 }, (_, i) => ({ rowIndex: i + 1 }))
    const unmatchedCategories = Array.from({ length: 52 }, (_, i) => ({ sourceCategory: `c${i}` }))
    const allDictItems = [{ code: 'x' }]
    const result = { success: true, data: { records, unmatchedCategories, allDictItems } }
    const { batches, splitKeys } = splitResultBatches(result, 50)
    expect(splitKeys.sort()).toEqual(['records', 'unmatchedCategories'])
    expect(batches).toHaveLength(3)
    expect(batches.map(b => b.data.records.length)).toEqual([50, 50, 20])
    expect(batches.map(b => b.data.unmatchedCategories.length)).toEqual([50, 2, 0])
    // 未拆分字段每批都完整携带,前端合并时不应追加
    expect(batches.every(b => b.data.allDictItems.length === 1)).toBe(true)
    // 按 splitKeys 合并后与原始数据一致
    const merged: Record<string, any[]> = {}
    for (const b of batches) {
      for (const key of splitKeys) merged[key] = [...(merged[key] ?? []), ...b.data[key]]
    }
    expect(merged.records).toHaveLength(120)
    expect(merged.unmatchedCategories).toHaveLength(52)
  })

  it('没有超长数组时不拆分', () => {
    const result = { success: true, data: { records: [1, 2, 3] } }
    const out = splitResultBatches(result, 50)
    expect(out.batches).toEqual([result])
    expect(out.splitKeys).toEqual([])
  })
})
