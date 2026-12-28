import { describe, expect, it } from 'vitest';
import { buildValidAccountRefs, collectPreviewBlocking, describeWrongGroupCategoryResolutions, findGenericUnconditionalResolutions, findSelfMappedCategoryResolutions, findUnknownCategoryCodes, findWrongGroupCategoryResolutions, formatDictOptions, mergeUnmatchedCategoryView, shouldMarkCategoryUnmatched, validateImportRecords } from '../src/services/import/blocking.js';

describe('collectPreviewBlocking', () => {
  it('三组清单 → 阻断项,账户类标记为必然失败', () => {
    const items = collectPreviewBlocking({
      unmatchedAccounts: [{ csvName: '招行' }],
      unmatchedCategories: [{ sourceCategory: '餐饮美食' }],
      unrecognizedRecords: [{ rowIndex: 7 }],
    });
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ kind: 'account', ref: '招行', willFailAtImport: true });
    expect(items[1]).toMatchObject({ kind: 'category', ref: '餐饮美食', willFailAtImport: false });
    expect(items[2]).toMatchObject({ kind: 'unrecognized', ref: '7', willFailAtImport: false });
  });

  it('三组清单都空 → 无阻断项', () => {
    expect(
      collectPreviewBlocking({ unmatchedAccounts: [], unmatchedCategories: [], unrecognizedRecords: [] }),
    ).toEqual([]);
  });

  it('reason 带上原始名,便于用户定位', () => {
    const items = collectPreviewBlocking({
      unmatchedAccounts: [{ csvName: '农业银行储蓄卡' }],
      unmatchedCategories: [],
      unrecognizedRecords: [],
    });
    expect(items[0].reason).toContain('农业银行储蓄卡');
  });
});

describe('mergeUnmatchedCategoryView(预览卡未匹配分类展示清单)', () => {
  it('AI 遗漏的未匹配分类必须补进展示清单(否则卡片看不到却在校验报未映射)', () => {
    const list = mergeUnmatchedCategoryView({
      dbUnmatched: [{ sourceCategory: '日用百货', suggestedCode: null, types: ['EXPENSE'] }],
      categoryResolutions: [{ sourceCategory: '餐饮美食', targetCategoryCode: 'food' }],
      rows: [
        { categoryCode: '日用百货', type: 'EXPENSE' },
        { categoryCode: '餐饮美食', type: 'EXPENSE' },
      ],
    });
    expect(list.find(x => x.sourceCategory === '日用百货')).toMatchObject({ suggestedCode: null, types: ['EXPENSE'] });
    // AI 已成功应用的分类照常回显预填
    expect(list.find(x => x.sourceCategory === '餐饮美食')).toMatchObject({ aiTargetCode: 'food', suggestedCode: 'food' });
  });

  it('同一分类部分类型仍缺映射:保留 AI 已覆盖类型的条目,未覆盖类型由服务端条目展示', () => {
    const list = mergeUnmatchedCategoryView({
      dbUnmatched: [{ sourceCategory: '转账', suggestedCode: null, types: ['TRANSFER'] }],
      categoryResolutions: [{ sourceCategory: '转账', targetCategoryCode: 'transfer', recordType: 'EXPENSE' }],
      rows: [
        { categoryCode: '转账', type: 'EXPENSE' },
        { categoryCode: '转账', type: 'TRANSFER' },
      ],
    });
    const transferRow = list.find(x => x.sourceCategory === '转账' && x.types.includes('TRANSFER'));
    const expenseRow = list.find(x => x.sourceCategory === '转账' && x.types.includes('EXPENSE'));
    expect(transferRow).toBeTruthy();
    expect(expenseRow).toMatchObject({ aiTargetCode: 'transfer', aiRecordType: 'EXPENSE' });
  });

  it('同类型仍有未匹配行时,带条件的 AI 规则也必须回显(否则确认覆盖数据会丢掉条件规则)', () => {
    const list = mergeUnmatchedCategoryView({
      dbUnmatched: [{ sourceCategory: '商户消费', suggestedCode: null, types: ['EXPENSE'] }],
      categoryResolutions: [
        { sourceCategory: '商户消费', targetCategoryCode: '交通养车', recordType: 'EXPENSE', descriptionContains: '充电|惠迪' },
        { sourceCategory: '商户消费', targetCategoryCode: '购物', recordType: 'EXPENSE' },
      ],
      rows: [{ categoryCode: '商户消费', type: 'EXPENSE' }],
    });
    const conditional = list.find(x => x.payerContains === '' && x.descriptionContains === '充电|惠迪');
    expect(conditional).toMatchObject({
      sourceCategory: '商户消费',
      suggestedCode: '交通养车',
      aiTargetCode: '交通养车',
      descriptionContains: '充电|惠迪',
      types: ['EXPENSE'],
    });
    // 无条件 AI 规则已作为服务端未匹配条目的建议值吸收,不重复作为独立回显项
    expect(list).toHaveLength(2);
    expect(list.some(x => x.descriptionContains === '充电|惠迪')).toBe(true);
    expect(list.some(x => x.suggestedCode === '购物' && !x.descriptionContains && !x.payerContains)).toBe(true);
  });

  it('未命中行数与 hasRules 透传到展示清单(卡片标出「N 行未覆盖」)', () => {
    const list = mergeUnmatchedCategoryView({
      dbUnmatched: [{ sourceCategory: '充值缴费', suggestedCode: null, types: ['EXPENSE'], unmatchedRowCount: 2, hasRules: true }],
      categoryResolutions: [],
      rows: [{ categoryCode: '充值缴费', type: 'EXPENSE' }],
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ sourceCategory: '充值缴费', unmatchedRowCount: 2, hasRules: true });
  });

  it('同名跨组标记从服务端未匹配分类透传到展示清单', () => {
    const list = mergeUnmatchedCategoryView({
      dbUnmatched: [{ sourceCategory: '退款', suggestedCode: null, types: ['EXPENSE'], sameNameWrongGroup: true }],
      categoryResolutions: [],
      rows: [{ categoryCode: '退款', type: 'EXPENSE' }],
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ sourceCategory: '退款', sameNameWrongGroup: true });
  });

  it('AI 无条件决议覆盖服务端未匹配分类时,目标分类作为预填建议且多类型不被 aiRecordType 收窄', () => {
    const list = mergeUnmatchedCategoryView({
      dbUnmatched: [{ sourceCategory: '退款', suggestedCode: null, types: ['EXPENSE', 'TRANSFER'] }],
      categoryResolutions: [{ sourceCategory: '退款', targetCategoryCode: 'other-expense' }],
      rows: [
        { categoryCode: '退款', type: 'EXPENSE' },
        { categoryCode: '退款', type: 'TRANSFER' },
      ],
    });
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ sourceCategory: '退款', suggestedCode: 'other-expense', types: ['EXPENSE', 'TRANSFER'] });
    expect(list[0].aiRecordType).toBeUndefined();
  });
});

describe('findWrongGroupCategoryResolutions(预览渲染前校验目标分类分组)', () => {
  const dict = [
    { code: '餐饮', group: 'transaction_category_expense' },
    { code: '转账', group: 'transaction_category_transfer' },
    { code: '红包', group: 'transaction_category_income' },
  ];

  it('支出记录映射到转账分组分类 → 命中;正确分组 / 未填 recordType 不命中', () => {
    const bad = findWrongGroupCategoryResolutions([
      { sourceCategory: '信用借还', targetCategoryCode: '转账', recordType: 'EXPENSE' },
      { sourceCategory: '信用借还', targetCategoryCode: '转账', recordType: 'TRANSFER' },
      { sourceCategory: '多渠道', targetCategoryCode: '转账' },
      { sourceCategory: '餐饮美食', targetCategoryCode: '餐饮', recordType: 'EXPENSE' },
    ], dict);
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatchObject({ sourceCategory: '信用借还', targetCategoryCode: '转账', recordType: 'EXPENSE' });
    const text = describeWrongGroupCategoryResolutions(bad, dict);
    expect(text).toContain('「信用借还」→「转账」');
    expect(text).toContain('转账');
  });
});

describe('validateImportRecords', () => {
  const validAccountIds = new Set(['acc-1', 'acc-2']);
  const validCategoryCodes = new Set(['food', 'salary']);
  const base = { type: 'EXPENSE', accountId: 'acc-1' };

  it('全部合法 → 无阻断', () => {
    const items = validateImportRecords({
      records: [
        { ...base, categoryCode: 'food' },
        { type: 'TRANSFER', accountId: 'acc-1', toAccountId: 'acc-2', rowIndex: 2 },
      ],
      validAccountIds,
      validCategoryCodes,
    });
    expect(items).toEqual([]);
  });

  it('账户不存在 → 阻断且标记必然失败', () => {
    const items = validateImportRecords({
      records: [{ ...base, accountId: 'nope' }],
      validAccountIds,
      validCategoryCodes,
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'account', willFailAtImport: true });
  });

  it('转账缺转入账户 / 转入账户无效 → 阻断', () => {
    const missing = validateImportRecords({
      records: [{ type: 'TRANSFER', accountId: 'acc-1', rowIndex: 3 }],
      validAccountIds,
      validCategoryCodes,
    });
    expect(missing[0].reason).toContain('转入账户');

    const invalid = validateImportRecords({
      records: [{ type: 'TRANSFER', accountId: 'acc-1', toAccountId: 'x', rowIndex: 3 }],
      validAccountIds,
      validCategoryCodes,
    });
    expect(invalid[0]).toMatchObject({ kind: 'account', willFailAtImport: true });
  });

  it('分类不在字典 → 宽松模式放过,严格模式阻断(但标记非必然失败)', () => {
    const input = {
      records: [{ ...base, categoryCode: 'ghost', rowIndex: 5 }],
      validAccountIds,
      validCategoryCodes,
    };
    expect(validateImportRecords({ ...input, strict: false })).toEqual([]);
    const strict = validateImportRecords({ ...input, strict: true });
    expect(strict).toHaveLength(1);
    expect(strict[0]).toMatchObject({ kind: 'category', willFailAtImport: false });
  });

  it('分类码为空(可选字段)不阻断', () => {
    expect(
      validateImportRecords({ records: [{ ...base, categoryCode: null }], validAccountIds, validCategoryCodes }),
    ).toEqual([]);
  });
});

describe('buildValidAccountRefs', () => {
  it('合并已有账户 id 与本次将创建的账户(目标名 + csvName 片段)', () => {
    const refs = buildValidAccountRefs(['acc-1'], [
      { csvName: '招商银行储蓄卡(9467), 招商银行储蓄卡(9467)&现金抵价券', name: '招商银行储蓄卡(9467)' },
    ]);
    expect(refs.has('acc-1')).toBe(true);
    expect(refs.has('招商银行储蓄卡(9467)')).toBe(true);
    expect(refs.has('招商银行储蓄卡(9467)&现金抵价券')).toBe(true);
    expect(refs.has('不存在')).toBe(false);
  });

  it('csvName 为空的片段被忽略', () => {
    const refs = buildValidAccountRefs([], [{ csvName: '', name: '现金' }]);
    expect([...refs]).toEqual(['现金']);
  });
});

describe('shouldMarkCategoryUnmatched', () => {
  it('已映射 / 无分类 / 类型未识别的行都不计入', () => {
    expect(shouldMarkCategoryUnmatched({ categoryCode: '生活服务', mappedCategoryCode: 'x', type: 'EXPENSE' })).toBe(false);
    expect(shouldMarkCategoryUnmatched({ categoryCode: '', mappedCategoryCode: null, type: 'EXPENSE' })).toBe(false);
    expect(shouldMarkCategoryUnmatched({ categoryCode: null, mappedCategoryCode: null, type: 'EXPENSE' })).toBe(false);
    // 类型未识别的行由「未识别行处置」负责,不参与「未映射分类」判定
    expect(shouldMarkCategoryUnmatched({ categoryCode: '交通出行', mappedCategoryCode: null, type: 'UNKNOWN' })).toBe(false);
  });

  it('有分类且未映射且类型已识别 → 计入', () => {
    expect(shouldMarkCategoryUnmatched({ categoryCode: '生活服务', mappedCategoryCode: null, type: 'EXPENSE' })).toBe(true);
  });
});

describe('findUnknownCategoryCodes', () => {
  it('去重保序,只挑字典里没有的', () => {
    const valid = new Set(['food', 'salary']);
    expect(findUnknownCategoryCodes(['food', '娱乐', 'salary', '娱乐', '餐饮'], valid)).toEqual(['娱乐', '餐饮']);
  });

  it('空值 / undefined 被忽略', () => {
    expect(findUnknownCategoryCodes([undefined, '', null, 'x'], new Set())).toEqual(['x']);
  });

  it('全部合法 → 空数组', () => {
    expect(findUnknownCategoryCodes(['food'], new Set(['food']))).toEqual([]);
  });
});

describe('formatDictOptions', () => {
  it('label(code) 用「、」连接', () => {
    expect(formatDictOptions([{ code: 'food', label: '餐饮' }, { code: 'salary', label: '工资' }]))
      .toBe('餐饮(food)、工资(salary)');
  });

  it('超出限量时补总数提示', () => {
    const many = Array.from({ length: 5 }, (_, i) => ({ code: `c${i}`, label: `L${i}` }));
    expect(formatDictOptions(many, 2)).toBe('L0(c0)、L1(c1) 等 5 项');
  });
});

describe('findGenericUnconditionalResolutions', () => {
  const res = (o: { sourceCategory: string; targetCategoryCode: string; payerContains?: string; descriptionContains?: string }) => o;

  it('兜底分类 + 无条件 → 命中(「其他」→「育儿母婴」)', () => {
    const bad = findGenericUnconditionalResolutions([res({ sourceCategory: '其他', targetCategoryCode: '育儿母婴' })]);
    expect(bad).toHaveLength(1);
    expect(bad[0].targetCategoryCode).toBe('育儿母婴');
  });

  it('带条件(交易方/说明)则不报', () => {
    expect(findGenericUnconditionalResolutions([res({ sourceCategory: '其他', targetCategoryCode: '育儿母婴', payerContains: '奈尔宝' })])).toHaveLength(0);
    expect(findGenericUnconditionalResolutions([res({ sourceCategory: '其他', targetCategoryCode: '育儿母婴', descriptionContains: '奶粉' })])).toHaveLength(0);
  });

  it('源分类不是兜底名 → 不报(「餐饮美食」→「餐饮」无条件是对的)', () => {
    expect(findGenericUnconditionalResolutions([res({ sourceCategory: '餐饮美食', targetCategoryCode: '餐饮' })])).toHaveLength(0);
  });

  it('同质分类「转账红包」不受限', () => {
    expect(findGenericUnconditionalResolutions([res({ sourceCategory: '转账红包', targetCategoryCode: '红包' })])).toHaveLength(0);
  });

  it('目标是兜底类本身 → 不报(「其他」→「其他」)', () => {
    expect(findGenericUnconditionalResolutions([res({ sourceCategory: '其他', targetCategoryCode: '其他收入' })])).toHaveLength(0);
  });

  it('「未知」「其它」等兜底名同样命中', () => {
    expect(findGenericUnconditionalResolutions([res({ sourceCategory: '未知', targetCategoryCode: '购物' })])).toHaveLength(1);
    expect(findGenericUnconditionalResolutions([res({ sourceCategory: '其它', targetCategoryCode: '餐饮' })])).toHaveLength(1);
  });
});

describe('findSelfMappedCategoryResolutions', () => {
  it('源分类与目标同名 → 命中(「日用百货」→「日用百货」)', () => {
    expect(findSelfMappedCategoryResolutions([{ sourceCategory: '日用百货', targetCategoryCode: '日用百货' }])).toHaveLength(1);
  });

  it('两侧空白差异也算同名', () => {
    expect(findSelfMappedCategoryResolutions([{ sourceCategory: ' 日用百货 ', targetCategoryCode: '日用百货' }])).toHaveLength(1);
  });

  it('不同名 → 不报', () => {
    expect(findSelfMappedCategoryResolutions([{ sourceCategory: '餐饮美食', targetCategoryCode: '餐饮' }])).toHaveLength(0);
  });

  it('源分类为空 → 不报', () => {
    expect(findSelfMappedCategoryResolutions([{ sourceCategory: '', targetCategoryCode: '' }])).toHaveLength(0);
  });
});
