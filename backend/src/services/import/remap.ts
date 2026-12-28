/**
 * 导入决议的服务端统一应用(C 项)。
 *
 * **手动与 AI 两条链路共用的唯一入口** —— 调用方:
 *   - routes/import-export.ts:GET/POST /preview(手动向导第一步与第二步)、POST /import/check(AI 卡片改决议后复核)
 *   - services/ai/tools/preview-import.ts:preview_import(mode=preview)
 *   - services/ai/tools/confirm-import.ts:confirm_import(peek 展示 + execute 执行)
 * 此前 AI 工具各自组合 shared.ts 的函数,导致「同一份账单两种入口结论不同」反复出现;现在统一到这里。
 *
 * 流程:解析后的原始行 → 账户决议 → 分类决议 → 未识别行处置
 *   → 「实际会写入的流水」(finalRows) + 未决清单 + 进度计数 + 阻断项 + 服务端裁决(canProceed/blockReasons)。
 *
 * 目的:让第二步页面 / 预览卡看到的就是实际落库的(消除客户端本地拼装与服务端口径的漂移)。
 * 账户/分类决议的合并算法仍走 shared.ts(单一来源),未识别行处置走 apply-decisions.ts。
 */
import { computeImportProgress } from '@homibook/core'
import { applyAccountMappings, applyCategoryMappings, type ParsedRow } from './shared.js'
import { resolveImportAccounts } from './pipeline.js'
import { applyUnrecognizedResolutions, type UnrecognizedResolutionInput } from './apply-decisions.js'
import { collectPreviewBlocking } from './blocking.js'
import { applyOwnerMappings, type OwnerResolutionInput } from './owners.js'

export interface RemapAccountResolutionInput {
  sourceAccountName: string
  action: 'create' | 'existing'
  targetAccountId?: string
  targetAccountName?: string
  accountType?: string
}

export interface RemapCategoryResolutionInput {
  sourceCategory: string
  targetCategoryCode: string
  recordType?: string
  payerContains?: string
  descriptionContains?: string
}

/** 「缺转入账户的转账」决议:按行指定已有账户 id,或新建目标账户(名称 + 类型) */
export interface TransferResolutionInput {
  rowIndex: number
  /** 已有账户 id */
  toAccountId?: string
  /** 新建转入账户的名称(不存在时随导入一起创建) */
  toAccountName?: string
  /** 新建转入账户的类型,缺省 OTHER */
  toAccountType?: string
}

export interface ExtraAccountCreation {
  name: string
  type: string
}

/**
 * 把「缺转入账户转账」的决议应用到最终流水(纯函数,便于单测):
 * - toAccountId → 指定已有账户;
 * - toAccountName(+ toAccountType) → 以目标名引用,并登记 extraCreations 待建账。
 */
export function applyTransferResolutions(
  rows: ParsedRow[],
  resolutions: TransferResolutionInput[] | undefined,
  extraCreations: ExtraAccountCreation[],
): void {
  if (!resolutions?.length) return
  const byRow = new Map<number, TransferResolutionInput>()
  for (const r of resolutions) byRow.set(r.rowIndex, r)
  for (const row of rows) {
    if (row.type !== 'TRANSFER') continue
    const res = byRow.get(row.rowIndex)
    if (!res) continue
    const existingId = (res.toAccountId || '').trim()
    const newName = (res.toAccountName || '').trim()
    if (existingId) {
      row.toAccountId = existingId
    } else if (newName) {
      // 以目标名引用:执行期 createAccountsInTx 建好后由 AccountResolver 按名解析
      row.toAccountId = newName
      row.toAccountName = newName
      if (!extraCreations.some(c => c.name === newName)) {
        extraCreations.push({ name: newName, type: res.toAccountType || 'OTHER' })
      }
    }
  }
}

export interface RemapOptions {
  source: string
  rows: ParsedRow[]
  accountBookId: string
  /** 归属人(第二步可切换);缺省按当前用户 */
  ownerId?: string
  accountResolutions?: RemapAccountResolutionInput[]
  categoryResolutions?: RemapCategoryResolutionInput[]
  unrecognizedResolutions?: UnrecognizedResolutionInput[]
  /** 「需处理」里对缺转入账户转账的逐行指定(已有账户 id 或新建目标账户) */
  transferResolutions?: TransferResolutionInput[]
  /** 归属人列映射:每个来源归属人名指定账本成员,或显式按默认归属人 */
  ownerResolutions?: OwnerResolutionInput[]
  /** 用户已显式同意跳过未处置的未识别行(与 /import 的 confirmSkipUnrecognized 同义) */
  confirmSkipUnrecognized?: boolean
}

export async function remapImportRows(opts: RemapOptions) {
  const {
    source,
    rows,
    accountBookId,
    ownerId,
    accountResolutions,
    categoryResolutions,
    unrecognizedResolutions,
    transferResolutions,
    ownerResolutions,
    confirmSkipUnrecognized,
  } = opts

  // 账户:DB 规则 + 本次决议合并 → 名称包含匹配
  const { idMap, nameRecord, newAccountCreations } = await applyAccountMappings(source, rows, accountBookId, accountResolutions, ownerId)
  const { unmatched: rawUnmatched, nameMatched } = await resolveImportAccounts(accountBookId, rows, idMap, ownerId)

  // 已由 create 决议覆盖的源账户名 ⇒ 导入时会新建账户,属于「已决策」而非「未决」。
  // 不剔除的话第二步会被误报成「账户不存在(必然失败)」并禁用确认按钮。
  const willCreateNames = new Set(newAccountCreations.map(c => c.sourceAccountName))
  const unmatchedAccounts = rawUnmatched.filter(ua => !willCreateNames.has(ua.csvName))

  // 新建账户清单(按目标名合并同组的多个 CSV 变体)供第二步展示
  const creationByName = new Map<string, { name: string; type: string; sourceAccountNames: string[] }>()
  for (const c of newAccountCreations) {
    const existing = creationByName.get(c.name)
    if (existing) existing.sourceAccountNames.push(c.sourceAccountName)
    else creationByName.set(c.name, { name: c.name, type: c.type, sourceAccountNames: [c.sourceAccountName] })
  }
  const toCreate = [...creationByName.values()]

  // 注:同账户转账(转出 === 转入)当前**保持转账、余额净 0**。
  // 账户合并(网商卡/蚂蚁财富 → 支付宝)后,"内部搬运"与"真实资金流出"在数据上无法区分,
  // 是否按支出处理留待产品口径确定,这里不做静默降级。

  // 分类:DB 规则 + 本次决议合并
  const { unmatched: unmatchedCategories, allDictItems } = await applyCategoryMappings(source, rows, categoryResolutions)

  // 未识别行按处置补全(未处置/转账缺转入的留在未决清单)
  const { resolved, unresolvedRowIndexes } = applyUnrecognizedResolutions(rows, unrecognizedResolutions)

  const unrecognizedRecords = rows.filter(r => r.type === 'UNKNOWN')
  // finalRows = 实际会写入的流水(UNKNOWN 已处置的也在内)
  const finalRows = resolved.filter(r => r.type !== 'UNKNOWN')

  // 归属人列:账单里的归属人名称 → 账本成员(按行写入 ownerId)
  const { members, ownerMatched, unmatchedOwners } = await applyOwnerMappings(source, rows, accountBookId, ownerResolutions)

  // 「需处理」里对缺转入账户转账的逐行指定:已有账户 id 或新建目标账户名
  const rawExtraCreations: ExtraAccountCreation[] = []
  applyTransferResolutions(finalRows, transferResolutions, rawExtraCreations)
  const toCreateNames = new Set(toCreate.map(c => c.name))
  // 已由上方账户映射新建的同名账户不重复登记(执行期 createAccountsInTx 也会按名称查重)
  const extraCreations = rawExtraCreations.filter(c => !toCreateNames.has(c.name))
  const willCreateForTransfer = new Set([
    ...willCreateNames,
    ...toCreateNames,
    ...extraCreations.map(c => c.name),
  ])

  // 阻断项只针对「仍未处置」的未识别行:已处置的行不该再报(D 项口径与 skipped.unrecognized 一致)
  const unresolvedSet = new Set(unresolvedRowIndexes)
  const blocking = collectPreviewBlocking({
    unmatchedAccounts,
    unmatchedCategories,
    unrecognizedRecords: unrecognizedRecords.filter(r => unresolvedSet.has(r.rowIndex ?? -1)),
  })
  const unresolvedUnrecognized = unrecognizedRecords.filter(r => unresolvedSet.has(r.rowIndex ?? -1))
  const counts = computeImportProgress({
    unmatchedAccounts,
    categoryResolutions: unmatchedCategories.map(uc => ({ sourceCategory: uc.sourceCategory, targetCode: '' })),
    unrecognizedRecords: unresolvedUnrecognized,
  })

  // ---- 阻断项(也是下面 canProceed 的唯一依据) ----
  const blockReasons: string[] = [
    ...blocking.filter(b => b.willFailAtImport).map(b => b.reason),
    // 已有规则但没覆盖全部行时文案要区分:否则用户看到卡片里规则已映射却报「未映射」会困惑
    ...unmatchedCategories.map(uc => uc.hasRules
      ? `分类「${uc.sourceCategory}」有 ${uc.unmatchedRowCount ?? 1} 条记录未命中已配置规则（请补充兜底规则或调整条件）`
      : `分类「${uc.sourceCategory}」未映射到系统分类`),
  ]
  if (counts.willSkip > 0 && !confirmSkipUnrecognized) {
    blockReasons.push(`有 ${counts.willSkip} 条未识别记录未处理（勾选「同意跳过」后可继续）`)
  }
  if (finalRows.length === 0) blockReasons.push('没有可导入的流水记录')

  // 转账必须有转入账户:否则这笔钱在目标账户上永远不出现(只在源账户扣款),
  // 余额会对不上。转账的 accountId 已确认恒等于 fromAccountId,不能拿它兜底。
  const transfersMissingTo = filterTransfersMissingTo(finalRows, { willCreateNames: willCreateForTransfer })
  if (transfersMissingTo.length > 0) {
    blockReasons.push(`有 ${transfersMissingTo.length} 条转账缺少转入账户，请先指定`)
  }

  // 归属人列里的名称必须能对应到账本成员(或在「归属人映射」里显式选默认归属人)
  if (unmatchedOwners.length > 0) {
    blockReasons.push(`有 ${unmatchedOwners.length} 个归属人未映射：${unmatchedOwners.slice(0, 5).map(o => o.sourceOwnerName).join('、')}`)
  }

  // 最终流水里的分类必须落在字典中:否则 /import 的严格校验会 400(这里用同一句文案,
  // 让用户在被拦下时看到的原因与实际报错一致)。
  // 必须比对「最终写入的值」= mappedCategoryCode ?? categoryCode(与前端提交的字段同口径):
  // categoryCode 只是源分类名,直接拿它比字典会把"已正确映射"的行也误判。
  const dictCodes = new Set(allDictItems.map(d => d.code))
  // 已在上方「未映射/未命中规则」里说明的源分类不重复列入「分类不在字典中」,避免同一批源名报两遍
  const explainedUnmapped = new Set(unmatchedCategories.map(uc => uc.sourceCategory))
  const invalidCategoryNames = [...new Set(
    finalRows
      .map(r => r.mappedCategoryCode ?? r.categoryCode)
      .filter((c): c is string => !!c && !dictCodes.has(c) && !explainedUnmapped.has(c)),
  )]
  if (invalidCategoryNames.length > 0) {
    blockReasons.push(`分类不在字典中：${invalidCategoryNames.slice(0, 5).join('、')}`)
  }

  // ---- 服务端唯一裁决(前端不再自行判定,避免两侧口径漂移) ----
  // 只有「零阻断项」才放行。此前用的是 counts 口径(canProceedImport),它只覆盖
  // 账户/分类/未识别三项,漏掉上面「转账缺转入」与「分类不在字典」——
  // 这两类要到 /import 提交才 400,用户在预览页看不到,confirm_import 又自己用
  // blockReasons.length 判一遍(两套裁决)。现在所有入口只认这一个值。
  const canProceed = blockReasons.length === 0

  return {
    finalRows,
    unrecognizedRecords,
    unmatchedAccounts,
    /** 将新建的账户(按目标名合并同组源账户名) */
    toCreate,
    /** 仅在「需处理」里新建的转入目标账户(不成对写账户映射规则) */
    extraCreations,
    /** 仍缺转入账户的转账行(供预览卡「需处理」逐行指定/新建转入账户) */
    missingToTransfers: transfersMissingTo,
    /** 归属人列解析结果:账本成员清单 / 已匹配(来源名 → 成员 id) / 未映射清单 */
    members,
    ownerMatched,
    unmatchedOwners,
    unmatchedCategories,
    allDictItems,
    /** 源账户名 → 目标账户名(名称包含匹配 + 规则命中 + 本次将新建的账户) */
    nameMatched: {
      ...nameMatched,
      ...nameRecord,
      ...Object.fromEntries(toCreate.flatMap(c => c.sourceAccountNames.map(sn => [sn, c.name]))),
    },
    unresolved: {
      accounts: unmatchedAccounts.map(ua => ua.csvName),
      categories: unmatchedCategories.map(uc => uc.sourceCategory),
      /** 未处置(含转账缺转入)的未识别行号 */
      unrecognized: unresolvedRowIndexes,
      /** 仍缺转入账户的转账行号 */
      transfers: transfersMissingTo.map(r => r.rowIndex),
    },
    blocking,
    counts,
    /** 服务端裁决:能否进入下一步 / 确认导入(前端直接采用,不再自行判定) */
    canProceed,
    /** canProceed 为 false 时的逐条原因(人类可读) */
    blockReasons,
  }
}

/**
 * 找出「缺转入账户」的转账行。
 *
 * `toAccountId` 只反映「已匹配到**现有**账户」。转入账户若走的是「新建账户」决议，
 * preview 阶段还没有 id（`applyAccountMappings` 的 create 分支只登记 newAccountCreations，
 * 不写 idMap），但它会在导入时一并创建 —— 与转出账户同口径，不能按「缺转入」拦下，
 * 否则用户怎么设账户都过不去。
 */
export function filterTransfersMissingTo(
  rows: ParsedRow[],
  opts: { willCreateNames?: ReadonlySet<string> } = {},
): ParsedRow[] {
  const willCreate = opts.willCreateNames
  return rows.filter(r =>
    r.type === 'TRANSFER'
    && !r.toAccountId
    && !(willCreate && r.toAccountName && willCreate.has(r.toAccountName)),
  )
}
