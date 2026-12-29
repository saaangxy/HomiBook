import { useEffect, useState } from 'react';
import { ActivityIndicator, Linking, Platform, Pressable, ScrollView, TextInput, View } from 'react-native';
import { AlertTriangle, CheckCircle2, ChevronDown, ExternalLink, HelpCircle, Loader2, MessageSquareMore, Wrench, XCircle } from 'lucide-react-native';
import { useTheme, alpha } from '@/theme';
import { Text } from '@/components/ui/Text';
import { useChatStore, useSessionView } from '@/stores/chat';
import { getToolDisplayName } from '@/services/chat';
import { settingsApi } from '@/services/settings';
import { MiniTable, computeColWidths } from './MiniTable';
import { ChartCard } from './ChartCard';
import { accountLabel, isMultiOwnerAccounts, ACCOUNT_TYPE_LABELS, BUDGET_TYPE_LABELS, IMPORT_SOURCE_LABELS, RECORD_TYPE_LABELS, resolveToolCallStatus, isAwaitingUserAction, normalizeSuggestionQuestions, ToolCallEntry, type NormalizedSuggestionQuestion, type ChartData } from '@homibook/core';


import { ImportPreviewCard } from './ImportPreviewCard';
import { Collapse } from '@/components/ui/Collapse';
import type { Ledger } from '@/types';

// 工具卡片(复刻 web ToolCallCard:状态语义色/参数折叠/确认预览/建议补充/切换账本/web_search)。
// 状态推断单一来源 core resolveToolCallStatus;从 AIAssistant.tsx 拆出。
// ── 工具卡片(复刻 web ToolCallCard:状态语义色/参数折叠/确认预览/建议补充/切换账本/web_search) ──

// 确认预览数据结构(web ConfirmPreview)
type ConfirmPreviewType = 'records-table' | 'record-changes' | 'budget-card' | 'generic';
interface PreviewCell { text: string; highlight?: boolean; color?: 'green' | 'red' }
interface ConfirmPreview {
  type?: ConfirmPreviewType;
  title?: string;
  description?: string;
  columns?: string[];
  rows?: PreviewCell[][];
  changes?: { id: string; date: string; summary?: string; fields: { label: string; before: string; after: string }[] }[];
  budgetFields?: { label: string; value: string }[];
  text?: string;
}

function parsePreview(preview?: string): ConfirmPreview | null {
  if (!preview) return null;
  try { return JSON.parse(preview) as ConfirmPreview; } catch { return null; }
}

// ── 分类字典缓存(工具卡分类编码→名称,模块级共享,一次加载) ──
let categoryDictCache: Map<string, string> | null = null;
let categoryDictPromise: Promise<Map<string, string>> | null = null;
function loadCategoryDict(): Promise<Map<string, string>> {
  if (!categoryDictPromise) {
    categoryDictPromise = Promise.all(
      ['transaction_category_income', 'transaction_category_expense', 'transaction_category_transfer'].map((g) => settingsApi.getDictionary(g)),
    ).then((lists) => {
      const m = new Map<string, string>();
      for (const list of lists) for (const item of list) m.set(item.code, item.label);
      categoryDictCache = m;
      return m;
    }).catch(() => new Map<string, string>());
  }
  return categoryDictPromise;
}
function useCategoryLabels(): Map<string, string> {
  const [labels, setLabels] = useState<Map<string, string>>(() => categoryDictCache ?? new Map());
  useEffect(() => {
    if (categoryDictCache) return;
    let mounted = true;
    loadCategoryDict().then((m) => { if (mounted) setLabels(m); });
    return () => { mounted = false; };
  }, []);
  return labels;
}

// 账户/预算类型标签单一来源 @homibook/core(此前本地手抄,与设置页文案漂移)
const accountTypeLabel = (t?: string) => (ACCOUNT_TYPE_LABELS as Record<string, string>)[t ?? ''] || t || '-';
const budgetTypeLabel = (t?: string) => (BUDGET_TYPE_LABELS as Record<string, string>)[t ?? ''] || t || '-';
const typeLabel = (t?: string) => (RECORD_TYPE_LABELS as Record<string, string>)[t ?? ''] || t || '-';
const typeSign = (t?: string) => (t === 'INCOME' ? '+' : t === 'EXPENSE' ? '-' : '');

// 英文字段名 → 中文(web FIELD_LABELS)
const FIELD_LABELS: Record<string, string> = {
  name: '名称', type: '类型', amount: '金额', date: '日期', remark: '备注', payer: '交易方',
  tags: '标签', cron: '触发时间', active: '启用', id: 'ID', ids: 'ID 列表',
  recurringType: '周期类型', accountId: '账户', toAccountId: '目标账户',
  categoryCode: '分类编码', loanTotalAmount: '贷款总额', loanInterestRate: '年利率',
  loanInterestMethod: '还款方式', loanStartDate: '开始日期', loanTermMonths: '期数',
  currency: '货币', initialBalance: '初始余额', accountNo: '账号', bankName: '银行名称',
  visibility: '可见性', status: '状态', balanceAfter: '调整后余额', year: '年份',
  month: '月份', months: '月份列表', startDate: '开始日期', endDate: '结束日期',
  sourceYear: '源年份', sourceMonth: '源月份', targetMonths: '目标月份',
  bookId: '账本', ownerId: '归属人', generateAll: '生成全部',
};
const fieldLabel = (key: string) => FIELD_LABELS[key] || key;

// generic 确认预览:JSON → 表格数据(web toTableData)
function toTableData(raw: string): { keys: string[]; rows: Record<string, string>[] } | null {
  try {
    const outer = JSON.parse(raw);
    const inner = outer?.text ? (typeof outer.text === 'string' ? JSON.parse(outer.text) : outer.text) : outer;
    if (Array.isArray(inner) && inner.length > 0 && typeof inner[0] === 'object' && inner[0] !== null) {
      const keys = Object.keys(inner[0]);
      return { keys, rows: inner.map((item: any) => Object.fromEntries(keys.map((k) => [k, typeof item[k] === 'object' ? JSON.stringify(item[k]) : String(item[k] ?? '')]))) };
    }
    if (typeof inner === 'object' && inner !== null && !Array.isArray(inner)) {
      const keys = Object.keys(inner);
      return { keys, rows: [Object.fromEntries(keys.map((k) => [k, typeof inner[k] === 'object' ? JSON.stringify(inner[k]) : String(inner[k] ?? '')]))] };
    }
    return null;
  } catch { return null; }
}

export function BatchIndicator({ toolCallId }: { toolCallId: string }) {
  const { colors } = useTheme();
  const { messages } = useSessionView();
  // 只统计**同一条 assistant 消息**:decisions 是按消息提交的,跨消息计数会误导(web 同口径)
  const parentMsg = messages.find((m) => m.role === 'assistant' && m.blocks.some((b) => b.type === 'tool-call' && b.toolCallId === toolCallId));
  // 待决定状态:confirming(待确认)/suggesting(待选择)/switching(待选账本),以及还没点过的导入预览/确认导入卡
  // (口径与 store 的提交判断共用 core 的 isAwaitingUserAction)
  const cards = (parentMsg?.blocks.filter((b) => b.type === 'tool-call') || []) as ToolCallEntry[];
  const remaining = cards.filter((b) => isAwaitingUserAction(b)).length;
  // 同一条消息里有多张需要用户操作的卡时始终显示进度(点完第一张时 decisions 还没提交,需要提示)
  const total = cards.filter((b) => isAwaitingUserAction(b) || b.decided).length;
  if (remaining === 0 || total <= 1) return null;
  return <Text style={{ fontSize: 11, color: colors.mutedForeground, marginTop: 4 }}>等待全部确认 · 剩余 {remaining} 个</Text>;
}

// 确认预览(记录表格/变更对比/预算卡/通用 JSON 表格)
function ConfirmPreviewView({ preview, submitted, submitting, onConfirm }: {
  preview?: string;
  submitted: boolean;
  submitting: boolean;
  onConfirm: (approved: boolean) => void;
}) {
  const { colors } = useTheme();
  const parsed = parsePreview(preview);
  const cellColor = (c?: 'green' | 'red') => (c === 'red' ? colors.expense : colors.mutedForeground);

  return (
    <View style={{ marginTop: 8, gap: 8 }}>
      {parsed?.title ? <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground }}>{parsed.title}</Text> : null}
      {parsed?.description ? <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>{parsed.description}</Text> : null}

      {/* records-table:表头+高亮/着色单元格 */}
      {parsed?.type === 'records-table' && parsed.columns && parsed.rows && (() => {
        const c = colors;
        // 列宽按表头+全部单元格统一计算,保证各行列对齐
        const colWidths = computeColWidths([parsed.columns, ...parsed.rows.map((r) => r.map((cell) => cell.text))], parsed.columns.length);
        return (
          <View style={{ borderRadius: 8, borderWidth: 1, borderColor: c.hairline, overflow: 'hidden' }}>
            {/* 纵向滚动在外(与外层聊天 FlatList 直接协商嵌套滚动,横向滚动容器夹中间会断 Android 协商链),横向在内(方向正交) */}
            <ScrollView nestedScrollEnabled style={{ maxHeight: 159 }}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} nestedScrollEnabled>
                <View>
                  <View style={{ flexDirection: 'row', backgroundColor: c.muted }}>
                    {parsed.columns!.map((col, i) => (
                      <View key={`${col}-${i}`} style={{ width: colWidths[i], paddingHorizontal: 6, paddingVertical: 4 }}>
                        <Text numberOfLines={1} style={{ fontSize: 10.5, color: c.mutedForeground, fontWeight: '600' }}>{col}</Text>
                      </View>
                    ))}
                  </View>
                  {parsed.rows!.map((row, ri) => (
                    <View key={ri} style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: c.hairline }}>
                      {row.map((cell, ci) => (
                        <View key={ci} style={{ width: colWidths[ci], paddingHorizontal: 6, paddingVertical: 4 }}>
                          <Text numberOfLines={1} style={{ fontSize: 10.5, color: cellColor(cell.color), fontWeight: cell.highlight ? '700' : '400' }}>{cell.text}</Text>
                        </View>
                      ))}
                    </View>
                  ))}
                </View>
              </ScrollView>
            </ScrollView>
          </View>
        );
      })()}

      {/* record-changes:变更对比(前值划线 → 新值) */}
      {parsed?.type === 'record-changes' && parsed.changes?.map((ch) => (
        <View key={ch.id} style={{ borderRadius: 8, borderWidth: 1, borderColor: colors.hairline, overflow: 'hidden' }}>
          {/* 标题行:日期 + 辨识摘要(批量修改常是同日同分类的一批,只给日期看不出改的是哪条)。
              两者都没有时不渲染(信息在卡片描述里),避免留一条空灰条 */}
          {(ch.date || ch.summary) ? (
            <View style={{ paddingHorizontal: 8, paddingVertical: 4, backgroundColor: colors.muted }}>
              {ch.date ? <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>日期: {ch.date}</Text> : null}
              {ch.summary ? (
                <Text numberOfLines={1} style={{ fontSize: 10.5, color: colors.foreground }}>{ch.summary}</Text>
              ) : null}
            </View>
          ) : null}
          {ch.fields.map((f) => (
            <View key={f.label} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 4, borderTopWidth: 1, borderTopColor: colors.hairline }}>
              <Text style={{ fontSize: 10.5, color: colors.mutedForeground, width: 60 }}>{f.label}</Text>
              <Text style={{ fontSize: 10.5, color: alpha(colors.mutedForeground, 0.7), textDecorationLine: 'line-through', flex: 1 }} numberOfLines={1}>{f.before}</Text>
              <Text style={{ fontSize: 10.5, color: colors.mutedForeground, paddingHorizontal: 4 }}>→</Text>
              <Text style={{ fontSize: 10.5, color: colors.foreground, fontWeight: '500', flex: 1 }} numberOfLines={1}>{f.after}</Text>
            </View>
          ))}
        </View>
      ))}

      {/* budget-card:字段列表 */}
      {parsed?.type === 'budget-card' && parsed.budgetFields && (
        <View style={{ borderRadius: 8, borderWidth: 1, borderColor: colors.hairline, padding: 8, gap: 4 }}>
          {parsed.budgetFields.map((f) => (
            <View key={f.label} style={{ flexDirection: 'row', gap: 8 }}>
              <Text style={{ fontSize: 10.5, color: colors.mutedForeground, width: 60 }}>{f.label}</Text>
              <Text style={{ fontSize: 10.5, color: colors.foreground, fontWeight: '500', flex: 1 }}>{f.value}</Text>
            </View>
          ))}
        </View>
      )}

      {/* generic 或解析失败:JSON 表格。
          text 为空时不渲染(「未能执行」的原因在 description 里;否则会拿整个 preview 当数据源) */}
      {(!parsed || parsed.type === 'generic') && parsed?.text !== '' && (() => {
        const table = toTableData(preview || '');
        if (!table) {
          return <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>{preview}</Text>;
        }
        return <MiniTable columns={table.keys.map(fieldLabel)} rows={table.rows.map((r) => table.keys.map((k) => r[k]))} maxHeight={192} />;
      })()}

      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Pressable onPress={() => onConfirm(true)} disabled={submitted} style={{ flex: 1, borderRadius: 10, paddingVertical: 8, alignItems: 'center', backgroundColor: colors.primary, flexDirection: 'row', justifyContent: 'center', gap: 6, opacity: submitted ? 0.6 : 1 }}>
          {submitting && <ActivityIndicator size="small" color={colors.primaryForeground} />}
          <Text style={{ color: colors.primaryForeground, fontSize: 12.5, fontWeight: '600' }}>{submitting ? '提交中...' : '确认'}</Text>
        </Pressable>
        <Pressable onPress={() => onConfirm(false)} disabled={submitted} style={{ flex: 1, borderRadius: 10, paddingVertical: 8, alignItems: 'center', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, opacity: submitted ? 0.6 : 1 }}>
          <Text style={{ fontSize: 12.5, color: colors.foreground }}>拒绝</Text>
        </Pressable>
      </View>
    </View>
  );
}

/**
 * 读图过程提示:save_image_content 只写附件缓存、不落库,历史里不会出现。
 * 当轮给一行轻量状态(不占版面),避免用户觉得「发完图卡住了」。
 */
export function ImageReadHint({ status }: { status: ToolCallEntry['status'] }) {
  const { colors } = useTheme();
  if (status === 'error') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 2 }}>
        <XCircle size={12} color={colors.expense} />
        <Text variant="muted" style={{ fontSize: 11.5 }}>图片内容读取失败</Text>
      </View>
    );
  }
  if (status === 'success') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 2 }}>
        <CheckCircle2 size={12} color={colors.mutedForeground} />
        <Text variant="muted" style={{ fontSize: 11.5 }}>已读取图片内容</Text>
      </View>
    );
  }
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 2 }}>
      <ActivityIndicator size="small" color={colors.mutedForeground} />
      <Text variant="muted" style={{ fontSize: 11.5 }}>正在读取图片内容…</Text>
    </View>
  );
}

export function ToolCard({ toolCall, bookId, stale }: { toolCall: ToolCallEntry; bookId: string; /** 所属消息之后已有新对话:按过期处理 */ stale?: boolean }) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(false);
  /** 每个问题已选中的选项(单选也存数组,多选共用同一套逻辑) */
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [bookChoice, setBookChoice] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [confirmOwnerId, setConfirmOwnerId] = useState('');
  const { confirmAndContinue, respondToSuggestion, switchBook } = useChatStore();
  const { messages } = useSessionView();

  const name = getToolDisplayName(toolCall.toolName);
  const args = typeof toolCall.args === 'object' && toolCall.args != null ? toolCall.args as Record<string, unknown> : null;
  // 图表工具直接展示图表内容，隐藏普通工具卡头部；参数折叠箭头移至底部
  const isChartTool = toolCall.toolName === 'render_chart';

  // 历史数据 status=pending 时按已有字段推断实际状态(单一来源 core resolveToolCallStatus)
  const { effectiveStatus, effectiveSuggestion, isExpired: statusExpired, expiredMessage: statusExpiredMessage } = resolveToolCallStatus(toolCall);
  // 历史消息上的待确认卡片:之后已产生新对话 → 与「重载后过期」同处理。
  // 只对「等待用户动作」的工具生效:查询类工具没有待确认动作,不该展示过期提示。
  const awaitingAction =
    effectiveStatus === 'confirming' || effectiveStatus === 'suggesting' || effectiveStatus === 'switching';
  const isExpired = statusExpired || (!!stale && awaitingAction);
  const expiredMessage = stale && awaitingAction
    ? '该操作已过期（之后已有新的对话），请重新发起'
    : statusExpiredMessage;

  const suggestion = effectiveSuggestion;

  const isInteractivePreview = toolCall.toolName === 'preview_import' && args?.mode === 'preview';
  const confirmResult = toolCall.toolName === 'confirm_import' && effectiveStatus === 'success' ? ((toolCall.result as any)?.data ?? null) : null;
  const isConfirmCard = confirmResult && (confirmResult.mode === 'confirm_preview' || confirmResult.imported != null);
  const isImportPending = isInteractivePreview && effectiveStatus === 'success' && !(toolCall.result as any)?.data?.confirmed;

  // 除调用错误外，其余状态统一用思考信息的灰阶色，避免工具卡一片彩色
  const color = effectiveStatus === 'error' ? colors.expense : colors.mutedForeground;
  const StatusIcon =
    effectiveStatus === 'pending' ? Loader2
    : isImportPending ? HelpCircle
    : effectiveStatus === 'success' ? CheckCircle2
    : effectiveStatus === 'error' ? XCircle
    : effectiveStatus === 'confirming' ? HelpCircle
    : effectiveStatus === 'suggesting' ? MessageSquareMore
    : HelpCircle;

  const showArgs = toolCall.args != null;
  const showResult = effectiveStatus === 'success' && toolCall.result != null;
  const showError = effectiveStatus === 'error';

  // 同一 assistant 消息内待决定工具数(confirming/suggesting/switching):>1 时提示批量确认机制
  const batchRemaining = messages.find(m =>
    m.role === 'assistant' && m.blocks.some(b => b.type === 'tool-call' && b.toolCallId === toolCall.toolCallId)
  )?.blocks.filter(b => b.type === 'tool-call' && ['confirming', 'suggesting', 'switching'].includes(b.status)).length ?? 0;

  // 结构化结果渲染:按工具类型映射为可读摘要/表格(替代 JSON 倾倒);summary 始终显示,table 展开后显示
  const labels = useCategoryLabels();
  const cat = (code?: string | null) => (code ? (labels.get(code) || code) : '-');
  const structured = (() => {
    if (!showResult || typeof toolCall.result !== 'object' || toolCall.result === null) return null;
    const raw: any = toolCall.result;
    const rd: any = raw?.data ?? raw;
    switch (toolCall.toolName) {
      case 'create_record':
      case 'update_record': {
        if (!rd?.type) return null;
        const action = toolCall.toolName === 'create_record' ? '已创建' : '已更新';
        return {
          summary: (
            <View style={{ marginTop: 4, gap: 3 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <CheckCircle2 size={12} color={colors.mutedForeground} />
                <Text style={{ fontSize: 11.5, fontWeight: '600', color: colors.mutedForeground }}>{action}</Text>
                <Text style={{ fontSize: 11.5, fontWeight: '600', color: colors.mutedForeground }}>{typeSign(rd.type)}{(rd.amount ?? 0).toFixed(2)}</Text>
                <Text style={{ fontSize: 11, color: colors.mutedForeground }}>{typeLabel(rd.type)}</Text>
              </View>
              <Text variant="muted" style={{ fontSize: 10.5 }}>
                {rd.date || '-'} · 账户 {rd.accountName || '-'} · 分类 {cat(rd.categoryCode)}{rd.payer ? ` · 交易方 ${rd.payer}` : ''}
              </Text>
              {rd.remark ? <Text variant="muted" style={{ fontSize: 10.5 }} numberOfLines={2}>备注: {rd.remark}</Text> : null}
            </View>
          ),
        };
      }
      case 'delete_record':
        return rd?.deleted ? {
          summary: (
            <View style={{ marginTop: 4, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
              <CheckCircle2 size={12} color={colors.mutedForeground} />
              <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>已删除该记录</Text>
            </View>
          ),
        } : null;
      case 'set_budget':
        return rd?.year != null ? {
          summary: (
            <View style={{ marginTop: 4, gap: 3 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <CheckCircle2 size={12} color={colors.mutedForeground} />
                <Text style={{ fontSize: 11.5, fontWeight: '600', color: colors.mutedForeground }}>已设置</Text>
                <Text style={{ fontSize: 11.5, fontWeight: '600', color: colors.mutedForeground }}>{rd.name || cat(rd.categoryCode)}</Text>
              </View>
              <Text variant="muted" style={{ fontSize: 10.5 }}>
                {budgetTypeLabel(rd.type)} · {rd.year}年{rd.month ? `${rd.month}月` : '全年'} · 金额 {(rd.amount ?? 0).toFixed(2)}
              </Text>
            </View>
          ),
        } : null;
      case 'query_records':
      case 'batch_create_records': {
        if (!Array.isArray(rd?.records)) return null;
        const header = toolCall.toolName === 'query_records'
          ? `共 ${rd.totalCount ?? rd.records.length} 条 · 合计 ${(rd.totalAmount ?? 0).toFixed(2)}`
          : `已创建 ${rd.created ?? rd.records.length} 条记录`;
        return {
          table: (
            <View style={{ marginTop: 4, gap: 4 }}>
              <Text variant="muted" style={{ fontSize: 10.5 }}>{header}{rd.records.length > 50 ? '（仅展示前 50 条）' : ''}</Text>
              <MiniTable
                columns={['日期', '类型', '金额', '账户', '分类', '说明']}
                rows={rd.records.slice(0, 50).map((r: any) => [r.date || '-', typeLabel(r.type), `${typeSign(r.type)}${(r.amount ?? 0).toFixed(2)}`, r.accountName || '-', cat(r.categoryCode), r.remark || r.payer || '-'])}
                maxHeight={220}
              />
            </View>
          ),
        };
      }
      case 'query_budgets': {
        if (!Array.isArray(rd?.budgets)) return null;
        return {
          table: (
            <View style={{ marginTop: 4 }}>
              <MiniTable
                columns={['名称', '类型', '周期', '金额', '已用', '剩余', '进度']}
                rows={rd.budgets.map((b: any) => [b.name || cat(b.categoryCode), budgetTypeLabel(b.type), `${b.year}年${b.month ? `${b.month}月` : ''}`, (b.amount ?? 0).toFixed(2), (b.used ?? 0).toFixed(2), (b.remaining ?? 0).toFixed(2), `${b.percentage ?? 0}%`])}
                maxHeight={220}
              />
            </View>
          ),
        };
      }
      case 'query_accounts': {
        if (!Array.isArray(rd?.accounts)) return null;
        return {
          table: (
            <View style={{ marginTop: 4, gap: 4 }}>
              <Text variant="muted" style={{ fontSize: 10.5 }}>共 {rd.accounts.length} 个账户 · 总余额 {(rd.totalBalance ?? 0).toFixed(2)}</Text>
              <MiniTable
                columns={['账户', '类型', '余额']}
                aligns={['left', 'left', 'right']}
                rows={rd.accounts.map((a: any) => [accountLabel(a, isMultiOwnerAccounts(rd.accounts)), accountTypeLabel(a.type), (a.balance ?? 0).toFixed(2)])}
                maxHeight={220}
              />
            </View>
          ),
        };
      }
      case 'query_categories': {
        if (!Array.isArray(rd?.categories)) return null;
        return {
          table: (
            <View style={{ marginTop: 4 }}>
              <MiniTable
                columns={['分类', '类型', '编码']}
                rows={rd.categories.map((c: any) => [c.name, typeLabel(c.type), c.code])}
                maxHeight={220}
              />
            </View>
          ),
        };
      }
      case 'render_chart':
        return rd?.chartType ? { summary: <ChartCard data={rd as ChartData} labels={labels} bookId={bookId} /> } : null;
      default:
        return null;
    }
  })();

  const handleConfirm = (approved: boolean) => {
    if (submitted) return;
    setSubmitted(true);
    confirmAndContinue(bookId, toolCall.toolCallId, approved);
  };

  /** 切换选项:单选替换,多选增删 */
  const toggleOption = (q: NormalizedSuggestionQuestion, value: string) => {
    setSelected((prev) => {
      const cur = prev[q.field] || [];
      if (!q.multiple) return { ...prev, [q.field]: [value] };
      return { ...prev, [q.field]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value] };
    });
  };
  /** 取某题答案:多选返回数组,单选返回字符串 */
  const getValue = (q: NormalizedSuggestionQuestion): string | string[] => {
    const picked = selected[q.field] || [];
    const values = picked.filter((v) => v !== '__custom__');
    if (picked.includes('__custom__')) {
      const text = (custom[q.field] || '').trim();
      if (text) values.push(text);
    }
    return q.multiple ? values : (values[0] ?? '');
  };
  // 历史消息里可能是模型写出的 <label>/<value> 标签文本,渲染前统一归一化
  const suggestionQuestions = suggestion?.questions ? normalizeSuggestionQuestions(suggestion.questions) : undefined;
  const allFilled = (suggestionQuestions ?? []).every((q) => {
    const v = getValue(q);
    return Array.isArray(v) ? v.length > 0 : !!v;
  });

  const btnText = { fontSize: 12.5, fontWeight: '600' as const };

  return (
    <View style={{ paddingVertical: 1, gap: 6 }}>
      {/* 可点击头部:状态图标 + 工具名 + 耗时 + 展开（图表工具隐藏主体，仅保留右侧折叠箭头） */}
      {isChartTool ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 6 }}>
          {effectiveStatus === 'pending' && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginRight: 'auto' }}>
              <ActivityIndicator size="small" color={color} />
              <Text variant="muted" style={{ fontSize: 11.5 }}>正在生成图表…</Text>
            </View>
          )}
          {showArgs && (
            <Pressable hitSlop={6} onPress={() => setExpanded((v) => !v)}>
              <ChevronDown size={12} color={colors.mutedForeground} style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }} />
            </Pressable>
          )}
        </View>
      ) : (
        <Pressable
          hitSlop={6}
          onPress={() => setExpanded((v) => !v)}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 2 }}
        >
          {effectiveStatus === 'pending'
            ? <Loader2 size={13} color={color} />
            : <StatusIcon size={13} color={color} />}
          <Wrench size={12} color={colors.mutedForeground} />
          <Text style={{ flex: 1, fontSize: 12.5, fontWeight: '500', color }} numberOfLines={1}>{name}</Text>
          {toolCall.durationMs != null && <Text style={{ fontSize: 10, color: colors.mutedForeground, opacity: 0.7 }}>{toolCall.durationMs}ms</Text>}
          {showArgs && <ChevronDown size={12} color={colors.mutedForeground} style={{ transform: [{ rotate: expanded ? '180deg' : '0deg' }] }} />}
        </Pressable>
      )}

      {/* 参数折叠 */}
      {showArgs && (
        <Collapse open={expanded}>
          <View style={{ paddingLeft: 19, gap: 2 }}>
            <Text style={{ fontSize: 9.5, textTransform: 'uppercase', color: colors.mutedForeground, letterSpacing: 0.5 }}>参数</Text>
            <View style={{ maxHeight: 96, overflow: 'hidden' }}>
              <Text style={{ fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace' }), fontSize: 10.5, color: colors.mutedForeground }}>
                {typeof toolCall.args === 'string' ? toolCall.args : JSON.stringify(toolCall.args, null, 2)}
              </Text>
            </View>
          </View>
        </Collapse>
      )}

      {/* 批量确认提示:同消息还有待决定工具时,全部决定后才会统一提交 */}
      {['confirming', 'suggesting', 'switching'].includes(effectiveStatus) && batchRemaining > 1 && (
        <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>等待全部确认 · 剩余 {batchRemaining} 个，全部决定后统一提交</Text>
      )}

      {/* 错误信息(始终可见) */}
      {showError && (
        <Text style={{ fontSize: 11.5, color: colors.expense }}>
          {typeof toolCall.result === 'object' && (toolCall.result as any)?.error ? (toolCall.result as any).error : '执行失败'}
        </Text>
      )}

      {/* web_search 结果(展开时滑动展开/收起) */}
      {toolCall.toolName === 'web_search' && showResult && (
        <Collapse open={expanded}>
          <View style={{ paddingLeft: 19, gap: 2 }}>
            {(() => {
              const data = (toolCall.result as any)?.data;
              if (!data?.results?.length) return <Text style={{ fontSize: 11, color: colors.mutedForeground }}>无搜索结果</Text>;
              return data.results.map((r: any, i: number) => (
                <Pressable key={i} onPress={() => { Linking.openURL(r.url).catch(() => {}); }} style={{ paddingVertical: 4 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 4 }}>
                    <ExternalLink size={11} color={colors.mutedForeground} style={{ marginTop: 2 }} />
                    <Text style={{ flex: 1, fontSize: 11.5, fontWeight: '500', color: colors.mutedForeground }}>{r.title}</Text>
                  </View>
                  {r.snippet ? <Text numberOfLines={2} style={{ fontSize: 10.5, color: colors.mutedForeground, opacity: 0.8, marginTop: 2 }}>{r.snippet}</Text> : null}
                </Pressable>
              ));
            })()}
          </View>
        </Collapse>
      )}

      {/* 结构化结果:操作简报(始终显示) + 数据表格(展开后显示) */}
      {structured?.summary}
      {structured?.table && <Collapse open={expanded}>{structured.table}</Collapse>}

      {/* 其他工具结果(无结构化渲染时兜底,折叠内) */}
      {!isInteractivePreview && !isConfirmCard && toolCall.toolName !== 'web_search' && !structured && showResult && (
        <Collapse open={expanded}>
          <View style={{ paddingLeft: 19 }}>
            <Text style={{ fontSize: 9.5, textTransform: 'uppercase', color: colors.mutedForeground, letterSpacing: 0.5 }}>结果</Text>
            <Text style={{ fontSize: 10.5, color: colors.mutedForeground, marginTop: 2 }}>
              {typeof toolCall.result === 'string' ? toolCall.result : JSON.stringify(toolCall.result, null, 2)}
            </Text>
          </View>
        </Collapse>
      )}

      {/* preview_import 预览模式:完整交互卡(复刻 web ImportPreviewInteractive) */}
      {isInteractivePreview && showResult && (() => {
        const d = (toolCall.result as any)?.data ?? toolCall.result;
        if (!d?.accountBookId) {
          return (
            <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>
              {typeof d === 'object' ? JSON.stringify(d).slice(0, 200) : String(d ?? '')}
            </Text>
          );
        }
        return <ImportPreviewCard toolCall={toolCall} bookId={bookId} />;
      })()}

      {/* confirm_import 结果卡(简版复刻 web ImportConfirmCard) */}
      {isConfirmCard && showResult && (() => {
        const data = confirmResult as any;
        if (data.mode !== 'confirm_preview') {
          // 导入完成结果
          return (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
              <CheckCircle2 size={13} color={colors.mutedForeground} />
              <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>
                已导入 <Text style={{ fontWeight: '700' }}>{data.imported}</Text> 条记录{data.accountsCreated ? `，新建 ${data.accountsCreated} 个账户` : ''}
              </Text>
            </View>
          );
        }
        const confirmOwners = (data.owners || []) as { id: string; name: string }[];
        const confirmOwnerNameMap = new Map(confirmOwners.map((o) => [o.id, o.name]));
        const ownerAssignments = (data.ownerAssignments || []) as { sourceOwnerName: string; targetOwnerId: string | null; targetOwnerName: string | null; rowCount: number }[];
        const effectiveConfirmOwnerId = confirmOwnerId || data.ownerId;
        const defaultOwnerLabel = confirmOwnerNameMap.get(effectiveConfirmOwnerId) || '默认归属人';
        const hasOwnerInfo = ownerAssignments.length > 0 || (data.records || []).some((r: any) => r.ownerName || r.ownerId);
        const recordOwnerLabel = (r: any) => (r.ownerId ? (confirmOwnerNameMap.get(r.ownerId) || r.ownerId) : defaultOwnerLabel);
        const recordColumns = ['日期', '类型', '金额', '账户', '目标账户', '交易方', '原始分类', '系统分类']
          .concat(hasOwnerInfo ? ['归属人'] : [])
          .concat(['备注']);
        return (
          <View style={{ marginTop: 2, gap: 8 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              {[IMPORT_SOURCE_LABELS[data.source] || data.source, `${data.stats?.totalRecords ?? 0} 条记录`, `收入 ${data.stats?.incomeCount ?? 0}`, `支出 ${data.stats?.expenseCount ?? 0}`]
                .concat(data.stats?.transferCount > 0 ? [`转账 ${data.stats.transferCount}`] : [])
                .concat(data.stats?.accountsToCreate > 0 ? [`新增 ${data.stats.accountsToCreate} 个账户`] : [])
                .map((t, i) => (
                  <View key={i} style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: colors.muted }}>
                    <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>{t}</Text>
                  </View>
                ))}
            </View>
            {/* 预览阶段设置的归属人映射汇总(按行写入,不会被下方默认归属人覆盖) */}
            {ownerAssignments.length > 0 && (
              <View style={{ borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.muted, paddingHorizontal: 8, paddingVertical: 5, gap: 4 }}>
                <Text style={{ fontSize: 10.5, fontWeight: '600', color: colors.mutedForeground }}>归属人映射（来自预览设置，按行写入记录）</Text>
                {ownerAssignments.map((a, i) => (
                  <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                    <Text style={{ fontSize: 11, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{a.sourceOwnerName}</Text>
                    <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>→</Text>
                    <Text style={{ fontSize: 11, color: a.targetOwnerId ? colors.foreground : colors.mutedForeground, flex: 1 }} numberOfLines={1}>
                      {a.targetOwnerName || '默认归属人'}
                    </Text>
                    <Text style={{ fontSize: 10, color: colors.mutedForeground }}>{a.rowCount} 条</Text>
                  </View>
                ))}
              </View>
            )}
            {/* 归属人选择(多成员账本):有映射时仅作为「默认归属人」 */}
            {(data.owners?.length ?? 0) > 1 && (
              <View style={{ gap: 3 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                  <Text style={{ fontSize: 11, color: colors.mutedForeground }}>{ownerAssignments.length > 0 ? '默认归属人:' : '归属人:'}</Text>
                  {confirmOwners.map((o) => {
                    const active = effectiveConfirmOwnerId === o.id;
                    return (
                      <Pressable key={o.id} onPress={() => setConfirmOwnerId(o.id)} style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, borderWidth: 1, borderColor: active ? colors.primary : colors.border, backgroundColor: active ? alpha(colors.primary, 0.12) : colors.card }}>
                        <Text style={{ fontSize: 10.5, color: active ? colors.primary : colors.foreground }}>{o.name}</Text>
                      </Pressable>
                    );
                  })}
                </View>
                {ownerAssignments.length > 0 && (
                  <Text style={{ fontSize: 9.5, color: colors.mutedForeground }}>仅用于未指定归属人的记录与新建账户，不会覆盖上方映射</Text>
                )}
              </View>
            )}
            {data.records?.length > 0 && (
              <MiniTable
                columns={recordColumns}
                rows={data.records.map((r: any) => [
                  r.date,
                  typeLabel(r.type),
                  (r.amount ?? 0).toFixed(2),
                  // 账户/目标账户展示「映射后账户名」(服务端下发,回退原始名),与手动向导一致
                  r.mappedAccountName || r.accountName || '-',
                  r.mappedToAccountName || r.toAccountName || '-',
                  r.payer || '-',
                  // 原始分类 = 账单里的源分类;系统分类 = 实际写入的分类(与手动向导确认页同口径)
                  r.categoryLabel || r.categoryCode || '-',
                  r.mappedCategoryLabel || r.mappedCategoryCode || '-',
                ].concat(hasOwnerInfo ? [recordOwnerLabel(r)] : []).concat([r.remark || '-']))}
                maxHeight={220}
              />
            )}
            {/* 服务端裁决不可继续:展示原因并禁用确认(与手动向导「下一步」同一道门禁) */}
            {data.canProceed === false && (
              <View style={{ gap: 2 }}>
                <Text style={{ fontSize: 11, fontWeight: '600', color: colors.expense }}>暂时无法导入，请先处理以下问题：</Text>
                {((data.blockReasons?.length ? data.blockReasons : ['存在未处理的导入问题']) as string[]).map((r, i) => (
                  <Text key={i} style={{ fontSize: 10.5, color: colors.expense }}>· {r}</Text>
                ))}
              </View>
            )}
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Pressable
                onPress={() => { if (data.canProceed !== false) confirmAndContinue(data.accountBookId || bookId, toolCall.toolCallId, true, { attachmentId: data.attachmentId, ownerId: confirmOwnerId || data.ownerId }); }}
                disabled={submitted || data.canProceed === false}
                style={{ flex: 1.6, borderRadius: 10, paddingVertical: 8, alignItems: 'center', backgroundColor: colors.primary, flexDirection: 'row', justifyContent: 'center', gap: 6, opacity: submitted || data.canProceed === false ? 0.6 : 1 }}
              >
                {submitted && <ActivityIndicator size="small" color={colors.primaryForeground} />}
                <Text numberOfLines={1} style={{ color: colors.primaryForeground, ...btnText }}>
                  {submitted ? '提交中...' : data.canProceed === false ? '请先处理上述问题' : `确认导入 ${data.stats?.totalRecords ?? 0} 条`}
                </Text>
              </Pressable>
              <Pressable onPress={() => confirmAndContinue(data.accountBookId || bookId, toolCall.toolCallId, false)} disabled={submitted} style={{ flex: 1, borderRadius: 10, paddingVertical: 8, alignItems: 'center', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, opacity: submitted ? 0.6 : 1 }}>
                <Text numberOfLines={1} style={{ fontSize: 12.5, color: colors.foreground }}>取消</Text>
              </Pressable>
            </View>
          </View>
        );
      })()}

      {/* 历史数据过期提示(始终可见) */}
      {isExpired && (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
          <AlertTriangle size={12} color={effectiveStatus === 'error' ? colors.expense : colors.mutedForeground} />
          <Text style={{ fontSize: 10.5, color: effectiveStatus === 'error' ? colors.expense : colors.mutedForeground, flex: 1 }}>
            {expiredMessage || '此操作在重新加载后已过期，请重新发起请求'}
          </Text>
        </View>
      )}

      {/* 批量确认计数:普通确认卡 + 导入预览/确认导入卡(后两者点完所有卡才提交 decisions) */}
      {(effectiveStatus === 'confirming' || isInteractivePreview || isConfirmCard) && <BatchIndicator toolCallId={toolCall.toolCallId} />}

      {/* 确认按钮(始终可见);过期时整块置灰并禁用点击 */}
      {(effectiveStatus === 'confirming' || (isExpired && toolCall.preview)) && (
        <View style={isExpired ? { pointerEvents: 'none', opacity: 0.5 } : undefined}>
          <ConfirmPreviewView preview={toolCall.preview} submitted={submitted} submitting={submitted} onConfirm={handleConfirm} />
        </View>
      )}

      {/* 建议补充(始终可见) */}
      {effectiveStatus === 'suggesting' && suggestionQuestions && (
        <View style={{ marginTop: 4, gap: 10 }}>
          {suggestionQuestions.map((q, qi) => {
            const picked = selected[q.field] || [];
            return (
              <View key={q.field} style={{ gap: 6 }}>
                <Text style={{ fontSize: 12.5, fontWeight: '600', color: colors.foreground }}>
                  {suggestionQuestions.length > 1 && <Text style={{ color: colors.mutedForeground }}>{qi + 1}. </Text>}{q.question}
                  {q.multiple && <Text style={{ fontSize: 10, fontWeight: '400', color: colors.mutedForeground }}>（可多选）</Text>}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                  {q.options.map((opt) => {
                    const label = typeof opt === 'string' ? opt : (opt?.label || opt?.name || opt?.description || JSON.stringify(opt));
                    const value = typeof opt === 'string' ? opt : (opt?.value || opt?.code || label);
                    const active = picked.includes(value);
                    return (
                      <Pressable key={value} onPress={() => toggleOption(q, value)} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: active ? colors.primary : 'transparent', borderWidth: 1, borderColor: active ? colors.primary : colors.border }}>
                        <Text style={{ fontSize: 11.5, color: active ? '#fff' : colors.foreground }}>{label}</Text>
                      </Pressable>
                    );
                  })}
                  {q.allowCustom && (
                    <Pressable onPress={() => toggleOption(q, '__custom__')} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: picked.includes('__custom__') ? colors.primary : 'transparent', borderWidth: 1, borderColor: picked.includes('__custom__') ? colors.primary : colors.border }}>
                      <Text style={{ fontSize: 11.5, color: picked.includes('__custom__') ? '#fff' : colors.foreground }}>自定义</Text>
                    </Pressable>
                  )}
                </View>
                {picked.includes('__custom__') && (
                  <TextInput
                    value={custom[q.field] || ''}
                    onChangeText={(t) => setCustom((p) => ({ ...p, [q.field]: t }))}
                    placeholder="输入自定义内容..."
                    placeholderTextColor={colors.mutedForeground}
                    style={{ borderWidth: 1, borderColor: colors.hairline, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, fontSize: 11.5, color: colors.foreground }}
                  />
                )}
              </View>
            );
          })}
          {isExpired && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
              <AlertTriangle size={12} color={colors.mutedForeground} />
              <Text style={{ fontSize: 10.5, color: colors.mutedForeground, flex: 1 }}>此操作在重新加载后已过期，请在聊天输入框中直接回复你的选择</Text>
            </View>
          )}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable
              onPress={() => { if (!allFilled || submitted) return; setSubmitted(true); respondToSuggestion(bookId, toolCall.toolCallId, Object.fromEntries((suggestionQuestions ?? []).map((q) => [q.field, getValue(q)]))); }}
              disabled={!allFilled || submitted}
              style={{ flex: 1, borderRadius: 10, paddingVertical: 8, alignItems: 'center', backgroundColor: colors.primary, flexDirection: 'row', justifyContent: 'center', gap: 6, opacity: (!allFilled || submitted) ? 0.5 : 1 }}
            >
              {submitted && <ActivityIndicator size="small" color={colors.primaryForeground} />}
              <Text style={{ color: colors.primaryForeground, ...btnText }}>{submitted ? '提交中...' : '提交'}</Text>
            </Pressable>
            <Pressable onPress={() => respondToSuggestion(bookId, toolCall.toolCallId, null)} disabled={submitted} style={{ flex: 1, borderRadius: 10, paddingVertical: 8, alignItems: 'center', opacity: submitted ? 0.6 : 1 }}>
              <Text style={{ fontSize: 12.5, color: colors.mutedForeground }}>取消</Text>
            </Pressable>
          </View>
        </View>
      )}

      {/* 切换账本(始终可见) */}
      {effectiveStatus === 'switching' && (() => {
        // 已提交或决定已暂存后锁定选择,不可再修改
        const switchLocked = submitted || toolCall.decisionData != null;
        return (
          <View style={{ marginTop: 4, gap: 8 }}>
            <Text style={{ fontSize: 12.5, fontWeight: '600', color: colors.foreground }}>选择要切换的账本：</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {((toolCall.result as any)?.books ?? []).map((b: Ledger) => {
                const active = bookChoice === b.id;
                return (
                  <Pressable
                    key={b.id}
                    onPress={() => setBookChoice(b.id)}
                    disabled={switchLocked}
                    style={{ width: 150, borderRadius: 10, borderWidth: 1, padding: 10, borderColor: active ? colors.mutedForeground : colors.hairline, backgroundColor: active ? alpha(colors.foreground, 0.05) : 'transparent', opacity: switchLocked && !active ? 0.6 : 1 }}
                  >
                    <Text style={{ fontSize: 12.5, fontWeight: '600', color: colors.foreground }} numberOfLines={1}>{b.name}</Text>
                    <Text style={{ fontSize: 10.5, color: colors.mutedForeground, marginTop: 2 }}>{b.memberCount} 位成员</Text>
                  </Pressable>
                );
              })}
            </View>
            {switchLocked ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                <CheckCircle2 size={12} color={colors.mutedForeground} />
                <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>已选择目标账本，等待提交处理</Text>
              </View>
            ) : null}
            {isExpired && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                <AlertTriangle size={12} color={colors.mutedForeground} />
                <Text style={{ fontSize: 10.5, color: colors.mutedForeground, flex: 1 }}>切换操作已过期，请在聊天输入框中直接说明要切换的账本</Text>
              </View>
            )}
            <Pressable
              onPress={() => { if (bookChoice && !switchLocked) { setSubmitted(true); switchBook(bookId, toolCall.toolCallId, bookChoice); } }}
              disabled={!bookChoice || switchLocked}
              style={{ borderRadius: 10, paddingVertical: 8, alignItems: 'center', backgroundColor: colors.primary, opacity: !bookChoice || switchLocked ? 0.5 : 1 }}
            >
              <Text style={{ color: colors.primaryForeground, ...btnText }}>{switchLocked ? '已选择' : '切换到此账本'}</Text>
            </Pressable>
          </View>
        );
      })()}
    </View>
  );
}
