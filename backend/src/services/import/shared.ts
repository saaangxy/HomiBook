import { prisma } from '../../app.js'
import { matchAccountInPoolDetailed, normalizeAccountName, pickAccountMappingCandidates } from '@homibook/core'
import { CATEGORY_DICT_GROUPS, shouldMarkCategoryUnmatched } from './blocking.js'
import { categoryMappingKey } from './mapping-normalize.js'

// ======================== 工具函数 ========================

/** 检查文本是否匹配模式（支持正则表达式，如 燃气|电力|汇通 匹配任一关键词）。无效正则回退为字面包含匹配 */
export function testMatch(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern).test(text)
  } catch {
    return text.includes(pattern)
  }
}

// ======================== 类型 ========================

export interface ParsedRow {
  date: string
  type: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'UNKNOWN'
  amount: number
  accountName: string
  accountId: string | null
  toAccountName: string | null
  toAccountId: string | null
  categoryCode: string | null
  mappedCategoryCode: string | null
  payer: string | null
  remark: string
  tags: string[]
  rowIndex: number
  /** 账单「归属人」列的原始值(仅通用表格含该列时有值) */
  ownerName?: string | null
  /** 解析后的归属人(User.id):由 owners.applyOwnerMappings 写入;空表示使用整批默认归属人 */
  ownerId?: string | null
}

/**
 * 歧义候选账户。带归属人展示名 —— 多成员账本下同名账户(如各人的「微信」)只有靠它区分,
 * 前端选择器(accountLabel)与 AI 建议选项都依赖这个字段。
 */
export type AccountCandidate = { id: string; name: string; ownerId?: string; ownerName?: string }

export type AccountMatchResult =
  | { matched: true; id: string; name: string }
  | { matched: false; ambiguous: true; candidates: AccountCandidate[] }
  | { matched: false; ambiguous: false }

export interface UnmatchedCategory {
  sourceCategory: string
  suggestedCode: string | null
  types: string[]
  /** AI 提供的目标分类编码（preview 模式带回，供前端展示预填充状态） */
  aiTargetCode?: string
  aiRecordType?: string
  /**
   * 同名跨组标记:源分类名本身就是系统字典 code,但不属于当前记录类型的分组
   * (如源分类「退款」(收入组 code)出现在支出行上)。
   * 不能直接采用同名 code(会写成「支出记录挂收入分类」),必须映射到当前类型分组内的分类或交给用户处理。
   */
  sameNameWrongGroup?: boolean
  /** 仍未命中任何规则的记录数 */
  unmatchedRowCount?: number
  /** 该分类是否已有至少一条有效规则(规则没覆盖全部行时据此给出更准确的阻断原因) */
  hasRules?: boolean
}

// ======================== 账户名推断 ========================

export const NAME_TYPE_RULES: { test: (name: string) => boolean; type: string }[] = [
  { test: (n) => /微信/.test(n), type: 'WECHAT' },
  { test: (n) => /支付宝/.test(n), type: 'ALIPAY' },
  { test: (n) => /信用卡/.test(n), type: 'CREDIT_CARD' },
  { test: (n) => /储蓄卡|借记卡/.test(n), type: 'BANK_DEBIT' },
  { test: (n) => /银行/.test(n), type: 'BANK_DEBIT' },
  { test: (n) => /投资|理财|基金|股票|余额宝|财富|证券|黄金/.test(n), type: 'INVESTMENT' },
  { test: (n) => /现金/.test(n), type: 'CASH' },
  { test: (n) => /充值/.test(n), type: 'RECHARGE_CARD' },
]

export function inferAccount(paymentMethod: string): { type: string; defaultName: string; bankName?: string; accountNo?: string } | null {
  if (!paymentMethod) return null

  // 建议新建名先归一:剥离促销/权益尾巴(「XX储蓄卡(1234)&立减金」)与冗余「中国」前缀。
  // 同一张卡的多个 CSV 变体归一成同名 ⇒ 前端 mergeAccountCreations 合并为一次创建。
  const name = normalizeAccountName(paymentMethod) || paymentMethod

  // 银行卡：XX银行储蓄卡(NNNN) 或 XX银行信用卡(NNNN)
  const cardMatch = name.match(/^(.+?银行).*?[储蓄信用]卡.*?[\(（](\d+)[\)）]/)
  if (cardMatch) {
    return {
      type: name.includes('信用') ? 'CREDIT_CARD' : 'BANK_DEBIT',
      defaultName: name,
      bankName: cardMatch[1],
      accountNo: cardMatch[2],
    }
  }

  // 通用银行匹配
  const bankMatch = name.match(/^(.+?银行)/)
  if (bankMatch) {
    const type = /信用/.test(name) ? 'CREDIT_CARD' : 'BANK_DEBIT'
    return { type, defaultName: name, bankName: bankMatch[1] }
  }

  // 按名称关键词规则匹配
  for (const rule of NAME_TYPE_RULES) {
    if (rule.test(name)) {
      return { type: rule.type, defaultName: name }
    }
  }

  return { type: 'OTHER', defaultName: name }
}

// ======================== 账户匹配 ========================

/**
 * 按名称包含匹配已有账户（优先级：精确 → 账户名包含目标名 → 目标名包含账户名）。
 * 传入 ownerId 时只在本人账户中匹配（多成员账本下避免匹配到他人同名账户）。
 * 算法单一来源在 @homibook/core（多用户修复版语义),此处仅保持既有导入路径。
 */
export function matchAccountByName(
  name: string,
  allAccounts: { id: string; name: string; ownerId?: string; ownerName?: string }[],
  ownerId?: string,
): AccountMatchResult {
  return matchAccountInPoolDetailed(name, allAccounts, ownerId)
}

// ======================== 账户映射 ========================

/** AI 账户映射参数 */
export interface AIAccountResolution {
  sourceAccountName: string
  action: 'existing' | 'create'
  targetAccountId?: string
  targetAccountName?: string
  accountType?: string
}

/** 加载导入账户映射并按评分匹配。aiResolutions 按 sourceAccountName 覆盖/补充 DB 规则（不写 DB）。传入 ownerId 时只在本人账户中匹配 */
export async function applyAccountMappings(
  source: string,
  rows: ParsedRow[],
  bookId: string,
  aiResolutions?: AIAccountResolution[],
  ownerId?: string,
) {
  const sourceNames = [...new Set(rows.map(r => r.accountName).filter(Boolean))]
  const empty = { idMap: new Map<string, string | null>(), nameRecord: {} as Record<string, string>, newAccountCreations: [] as { sourceAccountName: string; name: string; type: string }[] }
  if (sourceNames.length === 0 && !aiResolutions?.length) return empty

  const idMap = new Map<string, string | null>()
  const nameRecord: Record<string, string> = {}

  // 加载活跃账户（DB 评分 + AI 覆盖共用；多成员账本下只匹配本人账户）
  const accountRows = await prisma.account.findMany({
    where: { accountBookId: bookId, status: 'ACTIVE', ...(ownerId ? { ownerId } : {}) },
    select: { id: true, name: true, ownerId: true, owner: { select: { nickname: true, email: true } } },
  })
  // 账户池带归属人展示名(对应 core 的 PoolAccount.ownerName):歧义候选要靠它区分同名账户
  const allAccounts = accountRows.map(({ owner, ...a }) => ({
    ...a,
    ownerName: owner?.nickname || owner?.email || undefined,
  }))

  // DB 映射评分
  if (sourceNames.length > 0) {
    // 查询集合同时包含原始名与归一名:账单里换个促销尾巴(「…&政府补贴」)也要能查到
    // 之前用「…&现金抵价券」存的规则(见 pickAccountMappingCandidates)
    const lookupNames = [...new Set([...sourceNames, ...sourceNames.map(normalizeAccountName).filter(Boolean)])]
    const allMappings = await prisma.importAccountMapping.findMany({
      where: {
        source,
        sourceAccountName: { in: lookupNames },
      },
      orderBy: [{ sourceAccountName: 'asc' }, { payerContains: 'desc' }, { descriptionContains: 'desc' }],
    })

    if (allMappings.length > 0) {
      const mappingsByName = Map.groupBy(allMappings, m => m.sourceAccountName)
      const mappingsByNormalizedName = Map.groupBy(allMappings, m => normalizeAccountName(m.sourceAccountName))

      for (const r of rows) {
        const key = r.accountName
        if (idMap.has(key)) continue

        const candidates = pickAccountMappingCandidates(key, mappingsByName, mappingsByNormalizedName)
        if (!candidates || candidates.length === 0) {
          idMap.set(key, null)
          continue
        }

        let best: string | null = null
        let bestScore = -1
        for (const m of candidates) {
          // 带条件的规则必须条件全部命中才参与匹配,避免同账户名多条规则时条件未命中的记录被误映射;无条件规则作兜底
          if (m.payerContains && !(r.payer && testMatch(m.payerContains, r.payer))) continue
          if (m.descriptionContains && !(r.remark && testMatch(m.descriptionContains, r.remark))) continue
          let score = 0
          if (m.payerContains) score += 1
          if (m.descriptionContains) score += 1
          if (score > bestScore) {
            bestScore = score
            best = m.targetAccountName
          }
        }

        if (best) {
          const result = matchAccountByName(best, allAccounts)
          if (result.matched) {
            idMap.set(key, result.id)
            nameRecord[key] = result.name
          } else {
            idMap.set(key, null)
          }
        } else {
          idMap.set(key, null)
        }
      }
    }
  }

  // AI 账户映射覆盖/补充（AI 优先于 DB，按 sourceAccountName 覆盖）
  const newAccountCreations: { sourceAccountName: string; name: string; type: string }[] = []
  if (aiResolutions?.length) {
    for (const ar of aiResolutions) {
      if (ar.action === 'existing' && ar.targetAccountId) {
        // 必须校验目标账户落在当前用户的账户池内:
        // 决议来自 AI 时若直接信任 id,多成员账本下会把流水挂到别人的同名账户上。
        const acc = allAccounts.find(a => a.id === ar.targetAccountId)
        if (!acc) continue
        idMap.set(ar.sourceAccountName, acc.id)
        nameRecord[ar.sourceAccountName] = acc.name
      } else if (ar.action === 'create' && ar.targetAccountName && ar.accountType) {
        const matched = matchAccountByName(ar.targetAccountName, allAccounts, ownerId)
        if (matched.matched) {
          idMap.set(ar.sourceAccountName, matched.id)
          nameRecord[ar.sourceAccountName] = matched.name
        } else {
          newAccountCreations.push({ sourceAccountName: ar.sourceAccountName, name: ar.targetAccountName, type: ar.accountType })
        }
      }
    }
  }

  return { idMap, nameRecord, newAccountCreations }
}

// ======================== 分类映射 ========================

/** 映射条目（DB 和 AI 统一结构） */
interface MappingEntry {
  sourceCategory: string
  recordType: string
  payerContains: string
  descriptionContains: string
  targetCategoryCode: string
}

/** AI 分类映射参数 */
export interface AICategoryResolution {
  sourceCategory: string
  targetCategoryCode: string
  recordType?: string
  payerContains?: string
  descriptionContains?: string
}

/** 加载导入分类映射并按评分匹配。aiResolutions 按唯一键覆盖/补充 DB 规则（不写 DB） */
export async function applyCategoryMappings(
  source: string,
  rows: ParsedRow[],
  aiResolutions?: AICategoryResolution[],
) {
  const sourceCategories = [...new Set(rows.map(r => r.categoryCode).filter(Boolean))] as string[]
  if (sourceCategories.length === 0) return { unmatched: [] as UnmatchedCategory[], allDictItems: [] as { code: string; label: string; group: string }[] }

  const allTypes = [...new Set(rows.map(r => r.type))]

  // 加载 DB 映射
  const dbMappings = await prisma.importCategoryMapping.findMany({
    where: {
      source,
      sourceCategory: { in: sourceCategories },
      OR: [
        { recordType: '' },
        { recordType: { in: allTypes } },
      ],
    },
    orderBy: [{ sourceCategory: 'asc' }, { payerContains: 'desc' }, { descriptionContains: 'desc' }],
  })

  // DB 映射 → 统一 MappingEntry
  const allMappings: MappingEntry[] = dbMappings.map(m => ({
    sourceCategory: m.sourceCategory,
    recordType: m.recordType,
    payerContains: m.payerContains,
    descriptionContains: m.descriptionContains,
    targetCategoryCode: m.targetCategoryCode,
  }))

  // AI 映射覆盖/补充（唯一键：sourceCategory + recordType + payerContains + descriptionContains）
  if (aiResolutions?.length) {
    const merged = new Map<string, MappingEntry>()
    for (const cr of aiResolutions) {
      const entry: MappingEntry = {
        sourceCategory: cr.sourceCategory,
        recordType: cr.recordType || '',
        payerContains: cr.payerContains || '',
        descriptionContains: cr.descriptionContains || '',
        targetCategoryCode: cr.targetCategoryCode,
      }
      merged.set(categoryMappingKey(entry), entry)
    }
    for (const m of allMappings) {
      const key = categoryMappingKey(m)
      if (!merged.has(key)) merged.set(key, m)
    }
    allMappings.length = 0
    allMappings.push(...merged.values())
  }

  // 按 sourceCategory 分组
  const mappingsByCat = Map.groupBy(allMappings, m => m.sourceCategory)

  const allDictItems = await prisma.dictionary.findMany({
    where: { group: { in: [...CATEGORY_DICT_GROUPS] } },
    select: { code: true, label: true, group: true },
  })
  const dictCodeSet = new Set(allDictItems.map(d => d.code))
  const expenseCodes = new Set(allDictItems.filter(d => d.group === 'transaction_category_expense').map(d => d.code))
  const incomeCodes = new Set(allDictItems.filter(d => d.group === 'transaction_category_income').map(d => d.code))
  const transferCodes = new Set(allDictItems.filter(d => d.group === 'transaction_category_transfer').map(d => d.code))

  /** 分类是否属于该记录的收支类型(EXPENSE/INCOME/TRANSFER);类型未知时只校验是否存在于字典 */
  const isCategoryCodeValidForType = (code: string | null, type: string): boolean => {
    if (!code) return false
    if (type === 'EXPENSE') return expenseCodes.has(code)
    if (type === 'INCOME') return incomeCodes.has(code)
    if (type === 'TRANSFER') return transferCodes.has(code)
    return dictCodeSet.has(code)
  }

  // 收集每个分类出现的记录类型
  const categoryTypes = new Map<string, Set<string>>()
  // 收集仍有未匹配记录的分类
  const categoriesWithUnmatched = new Set<string>()
  // 每个分类仍「未匹配」的记录类型(只统计真正未匹配的行:同一源分类可能支出行已映射、转账行还没映射)
  const unmatchedTypesByCat = new Map<string, Set<string>>()
  // 每个分类仍未命中任何规则的记录数
  const unmatchedRowCounts = new Map<string, number>()
  for (const r of rows) {
    if (!r.categoryCode) continue
    const types = categoryTypes.get(r.categoryCode) || new Set()
    types.add(r.type)
    categoryTypes.set(r.categoryCode, types)

    if (r.categoryCode && r.mappedCategoryCode === null) {
      // 规则优先;规则没命中时,若源分类名本身就是合法字典编码(中文 code,如「退款」)则直接采用。
      // 这类行不需要任何规则 —— 不认它就会被判「未映射」挡住门禁,而实际写库用的就是这个源名。
      const picked = findBestMapping(r)
        ?? (dictCodeSet.has(r.categoryCode) ? r.categoryCode : null)

      // 关键校验:目标分类必须属于该记录的收支类型。
      // 否则「群收款 → 转账」这类只配了源分类、没限 recordType 的规则会把支出行映射到「转账」分类,
      // 写库后就是「支出记录挂着转账分类」的脏数据。不匹配时按未映射处理,交给用户重新指定。
      r.mappedCategoryCode = isCategoryCodeValidForType(picked, r.type) ? picked : null
    }
    // 类型未识别的行不入「未映射分类」清单(口径说明见 shouldMarkCategoryUnmatched)
    if (shouldMarkCategoryUnmatched(r)) {
      categoriesWithUnmatched.add(r.categoryCode!)
      const set = unmatchedTypesByCat.get(r.categoryCode!) || new Set<string>()
      set.add(r.type)
      unmatchedTypesByCat.set(r.categoryCode!, set)
      unmatchedRowCounts.set(r.categoryCode!, (unmatchedRowCounts.get(r.categoryCode!) || 0) + 1)
    }
  }

  const unmatched: UnmatchedCategory[] = []
  const seen = new Set<string>()

  for (const cat of sourceCategories) {
    if (!categoriesWithUnmatched.has(cat)) continue
    if (seen.has(cat)) continue
    seen.add(cat)

    let matched: string | null = null
    // 待映射类型只取「仍未匹配的行」的类型:同一源分类若支出行已由规则映射、转账行未映射,
    // 前端只需为转账补一条决议(把全部类型都返回会让前端在已解决的类型上重复生成条目)
    const types = unmatchedTypesByCat.get(cat) || categoryTypes.get(cat) || new Set<string>()
    // 只出现在「类型未识别(UNKNOWN)」记录上的分类不列为待映射:
    // 这些记录要走「需手动处理」区块(在那里才能同时选类型与分类),否则会显示不出来又永远挡住门禁
    if (![...types].some(t => t !== 'UNKNOWN')) continue
    const codeSets: Set<string>[] = []
    if (types.has('EXPENSE')) codeSets.push(expenseCodes)
    if (types.has('INCOME')) codeSets.push(incomeCodes)
    if (types.has('TRANSFER')) codeSets.push(transferCodes)
    if (codeSets.length === 0) codeSets.push(expenseCodes, incomeCodes)
    for (const codes of codeSets) {
      for (const code of codes) {
        if (cat.includes(code) || code.includes(cat)) {
          matched = code
          break
        }
      }
      if (matched) break
    }
    // 同名跨组:源分类名是字典 code,但不能用于当前未匹配行的收支类型(直接采用会跨组写脏)
    const sameNameWrongGroup = dictCodeSet.has(cat)
      && [...types].some(t => t !== 'UNKNOWN' && !isCategoryCodeValidForType(cat, t))
    // 该分类是否已有至少一条能匹配当前类型的有效规则(区分「没规则」与「规则没覆盖全部行」)
    const hasRules = (mappingsByCat.get(cat) ?? []).some(m =>
      [...types].some(t => t !== 'UNKNOWN'
        && (!m.recordType || m.recordType === t)
        && isCategoryCodeValidForType(m.targetCategoryCode, t)),
    )
    unmatched.push({
      sourceCategory: cat,
      suggestedCode: matched,
      types: [...types],
      ...(sameNameWrongGroup ? { sameNameWrongGroup: true } : {}),
      ...(hasRules ? { hasRules: true } : {}),
      unmatchedRowCount: unmatchedRowCounts.get(cat) || 0,
    })
  }


  // 评分匹配
  function findBestMapping(row: ParsedRow): string | null {
    const candidates = mappingsByCat.get(row.categoryCode!)
    if (!candidates || candidates.length === 0) return null

    let best: string | null = null
    let bestScore = -1

    for (const m of candidates) {
      if (m.recordType && m.recordType !== row.type) continue
      // 带条件的规则必须条件全部命中才参与匹配(与前端确认阶段语义一致);无条件规则作兜底
      if (m.payerContains && !(row.payer && testMatch(m.payerContains, row.payer))) continue
      if (m.descriptionContains && !(row.remark && testMatch(m.descriptionContains, row.remark))) continue
      // 目标分类不属于该记录的收支类型(如支出行映射到「转账」分类)时跳过这条规则,
      // 继续尝试后面的规则;全部规则都不合法才落到未映射
      if (!isCategoryCodeValidForType(m.targetCategoryCode, row.type)) continue
      // 优先级与 core findBestCategoryResolution 同口径:记录类型 +1、交易方 +2、说明 +1;
      // 带条件的规则必然高于无条件兜底,同时命中买卖双方条件的规则高于单条件规则
      let score = 0
      if (m.recordType === row.type) score += 1
      if (m.payerContains) score += 2
      if (m.descriptionContains) score += 1
      if (score > bestScore) {
        bestScore = score
        best = m.targetCategoryCode
      }
    }

    return best
  }

  // 诊断日志:只打印未被任何分类规则覆盖的原始行(便于排查规则漏命中)
  const uncoveredRows = rows
    .filter(r => r.type !== 'UNKNOWN' && r.categoryCode && r.mappedCategoryCode === null)
    .map(r => ({
      rowIndex: r.rowIndex,
      date: r.date,
      type: r.type,
      amount: r.amount,
      accountName: r.accountName,
      toAccountName: r.toAccountName,
      categoryCode: r.categoryCode,
      payer: r.payer,
      remark: r.remark,
      ownerName: r.ownerName ?? null,
    }))
  if (uncoveredRows.length > 0) {
    console.log(`[未覆盖原始数据] ${uncoveredRows.length} 行:`, JSON.stringify(uncoveredRows))
  }

  return { unmatched, allDictItems: allDictItems.map(d => ({ code: d.code, label: d.label, group: d.group })) }
}
