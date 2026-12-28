/**
 * 导入类工具结果的「模型可见」精简版。
 *
 * preview_import(mode=preview) / confirm_import(confirm_preview) 的完整结果要喂给前端卡片
 * (records 完整行、缺转入账户行、归属人清单等),但模型只需要摘要:
 * 把几百行 records 等大字段塞进上下文会显著增加 token 消耗,且历史重放时反复计费。
 * UI / DB 仍保存完整结果(sendSSE / toolCalls);这里只通过 toModelOutput 与历史重放替换模型看到的内容。
 */
export function compactImportModelOutput(toolName: string, result: any): any {
  if (!result || typeof result !== 'object') return result
  const data = result.data
  if (!data || typeof data !== 'object') return result

  if (toolName === 'preview_import' && data.mode === 'preview') {
    const unmatchedCategories = (data.unmatchedCategories ?? []).map((uc: any) => ({
      sourceCategory: uc.sourceCategory,
      types: uc.types,
      suggestedCode: uc.suggestedCode ?? null,
      ...(uc.aiTargetCode ? { aiTargetCode: uc.aiTargetCode } : {}),
      ...(uc.aiRecordType ? { aiRecordType: uc.aiRecordType } : {}),
      ...(uc.payerContains ? { payerContains: uc.payerContains } : {}),
      ...(uc.descriptionContains ? { descriptionContains: uc.descriptionContains } : {}),
      ...(uc.unmatchedRowCount ? { unmatchedRowCount: uc.unmatchedRowCount } : {}),
      ...(uc.sameNameWrongGroup ? { sameNameWrongGroup: true } : {}),
      ...(uc.hasRules ? { hasRules: true } : {}),
    }))
    return {
      ...result,
      data: {
        source: data.source,
        mode: 'preview',
        displayed: true,
        stats: data.stats,
        recordCount: Array.isArray(data.records) ? data.records.length : 0,
        missingToTransferCount: Array.isArray(data.missingToTransfers) ? data.missingToTransfers.length : 0,
        accounts: data.accounts,
        accountBookId: data.accountBookId,
        accountMappingNames: data.accountMappingNames,
        newAccountCreations: data.newAccountCreations,
        unmatchedAccounts: data.unmatchedAccounts,
        unmatchedCategories,
        unmatchedOwners: data.unmatchedOwners,
        members: data.members,
        ownerMatched: data.ownerMatched,
        allDictItems: data.allDictItems,
        message: '预览卡片已展示，等待用户确认；不要重复调用 preview_import。用户确认后直接调用 confirm_import。',
      },
    }
  }

  if (toolName === 'confirm_import' && data.mode === 'confirm_preview') {
    return {
      ...result,
      data: {
        mode: 'confirm_preview',
        source: data.source,
        attachmentId: data.attachmentId,
        stats: data.stats,
        canProceed: data.canProceed,
        blockReasons: data.blockReasons,
        skippedUnrecognized: data.skippedUnrecognized,
        accountsToCreate: data.accountsToCreate,
        ownerId: data.ownerId,
        owners: data.owners,
        accountBookId: data.accountBookId,
        message: '导入确认卡片已展示，等待用户确认。',
      },
    }
  }

  return result
}
