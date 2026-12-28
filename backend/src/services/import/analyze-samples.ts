/**
 * AI analyze 阶段的派生数据(纯函数,便于单测):
 *   - 账户待定的原始行(账户未匹配但分类可能已映射的那些行,AI 否则看不到)
 *   - 每个未映射源分类的未匹配行去重簇(判断能否按交易方细分成条件化规则)
 *   - preview 阶段仍未命中规则的分类行摘要(退回模型补规则)
 * 依赖 prisma 的「既有规则」查询不在此处,由调用方(preview-import)负责。
 */
import type { ParsedRow } from './shared.js'

/** analyze 返回的账户待定行上限 / 每分类去重簇上限 */
export const ACCOUNT_UNMATCHED_LIMIT = 200
export const CATEGORY_CLUSTER_LIMIT = 50
/** preview 退回模型时最多列出的去重簇数 */
export const UNCOVERED_FEEDBACK_LIMIT = 20

export interface UnmatchedAccountRecordGroup {
  type: string
  accountName: string
  toAccountName: string | null
  count: number
}

/**
 * 账户待定行的精简汇总:同一 (type, accountName, toAccountName) 只返回一行 + count。
 * 模型决定 accountResolutions 只需要知道「哪个账户涉及哪些类型/转账目标」,
 * 不需要每行的日期/金额/交易方/备注(全量返回上百行只会白烧 token)。
 */
export function buildAccountUnmatchedRecords(
  rows: ParsedRow[],
  unmatchedNames: ReadonlySet<string>,
  limit = ACCOUNT_UNMATCHED_LIMIT,
): UnmatchedAccountRecordGroup[] {
  const grouped = new Map<string, UnmatchedAccountRecordGroup>()
  for (const r of rows) {
    const accountHit = unmatchedNames.has(r.accountName)
    const toHit = !!r.toAccountName && unmatchedNames.has(r.toAccountName)
    if (!accountHit && !toHit) continue
    const key = `${r.type}\u0000${r.accountName}\u0000${r.toAccountName ?? ''}`
    const existing = grouped.get(key)
    if (existing) {
      existing.count += 1
      continue
    }
    grouped.set(key, {
      type: r.type,
      accountName: r.accountName,
      toAccountName: r.toAccountName ?? null,
      count: 1,
    })
  }
  return [...grouped.values()].slice(0, limit)
}

/** 说明首段(去掉 -零钱-/花呗/-XX银行储蓄卡(5172)- 等支付方式尾巴,用于簇归一化) */
function remarkHead(remark: string | null | undefined): string {
  const text = (remark ?? '').trim()
  if (!text) return ''
  const head = text.split('-')[0].trim()
  return head || text
}

/** 簇归一化键:记录类型 + 交易方 + 说明首段 */
function clusterKeyOf(r: { type: string; payer?: string | null; remark?: string | null }): string {
  return `${r.type}\u0000${(r.payer ?? '').trim().toLowerCase()}\u0000${remarkHead(r.remark).toLowerCase()}`
}

export interface CategoryCluster {
  type: string
  payer: string | null
  /** 归一化后的说明首段(模型据此写 descriptionContains 关键词) */
  remark: string
  count: number
}

/** 限制模型可见文本长度:截断后的前缀仍能作为子串/正则命中原始字段,同时显著压缩响应 */
function truncateText(text: string, max = 80): string {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

/**
 * 每个未映射源分类的「未匹配行」去重簇(模型可见的精简结构)。
 *
 * 旧实现把该分类所有行前 5 条当 samples,既不去重(同质行占满名额),也不过滤已自动采用的行,
 * 长尾交易方从没出现在模型面前;后来又同时回了 samples + clusters + records,三份数据高度重复。
 * 现在只回一份 clusters:
 *   - 只统计未匹配行(mappedCategoryCode == null),已自动采用同名的行不占统计;
 *   - 按「记录类型 + 交易方 + 说明首段」分簇去重,按簇行数降序,最多保留 CATEGORY_CLUSTER_LIMIT 簇;
 *   - payer/remark 截断保存(前缀即可用作包含/正则匹配),count = 同簇未匹配行数;
 *   - total = 该源分类未匹配行总数,模型据此确认规则集已覆盖全部行。
 */
export function buildCategorySamples(
  rows: ParsedRow[],
  sourceCategories: string[],
  limit = CATEGORY_CLUSTER_LIMIT,
): { sourceCategory: string; total: number; clusters: CategoryCluster[] }[] {
  return sourceCategories.map(sourceCategory => {
    const matched = rows.filter(r =>
      r.categoryCode === sourceCategory
      && r.type !== 'UNKNOWN'
      && !r.mappedCategoryCode,
    )
    const grouped = new Map<string, { cluster: CategoryCluster; firstIndex: number }>()
    matched.forEach((r, index) => {
      const key = clusterKeyOf(r)
      const existing = grouped.get(key)
      if (existing) {
        existing.cluster.count += 1
        return
      }
      grouped.set(key, {
        firstIndex: index,
        cluster: {
          type: r.type,
          payer: r.payer ? truncateText(r.payer, 40) : null,
          remark: truncateText(remarkHead(r.remark), 60),
          count: 1,
        },
      })
    })
    const sorted = [...grouped.values()].sort((a, b) => b.cluster.count - a.cluster.count || a.firstIndex - b.firstIndex)
    return {
      sourceCategory,
      total: matched.length,
      clusters: sorted.slice(0, limit).map(g => g.cluster),
    }
  })
}

export interface UncoveredCategoryCluster {
  category: string
  type: string
  payer: string | null
  remark: string
  count: number
}

/**
 * preview 模式下「规则仍未覆盖的分类行」分簇摘要(纯函数)。
 *
 * 只统计已识别类型、源分类非空、且仍无 mappedCategoryCode 的行;
 * 用于作为可重试错误抛回模型补规则,避免带着未映射分类直接渲染预览卡。
 */
export function buildUncoveredCategoryFeedback(rows: ParsedRow[], limit = UNCOVERED_FEEDBACK_LIMIT) {
  const uncovered = rows.filter(r => r.type !== 'UNKNOWN' && !!r.categoryCode && !r.mappedCategoryCode)
  const grouped = new Map<string, UncoveredCategoryCluster>()
  for (const r of uncovered) {
    const key = `${r.categoryCode}\u0000${clusterKeyOf(r)}`
    const existing = grouped.get(key)
    if (existing) {
      existing.count += 1
      continue
    }
    grouped.set(key, {
      category: r.categoryCode!,
      type: r.type,
      payer: r.payer ?? null,
      remark: r.remark ?? '',
      count: 1,
    })
  }
  const clusters = [...grouped.values()].sort((a, b) => b.count - a.count)
  return {
    totalRows: uncovered.length,
    totalClusters: clusters.length,
    clusters: clusters.slice(0, limit),
    truncated: clusters.length > limit,
  }
}

/** 把未覆盖行簇格式化成给模型的可重试错误文案 */
export function formatUncoveredCategoryFeedback(feedback: ReturnType<typeof buildUncoveredCategoryFeedback>): string {
  const lines = feedback.clusters.map(c => {
    const remark = truncateText(c.remark)
    return `- 分类「${c.category}」[${c.type}] ×${c.count}: payer="${c.payer ?? ''}" remark="${remark}"`
  })
  const rest = feedback.truncated
    ? `...另有 ${feedback.totalClusters - feedback.clusters.length} 个簇未列出`
    : ''
  return [
    `仍有 ${feedback.totalRows} 行流水的分类未被规则覆盖（共 ${feedback.totalClusters} 个去重簇），请补充/调整 categoryResolutions 后重新调用 preview_import：`,
    ...lines,
    rest,
    '提示：为每个未覆盖簇补充条件规则（payerContains / descriptionContains），或补 1 条无条件兜底规则（兜底类源分类除外）；不要留空交给用户在卡片里处理。',
  ].filter(Boolean).join('\n')
}
