import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockCategoryMappingFindMany, mockDictionaryFindMany } = vi.hoisted(() => ({
  mockCategoryMappingFindMany: vi.fn(),
  mockDictionaryFindMany: vi.fn(),
}))

vi.mock('../src/app.js', () => ({
  prisma: {
    importCategoryMapping: { findMany: (...args: any[]) => mockCategoryMappingFindMany(...args) },
    dictionary: { findMany: (...args: any[]) => mockDictionaryFindMany(...args) },
  },
}))

import { applyCategoryMappings } from '../src/services/import/shared.js';
import type { ParsedRow } from '../src/services/import/shared.js';

const row = (over: Partial<ParsedRow>): ParsedRow => ({
  date: '2026-09-01 10:00:00',
  type: 'EXPENSE',
  amount: 10,
  accountName: '招行',
  accountId: null,
  toAccountName: null,
  toAccountId: null,
  categoryCode: null,
  mappedCategoryCode: null,
  payer: null,
  remark: '',
  tags: [],
  rowIndex: 1,
  ...over,
});

describe('applyCategoryMappings 同名跨组标记', () => {
  beforeEach(() => {
    mockCategoryMappingFindMany.mockResolvedValue([])
    mockDictionaryFindMany.mockResolvedValue([
      { code: '餐饮', label: '餐饮', group: 'transaction_category_expense' },
      { code: '退款', label: '退款', group: 'transaction_category_income' },
      { code: '转账', label: '转账', group: 'transaction_category_transfer' },
    ])
  })

  it('源分类同名且属于当前类型分组 → 自动采用,不入未匹配且无跨组标记', async () => {
    const rows = [row({ categoryCode: '餐饮', type: 'EXPENSE' })]
    const res = await applyCategoryMappings('alipay', rows)
    expect(rows[0].mappedCategoryCode).toBe('餐饮')
    expect(res.unmatched).toEqual([])
  })

  it('源分类同名但属于其他类型分组 → 判未匹配并打 sameNameWrongGroup 标记', async () => {
    const rows = [row({ categoryCode: '退款', type: 'EXPENSE' })]
    const res = await applyCategoryMappings('alipay', rows)
    expect(rows[0].mappedCategoryCode).toBeNull()
    expect(res.unmatched).toHaveLength(1)
    expect(res.unmatched[0]).toMatchObject({
      sourceCategory: '退款',
      types: ['EXPENSE'],
      sameNameWrongGroup: true,
    })
  })

  it('普通非字典分类未匹配时不带同名跨组标记', async () => {
    const rows = [row({ categoryCode: '餐饮美食', type: 'EXPENSE' })]
    const res = await applyCategoryMappings('alipay', rows)
    expect(res.unmatched).toHaveLength(1)
    expect(res.unmatched[0].sameNameWrongGroup).toBeUndefined()
  })

  it('条件化规则优先于无条件兜底,支持 a|b 正则', async () => {
    mockDictionaryFindMany.mockResolvedValue([
      { code: '购物', label: '购物', group: 'transaction_category_expense' },
      { code: '交通养车', label: '交通养车', group: 'transaction_category_expense' },
      { code: '餐饮', label: '餐饮', group: 'transaction_category_expense' },
    ])
    // 故意把无条件兜底放前面:评分必须让命中条件的规则胜出
    mockCategoryMappingFindMany.mockResolvedValue([
      { sourceCategory: '商户消费', recordType: 'EXPENSE', payerContains: '', descriptionContains: '', targetCategoryCode: '购物' },
      { sourceCategory: '商户消费', recordType: 'EXPENSE', payerContains: '', descriptionContains: '充电|惠迪', targetCategoryCode: '交通养车' },
      { sourceCategory: '商户消费', recordType: 'EXPENSE', payerContains: '', descriptionContains: '饿了么|周黑鸭', targetCategoryCode: '餐饮' },
    ])
    const rows = [
      row({ categoryCode: '商户消费', type: 'EXPENSE', remark: '惠迪充电' }),
      row({ categoryCode: '商户消费', type: 'EXPENSE', remark: '饿了么外卖' }),
      row({ categoryCode: '商户消费', type: 'EXPENSE', remark: '普通消费' }),
    ]
    await applyCategoryMappings('alipay', rows)
    expect(rows.map(r => r.mappedCategoryCode)).toEqual(['交通养车', '餐饮', '购物'])
  })

  it('条件规则只覆盖部分行时:未匹配分类带 hasRules 与未命中行数(便于区分「规则未覆盖」与「未映射」)', async () => {
    mockDictionaryFindMany.mockResolvedValue([
      { code: '水电燃', label: '水电燃', group: 'transaction_category_expense' },
    ])
    mockCategoryMappingFindMany.mockResolvedValue([
      { sourceCategory: '充值缴费', recordType: 'EXPENSE', payerContains: '', descriptionContains: '天然气', targetCategoryCode: '水电燃' },
    ])
    const rows = [
      row({ categoryCode: '充值缴费', type: 'EXPENSE', remark: '天然气缴费' }),
      row({ categoryCode: '充值缴费', type: 'EXPENSE', remark: '手机话费' }),
      row({ categoryCode: '充值缴费', type: 'EXPENSE', remark: '宽带费' }),
    ]
    const res = await applyCategoryMappings('alipay', rows)
    expect(rows.map(r => r.mappedCategoryCode)).toEqual(['水电燃', null, null])
    expect(res.unmatched).toHaveLength(1)
    expect(res.unmatched[0]).toMatchObject({
      sourceCategory: '充值缴费',
      hasRules: true,
      unmatchedRowCount: 2,
    })
  })
})
