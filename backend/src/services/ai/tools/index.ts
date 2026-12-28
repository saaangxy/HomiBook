import type { ToolDef } from './types.js'
import { queryRecordsTool } from './query-records.js'
import { queryBudgetsTool } from './query-budgets.js'
import { queryAccountsTool } from './query-accounts.js'
import { getStatsTool } from './get-stats.js'
import { renderChartTool } from './render-chart.js'
import { queryCategoriesTool } from './query-categories.js'
import { createRecordTool } from './create-record.js'
import { updateRecordTool } from './update-record.js'
import { deleteRecordTool } from './delete-record.js'
import { setBudgetTool } from './set-budget.js'
import { batchCreateRecordsTool } from './batch-create-records.js'
import { batchUpdateRecordsTool } from './batch-update-records.js'
import { suggestOptionsTool } from './suggest-options.js'
import { queryImportMappingsTool } from './query-import-mappings.js'
import { saveImportMappingTool } from './save-import-mapping.js'
import { previewImportTool } from './preview-import.js'
import { confirmImportTool } from './confirm-import.js'
import { readImportTableTool } from './read-import-table.js'
import { ocrReceiptTool } from './ocr-receipt.js'
import { viewImageTool } from './view-image.js'
import { saveImageContentTool } from './save-image-content.js'
// 固定收支/贷款
import { queryRecurringTool } from './query-recurring.js'
import { createRecurringTool } from './create-recurring.js'
import { updateRecurringTool } from './update-recurring.js'
import { deleteRecurringTool } from './delete-recurring.js'
import { toggleRecurringTool } from './toggle-recurring.js'
import { loanPreviewTool } from './loan-preview.js'
import { queryRepaymentPlanTool } from './query-repayment-plan.js'
// 账户管理
import { createAccountTool } from './create-account.js'
import { updateAccountTool } from './update-account.js'
import { deleteAccountTool } from './delete-account.js'
import { adjustBalanceTool } from './adjust-balance.js'
import { queryBalanceHistoryTool } from './query-balance-history.js'
// 预算
import { deleteBudgetTool } from './delete-budget.js'
import { copyBudgetsTool } from './copy-budgets.js'
import { batchCreateBudgetsTool } from './batch-create-budgets.js'
// 管理
import { switchBookTool } from './switch-book.js'
import { queryMembersTool } from './query-members.js'
import { createBookTool } from './create-book.js'
// 流水
import { cloneRecordTool } from './clone-record.js'
import { detectDuplicatesTool } from './detect-duplicates.js'
import { offsetRecordsTool } from './offset-records.js'
import { batchDeleteRecordsTool } from './batch-delete-records.js'
// 记忆
import { saveMemoryTool } from './save-memory.js'
import { searchMemoryTool } from './search-memory.js'
import { deleteMemoryTool } from './delete-memory.js'
import { listMemoriesTool } from './list-memories.js'
// 网络搜索
import { webSearchTool } from './web-search.js'
import { readWebpageTool } from './read-webpage.js'

// 所有可用工具按分类分组
export const TOOL_GROUPS: { label: string; tools: ToolDef[] }[] = [
  {
    label: '查询',
    tools: [
      queryRecordsTool,
      queryBudgetsTool,
      queryAccountsTool,
      getStatsTool,
      renderChartTool,
      queryCategoriesTool,
    ],
  },
  {
    label: '流水操作',
    tools: [
      createRecordTool,
      updateRecordTool,
      deleteRecordTool,
      batchCreateRecordsTool,
      batchUpdateRecordsTool,
      cloneRecordTool,
      detectDuplicatesTool,
      offsetRecordsTool,
      batchDeleteRecordsTool,
    ],
  },
  {
    label: '预算',
    tools: [
      setBudgetTool,
      deleteBudgetTool,
      batchCreateBudgetsTool,
      copyBudgetsTool,
    ],
  },
  {
    label: '固定收支/贷款',
    tools: [
      queryRecurringTool,
      createRecurringTool,
      updateRecurringTool,
      deleteRecurringTool,
      toggleRecurringTool,
      loanPreviewTool,
      queryRepaymentPlanTool,
    ],
  },
  {
    label: '账户管理',
    tools: [
      createAccountTool,
      updateAccountTool,
      deleteAccountTool,
      adjustBalanceTool,
      queryBalanceHistoryTool,
    ],
  },
  {
    label: '管理',
    tools: [
      switchBookTool,
      queryMembersTool,
      createBookTool,
    ],
  },
  {
    label: '导入',
    tools: [
      suggestOptionsTool,
      queryImportMappingsTool,
      saveImportMappingTool,
      previewImportTool,
      confirmImportTool,
      readImportTableTool,
      ocrReceiptTool,
      viewImageTool,
    ],
  },
  {
    label: '记忆',
    tools: [
      saveMemoryTool,
      searchMemoryTool,
      listMemoriesTool,
      deleteMemoryTool,
    ],
  },
  {
    label: '网络搜索',
    tools: [
      webSearchTool,
      readWebpageTool,
    ],
  },
]

/**
 * 不可禁用的工具:不出现在工具管理列表(`GET /tools` 只读 TOOL_GROUPS),
 * 且绕过 disabledTools 过滤。
 *
 * save_image_content 是「后续轮次记得图片」这一环:禁用之后模型只能重新识图,
 * 正好违背「不多调一次模型」的初衷,所以不提供开关。
 */
export const ALWAYS_ENABLED_TOOLS: ToolDef[] = [saveImageContentTool]

export const ALWAYS_ENABLED_TOOL_NAMES = new Set(ALWAYS_ENABLED_TOOLS.map(t => t.name))

export const ALL_TOOLS: ToolDef[] = [...TOOL_GROUPS.flatMap(g => g.tools), ...ALWAYS_ENABLED_TOOLS]

// ---- 用户导入覆盖数据存储 ----
// 前端 ImportPreviewInteractive 组件中用户修改后的映射规则
// 通过 confirmAction API 传入，由 confirm_import 消费
// key = 账单附件的 attachmentId（曾用导入临时文件的 fileId，已统一为 attachmentId）

interface UserImportOverrides {
  accountResolutions?: { sourceAccountName: string; action: 'existing' | 'create'; targetAccountId?: string; targetAccountName?: string; accountType?: string }[]
  categoryResolutions?: { sourceCategory: string; targetCategoryCode: string; recordType?: string; payerContains?: string; descriptionContains?: string }[]
  /** 未识别记录的人工指定;type 为 TRANSFER 时必须带 toAccountId(转入账户),否则会落成没有收款方的转账 */
  unrecognizedResolutions?: { rowIndex: number; type: string; accountId: string; categoryCode: string; toAccountId?: string }[]
  /** 缺转入账户的转账行的逐行指定:已有账户 id,或新建目标账户(名称 + 类型) */
  transferResolutions?: { rowIndex: number; toAccountId?: string; toAccountName?: string; toAccountType?: string }[]
  /** 归属人列映射:账单归属人名称 → 账本成员 id,或显式按默认归属人 */
  ownerResolutions?: { sourceOwnerName: string; targetOwnerId?: string; useDefault?: boolean }[]
  ownerId?: string
}

const userImportOverrides = new Map<string, UserImportOverrides>()

export function storeImportOverrides(attachmentId: string, data: UserImportOverrides) {
  userImportOverrides.set(attachmentId, data)
}

export function consumeImportOverrides(attachmentId: string): UserImportOverrides | undefined {
  const data = userImportOverrides.get(attachmentId)
  userImportOverrides.delete(attachmentId)
  return data
}

export function peekImportOverrides(attachmentId: string): UserImportOverrides | undefined {
  return userImportOverrides.get(attachmentId)
}
