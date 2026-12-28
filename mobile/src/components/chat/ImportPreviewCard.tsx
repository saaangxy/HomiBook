import { useState} from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, ScrollView, StyleSheet, Switch, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { CheckCircle2, ChevronDown, Copy, FileSpreadsheet, Search, Trash2, X } from 'lucide-react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, alpha, motion, semanticTypeColor, sheetShadow } from '@/theme';
import { Text } from '@/components/ui/Text';
import { useChatStore } from '@/stores/chat';
import { checkImport } from '@/services/import';
import { MiniTable } from './MiniTable';
import {
  ACCOUNT_TYPE_LABELS, RECORD_TYPE_LABELS, TYPE_TO_GROUP, adoptSuggestedAccountResolutions, computeImportProgress,
  initAccountResolutions, type AccountResolution, type ToolCallEntry, accountLabel, isMultiOwnerAccounts,
  initCategoryResolutionEntries,
  toAccountResolutionPayload, toCategoryResolutionPayload, toUnrecognizedResolutionPayload,
  applyUnrecognizedAccountDefaults, collectPendingAccountNames, matchImportOwnerMember,
  type CategoryResolutionEntry, type UnrecognizedResolutionDraft,
} from '@homibook/core';



// ── 导入预览交互卡(复刻 web ImportPreviewInteractive,UI 适配移动端)。从 AIAssistant.tsx 拆出 ──
// 注意:旧版导入消息(v1)的解析统一走 core 的 parseImportMessage(AIAssistant 里在渲染前调用),
// 这里不再另存一份正则 —— 两份正则一起漂移过一次。

/** 导入账单文件卡片(用户主色气泡内:白色半透明底) */
export function ImportFileCard({ fileName, source }: { fileName: string; source: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, backgroundColor: alpha('#ffffff', 0.18), borderRadius: 12, paddingHorizontal: 11, paddingVertical: 9 }}>
      <View style={{ width: 36, height: 36, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha('#ffffff', 0.22) }}>
        <FileSpreadsheet size={18} color="#fff" />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: 13, fontWeight: '600', color: '#fff' }}>{fileName}</Text>
        <Text style={{ fontSize: 10.5, color: alpha('#ffffff', 0.75), marginTop: 1 }}>{source}账单 · 待导入</Text>
      </View>
    </View>
  );
}

// ── 导入预览交互卡(复刻 web ImportPreviewInteractive,UI 适配移动端) ──

// 收支类型标签/字典组映射统一来自 @homibook/core;UNKNOWN 标签与分组标题为本卡片展示所需
// 收支类型标签来自 core,UNKNOWN 为本卡片展示所需的额外值
const IMPORT_TYPE_LABELS: Record<string, string> = { ...RECORD_TYPE_LABELS, UNKNOWN: '未知' };
const IMPORT_TYPE_TO_GROUP = TYPE_TO_GROUP;
const IMPORT_GROUP_HEADING: Record<string, string> = {
  transaction_category_expense: '支出分类',
  transaction_category_income: '收入分类',
  transaction_category_transfer: '转账分类',
};

/** ISO(UTC) → **本地** YYYY-MM-DD HH:mm(直接截串会显示 UTC 时间,与记录列表口径不一致) */
function formatLocalMinute(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return (value || '').replace('T', ' ').slice(0, 16);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// 分类字典项(与 web ImportPreviewData.allDictItems 同构)
interface ImportDictEntry { code: string; label: string; group: string }

export function ImportPreviewCard({ toolCall, bookId }: { toolCall: ToolCallEntry; bookId: string }) {
  const { colors, palette } = useTheme();
  const insets = useSafeAreaInsets();
  const { confirmAndContinue } = useChatStore();
  const [tab, setTab] = useState<'records' | 'accounts' | 'categories' | 'unrec'>('records');
  const [submitted, setSubmitted] = useState(false);
  const [confirmError, setConfirmError] = useState('');
  // 底部选择弹窗(FormSheet)
  const [picker, setPicker] = useState<null | { kind: 'acct-existing' | 'acct-type' | 'cat-target' | 'unrec-type' | 'unrec-acct' | 'unrec-toacct' | 'unrec-cat' | 'transfer-toacct' | 'transfer-toacct-type' | 'owner-map'; key: string; type?: string }>(null);
  const [catSearch, setCatSearch] = useState('');

  const data = (toolCall.result as any)?.data ?? toolCall.result ?? {};
  const aiArgs = (toolCall.args ?? {}) as any;
  const records: any[] = data.records ?? [];
  const unrec: any[] = data.unrecognizedRecords ?? [];
  /** 缺转入账户的转账行(通用表格无目标账户列时出现):在「需处理」逐行/批量指定或新建转入账户 */
  const missingToTransfers: any[] = data.missingToTransfers ?? [];
  const unmatchedAccounts: any[] = data.unmatchedAccounts ?? [];
  const accounts: { id: string; name: string; type: string; ownerId?: string; ownerName?: string }[] = data.accounts ?? [];
  const multiOwnerAccounts = isMultiOwnerAccounts(accounts);
  const dictItems: ImportDictEntry[] = data.allDictItems ?? [];
  const stats = data.stats;
  const isConfirmed = !!data.confirmed;
  const accountBookId: string = data.accountBookId || bookId;

  // 解析默认值(统一策略见 core initAccountResolutions:AI 决议 → 候选首位 → 新建建议 → AI 参数覆盖)
  // 惰性初始值:挂载时算一次,之后全部由用户交互覆盖(等价于原先"只跑一次"的 effect 初始化)
  const [accountRes, setAccountRes] = useState<Record<string, AccountResolution>>(
    () => initAccountResolutions(unmatchedAccounts, aiArgs.accountResolutions),
  );
  // 分类解析规则(可复制成多条,带正则条件与保存开关)
  interface CategoryResolution { id: string; sourceCategory: string; type: string; targetCode: string; save: boolean; payerContains: string; descriptionContains: string; unmatchedRowCount?: number }
  // 每种收支类型一条；UNKNOWN 不建（交给「需手动处理」区块），跨类型建议值会被 dictItems 校验置空
  const [categoryRes, setCategoryRes] = useState<CategoryResolution[]>(() =>
    initCategoryResolutionEntries((data.unmatchedCategories ?? []).filter((uc: any) => !!uc.sourceCategory?.trim()), {
      // AI 卡片的「保存」同时是提交开关（见 toCategoryResolutionPayload 的 onlySaved），默认必须为 true
      saveByDefault: true,
      dictItems,
    }).map((e, i) => ({
      id: String(i),
      sourceCategory: e.sourceCategory,
      type: e.recordType || '',
      targetCode: e.targetCode,
      save: e.save,
      payerContains: e.payerContains,
      descriptionContains: e.descriptionContains,
      unmatchedRowCount: e.unmatchedRowCount,
    })),
  );
  // 未识别记录的手动指定
  const [unrecRes, setUnrecRes] = useState<Record<number, UnrecognizedResolutionDraft>>(() => {
    const unres: Record<number, UnrecognizedResolutionDraft> = {};
    for (const r of unrec) {
      unres[r.rowIndex] = { type: '', accountId: r.accountId || accounts[0]?.id || '', toAccountId: r.toAccountId || '', categoryCode: r.mappedCategoryCode || r.categoryCode || '' };
    }
    return unres;
  });

  // 未识别行「同意跳过」需用户显式勾选(门禁见 core canProceedImport)
  const [agreeSkipUnrecognized, setAgreeSkipUnrecognized] = useState(false);

  // 缺转入账户的转账行:逐行/批量指定已有账户或新建目标账户
  type TransferDraft = { kind: 'existing'; accountId: string } | { kind: 'new'; name: string; type: string };
  const [transferRes, setTransferRes] = useState<Record<number, TransferDraft>>({});

  // 归属人列映射:来源归属人名 → 成员 id 或 '__default__'(不按列分配)
  const [ownerRes, setOwnerRes] = useState<Record<string, string>>({});
  const ownerMembers: { id: string; name: string; email?: string | null }[] = (data as any).members ?? [];
  const ownerMatched: Record<string, string> = (data as any).ownerMatched ?? {};
  const ownerNames = Array.from(new Set(
    [...records, ...unrec].map((r: any) => String(r.ownerName ?? '').trim()).filter(Boolean),
  )) as string[];
  const ownerSelectValue = (name: string) => {
    const chosen = ownerRes[name];
    if (chosen) return chosen;
    const matched = ownerMatched[name];
    if (matched !== undefined) return matched === '' ? '__default__' : matched;
    return matchImportOwnerMember(name, ownerMembers) ?? '';
  };
  const unresolvedOwnerCount = ownerNames.filter((name) => !ownerSelectValue(name)).length;
  // 覆盖数据里需要提交全部归属人决议(含 AI 已解析的),否则用户只改一项时会丢掉 AI 的其余决议
  const buildOwnerResolutions = (): { sourceOwnerName: string; targetOwnerId?: string; useDefault?: boolean }[] => {
    const out: { sourceOwnerName: string; targetOwnerId?: string; useDefault?: boolean }[] = [];
    for (const name of ownerNames) {
      const v = ownerSelectValue(name);
      if (v === '__default__') out.push({ sourceOwnerName: name, useDefault: true });
      else if (v) out.push({ sourceOwnerName: name, targetOwnerId: v });
    }
    return out;
  };

  // 后端确认成功后按钮切换为「已确认」;服务端裁决拒绝(工具结果带 error)时视为未提交可重试
  // 均为派生而非 effect 复位(避免在 effect 里 setState)
  const toolError = (data as { error?: string } | undefined)?.error;
  const showSubmitted = submitted && !isConfirmed && !toolError;

  // 导入进度(待处理/已映射/将跳过;口径统一在 core computeImportProgress,与手动向导/web AI 卡一致)
  // 未手选账户的行按「本行源账户在上方账户映射中的结果」带入默认账户
  const effectiveUnrecRes = applyUnrecognizedAccountDefaults(unrecRes, unrec, accountRes);
  const pendingAccountNames = collectPendingAccountNames(accountRes, accounts.map((a) => a.name));
  const unrecAccountOptions = [
    ...accounts.map((a) => ({ value: a.id, label: accountLabel(a, multiOwnerAccounts) })),
    ...pendingAccountNames.map((name) => ({ value: name, label: `新建：${name}` })),
  ];

  const progress = computeImportProgress({
    unmatchedAccounts,
    accountResolutions: accountRes,
    categoryResolutions: categoryRes.map((cr) => ({ sourceCategory: cr.sourceCategory, targetCode: cr.targetCode })),
    unrecognizedRecords: unrec,
    unrecognizedResolutions: effectiveUnrecRes,
  });
  // 放行判定在服务端:点确认后由 confirm_import 裁决,未决原因经 confirmError 回显
  // 「记录」只展示正常记录:未识别行只在「需处理」出现,避免同一条流水重复展示

  // 「将新建」的账户(源账户名 → 目标名),preview_import 回报
  const newAccountCreations = (data as { newAccountCreations?: { sourceAccountName: string; name: string; type: string }[] }).newAccountCreations || [];

  /**
   * 账户列展示「映射后账户名」(与手动向导确认页同口径):
   * 用户当前决议 → 将新建的目标名 → 服务端映射名 → 回退原始 CSV 名。
   */
  const accountNameOf = (row: { accountName?: string | null; mappedAccountName?: string | null }) => {
    const res = row.accountName ? accountRes[row.accountName] : undefined;
    if (res?.action === 'create' && res.name) return res.name;
    if (res?.action === 'existing' && res.accountId) {
      const acc = accounts.find((a) => a.id === res.accountId);
      if (acc) return accountLabel(acc, multiOwnerAccounts);
    }
    const created = newAccountCreations.find((c) => c.sourceAccountName === row.accountName);
    if (created) return created.name;
    if (row.mappedAccountName) return row.mappedAccountName;
    const mapped = row.accountName ? (data as { accountMappingNames?: Record<string, string> }).accountMappingNames?.[row.accountName] : undefined;
    return mapped || row.accountName || '-';
  };

  /** 目标账户列(与账户列同口径) */
  const toAccountNameOf = (row: { toAccountName?: string | null; mappedToAccountName?: string | null }) => {
    if (!row.toAccountName) return '-';
    const res = accountRes[row.toAccountName];
    if (res?.action === 'create' && res.name) return res.name;
    if (res?.action === 'existing' && res.accountId) {
      const acc = accounts.find((a) => a.id === res.accountId);
      if (acc) return accountLabel(acc, multiOwnerAccounts);
    }
    const created = newAccountCreations.find((c) => c.sourceAccountName === row.toAccountName);
    if (created) return created.name;
    if (row.mappedToAccountName) return row.mappedToAccountName;
    const mapped = (data as { accountMappingNames?: Record<string, string> }).accountMappingNames?.[row.toAccountName];
    return mapped || row.toAccountName;
  };

  /** 原始分类列:账单里的源分类(标签优先,回退编码) */
  const rawCategoryOf = (row: { categoryLabel?: string | null; categoryCode?: string | null }) =>
    row.categoryLabel || row.categoryCode || '-';
  /** 系统分类列:实际会写入的分类(映射结果优先,与手动向导确认页同口径) */
  const mappedCategoryOf = (row: { mappedCategoryLabel?: string | null; mappedCategoryCode?: string | null }) =>
    row.mappedCategoryLabel || row.mappedCategoryCode || '-';
  const tabs = [
    { key: 'records' as const, label: `记录 (${records.length})` },
    { key: 'accounts' as const, label: `未匹配账户 (${unmatchedAccounts.length})` },
    { key: 'categories' as const, label: `未匹配分类 (${categoryRes.length})` },
    { key: 'unrec' as const, label: `需处理 (${unrec.length + missingToTransfers.length + unresolvedOwnerCount})` },
  ];

  // 上方账户映射里将新建的账户类型(新建转入目标账户时带上类型)
  const pendingNewAccountTypes: Record<string, string> = {};
  for (const res of Object.values(accountRes)) {
    if (res.action === 'create' && res.name && !(res.name in pendingNewAccountTypes)) pendingNewAccountTypes[res.name] = res.type || 'OTHER';
  }
  const isTransferDraftResolved = (t?: TransferDraft) => !!t && (t.kind === 'existing' ? !!t.accountId : !!t.name.trim());
  const buildTransferResolutions = (): { rowIndex: number; toAccountId?: string; toAccountName?: string; toAccountType?: string }[] => {
    const out: { rowIndex: number; toAccountId?: string; toAccountName?: string; toAccountType?: string }[] = [];
    for (const [rowIndex, t] of Object.entries(transferRes)) {
      const idx = Number(rowIndex);
      if (t.kind === 'existing') {
        if (t.accountId) out.push({ rowIndex: idx, toAccountId: t.accountId });
      } else {
        const name = t.name.trim();
        if (name) out.push({ rowIndex: idx, toAccountName: name, toAccountType: t.type || 'OTHER' });
      }
    }
    return out;
  };

  // 分类候选:按记录类型过滤字典 + 搜索
  const filteredDict = (type: string) => {
    const group = IMPORT_TYPE_TO_GROUP[type];
    const items = group ? dictItems.filter((d) => d.group === group) : dictItems;
    if (!catSearch) return items;
    const s = catSearch.toLowerCase();
    return items.filter((d) => d.label.toLowerCase().includes(s) || d.code.toLowerCase().includes(s));
  };
  const groupedDict = (type: string) => {
    const groups = new Map<string, ImportDictEntry[]>();
    for (const d of filteredDict(type)) {
      const list = groups.get(d.group) ?? [];
      list.push(d);
      groups.set(d.group, list);
    }
    return groups;
  };

  // ── 选择弹窗内容 ──
  const pickerTitle =
    picker?.kind === 'acct-existing' ? '选择已有账户'
    : picker?.kind === 'acct-type' ? '账户类型'
    : picker?.kind === 'cat-target' ? '选择目标分类'
    : picker?.kind === 'unrec-type' ? '记录类型'
    : picker?.kind === 'unrec-acct' ? '选择账户'
    : picker?.kind === 'unrec-toacct' ? '选择转入账户'
    : picker?.kind === 'transfer-toacct' ? (picker.key === '__all__' ? '批量设置转入账户' : '选择转入账户')
    : picker?.kind === 'transfer-toacct-type' ? '账户类型'
    : picker?.kind === 'owner-map' ? `选择「${picker.key}」的归属人`
    : '选择分类';
  const pickerOptions: { value: string; label: string }[] = (() => {
    if (!picker) return [];
    if (picker.kind === 'acct-existing') {
      const ua = unmatchedAccounts.find((u) => u.csvName === picker.key);
      return (ua?.candidates?.length ? ua.candidates : accounts).map((a: any) => ({ value: a.id, label: accountLabel(a, multiOwnerAccounts) }));
    }
    if (picker.kind === 'acct-type') {
      return Object.entries(ACCOUNT_TYPE_LABELS).map(([k, v]) => ({ value: k, label: v as string }));
    }
    // 未识别记录的「记录类型」是收支类型(收入/支出/转账),不是账户类型;
    // 也不能用 IMPORT_TYPE_LABELS —— 它带「未知」,那是给列表展示 UNKNOWN 用的,选它会把 UNKNOWN 当方向提交
    if (picker.kind === 'unrec-type') {
      return Object.entries(RECORD_TYPE_LABELS).map(([k, v]) => ({ value: k, label: v as string }));
    }
    if (picker.kind === 'unrec-acct') return unrecAccountOptions;
    if (picker.kind === 'unrec-toacct') {
      // 转入账户:排除已选的转出账户(转账两端不能是同一个账户)
      const from = effectiveUnrecRes[Number(picker.key)]?.accountId;
      return unrecAccountOptions.filter((o) => o.value !== from);
    }
    if (picker.kind === 'unrec-cat') {
      const res = unrecRes[Number(picker.key)];
      const items = res?.type ? dictItems.filter((d) => d.group === IMPORT_TYPE_TO_GROUP[res.type]) : dictItems;
      return items.map((d) => ({ value: d.code, label: d.label }));
    }
    if (picker.kind === 'transfer-toacct') {
      // 已有账户 + 上方账户映射将新建的账户;逐行时可再选「新建账户…」填名称与类型
      const row = picker.key === '__all__' ? undefined : missingToTransfers.find((x) => String(x.rowIndex) === picker.key);
      const opts = [
        ...accounts.map((a: any) => ({ value: a.id, label: accountLabel(a, multiOwnerAccounts) })),
        ...pendingAccountNames.map((name) => ({ value: `pending:${name}`, label: `新建：${name}` })),
      ].filter((o) => !row?.accountId || o.value !== row.accountId);
      return picker.key === '__all__' ? opts : [...opts, { value: '__new__', label: '＋ 新建账户…' }];
    }
    if (picker.kind === 'transfer-toacct-type') {
      return Object.entries(ACCOUNT_TYPE_LABELS).map(([k, v]) => ({ value: k, label: v as string }));
    }
    if (picker.kind === 'owner-map') {
      return [
        ...ownerMembers.map((m) => ({ value: m.id, label: m.name })),
        { value: '__default__', label: '默认归属人（不按列分配）' },
      ];
    }
    return [];
  })();
  const pickerValue = (() => {
    if (!picker) return undefined;
    if (picker.kind === 'acct-existing') return (accountRes[picker.key] as any)?.accountId;
    if (picker.kind === 'acct-type') return (accountRes[picker.key] as any)?.type;
    if (picker.kind === 'unrec-type') return effectiveUnrecRes[Number(picker.key)]?.type;
    if (picker.kind === 'unrec-acct') return effectiveUnrecRes[Number(picker.key)]?.accountId;
    if (picker.kind === 'unrec-toacct') return effectiveUnrecRes[Number(picker.key)]?.toAccountId;
    if (picker.kind === 'unrec-cat') return effectiveUnrecRes[Number(picker.key)]?.categoryCode;
    if (picker.kind === 'transfer-toacct') {
      if (picker.key === '__all__') return undefined;
      const t = transferRes[Number(picker.key)];
      if (!t) return undefined;
      return t.kind === 'existing' ? t.accountId : t.name ? `pending:${t.name}` : '__new__';
    }
    if (picker.kind === 'owner-map') return ownerSelectValue(picker.key) || undefined;
    if (picker.kind === 'transfer-toacct-type') {
      const t = transferRes[Number(picker.key)];
      return t?.kind === 'new' ? t.type : undefined;
    }
    return undefined;
  })();
  const onPickerSelect = (v: string) => {
    if (!picker) return;
    if (picker.kind === 'acct-existing') setAccountRes((p) => ({ ...p, [picker.key]: { action: 'existing', accountId: v } }));
    else if (picker.kind === 'acct-type') setAccountRes((p) => ({ ...p, [picker.key]: { ...(p[picker.key] as any), action: 'create', type: v } }));
    else if (picker.kind === 'unrec-type') setUnrecRes((p) => ({ ...p, [Number(picker.key)]: { ...p[Number(picker.key)], type: v, categoryCode: '' } }));
    else if (picker.kind === 'unrec-acct') setUnrecRes((p) => ({ ...p, [Number(picker.key)]: { ...p[Number(picker.key)], accountId: v, accountTouched: true } }));
    else if (picker.kind === 'unrec-toacct') setUnrecRes((p) => ({ ...p, [Number(picker.key)]: { ...p[Number(picker.key)], toAccountId: v } }));
    else if (picker.kind === 'unrec-cat') setUnrecRes((p) => ({ ...p, [Number(picker.key)]: { ...p[Number(picker.key)], categoryCode: v } }));
    else if (picker.kind === 'transfer-toacct') {
      let target: TransferDraft | null = null;
      if (v === '__new__') target = { kind: 'new', name: '', type: 'OTHER' };
      else if (v.startsWith('pending:')) {
        const name = v.slice(8);
        target = { kind: 'new', name, type: pendingNewAccountTypes[name] || 'OTHER' };
      } else if (v) target = { kind: 'existing', accountId: v };
      if (target) {
        if (picker.key === '__all__') {
          setTransferRes((p) => {
            const next = { ...p };
            for (const r of missingToTransfers) next[r.rowIndex] = target!;
            return next;
          });
        } else {
          setTransferRes((p) => ({ ...p, [Number(picker.key)]: target! }));
        }
      }
    } else if (picker.kind === 'transfer-toacct-type') {
      setTransferRes((p) => {
        const cur = p[Number(picker.key)];
        if (!cur || cur.kind !== 'new') return p;
        return { ...p, [Number(picker.key)]: { ...cur, type: v } };
      });
    } else if (picker.kind === 'owner-map') {
      setOwnerRes((p) => ({ ...p, [picker.key]: v }));
    }
    setPicker(null);
  };

  /** 取消这张账单:approved=false → 模型收到「用户拒绝了此操作」,不会为它调 confirm_import */
  const handleCancel = () => {
    if (submitted) return;
    setSubmitted(true);
    setConfirmError('');
    try {
      confirmAndContinue(accountBookId, toolCall.toolCallId, false);
    } catch (e: any) {
      setConfirmError(e?.message || '请求失败');
      setSubmitted(false);
    }
  };

  // ── 确认导入(先服务端校验,通过才构建 overrides 发起 confirm_import) ──
  const handleConfirm = async () => {
    if (submitted) return;
    setSubmitted(true);
    setConfirmError('');
    const overrides: Record<string, unknown> = {};
    if (aiArgs.attachmentId) overrides.attachmentId = aiArgs.attachmentId;
    // 账户映射：只提交完整项（existing 需 accountId，create 需 name+type）
    const userAccounts = toAccountResolutionPayload(accountRes, { onlyComplete: true });
    if (userAccounts.length > 0) overrides.accountResolutions = userAccounts;
    // 分类映射：AI 卡片只提交勾了「保存」的项
    const categoryEntries: CategoryResolutionEntry[] = categoryRes.map((cr) => ({
      sourceCategory: cr.sourceCategory,
      recordType: cr.type,
      targetCode: cr.targetCode,
      save: cr.save,
      payerContains: cr.payerContains,
      descriptionContains: cr.descriptionContains,
    }));
    const userCats = toCategoryResolutionPayload(categoryEntries, { onlySaved: true });
    if (userCats.length > 0) overrides.categoryResolutions = userCats;
    // 未识别行：只提交完整处置（转账必须有转入账户）
    const userUnrec = toUnrecognizedResolutionPayload(effectiveUnrecRes, { onlyComplete: true });
    if (userUnrec.length > 0) overrides.unrecognizedResolutions = userUnrec;
    // 缺转入账户的转账：逐行/批量指定已有账户或新建转入目标账户
    const userTransfers = buildTransferResolutions();
    if (userTransfers.length > 0) overrides.transferResolutions = userTransfers;
    const unresolvedTransfers = missingToTransfers.filter((r) => !isTransferDraftResolved(transferRes[r.rowIndex])).length;
    // 归属人列映射:用户显式选择的归属人(成员 id 或默认归属人)
    const userOwners = buildOwnerResolutions();
    if (userOwners.length > 0) overrides.ownerResolutions = userOwners;

    try {
      // 服务端裁决(与手动向导「下一步」同一道校验):未通过就停在卡片上,不执行导入
      const check = await checkImport({
        accountBookId,
        attachmentId: aiArgs.attachmentId || '',
        confirmSkipUnrecognized: agreeSkipUnrecognized,
        accountResolutions: userAccounts,
        categoryResolutions: userCats,
        unrecognizedResolutions: userUnrec,
        transferResolutions: userTransfers,
        ownerResolutions: userOwners,
        // 通用 CSV/Excel/PDF:带上助手的字段映射,服务端重新解析账单需要它
        ...(aiArgs.columnMapping ? { columnMapping: aiArgs.columnMapping } : {}),
        ...(aiArgs.typeMapping ? { typeMapping: aiArgs.typeMapping } : {}),
        ...(aiArgs.headerRow != null ? { headerRow: aiArgs.headerRow } : {}),
        ...(aiArgs.fixedType ? { fixedType: aiArgs.fixedType } : {}),
      });
      if (!check.canProceed) {
        setConfirmError(check.blockReasons.join('；') || '服务端校验未通过');
        // 未识别行/缺转入账户转账未处理时,把用户带到能处置的 tab
        if ((check.unmatchedCategoryCount ?? 0) > 0) setTab('categories');
        else if (unresolvedTransfers > 0 || unresolvedOwnerCount > 0 || (check.skippedUnrecognized > 0 && !agreeSkipUnrecognized)) setTab('unrec');
        setSubmitted(false);
        return;
      }
      confirmAndContinue(accountBookId, toolCall.toolCallId, true, Object.keys(overrides).length > 0 ? overrides : undefined);
    } catch (e: any) {
      setConfirmError(e?.message || '校验或确认失败');
      setSubmitted(false);
    }
  };

  const inputStyle = { backgroundColor: colors.card, borderWidth: 1, borderColor: colors.hairline, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5, fontSize: 11, color: colors.foreground } as const;
  const selectBtnStyle = { flex: 1, flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' as const, borderWidth: 1, borderColor: colors.hairline, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, backgroundColor: colors.card };

  // 已确认:后端只回执「用户已确认」(不再重发整套预览数据),这里收起明细,只保留状态行
  if (isConfirmed) {
    return (
      <View style={{ marginTop: 4, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <CheckCircle2 size={14} color={colors.income} />
        <Text style={{ fontSize: 11.5, color: colors.income }}>已确认，等待导入...</Text>
      </View>
    );
  }

  return (
    <View style={{ marginTop: 4, gap: 8 }}>
      {/* 统计摘要 */}
      {stats && (
        <View style={{ flexDirection: 'row', gap: 4 }}>
          {([['待处理', String(progress.pending), colors.expense], ['已映射', String(progress.mapped), colors.income], ['将跳过', String(progress.willSkip), colors.warning]] as const).map(([label, val, color]) => (
            <View key={label} style={{ flex: 1, backgroundColor: colors.card, borderRadius: 6, paddingHorizontal: 4, paddingVertical: 3, alignItems: 'center' }}>
              <Text style={{ fontSize: 9.5, color: colors.mutedForeground }}>{label}</Text>
              <Text style={{ fontSize: 11, fontWeight: '600', color }}>{val}</Text>
            </View>
          ))}
        </View>
      )}
      {/* 跳过/错误详情 */}
      {!!stats?.errors?.length && (
        <Text style={{ fontSize: 10, color: colors.mutedForeground }}>跳过/错误 {stats.errors.length} 条{stats.errors[0] ? `：${stats.errors[0]}` : ''}</Text>
      )}

      {/* Tab 切换 */}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        {tabs.map((t) => {
          const active = tab === t.key;
          return (
            <Pressable key={t.key} onPress={() => setTab(t.key)} style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, borderWidth: 1, borderColor: active ? colors.primary : colors.hairline, backgroundColor: active ? alpha(colors.primary, 0.12) : 'transparent' }}>
              <Text style={{ fontSize: 10.5, fontWeight: active ? '600' : '400', color: active ? colors.primary : colors.mutedForeground }}>{t.label}</Text>
            </Pressable>
          );
        })}
      </ScrollView>

      {/* 记录列表 */}
      {tab === 'records' && (
        <MiniTable
          columns={['日期', '类型', '金额', '账户', '目标账户', '交易方', '原始分类', '系统分类', '备注']}
          aligns={['left', 'left', 'left', 'right']}
          rows={records.map((r) => {
            let displayDate = r.date;
            try {
              const d = new Date(r.date);
              if (!isNaN(d.getTime())) displayDate = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            } catch { /* 原样展示 */ }
            // 原始分类 = 账单里的源分类;系统分类 = 实际写入的分类(与手动向导确认页同口径)
            return [displayDate, IMPORT_TYPE_LABELS[r.type] || r.type, (r.amount ?? 0).toFixed(2), accountNameOf(r), toAccountNameOf(r), r.payer || '-', rawCategoryOf(r), mappedCategoryOf(r), r.remark || '-'];
          })}
          maxHeight={220}
        />
      )}

      {/* 未匹配账户 */}
      {tab === 'accounts' && (
        <View style={{ gap: 8 }}>
          {unmatchedAccounts.length === 0 ? (
            <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>全部账户已匹配</Text>
          ) : (
            <>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ flex: 1, fontSize: 10.5, color: colors.mutedForeground }}>同一银行账户可能有多个名称变体，设为相同名称即可合并</Text>
                <Pressable
                  onPress={() => setAccountRes((p) => adoptSuggestedAccountResolutions(unmatchedAccounts, p))}
                  style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}
                >
                  <Text style={{ fontSize: 10.5 }}>全部采纳建议</Text>
                </Pressable>
              </View>
              {unmatchedAccounts.map((ua) => {
                const res = accountRes[ua.csvName];
                return (
                  <View key={ua.csvName} style={{ backgroundColor: colors.muted, borderRadius: 10, padding: 8, gap: 6 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text style={{ flex: 1, fontSize: 11.5, fontWeight: '600' }} numberOfLines={1}>{ua.csvName}</Text>
                      {!res ? (
                        <Text style={{ fontSize: 9.5, color: colors.expense }}>待选择</Text>
                      ) : res.isDefault ? (
                        <Text style={{ fontSize: 9.5, color: colors.mutedForeground }}>建议</Text>
                      ) : null}
                      <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: colors.card }}>
                        <Text style={{ fontSize: 9.5, color: colors.mutedForeground }}>{res?.action === 'create' ? '新建' : '已有'}</Text>
                      </View>
                      <Pressable
                        onPress={() => {
                          if (res?.action === 'create') setAccountRes((p) => ({ ...p, [ua.csvName]: { action: 'existing', accountId: accounts[0]?.id || '' } }));
                          else setAccountRes((p) => ({ ...p, [ua.csvName]: { action: 'create', name: ua.suggestedName, type: ua.suggestedType } }));
                        }}
                        style={{ paddingHorizontal: 8, paddingVertical: 3 }}
                      >
                        <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>切换</Text>
                      </Pressable>
                    </View>
                    {res?.action === 'create' ? (
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        <TextInput value={res.name} onChangeText={(t) => setAccountRes((p) => ({ ...p, [ua.csvName]: { ...res, name: t } }))} style={{ ...inputStyle, flex: 1 }} />
                        <Pressable onPress={() => setPicker({ kind: 'acct-type', key: ua.csvName })} style={{ ...selectBtnStyle, minWidth: 84 }}>
                          <Text style={{ fontSize: 11 }} numberOfLines={1}>{ACCOUNT_TYPE_LABELS[res.type as keyof typeof ACCOUNT_TYPE_LABELS] ?? res.type ?? '类型'}</Text>
                          <ChevronDown size={11} color={colors.mutedForeground} />
                        </Pressable>
                      </View>
                    ) : (
                      <Pressable onPress={() => setPicker({ kind: 'acct-existing', key: ua.csvName })} style={selectBtnStyle}>
                        <Text style={{ fontSize: 11, color: (res as any)?.accountId ? colors.foreground : colors.mutedForeground }} numberOfLines={1}>
                          {(() => {
                            const a = accounts.find((x) => x.id === (res as any)?.accountId);
                            return a ? accountLabel(a, multiOwnerAccounts) : ((res as any)?.accountId || '选择已有账户...');
                          })()}
                        </Text>
                        <ChevronDown size={11} color={colors.mutedForeground} />
                      </Pressable>
                    )}
                  </View>
                );
              })}
            </>
          )}
        </View>
      )}

      {/* 未匹配分类 */}
      {tab === 'categories' && (
        <View style={{ gap: 10 }}>
          {categoryRes.length === 0 ? (
            <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>全部分类已映射</Text>
          ) : (
            [...new Map(categoryRes.map((cr) => [cr.type, categoryRes.filter((e) => e.type === cr.type)])).entries()].map(([type, items]) => (
              <View key={type} style={{ gap: 6 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(semanticTypeColor(colors, type, colors.primary), 0.12) }}>
                    <Text style={{ fontSize: 10, color: semanticTypeColor(colors, type, colors.primary) }}>{IMPORT_TYPE_LABELS[type] ?? type}</Text>
                  </View>
                  <Text style={{ fontSize: 10, color: colors.mutedForeground }}>{items.length} 项</Text>
                </View>
                {items.map((cr) => {
                  const updateCr = (patch: Partial<CategoryResolution>) => setCategoryRes((prev) => prev.map((e) => (e.id === cr.id ? { ...e, ...patch } : e)));
                  return (
                    <View key={cr.id} style={{ backgroundColor: colors.muted, borderRadius: 10, padding: 8, gap: 6 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={{ flex: 1, fontSize: 11, fontWeight: '600' }} numberOfLines={1}>{cr.sourceCategory}</Text>
                        {cr.unmatchedRowCount ? (
                          <Text style={{ fontSize: 9.5, color: colors.warning }}>{cr.unmatchedRowCount} 行未覆盖</Text>
                        ) : null}
                        <Pressable hitSlop={4} onPress={() => setCategoryRes((prev) => [...prev, { ...cr, id: String(Date.now()), payerContains: '', descriptionContains: '', unmatchedRowCount: undefined }])} style={{ padding: 2 }}>
                          <Copy size={12} color={colors.mutedForeground} />
                        </Pressable>
                        <Pressable hitSlop={4} onPress={() => setCategoryRes((prev) => prev.filter((e) => e.id !== cr.id))} style={{ padding: 2 }}>
                          <Trash2 size={12} color={colors.expense} />
                        </Pressable>
                      </View>
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        <TextInput value={cr.payerContains} onChangeText={(t) => updateCr({ payerContains: t })} placeholder="交易方正则" placeholderTextColor={colors.mutedForeground} style={{ ...inputStyle, flex: 1 }} />
                        <TextInput value={cr.descriptionContains} onChangeText={(t) => updateCr({ descriptionContains: t })} placeholder="说明正则" placeholderTextColor={colors.mutedForeground} style={{ ...inputStyle, flex: 1 }} />
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Pressable onPress={() => { setCatSearch(''); setPicker({ kind: 'cat-target', key: cr.id, type: cr.type }); }} style={{ ...selectBtnStyle, flex: 1 }}>
                          <Text style={{ fontSize: 11, color: cr.targetCode ? colors.foreground : colors.mutedForeground }} numberOfLines={1}>
                            {cr.targetCode ? (dictItems.find((d) => d.code === cr.targetCode)?.label || cr.targetCode) : '选择分类...'}
                          </Text>
                          <ChevronDown size={11} color={colors.mutedForeground} />
                        </Pressable>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                          <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>保存</Text>
                          <Switch value={cr.save} onValueChange={(v: boolean) => updateCr({ save: v })} trackColor={{ true: colors.primary }} style={{ transform: [{ scale: 0.75 }] }} />
                        </View>
                      </View>
                    </View>
                  );
                })}
              </View>
            ))
          )}
        </View>
      )}

      {/* 未识别记录 / 缺转入账户的转账 */}
      {tab === 'unrec' && (
        <View style={{ gap: 8 }}>
          {ownerNames.length > 0 && (
            <View style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', color: unresolvedOwnerCount > 0 ? colors.warning : colors.income }}>
                  归属人映射 ({ownerNames.length})
                </Text>
                <Text style={{ fontSize: 10, color: colors.mutedForeground, flex: 1 }}>账单归属人名称 → 账本成员</Text>
              </View>
              {ownerNames.map((name) => {
                const value = ownerSelectValue(name);
                const memberName = ownerMembers.find((m) => m.id === value)?.name
                  ?? (value === '__default__' ? '默认归属人' : null);
                return (
                  <View key={name} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 11, fontWeight: '600', minWidth: 64 }} numberOfLines={1}>{name}</Text>
                    <Pressable onPress={() => setPicker({ kind: 'owner-map', key: name })} style={{ ...selectBtnStyle, flex: 1 }}>
                      <Text style={{ fontSize: 10.5, color: value ? colors.foreground : colors.mutedForeground }} numberOfLines={1}>
                        {memberName ?? '选择归属人'}
                      </Text>
                      <ChevronDown size={10} color={colors.mutedForeground} />
                    </Pressable>
                    {value === '__default__' ? (
                      <Text style={{ fontSize: 9.5, color: colors.mutedForeground }}>默认</Text>
                    ) : value ? (
                      <CheckCircle2 size={12} color={colors.income} />
                    ) : (
                      <Text style={{ fontSize: 9.5, color: colors.warning }}>未设置</Text>
                    )}
                  </View>
                );
              })}
            </View>
          )}
          {missingToTransfers.length > 0 && (
            <View style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', color: colors.warning }}>转账缺少转入账户 ({missingToTransfers.length})</Text>
                <View style={{ flex: 1 }} />
                <Pressable onPress={() => setPicker({ kind: 'transfer-toacct', key: '__all__' })} style={{ ...selectBtnStyle, flex: 0, paddingHorizontal: 10 }}>
                  <Text style={{ fontSize: 10.5 }}>批量设置转入账户</Text>
                </Pressable>
              </View>
              {missingToTransfers.map((r) => {
                const t = transferRes[r.rowIndex];
                const resolved = isTransferDraftResolved(t);
                const toAccount = t?.kind === 'existing' ? accounts.find((x) => x.id === t.accountId) : undefined;
                const toLabel = t?.kind === 'existing'
                  ? (toAccount ? `转入 → ${accountLabel(toAccount, multiOwnerAccounts)}` : '转入 → 已选账户')
                  : t?.kind === 'new'
                    ? (t.name.trim() ? `转入 → 新建：${t.name.trim()}` : '转入账户（新建）')
                    : '选择转入账户';
                const newTypeLabel = t?.kind === 'new' ? (ACCOUNT_TYPE_LABELS as Record<string, string>)[t.type] || t.type : '账户类型';
                return (
                  <View key={r.rowIndex} style={{ borderRadius: 10, borderWidth: 1, padding: 10, gap: 7, borderColor: resolved ? alpha(colors.income, 0.3) : colors.warning, backgroundColor: resolved ? alpha(colors.income, 0.05) : alpha(colors.warning, 0.08) }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text style={{ fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{(r.amount ?? 0).toFixed(2)}</Text>
                      <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>{formatLocalMinute(r.date)}</Text>
                      <View style={{ flex: 1 }} />
                      {resolved ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(colors.income, 0.15) }}>
                          <CheckCircle2 size={10} color={colors.income} />
                          <Text style={{ fontSize: 9.5, fontWeight: '600', color: colors.income }}>已设置</Text>
                        </View>
                      ) : (
                        <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(colors.warning, 0.18) }}>
                          <Text style={{ fontSize: 9.5, fontWeight: '600', color: colors.warning }}>未设置</Text>
                        </View>
                      )}
                    </View>
                    <Text style={{ fontSize: 10.5, color: colors.mutedForeground }} numberOfLines={1}>
                      {[r.accountName, r.payer, r.remark].filter(Boolean).join(' · ') || '—'}
                    </Text>
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      <Pressable onPress={() => setPicker({ kind: 'transfer-toacct', key: String(r.rowIndex) })} style={selectBtnStyle}>
                        <Text style={{ fontSize: 10.5, color: t ? colors.foreground : colors.mutedForeground }} numberOfLines={1}>{toLabel}</Text>
                        <ChevronDown size={10} color={colors.mutedForeground} />
                      </Pressable>
                      {t?.kind === 'new' && (
                        <Pressable onPress={() => setPicker({ kind: 'transfer-toacct-type', key: String(r.rowIndex) })} style={{ ...selectBtnStyle, flex: 0.8 }}>
                          <Text style={{ fontSize: 10.5 }} numberOfLines={1}>{newTypeLabel}</Text>
                          <ChevronDown size={10} color={colors.mutedForeground} />
                        </Pressable>
                      )}
                    </View>
                    {t?.kind === 'new' && (
                      <TextInput
                        value={t.name}
                        onChangeText={(v) => setTransferRes((prev) => ({ ...prev, [r.rowIndex]: { ...t, name: v } }))}
                        placeholder="新转入账户名称"
                        placeholderTextColor={colors.mutedForeground}
                        style={inputStyle}
                      />
                    )}
                  </View>
                );
              })}
            </View>
          )}
          {progress.willSkip > 0 ? (
            <Pressable
              onPress={() => setAgreeSkipUnrecognized((v) => !v)}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
            >
              <View
                style={{
                  width: 15,
                  height: 15,
                  borderRadius: 4,
                  borderWidth: 1,
                  borderColor: agreeSkipUnrecognized ? colors.primary : colors.border,
                  backgroundColor: agreeSkipUnrecognized ? colors.primary : 'transparent',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                {agreeSkipUnrecognized ? <CheckCircle2 size={10} color={colors.primaryForeground} /> : null}
              </View>
              <Text style={{ fontSize: 10.5 }}>同意跳过未设置的 {progress.willSkip} 条记录</Text>
            </Pressable>
          ) : null}
          {unrec.length === 0 ? (
            <Text style={{ fontSize: 11.5, color: colors.mutedForeground }}>无未识别记录</Text>
          ) : (
            unrec.map((r) => {
              // 有效决议:未手选账户的行已按上方账户映射带入默认值
              const res = effectiveUnrecRes[r.rowIndex] ?? { type: '', accountId: '', categoryCode: '', toAccountId: '' };
              // 转账还要有转入账户才算设置完成(否则该行会被跳过)
              const resolved = !!res.type && !!res.accountId && (res.type !== 'TRANSFER' || !!res.toAccountId);
              const isTransfer = res.type === 'TRANSFER';
              const typeLabel = IMPORT_TYPE_LABELS[res.type] ?? '类型';
              // 账户引用可能是 id(已有账户),也可能是本次将新建账户的目标名
              const fromAccount = accounts.find((x) => x.id === res.accountId);
              const fromIsPending = !!res.accountId && !fromAccount && pendingAccountNames.includes(res.accountId);
              const fromLabel = fromAccount
                ? accountLabel(fromAccount, multiOwnerAccounts)
                : fromIsPending ? `新建：${res.accountId}` : isTransfer ? '转出账户' : '账户';
              const toAccount = accounts.find((x) => x.id === res.toAccountId);
              const toIsPending = !!res.toAccountId && !toAccount && pendingAccountNames.includes(res.toAccountId);
              const toLabel = toAccount
                ? `转入 → ${accountLabel(toAccount, multiOwnerAccounts)}`
                : toIsPending ? `转入 → 新建：${res.toAccountId}` : '转入账户';
              const catLabel = dictItems.find((d) => d.code === res.categoryCode)?.label ?? '分类';
              // 一个选择器按钮(kind 决定打开哪个 sheet)
              const pickBtn = (kind: 'unrec-type' | 'unrec-acct' | 'unrec-toacct' | 'unrec-cat', label: string, filled: boolean) => (
                <Pressable onPress={() => setPicker({ kind, key: String(r.rowIndex) })} style={{ ...selectBtnStyle, flex: 1 }}>
                  <Text style={{ fontSize: 10.5, color: filled ? colors.foreground : colors.mutedForeground }} numberOfLines={1}>{label}</Text>
                  <ChevronDown size={10} color={colors.mutedForeground} />
                </Pressable>
              );
              return (
                <View key={r.rowIndex} style={{ borderRadius: 10, borderWidth: 1, padding: 10, gap: 7, borderColor: resolved ? alpha(colors.income, 0.3) : colors.warning, backgroundColor: resolved ? alpha(colors.income, 0.05) : alpha(colors.warning, 0.08) }}>
                  {/* 第一行:金额 + 本地时间 + 状态徽标;第二行:账户/交易方/备注(原来全挤一行会被裁) */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 13, fontWeight: '700', fontVariant: ['tabular-nums'] }}>{(r.amount ?? 0).toFixed(2)}</Text>
                    <Text style={{ fontSize: 10.5, color: colors.mutedForeground }}>{formatLocalMinute(r.date)}</Text>
                    <View style={{ flex: 1 }} />
                    {resolved ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(colors.income, 0.15) }}>
                        <CheckCircle2 size={10} color={colors.income} />
                        <Text style={{ fontSize: 9.5, fontWeight: '600', color: colors.income }}>已设置</Text>
                      </View>
                    ) : (
                      <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(colors.warning, 0.18) }}>
                        <Text style={{ fontSize: 9.5, fontWeight: '600', color: colors.warning }}>未设置</Text>
                      </View>
                    )}
                  </View>
                  <Text style={{ fontSize: 10.5, color: colors.mutedForeground }} numberOfLines={1}>
                    {[r.accountName, r.payer, r.remark].filter(Boolean).join(' · ') || '—'}
                  </Text>
                  {/* 选择器顺序:类型 → 转出账户 → 转入账户 → 分类;转账共 4 项,拆两行避免挤成一团 */}
                  {isTransfer ? (
                    <>
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        {pickBtn('unrec-type', typeLabel, !!res.type)}
                        {pickBtn('unrec-acct', fromLabel, !!res.accountId)}
                      </View>
                      <View style={{ flexDirection: 'row', gap: 6 }}>
                        {pickBtn('unrec-toacct', toLabel, !!res.toAccountId)}
                        {pickBtn('unrec-cat', catLabel, !!res.categoryCode)}
                      </View>
                    </>
                  ) : (
                    <View style={{ flexDirection: 'row', gap: 6 }}>
                      {pickBtn('unrec-type', typeLabel, !!res.type)}
                      {pickBtn('unrec-acct', fromLabel, !!res.accountId)}
                      {pickBtn('unrec-cat', catLabel, !!res.categoryCode)}
                    </View>
                  )}
                  {/* 账户没有可选项(无已有账户、无将新建账户):提示去上方账户映射配置 */}
                  {unrecAccountOptions.length === 0 ? (
                    <Text style={{ fontSize: 10, color: colors.warning }}>
                      请先在上方账户映射中为「{r.accountName || '该账户'}」配置账户
                    </Text>
                  ) : null}
                </View>
              );
            })
          )}
        </View>
      )}

      {/* 操作栏 */}
      {confirmError ? (
        <View style={{ borderRadius: 8, borderWidth: 1, borderColor: alpha(colors.expense, 0.4), backgroundColor: alpha(colors.expense, 0.08), padding: 8 }}>
          <Text style={{ fontSize: 11, color: colors.expense }}>{confirmError}</Text>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Pressable
          onPress={handleConfirm}
          disabled={showSubmitted}
          style={{ flex: 1.6, borderRadius: 10, paddingVertical: 9, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 6, backgroundColor: colors.primary, opacity: showSubmitted ? 0.6 : 1 }}
        >
          {showSubmitted && <ActivityIndicator size="small" color={colors.primaryForeground} />}
          <Text style={{ fontSize: 12.5, fontWeight: '600', color: colors.primaryForeground }}>{showSubmitted ? '提交中...' : '确认无误，继续导入'}</Text>
        </Pressable>
        {/* 取消:与确认同为这张卡的决定(web ImportPreviewInteractive 同款) */}
        <Pressable
          onPress={handleCancel}
          disabled={showSubmitted}
          style={{ flex: 1, borderRadius: 10, paddingVertical: 9, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, opacity: showSubmitted ? 0.6 : 1 }}
        >
          <Text style={{ fontSize: 12.5, color: colors.foreground }}>取消</Text>
        </Pressable>
      </View>

      {/* 底部选择弹窗:必须用 RN Modal —— FormSheet 是相对**父容器**的覆盖层,
          挂在卡片里只占卡片宽度(长账户名被截断、背景卡片还会透出来)。
          嵌套在卡片内的弹窗一律走这个模式(与 TagPicker / OptionModal 一致)。 */}
      <Modal
        visible={picker !== null}
        transparent
        animationType="none"
        statusBarTranslucent
        navigationBarTranslucent
        onRequestClose={() => setPicker(null)}
      >
        <KeyboardAvoidingView style={{ flex: 1, justifyContent: 'flex-end' }} behavior="padding">
          <Animated.View entering={FadeIn.duration(180)} style={StyleSheet.absoluteFill}>
            <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' }} onPress={() => setPicker(null)} />
          </Animated.View>
          <Animated.View
            entering={FadeInDown.duration(motion.duration.base).easing(motion.easing)}
            style={[
              sheetShadow(palette),
              {
                backgroundColor: colors.card,
                borderTopLeftRadius: palette.radius.sheet,
                borderTopRightRadius: palette.radius.sheet,
                paddingHorizontal: 20,
                paddingTop: 10,
                paddingBottom: Math.max(insets.bottom + 12, 24),
                maxHeight: '72%',
              },
            ]}
          >
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: colors.muted, alignSelf: 'center', marginBottom: 10 }} />
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
              <Text style={{ flex: 1, fontSize: 15, fontWeight: '700' }}>{pickerTitle}</Text>
              <Pressable onPress={() => setPicker(null)} hitSlop={10} style={{ padding: 4 }}>
                <X size={18} color={colors.mutedForeground} />
              </Pressable>
            </View>

            <View style={{ maxHeight: 420 }}>
              {/* 目标分类:带搜索 + 分组 */}
              {picker?.kind === 'cat-target' ? (
                <View style={{ gap: 8 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.muted, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7 }}>
                    <Search size={13} color={colors.mutedForeground} />
                    <TextInput value={catSearch} onChangeText={setCatSearch} placeholder="搜索分类..." placeholderTextColor={colors.mutedForeground} style={{ flex: 1, fontSize: 12.5, color: colors.foreground, padding: 0 }} />
                  </View>
                  <ScrollView style={{ maxHeight: 340 }} keyboardShouldPersistTaps="handled">
                    {[...groupedDict(picker.type ?? '').entries()].map(([group, items]) => (
                      <View key={group}>
                        <Text style={{ fontSize: 10, color: colors.mutedForeground, paddingHorizontal: 4, paddingVertical: 4, fontWeight: '600' }}>{IMPORT_GROUP_HEADING[group] ?? group}</Text>
                        {items.map((d) => (
                          <Pressable key={d.code} onPress={() => { const p = picker; setCategoryRes((prev) => prev.map((e) => (e.id === p.key ? { ...e, targetCode: d.code } : e))); setPicker(null); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 6, paddingVertical: 12 }}>
                            <CheckCircle2 size={14} color={categoryRes.find((e) => e.id === picker.key)?.targetCode === d.code ? colors.income : 'transparent'} />
                            <Text style={{ fontSize: 14 }}>{d.label}</Text>
                          </Pressable>
                        ))}
                      </View>
                    ))}
                    {filteredDict(picker.type ?? '').length === 0 && (
                      <Text style={{ fontSize: 12, color: colors.mutedForeground, textAlign: 'center', paddingVertical: 16 }}>无匹配结果</Text>
                    )}
                  </ScrollView>
                </View>
              ) : (
                <ScrollView style={{ maxHeight: 340 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
                  {pickerOptions.map((o) => (
                    <Pressable key={o.value} onPress={() => onPickerSelect(o.value)} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 13 }}>
                      <CheckCircle2 size={14} color={pickerValue === o.value ? colors.income : 'transparent'} />
                      <Text style={{ flex: 1, fontSize: 14 }} numberOfLines={2}>{o.label}</Text>
                    </Pressable>
                  ))}
                  {pickerOptions.length === 0 && (
                    <Text style={{ fontSize: 12, color: colors.mutedForeground, textAlign: 'center', paddingVertical: 16 }}>无可选项</Text>
                  )}
                </ScrollView>
              )}
            </View>
          </Animated.View>
        </KeyboardAvoidingView>
      </Modal>
    </View>
  );
}
