import type { ToolDef, ToolContext } from './types.js'
import { prisma } from '../../../app.js'
import { checkEnumList, checkEnums, ToolError } from '../security.js'
import { createAccountsInTx, saveCategoryMappingsInTx, saveAccountMappingsInTx, saveOwnerMappingsInTx, AccountResolver, batchCreateRecordsInTx, refreshBalances } from '../../import/execute.js'
import { CATEGORY_DICT_GROUPS, findUnknownCategoryCodes, findWrongGroupCategoryResolutions, describeWrongGroupCategoryResolutions, formatDictOptions, validateCategoryResolutions } from '../../import/blocking.js'
import { remapImportRows } from '../../import/remap.js'
import { consumeImportOverrides, peekImportOverrides } from './index.js'
import { IMPORT_FILE_MISSING, loadImportFile, parseImportFile } from '../../import/attachment-file.js'
import { validateMappingParams, type ImportTableMapping } from '../../import/parsers.js'
import { ACCOUNT_TYPES, ACCOUNT_TYPE_LABELS, IMPORT_AI_SOURCES, RECORD_TYPES } from '@homibook/core'
import { compactImportModelOutput } from './import-model-result.js'

export const confirmImportTool: ToolDef = {
  name: 'confirm_import',
  displayName: '确认导入',
  promptHint: '传入账单附件的 attachmentId 和映射规则，一次性完成导入',
  description: '确认导入账单数据。传入账单附件的 attachmentId 和经过用户确认的映射规则，展示导入预览后可执行导入。',
  // 工具自身已返回 confirm_preview 供前端展示富预览（ImportConfirmCard），无需通用确认卡片（避免双重确认）
  requireConfirm: false,
  // 只有 confirm_preview 才有卡片要确认；执行完的 imported 回执直接返回
  pauseAfter: (_args, result) => (result.success && (result.data as { mode?: string } | undefined)?.mode === 'confirm_preview' ? 'confirm' : null),
  // 模型只看精简摘要(UI/DB 仍保留完整确认预览结果);避免整批 records 反复进入上下文
  toModelOutput: ({ output }) => ({ type: 'json', value: compactImportModelOutput('confirm_import', output) }),
  parameters: {
    type: 'object',
    properties: {
      attachmentId: { type: 'string', description: '账单**附件**的 id，取自本轮消息附件清单里的「attachmentId: xxx」(与 preview_import 传的是同一个)。不要传文件名或其它 id' },
      source: { type: 'string', enum: [...IMPORT_AI_SOURCES], description: '账单来源类型；不传则服务端按文件内容自动识别(推荐不传)' },
      columnMapping: {
        type: 'object',
        description: '通用 CSV/Excel 的列映射(表头列名 → 系统字段),必须与 preview_import 传入的完全一致',
        properties: {
          date: { type: 'string', description: '日期列名' },
          time: { type: 'string', description: '交易时间列名(可选),日期与时间分两列时与 date 拼接,与 preview_import 一致' },
          amount: { type: 'string', description: '金额列名' },
          type: { type: 'string', description: '收支类型列名(可选;无类型列时不传,用 fixedType 或金额正负推断)' },
          account: { type: 'string', description: '账户/支付方式列名(可选)' },
          toAccount: { type: 'string', description: '转账目标账户列名(可选)' },
          payer: { type: 'string', description: '交易方/商户列名(可选)' },
          category: { type: 'string', description: '分类列名(可选)' },
          owner: { type: 'string', description: '归属人列名(可选),与 preview_import 一致' },
          remark: { type: 'string', description: '备注列名(可选)' },
        },
      },
      typeMapping: {
        type: 'object',
        description: '通用 CSV/Excel 的收支类型值映射(源类型列的值 → INCOME/EXPENSE/TRANSFER),与 preview_import 一致',
        additionalProperties: { type: 'string', enum: [...RECORD_TYPES] },
      },
      headerRow: { type: 'integer', description: '通用 CSV/Excel 的表头行号(从 1 开始),与 preview_import 一致' },
      fixedType: { type: 'string', enum: [...RECORD_TYPES], description: '无收支类型列时的整表固定收支类型(INCOME/EXPENSE/TRANSFER),与 preview_import 一致;不传则按金额正负推断' },
      ownerId: { type: 'string', description: '记录归属人ID，不填默认本人' },
      accountResolutions: {
        type: 'array',
        description: 'AI 提供的账户匹配规则',
        items: {
          type: 'object',
          properties: {
            sourceAccountName: { type: 'string' },
            action: { type: 'string', enum: ['existing', 'create'] },
            targetAccountId: { type: 'string' },
            targetAccountName: { type: 'string' },
            accountType: { type: 'string', enum: [...ACCOUNT_TYPES], description: '新建账户的类型' },
          },
          required: ['sourceAccountName', 'action'],
        },
      },
      categoryResolutions: {
        type: 'array',
        description: 'AI 提供的分类映射规则',
        items: {
          type: 'object',
          properties: {
            sourceCategory: { type: 'string' },
            targetCategoryCode: { type: 'string' },
            recordType: { type: 'string', enum: [...RECORD_TYPES] },
            payerContains: { type: 'string', description: '交易方名称正则过滤条件（可选），如 燃气|电力|汇通 匹配任一关键词' },
            descriptionContains: { type: 'string', description: '说明字段正则过滤条件（可选），如 燃气|电力|汇通 匹配任一关键词' },
          },
          required: ['sourceCategory', 'targetCategoryCode'],
        },
      },
      ownerResolutions: {
        type: 'array',
        description: 'AI 提供的归属人映射(账单归属人名称 → 账本成员 id),与 preview_import 一致',
        items: {
          type: 'object',
          properties: {
            sourceOwnerName: { type: 'string' },
            targetOwnerId: { type: 'string' },
            useDefault: { type: 'boolean', description: 'true=该归属人名使用整批默认归属人' },
          },
          required: ['sourceOwnerName'],
        },
      },
    },
    required: ['attachmentId'],
  },

  async execute(args: any, ctx: ToolContext) {
    // 入参枚举校验:来源/账户处理动作/账户类型/记录类型,非法值直接回报给模型
    const badEnum =
      checkEnums({ source: [args.source, IMPORT_AI_SOURCES] })
      ?? checkEnumList('accountResolutions[].action', (args.accountResolutions ?? []).map((r: any) => r.action), ['existing', 'create'] as const)
      ?? checkEnumList('accountResolutions[].accountType', (args.accountResolutions ?? []).map((r: any) => r.accountType), ACCOUNT_TYPES)
      ?? checkEnumList('categoryResolutions[].recordType', (args.categoryResolutions ?? []).map((r: any) => r.recordType), RECORD_TYPES)
    if (badEnum) throw new ToolError(badEnum.error ?? '参数非法', badEnum.retryable)

    const { attachmentId, source: sourceArg, ownerId, accountResolutions, categoryResolutions, ownerResolutions } = args as {
      attachmentId: string
      source?: (typeof IMPORT_AI_SOURCES)[number]
      ownerId?: string
      columnMapping?: Record<string, string>
      typeMapping?: Record<string, string>
      headerRow?: number
      accountResolutions?: { sourceAccountName: string; action: 'existing' | 'create'; targetAccountId?: string; targetAccountName?: string; accountType?: string }[]
      categoryResolutions?: { sourceCategory: string; targetCategoryCode: string; recordType?: string; payerContains?: string; descriptionContains?: string }[]
      ownerResolutions?: { sourceOwnerName: string; targetOwnerId?: string; useDefault?: boolean }[]
    }

    // 通用 CSV/Excel 字段对应参数(与 preview_import 同一组,形状错误回报模型重填)
    let mapping: ImportTableMapping | undefined
    if (args.columnMapping != null || args.typeMapping != null || args.headerRow != null || args.fixedType != null) {
      const checked = validateMappingParams({ columnMapping: args.columnMapping, typeMapping: args.typeMapping, headerRow: args.headerRow, fixedType: args.fixedType })
      if (!checked.ok) throw new ToolError(checked.error, true)
      mapping = checked.mapping
    }
    // 「真正写库」只由 ctx 决定：模型无法通过参数把自己从预览推进到执行
    const isExecutePhase = ctx.confirmed === true

    // 分类编码必须在字典里(与 preview_import 同一道校验):不满足直接回报模型重填,避免脏规则落库
    if (categoryResolutions?.length) {
      const dictItems = await prisma.dictionary.findMany({
        where: { group: { in: [...CATEGORY_DICT_GROUPS] } },
        select: { code: true, label: true, group: true },
      })
      const unknown = findUnknownCategoryCodes(categoryResolutions.map((c: any) => c.targetCategoryCode), new Set(dictItems.map(d => d.code)))
      if (unknown.length > 0) {
        throw new ToolError(`分类编码不存在：${unknown.join('、')}。targetCategoryCode 必须是系统字典里的编码，可选值：${formatDictOptions(dictItems)}`)
      }
      // 与 preview_import 同一道校验:目标分类必须属于该记录类型的分组,不满足直接回报模型改
      const wrongGroup = findWrongGroupCategoryResolutions(categoryResolutions, dictItems)
      if (wrongGroup.length > 0) {
        throw new ToolError(
          `目标分类不属于记录类型分组：${describeWrongGroupCategoryResolutions(wrongGroup, dictItems)}。` +
          `支出记录只能映射到支出分组分类、收入记录只能映射到收入分组分类、转账记录只能映射到转账分组分类；` +
          `请改选该类型分组内的合适分类（或去掉 recordType 以不限定类型）。`
        )
      }
    }

    // 兜底类无条件映射 / 自映射校验（与 preview_import 共用同一份规则）
    const categoryCheck = validateCategoryResolutions(categoryResolutions ?? [])
    if (!categoryCheck.ok) {
      throw new ToolError(categoryCheck.error)
    }

    const effectiveOwnerId = ownerId || ctx.userId

    // 校验归属人必须是账本成员（防越权指定他人）
    if (effectiveOwnerId !== ctx.userId) {
      const [isMember, book] = await Promise.all([
        prisma.accountBookMember.findFirst({ where: { accountBookId: ctx.accountBookId, userId: effectiveOwnerId } }),
        prisma.accountBook.findUnique({ where: { id: ctx.accountBookId }, select: { ownerId: true } }),
      ])
      if (!isMember && book?.ownerId !== effectiveOwnerId) {
        throw new ToolError('归属人不是账本成员', false)
      }
    }

    // 账单文件 = 一个附件:按 attachmentId 取行、经 path 读盘
    const file = await loadImportFile(attachmentId)
    if (!file) throw new ToolError(IMPORT_FILE_MISSING, false)

    // 解析:与 preview_import 同一份逻辑(mapping 优先走通用表格;否则 source 缺省/猜错时按文件内容识别)
    const parsed = await parseImportFile(file, sourceArg, mapping)
    if (!parsed.ok) throw new ToolError(parsed.error, parsed.retryable ?? false)
    const source = parsed.source
    const parseResult = { rows: parsed.rows, errors: parsed.errors }

    // ---- 合并映射规则：用户覆盖 > LLM 参数 ----
    // Phase 1 (preview): peek 不删除，Phase 2 (execute) 才 consume 删除
    const userOverrides = isExecutePhase ? consumeImportOverrides(attachmentId) : peekImportOverrides(attachmentId)
    const effectiveAccountResolutions = userOverrides?.accountResolutions ?? accountResolutions
    const effectiveCategoryResolutions = userOverrides?.categoryResolutions ?? categoryResolutions
    const effectiveOwnerResolutions = userOverrides?.ownerResolutions ?? ownerResolutions

    // ---- 统一走 remapImportRows(与手动向导 /preview、/import/check 同一份实现) ----
    // 这里不再自己拼「账户匹配 / 分类映射 / 未决判定」:此前那套手写逻辑与手动向导口径漂移,
    // 是「同一份账单两种入口结论不同」的反复来源。未处置的未识别行不算阻断 ——
    // 用户在预览卡上点「确认导入」即视为同意跳过(confirmSkipUnrecognized)。
    const remapped = await remapImportRows({
      source,
      rows: parseResult.rows,
      accountBookId: ctx.accountBookId,
      ownerId: effectiveOwnerId,
      accountResolutions: effectiveAccountResolutions,
      categoryResolutions: effectiveCategoryResolutions,
      unrecognizedResolutions: userOverrides?.unrecognizedResolutions,
      transferResolutions: userOverrides?.transferResolutions,
      ownerResolutions: effectiveOwnerResolutions,
      confirmSkipUnrecognized: true,
    })

    // 实际会写入的流水(UNKNOWN 已处置的也在内)
    const finalRows = remapped.finalRows

    // 将新建的账户(remap 已按目标名合并同组源账户名) + 「需处理」里新建的转入目标账户
    const accountCreations = [
      ...remapped.toCreate.map(c => ({
        csvName: c.sourceAccountNames.join(', '),
        name: c.name,
        type: c.type,
      })),
      ...remapped.extraCreations.map(c => ({ csvName: '', name: c.name, type: c.type })),
    ]

    const newAccountMappings = remapped.toCreate.flatMap(c =>
      c.sourceAccountNames.map(sn => ({ sourceAccountName: sn, targetAccountName: c.name })),
    )
    // 归属人映射规则:把显式指定的「账单归属人名 → 成员」随导入保存,下次自动复用
    const newOwnerMappings = (effectiveOwnerResolutions ?? []).flatMap(or => {
      const name = (or.sourceOwnerName || '').trim()
      const targetOwnerId = (or.targetOwnerId || '').trim()
      return name && !or.useDefault && targetOwnerId ? [{ sourceOwnerName: name, targetOwnerId }] : []
    })

    // ---- 服务端唯一裁决(remapImportRows 下发,与手动向导 /preview 同口径) ----
    // 账户未解析 / 分类未映射 / 无可导入流水 → 不执行,原因回传用户与模型。
    // 未处置的未识别行不作为阻断:点「确认导入」即同意跳过,数量在预览数据里回报。
    const blockReasons = remapped.blockReasons

    // 构建 newMappings
    const newMappings: { sourceCategory: string; targetCategoryCode: string; payerContains?: string; descriptionContains?: string; recordType?: string }[] = []
    if (effectiveCategoryResolutions) {
      for (const cr of effectiveCategoryResolutions) {
        newMappings.push({
          sourceCategory: cr.sourceCategory,
          targetCategoryCode: cr.targetCategoryCode,
          payerContains: cr.payerContains,
          descriptionContains: cr.descriptionContains,
          recordType: cr.recordType,
        })
      }
    }

    // 实际会写入的流水(UNKNOWN 已处置的也在内;未处置的已被 remap 剔除)
    // accountId / toAccountId 已经 remap 的账户解析填好,这里不再补。
    const normalRecords = finalRows

    // ---- 获取账本成员（供归属人选择） ----
    const members = await prisma.accountBookMember.findMany({
      where: { accountBookId: ctx.accountBookId },
      select: { user: { select: { id: true, nickname: true, email: true } } },
    })
    const bookOwner = await prisma.accountBook.findUnique({
      where: { id: ctx.accountBookId },
      select: { owner: { select: { id: true, nickname: true, email: true } } },
    })
    const bookOwnerId = bookOwner?.owner.id

    // 归属人展示用:成员 id → 昵称/邮箱
    const ownerNameMap = new Map<string, string>()
    if (bookOwner) ownerNameMap.set(bookOwner.owner.id, bookOwner.owner.nickname || bookOwner.owner.email)
    for (const m of members) {
      if (!ownerNameMap.has(m.user.id)) ownerNameMap.set(m.user.id, m.user.nickname || m.user.email)
    }
    // 预览阶段设置的归属人映射汇总(账单归属人名 → 成员 / 默认归属人 + 行数),供确认卡展示,
    // 避免只显示一个固定归属人下拉让人误以为会覆盖按行映射
    const ownerAssignmentMap = new Map<string, { sourceOwnerName: string; targetOwnerId: string | null; targetOwnerName: string | null; rowCount: number }>()
    for (const r of normalRecords) {
      const sourceOwnerName = (r.ownerName || '').trim()
      if (!sourceOwnerName) continue
      const targetOwnerId = r.ownerId || null
      const key = `${sourceOwnerName}\u0000${targetOwnerId || ''}`
      const existing = ownerAssignmentMap.get(key)
      if (existing) existing.rowCount += 1
      else {
        ownerAssignmentMap.set(key, {
          sourceOwnerName,
          targetOwnerId,
          targetOwnerName: targetOwnerId ? (ownerNameMap.get(targetOwnerId) || targetOwnerId) : null,
          rowCount: 1,
        })
      }
    }
    const ownerAssignments = [...ownerAssignmentMap.values()]

    const formatDate = (d: string) => {
      try {
        const dt = new Date(d)
        if (isNaN(dt.getTime())) return d
        return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')} ${String(dt.getHours()).padStart(2, '0')}:${String(dt.getMinutes()).padStart(2, '0')}:${String(dt.getSeconds()).padStart(2, '0')}`
      } catch { return d }
    }

    // 记录列表要展示「映射后账户名」:remap 已给出 源账户名 → 目标名 的映射,直接下发(前端只做兜底)
    const accountDisplayName = (csvName?: string | null) =>
      csvName ? (remapped.nameMatched[csvName] ?? csvName) : null

    // ---- 阶段1：返回预览数据 ----
    if (!isExecutePhase) {
      // 查询分类标签
      const categoryCodes = new Set<string>()
      for (const r of normalRecords) {
        if (r.categoryCode) categoryCodes.add(r.categoryCode)
        if (r.mappedCategoryCode) categoryCodes.add(r.mappedCategoryCode)
      }
      const dictEntries = categoryCodes.size > 0
        ? await prisma.dictionary.findMany({ where: { code: { in: [...categoryCodes] } }, select: { code: true, label: true } })
        : []
      const labelMap = new Map(dictEntries.map(d => [d.code, d.label]))

      const accountTypeLabels = ACCOUNT_TYPE_LABELS as Record<string, string>

      return {
        mode: 'confirm_preview',
        source,
        attachmentId,
        accountsToCreate: accountCreations.map(a => ({
          name: a.name,
          type: a.type,
          typeLabel: accountTypeLabels[a.type] || a.type,
        })),
        records: normalRecords.map(r => ({
          rowIndex: r.rowIndex,
          date: formatDate(r.date),
          type: r.type,
          amount: r.amount,
          accountName: r.accountName,
          mappedAccountName: accountDisplayName(r.accountName),
          accountId: r.accountId,
          toAccountName: r.toAccountName,
          mappedToAccountName: accountDisplayName(r.toAccountName),
          toAccountId: r.toAccountId,
          categoryCode: r.categoryCode,
          categoryLabel: r.categoryCode ? (labelMap.get(r.categoryCode) || r.categoryCode) : null,
          mappedCategoryCode: r.mappedCategoryCode,
          mappedCategoryLabel: r.mappedCategoryCode ? (labelMap.get(r.mappedCategoryCode) || r.mappedCategoryCode) : null,
          payer: r.payer,
          remark: r.remark,
          tags: r.tags,
          ownerName: r.ownerName ?? null,
          ownerId: r.ownerId ?? null,
        })),
        stats: {
          totalRecords: normalRecords.length,
          incomeCount: normalRecords.filter(r => r.type === 'INCOME').length,
          expenseCount: normalRecords.filter(r => r.type === 'EXPENSE').length,
          transferCount: normalRecords.filter(r => r.type === 'TRANSFER').length,
          accountsToCreate: accountCreations.length,
        },
        ownerId: effectiveOwnerId,
        ownerAssignments,
        // 服务端裁决:直接采用 remapImportRows 的结论(与 /import/preview 同一口径),不再自己判一遍
        canProceed: remapped.canProceed,
        blockReasons,
        // 未处置的未识别行会被跳过(用户点确认即视为同意),只回报数量
        skippedUnrecognized: remapped.unresolved.unrecognized.length,
        owners: [
          ...(bookOwner ? [{ id: bookOwner.owner.id, name: bookOwner.owner.nickname || bookOwner.owner.email, isOwner: true }] : []),
          ...members.filter(m => m.user.id !== bookOwnerId).map(m => ({ id: m.user.id, name: m.user.nickname || m.user.email, isOwner: false })),
        ],
        accountBookId: ctx.accountBookId,
      }
    }

    // ---- 阶段2：执行导入 ----
    // 服务端唯一裁决:有未决项就不执行(避免静默建账户 / 写入未映射分类),原因回传
    if (!remapped.canProceed) {
      throw new ToolError(blockReasons.join('；') || '存在未处理的导入问题，请先修正', false)
    }

    // 源账户名 → 目标账户名(remap 已给出:名称匹配到的账户名 / 本次将新建的账户名)
    const accountNameMap = remapped.nameMatched

    const records = normalRecords.map(r => ({
      date: r.date,
      type: r.type as 'INCOME' | 'EXPENSE' | 'TRANSFER',
      amount: r.amount,
      accountId: r.accountId || accountNameMap[r.accountName] || r.accountName,
      // 转入账户:已有 id 直接用;新建/映射的账户按目标名引用执行期解析(与 accountId 同口径)
      toAccountId: r.type === 'TRANSFER'
        ? (r.toAccountId || (r.toAccountName ? (accountNameMap[r.toAccountName] || r.toAccountName) : undefined))
        : undefined,
      categoryCode: r.mappedCategoryCode || r.categoryCode,
      payer: r.payer,
      remark: r.remark,
      tags: r.tags,
      // 归属人列按行分配的归属人(remap 已解析成成员 id);空则执行期回退整批 effectiveOwnerId
      ownerId: r.ownerId || undefined,
    }))

    const { accountsCreated, affectedAccounts } = await prisma.$transaction(async (tx) => {
      const { accountMap, accountsCreated } = await createAccountsInTx(tx, ctx.accountBookId, effectiveOwnerId, accountCreations)
      await saveCategoryMappingsInTx(tx, source, newMappings)
      await saveAccountMappingsInTx(tx, source, newAccountMappings)
      await saveOwnerMappingsInTx(tx, source, newOwnerMappings)
      const resolver = new AccountResolver(tx, accountMap, ctx.accountBookId)
      const { affectedAccounts } = await batchCreateRecordsInTx(tx, ctx.accountBookId, effectiveOwnerId, records, idOrName => resolver.resolve(idOrName))
      return { accountMap, accountsCreated, affectedAccounts }
    })

    await refreshBalances(affectedAccounts)

    // 注意:**不删文件** —— 账单文件现在就是一个聊天附件(消息里还挂着它的 chip),
    // 删掉磁盘文件会让该附件变成坏链接。它已被 ChatMessageAttachment 引用,clean-orphans 也不会清它。

    return {
      imported: records.length,
      accountsCreated,
    }
  },
}
