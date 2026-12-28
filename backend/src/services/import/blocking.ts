/**
 * 导入阻断项(D 项) —— 预览阶段与导入阶段共用同一口径。
 *
 * 「必然失败」(willFailAtImport=true):不处理就会 400(账户/转入账户未解析、未识别未确认)。
 * 「会写脏」(willFailAtImport=false):不处理会写入错误分类,或该行被静默跳过。
 *
 * 纯函数、不碰 DB:账户/字典的有效集合由调用方查好后传入,便于单测与两处复用。
 */

export type ImportBlockingKind = 'account' | 'category' | 'unrecognized'

export interface ImportBlockingItem {
  kind: ImportBlockingKind
  /** 账户/分类:原始名;未识别:行号 */
  ref: string
  /** 用户可读原因 */
  reason: string
  /** true = 不处理必然失败;false = 会写脏数据或被跳过 */
  willFailAtImport: boolean
}

/** 预览阶段:把「未匹配账户 / 未映射分类 / 无法识别记录」三组清单翻译成阻断项 */
export function collectPreviewBlocking(input: {
  unmatchedAccounts: { csvName: string }[]
  unmatchedCategories: { sourceCategory: string }[]
  unrecognizedRecords: { rowIndex?: number }[]
}): ImportBlockingItem[] {
  const items: ImportBlockingItem[] = []

  for (const ua of input.unmatchedAccounts) {
    items.push({
      kind: 'account',
      ref: ua.csvName,
      reason: `账户「${ua.csvName}」未指定归属账户（导入时会因账户不存在失败）`,
      willFailAtImport: true,
    })
  }

  for (const uc of input.unmatchedCategories) {
    items.push({
      kind: 'category',
      ref: uc.sourceCategory,
      reason: `分类「${uc.sourceCategory}」未映射到系统分类（会按原始名写入）`,
      willFailAtImport: false,
    })
  }

  for (const r of input.unrecognizedRecords) {
    items.push({
      kind: 'unrecognized',
      ref: String(r.rowIndex ?? ''),
      reason: '记录类型无法识别，未处置时该行会被跳过',
      willFailAtImport: false,
    })
  }

  return items
}

/**
 * 导入校验用的「合法账户引用」集合 = 已有账户 id + 本次将创建的账户。
 * 账户是在事务内才创建的,而校验发生在事务外,所以新建账户必须提前算进合法集合,
 * 否则会被误判为「账户不存在」。引用键与 createAccountsInTx / AccountResolver 保持一致:
 * 目标名 + csvName 按 ', ' 拆分的每个片段。
 */
export function buildValidAccountRefs(
  existingIds: Iterable<string>,
  creations: { csvName: string; name: string }[],
): Set<string> {
  const set = new Set(existingIds)
  for (const c of creations) {
    for (const sn of c.csvName.split(', ')) {
      if (sn) set.add(sn)
    }
    set.add(c.name)
  }
  return set
}

/**
 * 该行是否该让它的源分类进入「未映射分类」清单。
 *
 * 类型未识别(UNKNOWN)的行**不参与**:它们的分类由「未识别行处置」负责
 * (第一步「需手动处理」区块里同时选类型与分类),前端门禁也只统计已识别类型的行。
 * 不排除它们,同一源分类既有 EXPENSE 又有 UNKNOWN 行时,前端显示已处理完毕、
 * 服务端复核却报「未决」并禁用确认按钮。
 */
export function shouldMarkCategoryUnmatched(row: {
  categoryCode?: string | null
  mappedCategoryCode?: string | null
  type: string
}): boolean {
  return !!row.categoryCode && row.mappedCategoryCode === null && row.type !== 'UNKNOWN'
}

/** 找出不在字典中的分类编码(去重保序) */
export function findUnknownCategoryCodes(
  codes: (string | undefined | null)[],
  validCodes: ReadonlySet<string>,
): string[] {
  const seen = new Set<string>()
  const unknown: string[] = []
  for (const code of codes) {
    if (!code || validCodes.has(code) || seen.has(code)) continue
    seen.add(code)
    unknown.push(code)
  }
  return unknown
}

export interface UnmatchedCategoryView {
  sourceCategory: string
  suggestedCode: string | null
  types: string[]
  aiTargetCode?: string
  aiRecordType?: string
  payerContains?: string
  descriptionContains?: string
  /** 同名跨组:源分类名是字典 code 但不属于当前记录类型的分组(不能直接采用同名 code) */
  sameNameWrongGroup?: boolean
  /** 仍未命中任何规则的记录数(卡片据此标出「还需补规则」,避免规则看似已配全) */
  unmatchedRowCount?: number
  /** 该分类是否有至少一条有效规则(区分「完全没规则」与「规则没覆盖全部行」) */
  hasRules?: boolean
}

/**
 * 构造导入预览卡的「未匹配分类」展示清单(AI 卡专用,纯函数)。
 *
 * 此前有 categoryResolutions 时直接用 AI 决议列表整体替换服务端未匹配清单,
 * 导致 AI 漏掉的源分类在卡片里看不到、无处置入口,但 /import/check 仍按服务端重算结果报「未映射」。
 * 现合并两边:
 *  ① 服务端仍判定未匹配的分类必须展示(权威);若有覆盖其类型的无条件 AI 决议,把目标分类作为预填建议;
 *  ② AI 决议里已成功应用(不在未匹配清单)的分类照常回显(保留预填,供用户核对/修改);
 *  ③ 同一分类 AI 决议只覆盖部分类型时,已覆盖类型保留 AI 条目,未覆盖类型由 ① 的服务端条目展示。
 */
export function mergeUnmatchedCategoryView(input: {
  dbUnmatched: { sourceCategory: string; suggestedCode: string | null; types: string[]; sameNameWrongGroup?: boolean; unmatchedRowCount?: number; hasRules?: boolean }[]
  categoryResolutions?: {
    sourceCategory: string
    targetCategoryCode: string
    recordType?: string
    payerContains?: string
    descriptionContains?: string
  }[]
  rows: { categoryCode?: string | null; type: string }[]
}): UnmatchedCategoryView[] {
  const { dbUnmatched, categoryResolutions = [], rows } = input
  const rowTypesOf = (cat: string) => [...new Set(rows.filter(r => r.categoryCode === cat).map(r => r.type))].filter(t => t !== 'UNKNOWN')
  const aiEntries = categoryResolutions.map(cr => ({
    cr,
    types: cr.recordType ? [cr.recordType] : rowTypesOf(cr.sourceCategory),
  }))
  const result: UnmatchedCategoryView[] = []

  // ① 服务端未匹配分类(权威)
  for (const uc of dbUnmatched) {
    const ai = aiEntries.find(e =>
      e.cr.sourceCategory === uc.sourceCategory
      && !(e.cr.payerContains || '').trim()
      && !(e.cr.descriptionContains || '').trim()
      && e.types.some(t => uc.types.includes(t)),
    )
    result.push({
      sourceCategory: uc.sourceCategory,
      suggestedCode: ai?.cr.targetCategoryCode ?? uc.suggestedCode,
      types: uc.types,
      ...(uc.sameNameWrongGroup ? { sameNameWrongGroup: true } : {}),
      ...(uc.unmatchedRowCount ? { unmatchedRowCount: uc.unmatchedRowCount } : {}),
      ...(uc.hasRules ? { hasRules: true } : {}),
      ...(ai ? {
        aiTargetCode: ai.cr.targetCategoryCode,
        // 多类型未匹配时不传 aiRecordType(否则前端只按一种类型生成条目,又会隐藏其他类型)
        ...(uc.types.length === 1 && ai.cr.recordType ? { aiRecordType: ai.cr.recordType } : {}),
      } : {}),
    })
  }

  // ②③ AI 已应用决议回显
  for (const e of aiEntries) {
    const uc = dbUnmatched.find(u => u.sourceCategory === e.cr.sourceCategory)
    const uncovered = uc ? e.types.filter(t => !uc.types.includes(t)) : e.types
    const hasCondition = !!(e.cr.payerContains || '').trim() || !!(e.cr.descriptionContains || '').trim()
    // 带条件的 AI 规则即使所在类型仍有未匹配行也必须回显:否则前端初始化时拿不到它,
    // 确认覆盖数据只带上兜底规则/空条件,会把条件化规则全部抹掉
    if (uncovered.length === 0 && !hasCondition) continue
    const types = uncovered.length > 0 ? uncovered : e.types
    result.push({
      sourceCategory: e.cr.sourceCategory,
      suggestedCode: e.cr.targetCategoryCode,
      types,
      aiTargetCode: e.cr.targetCategoryCode,
      aiRecordType: e.cr.recordType,
      payerContains: e.cr.payerContains || '',
      descriptionContains: e.cr.descriptionContains || '',
    })
  }

  return result
}

/** 把字典项格式化成给模型看的候选清单 `label(code)`,防止一次塞太多 */
export function formatDictOptions(items: { code: string; label: string }[], limit = 30): string {
  const head = items.slice(0, limit).map(d => `${d.label}(${d.code})`)
  return items.length > limit ? `${head.join('、')} 等 ${items.length} 项` : head.join('、')
}

/**
 * 兜底/泛化类源分类:这些分类下的记录互不相关。
 * 注意不要扩大范围 —— 「转账红包」这类是**同质**分类(都是红包/转账),
 * 对它出无条件规则是对的,放进来会误报。
 */
const GENERIC_SOURCE_CATEGORY_RE = /^(其他|其它|未知)/

export interface CategoryResolutionLike {
  sourceCategory: string
  targetCategoryCode: string
  payerContains?: string
  descriptionContains?: string
}

/**
 * 找出「兜底类源分类 + 无条件规则」的决议。
 *
 * 例:「其他」→「育儿母婴」(不带任何条件) 会把这个源分类下**所有**记录都算成育儿母婴。
 * 目标是兜底类本身的除外(「其他」→「其他」无害)。
 * 用于 AI 链路:这类决议必然错,回报模型让它补条件或撤掉。
 */
export function findGenericUnconditionalResolutions<T extends CategoryResolutionLike>(resolutions: T[]): T[] {
  return resolutions.filter(r => {
    if (!GENERIC_SOURCE_CATEGORY_RE.test((r.sourceCategory || '').trim())) return false
    if ((r.payerContains || '').trim() || (r.descriptionContains || '').trim()) return false
    return !GENERIC_SOURCE_CATEGORY_RE.test((r.targetCategoryCode || '').trim())
  })
}

/**
 * 找出「源分类与目标分类同名」的决议。
 *
 * 例:「日用百货」→「日用百货」—— 等于没映射(未映射时 /import 也会回退成源名,结果完全一样),
 * 存成规则只会污染规则表。仅用于 AI 链路:这类决议没有价值,让模型去掉或改成真正的目标分类。
 */
export function findSelfMappedCategoryResolutions<T extends CategoryResolutionLike>(resolutions: T[]): T[] {
  return resolutions.filter(r => {
    const src = (r.sourceCategory || '').trim()
    return !!src && src === (r.targetCategoryCode || '').trim()
  })
}

export type CategoryResolutionCheck = { ok: true } | { ok: false; error: string }

/** 把若干决议拼成「源分类→目标分类」的清单，供错误信息展示 */
function describeResolutions<T extends CategoryResolutionLike>(resolutions: T[]): string {
  return resolutions.map(r => `「${r.sourceCategory}」→「${r.targetCategoryCode}」`).join('、')
}

/**
 * 找出「源分类为空」的决议。
 *
 * 模型在没有 categorySamples 时容易凭空产出 `{ sourceCategory: '', targetCategoryCode: '日用百货' }`
 * 这样的规则:预览卡会显示成一条没有源分类的「未匹配分类」(原始分类文本为空),
 * 确认后还会把空源分类写进规则表。源分类必须是账单里真实出现的分类名,不能为空。
 */
export function findEmptySourceCategoryResolutions<T extends CategoryResolutionLike>(resolutions: T[]): T[] {
  return resolutions.filter(r => !(r.sourceCategory || '').trim())
}

/** 记录类型 → 系统分类字典分组 */
const GROUP_BY_RECORD_TYPE: Record<string, string> = {
  EXPENSE: 'transaction_category_expense',
  INCOME: 'transaction_category_income',
  TRANSFER: 'transaction_category_transfer',
}

const GROUP_LABELS: Record<string, string> = {
  transaction_category_expense: '支出',
  transaction_category_income: '收入',
  transaction_category_transfer: '转账',
}

/**
 * 找出「目标分类不属于该记录类型分组」的决议。
 *
 * 例:支出记录(`recordType=EXPENSE`)把源分类映射到「转账」——「转账」属于转账分组,
 * 写库会变成「支出记录挂转账分类」。必须在预览渲染前就拒绝并让模型改正,
 * 否则卡片只能把不合法目标置空,用户看到一堆已选分类却仍报未映射。
 */
export function findWrongGroupCategoryResolutions<T extends CategoryResolutionLike & { recordType?: string }>(
  resolutions: T[],
  dictItems: { code: string; group: string }[],
): T[] {
  const groupOf = new Map(dictItems.map(d => [d.code, d.group]))
  return resolutions.filter(r => {
    const expected = r.recordType ? GROUP_BY_RECORD_TYPE[r.recordType] : undefined
    if (!expected) return false
    const actual = groupOf.get(r.targetCategoryCode)
    return !!actual && actual !== expected
  })
}

/** 把错误组决议描述成「源→目标(记录类型;目标属于X分组)」,便于模型看懂怎么改 */
export function describeWrongGroupCategoryResolutions<T extends CategoryResolutionLike & { recordType?: string }>(
  resolutions: T[],
  dictItems: { code: string; group: string }[],
): string {
  const groupOf = new Map(dictItems.map(d => [d.code, d.group]))
  return resolutions.map(r => {
    const actualGroup = groupOf.get(r.targetCategoryCode) || ''
    const typeLabel = r.recordType || ''
    const groupLabel = GROUP_LABELS[actualGroup] || actualGroup
    return `「${r.sourceCategory}」→「${r.targetCategoryCode}」(${typeLabel}; 目标分类属于${groupLabel}分组)`
  }).join('、')
}

/**
 * preview_import / confirm_import 共用的映射校验。
 *
 * 两处必须给出完全一致的结论，否则会出现「预览通过、确认失败」的死循环，
 * 模型无论怎么改都会被其中一边拒绝。
 */
export function validateCategoryResolutions<T extends CategoryResolutionLike>(
  resolutions: T[],
): CategoryResolutionCheck {
  const emptySource = findEmptySourceCategoryResolutions(resolutions)
  if (emptySource.length > 0) {
    return {
      ok: false,
      error: `分类决议缺少源分类（sourceCategory 为空）：${describeResolutions(emptySource)}。sourceCategory 必须是账单里真实出现的交易分类名；如果 analyze 返回的 unmatchedCategories / categorySamples 为空，说明这些流水无法识别收支（在「需处理」里处置），不要为它们生成分类规则，请去掉该决议。`,
    }
  }

  const genericBad = findGenericUnconditionalResolutions(resolutions)
  if (genericBad.length > 0) {
    return {
      ok: false,
      error: `兜底分类不能用无条件规则映射到具体分类：${describeResolutions(genericBad)}。这类分类下的记录互不相关，一条无条件规则会把它们全部误映射。请依据 categorySamples/clusters 按交易方/说明分簇，为每条规则补充 payerContains 或 descriptionContains（同一目标可用 a|b 正则合并）；无法细分的簇请落到「其他支出/其他收入」并带条件，不要留空。`,
    }
  }

  const selfMapped = findSelfMappedCategoryResolutions(resolutions)
  if (selfMapped.length > 0) {
    return {
      ok: false,
      error: `源分类与目标分类同名：${describeResolutions(selfMapped)}。这条规则等于没有映射，请去掉它，或改为真正要映射到的系统分类。`,
    }
  }

  return { ok: true }
}

/** 分类字典的三个组(收入/支出/转账):导入校验统一用这一份 */
export const CATEGORY_DICT_GROUPS = [
  'transaction_category_income',
  'transaction_category_expense',
  'transaction_category_transfer',
]

/** 参与导入校验的流水(importConfirmSchema 的子集) */
export interface ImportRecordForValidation {
  rowIndex?: number
  type: string
  accountId: string
  toAccountId?: string
  categoryCode?: string | null
}

/**
 * 导入阶段:逐条校验最终 records。
 * strict=true 时连"会写脏"的项也阻断;strict=false 只阻断必然失败的项(老客户端灰度)。
 */
export function validateImportRecords(input: {
  records: ImportRecordForValidation[]
  validAccountIds: ReadonlySet<string>
  validCategoryCodes: ReadonlySet<string>
  strict?: boolean
}): ImportBlockingItem[] {
  const { records, validAccountIds, validCategoryCodes, strict = true } = input
  const items: ImportBlockingItem[] = []
  const keepDirty = (item: ImportBlockingItem) => item.willFailAtImport || strict

  for (const r of records) {
    const row = r.rowIndex === undefined ? '' : `第 ${r.rowIndex} 行`

    if (!validAccountIds.has(r.accountId)) {
      items.push({
        kind: 'account',
        ref: r.accountId,
        reason: `${row}账户不存在或不属于本账本：${r.accountId}`,
        willFailAtImport: true,
      })
    }

    if (r.type === 'TRANSFER') {
      if (!r.toAccountId) {
        items.push({ kind: 'account', ref: row, reason: `${row}转账缺少转入账户`, willFailAtImport: true })
      } else if (!validAccountIds.has(r.toAccountId)) {
        items.push({
          kind: 'account',
          ref: r.toAccountId,
          reason: `${row}转入账户不存在或不属于本账本：${r.toAccountId}`,
          willFailAtImport: true,
        })
      }
    }

    if (r.categoryCode && !validCategoryCodes.has(r.categoryCode)) {
      items.push({
        kind: 'category',
        ref: r.categoryCode,
        reason: `${row}分类不在字典中：${r.categoryCode}`,
        willFailAtImport: false,
      })
    }
  }

  return items.filter(keepDirty)
}
