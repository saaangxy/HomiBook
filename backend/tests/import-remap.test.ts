import { describe, expect, it } from 'vitest';
import { applyUnrecognizedResolutions } from '../src/services/import/apply-decisions.js';
import { applyTransferResolutions, filterTransfersMissingTo, type ExtraAccountCreation } from '../src/services/import/remap.js';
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

describe('applyTransferResolutions(缺转入账户转账的逐行指定)', () => {
  const transfer = (over: Partial<ParsedRow> & { rowIndex: number }): ParsedRow =>
    row({ type: 'TRANSFER', accountId: 'acc-1', ...over });

  it('指定已有账户 id → 写入 toAccountId,不产生新建账户', () => {
    const rows: ParsedRow[] = [transfer({ rowIndex: 2 })];
    const extra: ExtraAccountCreation[] = [];
    applyTransferResolutions(rows, [{ rowIndex: 2, toAccountId: 'acc-2' }], extra);
    expect(rows[0].toAccountId).toBe('acc-2');
    expect(extra).toEqual([]);
    expect(filterTransfersMissingTo(rows)).toHaveLength(0);
  });

  it('新建目标账户 → 以目标名引用并登记 extraCreations(同名去重、缺省类型 OTHER)', () => {
    const rows: ParsedRow[] = [
      transfer({ rowIndex: 2 }),
      transfer({ rowIndex: 3 }),
    ];
    const extra: ExtraAccountCreation[] = [];
    applyTransferResolutions(rows, [
      { rowIndex: 2, toAccountName: ' 余额宝 ', toAccountType: 'INVESTMENT' },
      { rowIndex: 3, toAccountName: '余额宝' },
    ], extra);
    expect(rows[0]).toMatchObject({ toAccountId: '余额宝', toAccountName: '余额宝' });
    expect(rows[1]).toMatchObject({ toAccountId: '余额宝', toAccountName: '余额宝' });
    expect(extra).toEqual([{ name: '余额宝', type: 'INVESTMENT' }]);
    // 已指定转入的转账不再算缺转入
    expect(filterTransfersMissingTo(rows)).toHaveLength(0);
  });

  it('只处理转账行;未指定的行保持缺转入', () => {
    const rows: ParsedRow[] = [
      row({ rowIndex: 1, type: 'EXPENSE' }),
      transfer({ rowIndex: 4 }),
    ];
    const extra: ExtraAccountCreation[] = [];
    applyTransferResolutions(rows, [{ rowIndex: 1, toAccountId: 'acc-2' }], extra);
    expect(rows[0].toAccountId).toBeUndefined();
    expect(rows[1].toAccountId).toBeUndefined();
    expect(filterTransfersMissingTo(rows).map(r => r.rowIndex)).toEqual([4]);
  });
});

describe('applyUnrecognizedResolutions', () => {
  it('正常行原样保留,未识别行按处置补上类型/账户', () => {
    const rows: ParsedRow[] = [
      row({ rowIndex: 1 }),
      row({ rowIndex: 2, type: 'UNKNOWN' }),
    ];
    const { resolved, unresolvedRowIndexes } = applyUnrecognizedResolutions(rows, [
      { rowIndex: 2, type: 'EXPENSE', accountId: 'acc-1', categoryCode: 'food' },
    ]);
    expect(unresolvedRowIndexes).toEqual([]);
    expect(resolved).toHaveLength(2);
    expect(resolved[1]).toMatchObject({ type: 'EXPENSE', accountId: 'acc-1', categoryCode: 'food', mappedCategoryCode: 'food' });
  });

  it('未处置 / 缺账户 / 转账缺转入 → 计入 unresolvedRowIndexes', () => {
    const rows: ParsedRow[] = [
      row({ rowIndex: 1, type: 'UNKNOWN' }),
      row({ rowIndex: 2, type: 'UNKNOWN' }),
      row({ rowIndex: 3, type: 'UNKNOWN' }),
    ];
    const { resolved, unresolvedRowIndexes } = applyUnrecognizedResolutions(rows, [
      { rowIndex: 2, type: 'EXPENSE' },                                  // 缺账户
      { rowIndex: 3, type: 'TRANSFER', accountId: 'acc-1' },              // 缺转入
    ]);
    expect(resolved).toHaveLength(0);
    expect(unresolvedRowIndexes).toEqual([1, 2, 3]);
  });

  it('转账两端都给全 → 视为已处置', () => {
    const { resolved, unresolvedRowIndexes } = applyUnrecognizedResolutions(
      [row({ rowIndex: 5, type: 'UNKNOWN' })],
      [{ rowIndex: 5, type: 'TRANSFER', accountId: 'acc-1', toAccountId: 'acc-2' }],
    );
    expect(unresolvedRowIndexes).toEqual([]);
    expect(resolved[0]).toMatchObject({ type: 'TRANSFER', accountId: 'acc-1', toAccountId: 'acc-2' });
  });

  it('未传处置时,全部未识别行计入待跳过', () => {
    const { resolved, unresolvedRowIndexes } = applyUnrecognizedResolutions([row({ rowIndex: 9, type: 'UNKNOWN' })], undefined);
    expect(resolved).toHaveLength(0);
    expect(unresolvedRowIndexes).toEqual([9]);
  });

  it('非法类型归一化为 EXPENSE(各端按 type 查图标/颜色,非法值会直接崩)', () => {
    const { resolved, unresolvedRowIndexes } = applyUnrecognizedResolutions(
      [row({ rowIndex: 7, type: 'UNKNOWN' })],
      [{ rowIndex: 7, type: 'NOT_A_TYPE', accountId: 'acc-1' }],
    );
    expect(unresolvedRowIndexes).toEqual([]);
    expect(resolved[0]).toMatchObject({ type: 'EXPENSE', accountId: 'acc-1' });
  });

  it('类型为空串视为未处置(不落成 EXPENSE)', () => {
    const { resolved, unresolvedRowIndexes } = applyUnrecognizedResolutions(
      [row({ rowIndex: 8, type: 'UNKNOWN' })],
      [{ rowIndex: 8, type: '', accountId: 'acc-1' }],
    );
    expect(resolved).toHaveLength(0);
    expect(unresolvedRowIndexes).toEqual([8]);
  });

  it('不修改传入的原始行对象(纯函数)', () => {
    const original = row({ rowIndex: 1, type: 'UNKNOWN' });
    applyUnrecognizedResolutions([original], [{ rowIndex: 1, type: 'EXPENSE', accountId: 'acc-1' }]);
    expect(original.type).toBe('UNKNOWN');
    expect(original.accountId).toBeUndefined();
  });
});

describe('filterTransfersMissingTo', () => {
  const transfer = (over: Partial<ParsedRow> = {}) =>
    row({ rowIndex: 1, type: 'TRANSFER', accountId: 'acc-1', toAccountName: '花呗', ...over });

  it('已有转入账户 id 的转账不算缺失', () => {
    expect(filterTransfersMissingTo([transfer({ toAccountId: 'acc-2' })])).toHaveLength(0);
  });

  it('转入账户没有 id、也不在待新建集合 → 计入缺失', () => {
    expect(filterTransfersMissingTo([transfer({ toAccountId: null })])).toHaveLength(1);
  });

  it('转入账户待新建(create 决议) → 不算缺失', () => {
    const rows = [transfer({ toAccountId: null, toAccountName: '花呗' })];
    expect(filterTransfersMissingTo(rows, { willCreateNames: new Set(['花呗']) })).toHaveLength(0);
  });

  it('账单里没有转入账户名 → 即使有待新建集合也算缺失', () => {
    const rows = [transfer({ toAccountId: null, toAccountName: null })];
    expect(filterTransfersMissingTo(rows, { willCreateNames: new Set(['花呗']) })).toHaveLength(1);
  });

  it('非转账行不受影响', () => {
    expect(filterTransfersMissingTo([row({ rowIndex: 2, type: 'EXPENSE', toAccountId: null })])).toHaveLength(0);
  });
});
