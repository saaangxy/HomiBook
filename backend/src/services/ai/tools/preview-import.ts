import type { ToolDef, ToolContext } from './types.js'
import { prisma } from '../../../app.js'
import { checkEnumList, checkEnums, ToolError } from '../security.js'
import { type ParsedRow } from '../../import/shared.js'
import { IMPORT_FILE_MISSING, loadImportFile, parseImportFile } from '../../import/attachment-file.js'
import { analyzeGenericTable, isExcelFile, isPdfFile, validateMappingParams, type ImportTableMapping } from '../../import/parsers.js'
import { CATEGORY_DICT_GROUPS, findUnknownCategoryCodes, findWrongGroupCategoryResolutions, describeWrongGroupCategoryResolutions, formatDictOptions, mergeUnmatchedCategoryView, validateCategoryResolutions } from '../../import/blocking.js'
import { remapImportRows } from '../../import/remap.js'
import { ACCOUNT_TYPES, IMPORT_AI_SOURCES, RECORD_TYPES } from '@homibook/core'
import {
  ACCOUNT_UNMATCHED_LIMIT,
  buildAccountUnmatchedRecords,
  buildCategorySamples,
  buildUncoveredCategoryFeedback,
  formatUncoveredCategoryFeedback,
} from '../../import/analyze-samples.js'
import { compactImportModelOutput } from './import-model-result.js'

export const previewImportTool: ToolDef = {
  name: 'preview_import',
  displayName: '预览导入',
  promptHint: 'mode=analyze 仅返回未匹配数据供分析(非支付宝/微信/京东表格首次 analyze 返回 needsMapping 表结构)；mode=preview 传入映射规则展示交互卡片供确认',
  description: '解析已上传的账单文件并预览导入数据(mode 说明见参数)。非支付宝/微信/京东的通用 CSV/Excel 首次 analyze 会返回 needsMapping 表结构,由助手产出 columnMapping/typeMapping/headerRow 后再传入本工具接入同一流程。导入的三步流程(analyze→preview→confirm)由系统提示词中的「导入流水数据」技能给出。',
  requireConfirm: false,
  // 只有「预览」模式的结果才是一张待确认卡；analyze 模式只是查询，直接返回数据
  pauseAfter: (args, result) => (args?.mode === 'preview' && result.success ? 'confirm' : null),
  // 模型只看精简摘要(UI/DB 仍保留完整预览结果);避免 300+ 行 records 反复进入上下文
  toModelOutput: ({ output }) => ({ type: 'json', value: compactImportModelOutput('preview_import', output) }),
  parameters: {
    type: 'object',
    properties: {
      attachmentId: { type: 'string', description: '账单附件的 id,取自附件清单的「attachmentId: xxx」;不要传文件名' },
      source: { type: 'string', enum: [...IMPORT_AI_SOURCES], description: '账单来源;不传则由服务端按内容识别(推荐不传)' },
      mode: { type: 'string', enum: ['analyze', 'preview'], description: 'analyze=返回未匹配数据供分析(默认);preview=展示确认卡片' },
      columnMapping: {
        type: 'object',
        description: '通用 CSV/Excel 的列映射(表头列名 → 系统字段)。传了即走通用表格解析;列名必须与表头完全一致',
        properties: {
          date: { type: 'string', description: '日期列名' },
          time: { type: 'string', description: '交易时间列名(可选):日期与时间分成两列时映射,与 date 拼接成完整日期时间(如 20261226 + 160434)' },
          amount: { type: 'string', description: '金额列名' },
          type: { type: 'string', description: '收支类型列名(可选;无类型列时不传,用 fixedType 或金额正负推断)' },
          account: { type: 'string', description: '账户/支付方式列名(可选)' },
          toAccount: { type: 'string', description: '转账目标账户列名(可选)' },
          payer: { type: 'string', description: '交易方/商户列名(可选)' },
          category: { type: 'string', description: '分类列名(可选)' },
          owner: { type: 'string', description: '归属人列名(可选),如"归属人"/"成员";按行写入记录归属人' },
          remark: { type: 'string', description: '备注列名(可选)' },
        },
      },
      typeMapping: {
        type: 'object',
        description: '通用 CSV/Excel 的收支类型值映射(源类型列的值 → INCOME/EXPENSE/TRANSFER),如 {"支出":"EXPENSE","收入":"INCOME"}',
        additionalProperties: { type: 'string', enum: [...RECORD_TYPES] },
      },
      headerRow: { type: 'integer', description: '通用 CSV/Excel 的表头行号(从 1 开始);不传则按列名自动定位' },
      fixedType: { type: 'string', enum: [...RECORD_TYPES], description: '无收支类型列时的整表固定收支类型(INCOME/EXPENSE/TRANSFER);不传则无类型列时按金额正负推断(负数=支出、正数=收入)' },
      accountResolutions: {
        type: 'array',
        description: 'AI 提供的账户匹配规则。每个未匹配的源账户名对应一条规则。设为相同名称即可合并为一个账户',
        items: {
          type: 'object',
          properties: {
            sourceAccountName: { type: 'string', description: '流水中的源账户名称' },
            action: { type: 'string', enum: ['existing', 'create'], description: 'existing=匹配已有账户, create=导入时新建账户' },
            targetAccountId: { type: 'string', description: 'action=existing 时必填：目标已有账户的 ID' },
            targetAccountName: { type: 'string', description: 'action=create 时必填：新建账户的名称' },
            accountType: { type: 'string', enum: [...ACCOUNT_TYPES], description: 'action=create 时必填：新建账户的类型' },
          },
          required: ['sourceAccountName', 'action'],
        },
      },
      ownerResolutions: {
        type: 'array',
        description: 'AI 提供的归属人映射(账单归属人名称 → 账本成员 id)。当通用表格含归属人列且存在 unmatchedOwners 时填写',
        items: {
          type: 'object',
          properties: {
            sourceOwnerName: { type: 'string', description: '账单归属人列中的名称' },
            targetOwnerId: { type: 'string', description: '成员 id(取自 members/owners 列表);不传则按 useDefault 处理' },
            useDefault: { type: 'boolean', description: 'true=该归属人名不按列分配,使用整批默认归属人' },
          },
          required: ['sourceOwnerName'],
        },
      },
      categoryResolutions: {
        type: 'array',
        description: 'AI 提供的分类映射规则。用于将源分类名映射到系统分类编码。通过交易方名称和说明字段可细分明确具体类型',
        items: {
          type: 'object',
          properties: {
            sourceCategory: { type: 'string', description: '流水中的源分类名称' },
            targetCategoryCode: { type: 'string', description: '目标系统分类编码（必须在 allDictItems 中存在）' },
            recordType: { type: 'string', enum: [...RECORD_TYPES], description: '限定记录类型;除「对所有类型都成立」的映射外建议填写' },
            payerContains: { type: 'string', description: '按交易方过滤的正则(可选),如 燃气|电力' },
            descriptionContains: { type: 'string', description: '按说明字段过滤的正则(可选),如 燃气|电力' },
          },
          required: ['sourceCategory', 'targetCategoryCode'],
        },
      },
    },
    required: ['attachmentId'],
  },

  async execute(args: any, ctx: ToolContext) {
    // 入参枚举校验:来源/模式/账户处理动作/账户类型/记录类型,非法值直接回报给模型
    const badEnum =
      checkEnums({
        source: [args.source, IMPORT_AI_SOURCES],
        mode: [args.mode, ['analyze', 'preview'] as const],
      })
      ?? checkEnumList('accountResolutions[].action', (args.accountResolutions ?? []).map((r: any) => r.action), ['existing', 'create'] as const)
      ?? checkEnumList('accountResolutions[].accountType', (args.accountResolutions ?? []).map((r: any) => r.accountType), ACCOUNT_TYPES)
      ?? checkEnumList('categoryResolutions[].recordType', (args.categoryResolutions ?? []).map((r: any) => r.recordType), RECORD_TYPES)
    if (badEnum) throw new ToolError(badEnum.error ?? '参数非法', badEnum.retryable)

    const { attachmentId, source: sourceArg, mode, accountResolutions, categoryResolutions, ownerResolutions } = args as {
      attachmentId: string
      source?: (typeof IMPORT_AI_SOURCES)[number]
      mode?: 'analyze' | 'preview'
      columnMapping?: Record<string, string>
      typeMapping?: Record<string, string>
      headerRow?: number
      accountResolutions?: { sourceAccountName: string; action: 'existing' | 'create'; targetAccountId?: string; targetAccountName?: string; accountType?: string }[]
      categoryResolutions?: { sourceCategory: string; targetCategoryCode: string; recordType?: string; payerContains?: string; descriptionContains?: string }[]
      ownerResolutions?: { sourceOwnerName: string; targetOwnerId?: string; useDefault?: boolean }[]
    }

    // 通用 CSV/Excel 字段对应参数(任一传入即视为走通用表格解析);形状错误直接回报模型重填
    let mapping: ImportTableMapping | undefined
    if (args.columnMapping != null || args.typeMapping != null || args.headerRow != null || args.fixedType != null) {
      const checked = validateMappingParams({ columnMapping: args.columnMapping, typeMapping: args.typeMapping, headerRow: args.headerRow, fixedType: args.fixedType })
      if (!checked.ok) throw new ToolError(checked.error, true)
      mapping = checked.mapping
    }

    // 分类编码必须落在字典里:模型常把源分类名直接当编码填(它无从知道字典里的 code 长什么样)。
    // 在 preview 阶段就回报错误让它重填,既不落脏规则,也不会拖到最后导入才 400。
    if (categoryResolutions?.length) {
      const dictItems = await prisma.dictionary.findMany({
        where: { group: { in: [...CATEGORY_DICT_GROUPS] } },
        select: { code: true, label: true, group: true },
      })
      const unknown = findUnknownCategoryCodes(categoryResolutions.map(c => c.targetCategoryCode), new Set(dictItems.map(d => d.code)))
      if (unknown.length > 0) {
        throw new ToolError(`分类编码不存在：${unknown.join('、')}。targetCategoryCode 必须是系统字典里的编码，可选值：${formatDictOptions(dictItems)}`)
      }
      // 目标分类必须属于该记录类型的分组(如支出记录不能映射到「转账」分类):预览渲染前就拒绝,让模型先改对
      const wrongGroup = findWrongGroupCategoryResolutions(categoryResolutions, dictItems)
      if (wrongGroup.length > 0) {
        throw new ToolError(
          `目标分类不属于记录类型分组：${describeWrongGroupCategoryResolutions(wrongGroup, dictItems)}。` +
          `支出记录只能映射到支出分组分类、收入记录只能映射到收入分组分类、转账记录只能映射到转账分组分类；` +
          `请改选该类型分组内的合适分类（或去掉 recordType 以不限定类型）。`
        )
      }
    }

    // 兜底类无条件映射 / 自映射校验（与 confirm_import 共用同一份规则）
    const categoryCheck = validateCategoryResolutions(categoryResolutions ?? [])
    if (!categoryCheck.ok) {
      throw new ToolError(categoryCheck.error)
    }

    const isAnalyzeMode = mode !== 'preview'

    // 账单文件 = 一个附件:按 attachmentId 取行、经 path 读盘(attachmentId 与磁盘名是两个 uuid)
    const file = await loadImportFile(attachmentId)
    if (!file) throw new ToolError(IMPORT_FILE_MISSING, false)

    // 解析:传了 mapping 走通用表格;否则 source 缺省/猜错时回退到按文件内容识别(见 parseImportFile)
    const parsed = await parseImportFile(file, sourceArg, mapping)
    if (!parsed.ok) {
      // analyze 且未提供映射、内建来源也识别不出:返回通用表格结构(needsMapping),由助手产出字段对应后再调用
      const looksTabular = isExcelFile(file.buffer, file.originalFilename)
        || isPdfFile(file.buffer, file.originalFilename)
        || /\.(csv|tsv|txt)$/i.test(file.originalFilename)
      if (isAnalyzeMode && !mapping && looksTabular) {
        try {
          const analysis = await analyzeGenericTable(file.buffer, file.originalFilename)
          return {
            source: 'csv',
            mode: 'analyze',
            needsMapping: true,
            accountBookId: ctx.accountBookId,
            ...analysis,
          }
        } catch (e: any) {
          throw new ToolError(`表格分析失败：${e?.message || e}`, false)
        }
      }
      throw new ToolError(parsed.error, parsed.retryable ?? false)
    }
    const source = parsed.source
    const parseResult = { rows: parsed.rows, errors: parsed.errors }

    // ---- 统一走 remapImportRows(与手动向导 /preview、confirm_import 同一份实现) ----
    // 账户匹配 / 分类映射 / 未匹配清单 / 进度计数都从这里出,不再自己组合 shared.ts 的函数
    // (两套组合是「同一份账单不同入口结论不同」的来源)。
    const remapped = await remapImportRows({
      source,
      rows: parseResult.rows,
      accountBookId: ctx.accountBookId,
      ownerId: ctx.userId,
      accountResolutions,
      categoryResolutions,
      ownerResolutions,
    })

    // preview 阶段:分类规则仍未覆盖全部行时,把未覆盖簇作为可重试错误退回给模型补规则,
    // 不带着未映射分类直接渲染卡片(否则用户得在卡片里来回手填助手本应映射掉的分类)。
    if (!isAnalyzeMode && remapped.unmatchedCategories.length > 0) {
      const feedback = buildUncoveredCategoryFeedback(remapped.finalRows)
      if (feedback.totalRows > 0) {
        throw new ToolError(formatUncoveredCategoryFeedback(feedback), true)
      }
    }

    // 未匹配账户(含建议新建名/候选)与未匹配分类(含类型与建议编码)
    const unmatchedAccounts = remapped.unmatchedAccounts
    const dbUnmatchedCategories = remapped.unmatchedCategories
    const allDictItems = remapped.allDictItems

    // 本次将新建的账户:remap 按目标名合并,这里展开回「源账户名 → 目标名」逐条(前端沿用旧形状)
    const newAccountCreations = remapped.toCreate.flatMap(c =>
      c.sourceAccountNames.map(sn => ({ sourceAccountName: sn, name: c.name, type: c.type })),
    )

    // 只列当前用户的账户:多成员账本下若把他人账户也交给 AI,它会建议匹配到别人的同名账户
    const accounts = await loadAccountsForTool(ctx.accountBookId, ctx.userId)

    // AI 账户映射规则直接展示，供前端预填充（跳过已在 DB 未匹配列表中的同名项）
    if (accountResolutions?.length) {
      const existingNames = new Set(unmatchedAccounts.map(ua => ua.csvName))
      unmatchedAccounts.push(
        ...accountResolutions
          .filter(ar => !existingNames.has(ar.sourceAccountName))
          .map(ar => ({
            csvName: ar.sourceAccountName,
            suggestedType: ar.accountType || '',
            suggestedName: ar.targetAccountName || ar.sourceAccountName,
            aiResolution: ar,
          }))
      )
    }

    // 预览卡展示用:服务端仍判定未匹配的分类(权威) + AI 已成功应用的决议回显。
    // 不能只用 AI 决议列表替换,否则 AI 遗漏/部分覆盖的分类在卡片里看不到,确认校验却报「未映射」。
    const displayUnmatchedCategories = mergeUnmatchedCategoryView({
      dbUnmatched: dbUnmatchedCategories,
      categoryResolutions,
      rows: parseResult.rows,
    })

    // 实际会写入的流水(remap 已排除「未处置的未识别行」)与原始未识别行(供「需处理」区块)
    const allNormalRecords = remapped.finalRows
    const allUnrecognizedRecords = parseResult.rows.filter(r => r.type === 'UNKNOWN')

    // 分析模式：返回未匹配分类的去重簇供 AI 分析，不展示交互卡片
    if (isAnalyzeMode) {
      const unmatchedCategoryCount = allNormalRecords.filter(r => r.categoryCode && !r.mappedCategoryCode).length

      // 账户待定行汇总(同账户+类型+转入目标只留一行带 count)+ 每个分类的去重簇:纯函数,见 analyze-samples.ts
      // 两项都做了压缩:不再回传整批原始行/重复样本,避免 analyze 响应膨胀(单次可达上百 KB)。
      const unmatchedAccountNames = new Set(unmatchedAccounts.map(ua => ua.csvName))
      const accountUnmatchedRecords = buildAccountUnmatchedRecords(allNormalRecords, unmatchedAccountNames, ACCOUNT_UNMATCHED_LIMIT)
      const categorySamples = buildCategorySamples(
        allNormalRecords,
        dbUnmatchedCategories.map(uc => uc.sourceCategory),
      )

      // 该来源下已存在的规则:AI 据此避免重复造规则(与 H 项的归一化口径一致)
      const [existingRules, existingAccountRules, existingOwnerRules] = await Promise.all([
        prisma.importCategoryMapping.findMany({
          where: { source },
          select: { sourceCategory: true, targetCategoryCode: true, recordType: true, payerContains: true, descriptionContains: true },
        }),
        prisma.importAccountMapping.findMany({
          where: { source },
          select: { sourceAccountName: true, targetAccountName: true, payerContains: true, descriptionContains: true },
        }),
        prisma.importOwnerMapping.findMany({
          where: { source },
          select: { sourceOwnerName: true, targetOwnerId: true },
        }),
      ])

      // 进度计数:直接采用 remapImportRows 的结果(与手动向导 /preview、confirm_import 同一口径)
      const counts = remapped.counts

      return {
        source,
        mode: 'analyze',
        unrecognizedRecords: allUnrecognizedRecords.map(r => ({
          amount: r.amount, accountName: r.accountName, payer: r.payer, remark: r.remark,
        })),
        accountUnmatchedRecords,
        categorySamples,
        existingRules,
        existingAccountRules,
        existingOwnerRules,
        counts,
        unmatchedAccounts,
        unmatchedOwners: remapped.unmatchedOwners,
        members: remapped.members,
        unmatchedCategories: dbUnmatchedCategories,
        allDictItems,
        accounts,
        accountBookId: ctx.accountBookId,
        stats: {
          totalLines: parseResult.rows.length + parseResult.errors.length,
          parsedRows: allNormalRecords.length,
          skippedRows: parseResult.errors.length,
          unrecognizedCount: allUnrecognizedRecords.length,
          unmatchedCategoryCount,
          errors: parseResult.errors,
        },
      }
    }

    // === 预览模式：返回全部记录 ===

    // 查询分类标签映射
    const allCategoryCodes = new Set<string>()
    for (const r of allNormalRecords) {
      if (r.categoryCode) allCategoryCodes.add(r.categoryCode)
      if (r.mappedCategoryCode) allCategoryCodes.add(r.mappedCategoryCode)
    }
    for (const r of allUnrecognizedRecords) {
      if (r.categoryCode) allCategoryCodes.add(r.categoryCode)
      if (r.mappedCategoryCode) allCategoryCodes.add(r.mappedCategoryCode)
    }
    const dictEntries = allCategoryCodes.size > 0
      ? await prisma.dictionary.findMany({ where: { code: { in: [...allCategoryCodes] } }, select: { code: true, label: true } })
      : []
    const categoryLabelMap = new Map(dictEntries.map(d => [d.code, d.label]))

    // 账户列要展示「映射后账户名」(与手动向导确认页同口径):
    // remap 已给出 源账户名 → 目标名 的完整映射(名称匹配 + DB 规则 + 本次将新建),直接下发。
    const accountNameMap: Record<string, string> = { ...remapped.nameMatched }
    for (const c of newAccountCreations) {
      if (!(c.sourceAccountName in accountNameMap)) accountNameMap[c.sourceAccountName] = c.name
    }
    // 兜底:AI 决议本身就是「源账户名 → 目标名」,最可靠的一份
    for (const ar of accountResolutions ?? []) {
      if (!ar.sourceAccountName || ar.sourceAccountName in accountNameMap) continue
      const name = ar.action === 'create'
        ? ar.targetAccountName
        : accounts.find(a => a.id === ar.targetAccountId)?.name
      if (name) accountNameMap[ar.sourceAccountName] = name
    }
    const accountDisplayName = (csvName?: string | null) => (csvName ? (accountNameMap[csvName] ?? csvName) : null)

    const mapRow = (r: ParsedRow) => ({
      rowIndex: r.rowIndex,
      date: r.date,
      type: r.type,
      amount: r.amount,
      accountName: r.accountName,
      mappedAccountName: accountDisplayName(r.accountName),
      accountId: r.accountId,
      toAccountName: r.toAccountName,
      mappedToAccountName: accountDisplayName(r.toAccountName),
      toAccountId: r.toAccountId,
      categoryCode: r.categoryCode,
      categoryLabel: r.categoryCode ? (categoryLabelMap.get(r.categoryCode) || r.categoryCode) : null,
      mappedCategoryCode: r.mappedCategoryCode || null,
      mappedCategoryLabel: r.mappedCategoryCode ? (categoryLabelMap.get(r.mappedCategoryCode) || r.mappedCategoryCode) : null,
      payer: r.payer,
      remark: r.remark,
      tags: r.tags,
      ownerName: r.ownerName ?? null,
      ownerId: r.ownerId ?? null,
    })

    // 构建映射摘要
    const mappedCategories = !categoryResolutions ? undefined : (() => {
      const seen = new Set<string>()
      return allNormalRecords
        .filter(r => r.mappedCategoryCode && r.categoryCode)
        .filter(r => {
          const key = `${r.categoryCode}::${r.mappedCategoryCode}`
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
        .map(r => ({
          sourceCategory: r.categoryCode!,
          sourceLabel: categoryLabelMap.get(r.categoryCode!) || r.categoryCode!,
          targetCode: r.mappedCategoryCode!,
          targetLabel: categoryLabelMap.get(r.mappedCategoryCode!) || r.mappedCategoryCode!,
        }))
    })()

    return {
      source,
      mode: 'preview',
      records: allNormalRecords.map(mapRow),
      unrecognizedRecords: allUnrecognizedRecords.map(mapRow),
      // 缺转入账户的转账行:由卡片「需处理」逐行指定已有账户或新建目标账户(transferResolutions)
      missingToTransfers: remapped.missingToTransfers.map(mapRow),
      // 归属人列解析:成员清单 / 已匹配(来源名 → 成员 id) / 未映射清单(ownerResolutions)
      members: remapped.members,
      ownerMatched: remapped.ownerMatched,
      unmatchedOwners: remapped.unmatchedOwners,
      unmatchedAccounts,
      unmatchedCategories: displayUnmatchedCategories,
      allDictItems,
      accounts,
      accountBookId: ctx.accountBookId,
      accountMappingNames: { ...remapped.nameMatched },
      newAccountCreations: newAccountCreations.length > 0 ? newAccountCreations : undefined,
      mappedCategories,
      stats: {
        totalLines: parseResult.rows.length + parseResult.errors.length,
        parsedRows: allNormalRecords.length,
        skippedRows: parseResult.errors.length,
        unrecognizedCount: allUnrecognizedRecords.length,
        errors: parseResult.errors,
      },
    }
  },
}

/** 当前用户在该账本下的活跃账户(带归属人),供前端列候选 */
async function loadAccountsForTool(bookId: string, ownerId: string) {
  const allAccountsRaw = await prisma.account.findMany({
    where: { accountBookId: bookId, status: 'ACTIVE', ownerId },
    select: { id: true, name: true, type: true, ownerId: true, owner: { select: { nickname: true, email: true } } },
  })
  return allAccountsRaw.map(a => ({
    id: a.id,
    name: a.name,
    type: a.type,
    ownerId: a.ownerId,
    ownerName: a.owner.nickname || a.owner.email,
  }))
}
