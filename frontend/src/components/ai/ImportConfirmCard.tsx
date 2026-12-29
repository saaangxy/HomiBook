import { useEffect, useState } from 'react'
import { cn } from '@/lib/utils'
import { markSubmitted, isSubmitted, clearSubmitted } from '@/lib/ai-submit'
import { useChatStore } from '@/stores/chat'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/badge'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { RECORD_TYPE_LABELS as TYPE_LABELS, RECORD_TYPE_TEXT_CLASS as TYPE_COLORS } from '@/lib/record-type'

// ---- 类型 ----

interface ConfirmRecord {
  rowIndex: number
  date: string
  type: string
  amount: number
  accountName: string
  /** 服务端下发的「映射后账户名」(源账户名 → 目标名);前端仅作兜底 */
  mappedAccountName?: string | null
  accountId?: string | null
  toAccountName?: string | null
  mappedToAccountName?: string | null
  toAccountId?: string | null
  categoryCode?: string | null
  categoryLabel?: string | null
  mappedCategoryCode?: string | null
  mappedCategoryLabel?: string | null
  payer?: string | null
  remark?: string
  tags?: string[]
  /** 账单归属人列原始名(通用表格含归属人列时有值) */
  ownerName?: string | null
  /** 预览阶段已解析的逐行归属人成员 id;空表示回退默认归属人 */
  ownerId?: string | null
}

interface OwnerAssignment {
  sourceOwnerName: string
  targetOwnerId: string | null
  targetOwnerName: string | null
  rowCount: number
}

interface AccountToCreate {
  name: string
  type: string
  typeLabel: string
}

interface Owner {
  id: string
  name: string
  isOwner: boolean
}

interface ConfirmPreviewData {
  mode: 'confirm_preview'
  source: string
  /** 账单附件的 id(导入链路统一用 attachmentId,旧字段 fileId 已废弃) */
  attachmentId: string
  accountsToCreate: AccountToCreate[]
  records: ConfirmRecord[]
  stats: {
    totalRecords: number
    incomeCount: number
    expenseCount: number
    transferCount: number
    accountsToCreate: number
  }
  ownerId: string
  owners: Owner[]
  /** 预览阶段按行解析出的归属人映射汇总(账单归属人名 → 成员 / 默认归属人) */
  ownerAssignments?: OwnerAssignment[]
  accountBookId: string
  /** 服务端裁决(remapImportRows):false 时不可导入 */
  canProceed?: boolean
  /** canProceed 为 false 时的逐条原因 */
  blockReasons?: string[]
  /** 未处置的未识别行数量(点确认即视为同意跳过) */
  skippedUnrecognized?: number
}

interface ConfirmResultData {
  imported: number
  accountsCreated: number
}

type ConfirmCardData = ConfirmPreviewData | ConfirmResultData

function isPreviewData(data: ConfirmCardData): data is ConfirmPreviewData {
  return (data as { mode?: string }).mode === 'confirm_preview'
}

interface Props {
  data: ConfirmCardData
  toolCallId: string
}

export function ImportConfirmCard({ data, toolCallId }: Props) {
  const [ownerId, setOwnerId] = useState(isPreviewData(data) ? data.ownerId : '')
  const submitted = isSubmitted(toolCallId)

  // 导入完成（data 变为 imported 结果）后清除提交标记
  useEffect(() => {
    if (!isPreviewData(data)) clearSubmitted(toolCallId)
  }, [data, toolCallId])

  // 如果已经是导入结果，直接显示
  if (!isPreviewData(data)) {
    return (
      <div className="space-y-3 mt-2">
        <div className="text-xs text-muted-foreground">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={14} />
            <span>
              已导入 <strong>{data.imported}</strong> 条记录
              {data.accountsCreated ? <>，新建 <strong>{data.accountsCreated}</strong> 个账户</> : ''}
            </span>
          </div>
        </div>
      </div>
    )
  }

  // 服务端裁决不可继续时不提交(否则 confirm_import 执行阶段会抛错,模型只得重走预览 → 循环)
  const blocked = data.canProceed === false
  const ownerAssignments = data.ownerAssignments ?? []
  const ownerNameById = new Map(data.owners.map(o => [o.id, o.name]))
  const defaultOwnerName = ownerNameById.get(ownerId) || '默认归属人'
  // 有归属人列/归属人映射时展示「归属人」列,避免只看到固定归属人下拉而误以为按行映射失效
  const hasOwnerInfo = ownerAssignments.length > 0 || data.records.some(r => r.ownerName || r.ownerId)
  const recordOwnerLabel = (r: ConfirmRecord) =>
    r.ownerId ? (ownerNameById.get(r.ownerId) || r.ownerId) : defaultOwnerName

  const handleConfirm = () => {
    if (blocked) return
    markSubmitted(toolCallId)
    // 保持 submitted 标记，防止重复提交；导入完成 data 切换为 imported 结果后清除
    useChatStore.getState().confirmAndContinue(data.accountBookId, toolCallId, true, { attachmentId: data.attachmentId, ownerId })
  }

  const handleReject = () => {
    markSubmitted(toolCallId)
    useChatStore.getState().confirmAndContinue(data.accountBookId, toolCallId, false)
  }

  const SOURCE_LABELS: Record<string, string> = { alipay: '支付宝', wechat: '微信', jd: '京东' }

  return (
    <div className="space-y-3 mt-2">
      {/* 统计摘要 */}
      <div className="flex flex-wrap gap-2 text-xs">
        <Badge variant="secondary">{SOURCE_LABELS[data.source] || data.source}</Badge>
        <Badge variant="outline">{data.stats.totalRecords} 条记录</Badge>
        <Badge variant="outline">收入 {data.stats.incomeCount}</Badge>
        <Badge variant="outline">支出 {data.stats.expenseCount}</Badge>
        {data.stats.transferCount > 0 && (
          <Badge variant="outline">转账 {data.stats.transferCount}</Badge>
        )}
        {data.stats.accountsToCreate > 0 && (
          <Badge variant="outline">新增 {data.stats.accountsToCreate} 个账户</Badge>
        )}
      </div>

      {/* 新增账户列表 */}
      {data.accountsToCreate.length > 0 && (
        <div className="text-xs">
          <div className="text-muted-foreground font-medium">将创建以下账户</div>
          {data.accountsToCreate.map((a) => (
            <div key={a.name} className="flex items-center gap-2 py-0.5">
              <span className="font-medium">{a.name}</span>
              <Badge variant="secondary" className="text-[10px]">{a.typeLabel}</Badge>
            </div>
          ))}
        </div>
      )}

      {/* 归属人:已有按行映射时展示映射汇总,下拉仅作为默认归属人(不覆盖前面映射的规则) */}
      {ownerAssignments.length > 0 && (
        <div className="text-xs space-y-1">
          <div className="text-muted-foreground font-medium">归属人映射（来自预览设置，按行写入记录）</div>
          <div className="rounded-md border border-border bg-muted/30 divide-y divide-border">
            {ownerAssignments.map((a, i) => (
              <div key={i} className="flex items-center gap-2 px-2 py-1">
                <span className="font-medium truncate">{a.sourceOwnerName}</span>
                <span className="text-muted-foreground">→</span>
                <span className={a.targetOwnerId ? 'text-foreground' : 'text-muted-foreground'}>
                  {a.targetOwnerName || '默认归属人'}
                </span>
                <span className="text-muted-foreground/70 ml-auto shrink-0">{a.rowCount} 条</span>
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="space-y-1">
        <div className="flex items-center gap-2 text-xs">
          <span className="text-muted-foreground shrink-0">
            {ownerAssignments.length > 0 ? '默认归属人:' : '归属人:'}
          </span>
          <Select value={ownerId} onValueChange={setOwnerId}>
            <SelectTrigger className="h-7 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {data.owners.map((o) => (
                <SelectItem key={o.id} value={o.id}>
                  {o.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {ownerAssignments.length > 0 && (
          <div className="text-[10px] text-muted-foreground">
            仅用于未指定归属人的记录与新建账户，不会覆盖上方映射
          </div>
        )}
      </div>

      {/* 记录表格（全量展示，容器内滚动） */}
      {data.records.length > 0 && (
        <div className="overflow-hidden max-h-64 overflow-y-auto">
          <Table>
            <TableHeader>
              {/* 列与手动向导确认页对齐:日期/类型/金额/账户/目标账户/交易方/原始分类/系统分类/备注 */}
              <TableRow>
                <TableHead className="text-[10px] px-1.5 py-1">日期</TableHead>
                <TableHead className="text-[10px] px-1.5 py-1">类型</TableHead>
                <TableHead className="text-[10px] px-1.5 py-1 text-right">金额</TableHead>
                <TableHead className="text-[10px] px-1.5 py-1">账户</TableHead>
                <TableHead className="text-[10px] px-1.5 py-1">目标账户</TableHead>
                <TableHead className="text-[10px] px-1.5 py-1">交易方</TableHead>
                <TableHead className="text-[10px] px-1.5 py-1">原始分类</TableHead>
                <TableHead className="text-[10px] px-1.5 py-1">系统分类</TableHead>
                {hasOwnerInfo && <TableHead className="text-[10px] px-1.5 py-1">归属人</TableHead>}
                <TableHead className="text-[10px] px-1.5 py-1">备注</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.records.map((r) => (
                <TableRow key={r.rowIndex}>
                  <TableCell className="text-[10px] px-1.5 py-0.5">{r.date}</TableCell>
                  <TableCell className={cn('text-[10px] px-1.5 py-0.5', TYPE_COLORS[r.type] || '')}>
                    {TYPE_LABELS[r.type] || r.type}
                  </TableCell>
                  <TableCell className="text-[10px] px-1.5 py-0.5 text-right font-mono">
                    {r.amount.toFixed(2)}
                  </TableCell>
                  {/* 账户/目标账户展示「映射后账户名」(服务端下发,回退原始名) */}
                  <TableCell className="text-[10px] px-1.5 py-0.5 max-w-24 truncate">{r.mappedAccountName || r.accountName || '-'}</TableCell>
                  <TableCell className="text-[10px] px-1.5 py-0.5 max-w-20 truncate text-muted-foreground">
                    {r.mappedToAccountName || r.toAccountName || '-'}
                  </TableCell>
                  <TableCell className="text-[10px] px-1.5 py-0.5 max-w-16 truncate">{r.payer || '-'}</TableCell>
                  <TableCell className="text-[10px] px-1.5 py-0.5 max-w-20 truncate">
                    {r.categoryLabel || r.categoryCode || '-'}
                  </TableCell>
                  <TableCell className="text-[10px] px-1.5 py-0.5 max-w-20 truncate">
                    {r.mappedCategoryLabel || r.mappedCategoryCode || '-'}
                  </TableCell>
                  {hasOwnerInfo && (
                    <TableCell className="text-[10px] px-1.5 py-0.5 max-w-20 truncate">
                      {recordOwnerLabel(r)}
                    </TableCell>
                  )}
                  <TableCell className="text-[10px] px-1.5 py-0.5 text-muted-foreground max-w-24 truncate">{r.remark || '-'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {/* 服务端裁决不可继续:展示原因并禁用确认(与手动向导「下一步」同一道门禁) */}
      {blocked && (
        <div className="text-xs text-red-600 dark:text-red-400 space-y-0.5">
          <div className="font-medium">暂时无法导入，请先处理以下问题：</div>
          {(data.blockReasons?.length ? data.blockReasons : ['存在未处理的导入问题']).map((r, i) => (
            <div key={i}>· {r}</div>
          ))}
        </div>
      )}

      {/* 操作按钮 */}
      <div className="flex gap-2">
        <Button size="sm" variant="default" disabled={submitted || blocked} onClick={handleConfirm}>
          {submitted ? <Loader2 size={12} className="animate-spin mr-1" /> : null}
          {submitted ? '提交中...' : blocked ? '请先处理上述问题' : `确认导入 ${data.stats.totalRecords} 条记录`}
        </Button>
        <Button size="sm" variant="outline" disabled={submitted} onClick={handleReject}>
          取消
        </Button>
      </div>
    </div>
  )
}
