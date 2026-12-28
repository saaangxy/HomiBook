import { describe, expect, it } from 'vitest';
import { buildAccountUnmatchedRecords, buildCategorySamples, buildUncoveredCategoryFeedback, formatUncoveredCategoryFeedback } from '../src/services/import/analyze-samples.js';
import type { ParsedRow } from '../src/services/import/shared.js';

const row = (over: Partial<ParsedRow> & { rowIndex: number }): ParsedRow => ({
  date: '2026-09-01 10:00:00',
  type: 'EXPENSE',
  amount: 10,
  accountName: '招行',
  categoryCode: null,
  payer: null,
  remark: '',
  ...over,
} as ParsedRow);

describe('buildAccountUnmatchedRecords', () => {
  it('按类型+账户+转入账户聚合计数(含转账目标名未匹配)', () => {
    const rows: ParsedRow[] = [
      row({ rowIndex: 1, accountName: '招行' }),
      row({ rowIndex: 2, accountName: '支付宝' }),
      row({ rowIndex: 3, accountName: '支付宝', type: 'TRANSFER', toAccountName: '微信零钱' }),
      row({ rowIndex: 4, accountName: '招行' }),
    ];
    const out = buildAccountUnmatchedRecords(rows, new Set(['招行', '微信零钱']));
    expect(out).toEqual([
      { type: 'EXPENSE', accountName: '招行', toAccountName: null, count: 2 },
      { type: 'TRANSFER', accountName: '支付宝', toAccountName: '微信零钱', count: 1 },
    ]);
  });

  it('聚合条数超过上限时截断', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row({ rowIndex: i + 1, accountName: `招行${i}` }));
    const names = new Set(rows.map(r => r.accountName));
    expect(buildAccountUnmatchedRecords(rows, names, 3)).toHaveLength(3);
  });

  it('无转入账户时 toAccountName 为 null,不出现 undefined', () => {
    const out = buildAccountUnmatchedRecords([row({ rowIndex: 1, payer: undefined, remark: undefined })], new Set(['招行']));
    expect(out[0].toAccountName).toBeNull();
    expect(out[0].count).toBe(1);
  });
});

describe('buildCategorySamples', () => {
  it('只统计未匹配行，按类型/交易方/说明首段去重并带簇行数', () => {
    const rows: ParsedRow[] = [
      row({ rowIndex: 1, categoryCode: '商户消费', payer: '先用后付', remark: '拼多多平台商户-零钱-/' }),
      row({ rowIndex: 2, categoryCode: '商户消费', payer: '先用后付', remark: '拼多多平台商户-农业银行储蓄卡(5172)-/' }),
      row({ rowIndex: 3, categoryCode: '商户消费', payer: '/', remark: '淘宝平台商户-零钱-/' }),
      row({ rowIndex: 4, categoryCode: '商户消费', payer: '/', remark: '小红书-零钱-/' }),
      row({ rowIndex: 5, categoryCode: '商户消费', payer: '先用后付', remark: '拼多多平台商户-零钱-/', mappedCategoryCode: '购物' }),
    ];
    const out = buildCategorySamples(rows, ['商户消费'], 2);
    expect(out).toHaveLength(1);
    expect(out[0].total).toBe(4);
    // 拼多多簇 2 行排最前，count 标记同簇行数
    expect(out[0].clusters).toHaveLength(2);
    expect(out[0].clusters[0]).toMatchObject({ payer: '先用后付', remark: '拼多多平台商户', count: 2, type: 'EXPENSE' });
    // 不传 limit 时包含全部去重簇（含只出现 1 次的淘宝/小红书）
    expect(buildCategorySamples(rows, ['商户消费'])[0].clusters.map(c => c.remark).sort()).toEqual(['小红书', '拼多多平台商户', '淘宝平台商户']);
  });

  it('同一交易方不同记录类型分属不同簇', () => {
    const rows: ParsedRow[] = [
      row({ rowIndex: 1, categoryCode: '餐饮美食', type: 'EXPENSE', payer: '盒马', remark: '草莓-花呗-' }),
      row({ rowIndex: 2, categoryCode: '餐饮美食', type: 'TRANSFER', payer: '盒马', remark: '退款-草莓-花呗-' }),
    ];
    const out = buildCategorySamples(rows, ['餐饮美食']);
    expect(out[0].clusters).toHaveLength(2);
    expect(out[0].clusters.map(c => c.type).sort()).toEqual(['EXPENSE', 'TRANSFER']);
  });

  it('没有该分类的行时 total 为 0、簇为空', () => {
    const out = buildCategorySamples([], ['不存在']);
    expect(out[0]).toEqual({ sourceCategory: '不存在', total: 0, clusters: [] });
  });

  it('只统计属于该源分类的行', () => {
    const rows: ParsedRow[] = [
      row({ rowIndex: 1, categoryCode: 'A' }),
      row({ rowIndex: 2, categoryCode: 'B' }),
      row({ rowIndex: 3, categoryCode: null }),
    ];
    expect(buildCategorySamples(rows, ['A'])[0].total).toBe(1);
  });
});

describe('buildUncoveredCategoryFeedback', () => {
  it('只汇总未映射行并按簇计数、降序排列', () => {
    const rows: ParsedRow[] = [
      row({ rowIndex: 1, categoryCode: '商户消费', payer: '/', remark: '淘宝平台商户-零钱-/' }),
      row({ rowIndex: 2, categoryCode: '商户消费', payer: '/', remark: '淘宝平台商户-农业银行储蓄卡(5172)-/' }),
      row({ rowIndex: 3, categoryCode: '充值缴费', payer: '上海益流天然气销售有限公司', remark: '燃气费-*华-花呗-' }),
      row({ rowIndex: 4, categoryCode: '商户消费', payer: '/', remark: '淘宝平台商户-零钱-/', mappedCategoryCode: '购物' }),
      row({ rowIndex: 5, type: 'UNKNOWN', categoryCode: '商户消费', payer: '/', remark: '淘宝平台商户-零钱-' }),
    ];
    const fb = buildUncoveredCategoryFeedback(rows);
    expect(fb.totalRows).toBe(3);
    expect(fb.totalClusters).toBe(2);
    expect(fb.clusters[0]).toMatchObject({ category: '商户消费', type: 'EXPENSE', payer: '/', count: 2 });
    expect(fb.clusters[1]).toMatchObject({ category: '充值缴费', count: 1 });
    expect(fb.truncated).toBe(false);
  });

  it('超过上限时截断并标记 truncated', () => {
    const rows: ParsedRow[] = [
      row({ rowIndex: 1, categoryCode: 'A', payer: 'p1' }),
      row({ rowIndex: 2, categoryCode: 'A', payer: 'p2' }),
    ];
    const fb = buildUncoveredCategoryFeedback(rows, 1);
    expect(fb.clusters).toHaveLength(1);
    expect(fb.totalClusters).toBe(2);
    expect(fb.truncated).toBe(true);
  });

  it('文案包含未覆盖簇与兜底提示', () => {
    const fb = buildUncoveredCategoryFeedback([
      row({ rowIndex: 1, categoryCode: '美容美发', payer: '小米**店', remark: '小米米家智能按摩眼罩-花呗-' }),
    ]);
    const text = formatUncoveredCategoryFeedback(fb);
    expect(text).toContain('仍有 1 行流水的分类未被规则覆盖');
    expect(text).toContain('分类「美容美发」[EXPENSE] ×1');
    expect(text).toContain('小米**店');
    expect(text).toContain('无条件兜底规则');
  });
});
