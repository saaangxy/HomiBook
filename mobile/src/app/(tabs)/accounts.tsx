import { useCallback, useEffect, useState } from 'react';
import dayjs from 'dayjs';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, TextInput, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { Plus, CreditCard, Wallet, MessageCircle, Banknote, TrendingUp, Landmark, Archive, RotateCcw, Trash2, SlidersHorizontal, Pencil } from 'lucide-react-native';
import { useTheme, alpha } from '@/theme';
import { Screen } from '@/components/Screen';
import { useTabBarInset } from '@/hooks/useTabBarInset';
import { Card } from '@/components/ui/Card';
import { Text } from '@/components/ui/Text';
import { FadeInView } from '@/components/FadeInView';
import { FormSheet } from '@/components/chrome/FormSheet';
import { ConfirmSheet } from '@/components/chrome/ConfirmSheet';
import { useUIShell, usePageRefresh } from '@/components/chrome/chrome';
import { LoadingState } from '@/components/ui/LoadingState';
import { showToast } from '@/components/chrome/Toast';
import { createAccountApi, createAdjustmentApi, deleteAccountApi, fetchAccounts, listAdjustmentsApi, updateAccountApi } from '@/services/records';
import type { BalanceAdjustment } from '@/services/records';
import { formatMoney } from '@/lib/format';
import type { AccountItem, AccountType } from '@/types';
import { ACCOUNT_TYPES, ACCOUNT_TYPE_LABELS, isMultiOwnerAccounts } from '@homibook/core'



const FILTERS = ['全部', '活跃', '已归档'] as const;
type Filter = (typeof FILTERS)[number];
const FILTER_STATUS: Record<Filter, 'ACTIVE' | 'ARCHIVED' | null> = {
  全部: null,
  活跃: 'ACTIVE',
  已归档: 'ARCHIVED',
};



const TYPE_ICON: Record<AccountType, typeof CreditCard> = {
  BANK_DEBIT: CreditCard,
  CREDIT_CARD: CreditCard,
  ALIPAY: Wallet,
  WECHAT: MessageCircle,
  CASH: Banknote,
  RECHARGE_CARD: Wallet,
  INVESTMENT: TrendingUp,
  OTHER: Landmark,
};

const TYPE_KEYS: AccountType[] = [...ACCOUNT_TYPES];

// 账户管理:筛选 + 账户卡片列表 + 新建/编辑/归档/删除(对接真实 API)
export default function AccountsScreen() {
  const tabBarInset = useTabBarInset();
  const { colors } = useTheme();
  // 卡片操作按钮统一样式
  const opBtn = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: colors.muted,
  };
  const { currentLedger } = useUIShell();
  const bookId = currentLedger.id;
  // 刷新时机:切到本页时(isFocused)重拉账户余额
  const isFocused = useIsFocused();
  const [accounts, setAccounts] = useState<AccountItem[]>([]);
  const [filter, setFilter] = useState<Filter>('全部');
  /** 首屏加载态:数据回来后置 false;之后的切页/保存刷新都是静默的,不闪 loading */
  const [loading, setLoading] = useState(true);

  const [sheet, setSheet] = useState(false); // 新建
  const [editing, setEditing] = useState<AccountItem | null>(null); // 编辑

  // 表单字段
  const [name, setName] = useState('');
  const [type, setType] = useState<AccountType>('BANK_DEBIT');
  const [initial, setInitial] = useState('');
  const [accountNo, setAccountNo] = useState('');
  const [bankName, setBankName] = useState('');
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!bookId) return; // 无账本时不请求;loading 保持占位,避免误显示「暂无账户」
    try {
      setAccounts(await fetchAccounts(bookId));
    } catch {
      // 失败保留原数据(网络层已统一 toast)
    } finally {
      setLoading(false);
    }
  }, [bookId]);

  useEffect(() => {
    if (!isFocused) return;
    // 内联 async runner:直接在 effect 体里 void load() 会被 react-hooks/set-state-in-effect 追进 useCallback
    const run = async () => { await load(); };
    void run();
  }, [isFocused, load]);

  // 记一笔/编辑保存后由 RecordModal 直接调用:重拉账户余额
  const reloadPage = useCallback(() => { void load(); }, [load]);
  usePageRefresh(reloadPage);

  const [refreshing, setRefreshing] = useState(false);
  // 下拉刷新:重拉账户列表
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  }, [load]);

  const status = FILTER_STATUS[filter];
  const visible = accounts.filter((a) => (status ? a.status === status : true));
  const multiOwnerAccounts = isMultiOwnerAccounts(accounts);

  const clearFormError = (key: string) => {
    setFormErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const resetForm = () => {
    setName('');
    setType('BANK_DEBIT');
    setInitial('');
    setAccountNo('');
    setBankName('');
    setFormErrors({});
  };

  const openCreate = () => {
    resetForm();
    setEditing(null);
    setSheet(true);
  };

  const openEdit = (a: AccountItem) => {
    setName(a.name);
    setType(a.type);
    setAccountNo(a.accountNo ?? '');
    setBankName(a.bankName ?? '');
    setFormErrors({});
    setEditing(a);
    setSheet(true);
  };

  const save = async () => {
    const nextErrors: Record<string, string> = {};
    if (!name) nextErrors.name = '请输入账户名称';
    setFormErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    if (editing) {
      await updateAccountApi(editing.id, {
        name,
        type,
        accountNo: accountNo || undefined,
        bankName: bankName || undefined,
      });
    } else {
      await createAccountApi(bookId, {
        name,
        type,
        initialBalance: parseFloat(initial) || 0,
        accountNo: accountNo || undefined,
        bankName: bankName || undefined,
      });
    }
    if (bookId) fetchAccounts(bookId).then(setAccounts);
    setSheet(false);
    resetForm();
  };

  const toggleArchive = async (a: AccountItem) => {
    await updateAccountApi(a.id, { status: a.status === 'ACTIVE' ? 'ARCHIVED' : 'ACTIVE' });
    if (bookId) fetchAccounts(bookId).then(setAccounts);
    setEditing(null);
    setSheet(false);
  };

  // 删除二次确认(ConfirmSheet 统一替代系统 Alert);先关表单再弹确认(避免叠加)
  const [removing, setRemoving] = useState<AccountItem | null>(null);
  const remove = (a: AccountItem) => {
    setSheet(false);
    setRemoving(a);
  };
  const confirmRemove = async () => {
    const a = removing;
    if (!a) return;
    setRemoving(null);
    try {
      await deleteAccountApi(a.id);
      if (bookId) fetchAccounts(bookId).then(setAccounts);
      setEditing(null);
    } catch (e: any) {
      // 有流水时服务端会拒绝删除,把原因原样提示给用户(不能静默失败)
      showToast(e?.message || '删除账户失败');
    }
  };

  // ── 余额调整 ──
  const [adjusting, setAdjusting] = useState(false);
  const [adjustBalance, setAdjustBalance] = useState('');
  const [adjustRemark, setAdjustRemark] = useState('');
  const [adjustError, setAdjustError] = useState('');
  const openAdjust = (a: AccountItem) => {
    setEditing(a);
    setAdjustBalance(String(a.balance ?? 0));
    setAdjustRemark('');
    setAdjustError('');
    setSheet(false);
    setAdjusting(true);
  };
  const saveAdjust = async () => {
    if (!editing) return;
    const amt = parseFloat(adjustBalance);
    if (isNaN(amt)) {
      setAdjustError('请输入有效金额');
      return;
    }
    setAdjustError('');
    await createAdjustmentApi(editing.id, {
      date: dayjs().format('YYYY-MM-DD'),
      balanceAfter: amt,
      remark: adjustRemark.trim() || undefined,
    });
    if (bookId) fetchAccounts(bookId).then(setAccounts);
    setAdjusting(false);
    setEditing(null);
  };

  // ── 调整历史查看 ──
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyAccount, setHistoryAccount] = useState<AccountItem | null>(null);
  const [adjustments, setAdjustments] = useState<BalanceAdjustment[]>([]);
  /** 正在拉调整记录的那条(按钮转圈 + 防重复点) */
  const [historyLoadingId, setHistoryLoadingId] = useState<string | null>(null);
  /**
   * 调整记录:先把数据取回来再弹窗。
   * 原来是「先弹窗再请求」——弹窗内会先渲染上一条账户的记录(或「暂无」),数据到达后再整块重排。
   */
  const openHistory = async (a: AccountItem) => {
    if (historyLoadingId) return;
    setHistoryLoadingId(a.id);
    try {
      const list = await listAdjustmentsApi(a.id);
      setAdjustments(list);
      setHistoryAccount(a);
      setHistoryOpen(true);
    } catch {
      showToast('调整记录加载失败，请稍后重试');
    } finally {
      setHistoryLoadingId(null);
    }
  };

  const inputStyle = {
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 14,
    paddingHorizontal: 14,
    paddingVertical: 11,
    color: colors.foreground,
    fontSize: 15,
  };
  const labelStyle = { fontSize: 12, color: colors.mutedForeground, marginBottom: 6, marginTop: 12 };
  const errorText = (msg?: string) => (msg ? <Text style={{ fontSize: 11.5, color: colors.expense, marginTop: 4 }}>{msg}</Text> : null);

  return (
    <Screen>
      <View style={{ flex: 1, paddingHorizontal: 20, paddingTop: 8 }}>
        {/* 标题栏 */}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <Text style={{ fontSize: 20, fontWeight: '700' }}>账户管理</Text>
          <Pressable onPress={openCreate} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
            <Plus size={18} color={colors.primary} />
          </Pressable>
        </View>

        {/* 筛选 */}
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
          {FILTERS.map((f) => {
            const active = filter === f;
            return (
              <Pressable
                key={f}
                onPress={() => setFilter(f)}
                style={{ paddingHorizontal: 14, paddingVertical: 6, borderRadius: 999, backgroundColor: active ? colors.primary : colors.muted, borderWidth: 1, borderColor: active ? colors.primary : colors.border }}
              >
                <Text style={{ fontSize: 13, color: active ? '#fff' : colors.foreground, fontWeight: active ? '600' : '400' }}>{f}</Text>
              </Pressable>
            );
          })}
        </View>

        <ScrollView contentContainerStyle={{ paddingBottom: 40 + tabBarInset }} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}>
          {loading ? (
            <LoadingState />
          ) : visible.length === 0 ? (
            <Card className="items-center py-12">
              <Text style={{ fontSize: 30, marginBottom: 6 }}>💳</Text>
              <Text variant="muted">暂无账户</Text>
            </Card>
          ) : (
            visible.map((a, i) => {
              const Icon = TYPE_ICON[a.type];
              const negative = a.balance < 0;
              return (
                <FadeInView key={a.id} index={i}>
                  <Card className="px-5 py-4 mb-3">
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <View style={{ width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: negative ? alpha(colors.expense, 0.1) : alpha(colors.primary, 0.12) }}>
                        <Icon size={20} color={negative ? colors.expense : colors.primary} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 15, fontWeight: '600' }}>{a.name}</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 3, flexWrap: 'wrap' }}>
                          <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: colors.muted }}>
                            <Text style={{ fontSize: 10, color: colors.mutedForeground, fontWeight: '600' }}>{ACCOUNT_TYPE_LABELS[a.type]}</Text>
                          </View>
                          {a.accountNo ? <Text variant="muted" style={{ fontSize: 11 }}>{a.accountNo}</Text> : null}
                          {multiOwnerAccounts && a.ownerName ? <Text variant="muted" style={{ fontSize: 11 }}>{a.ownerName}</Text> : null}
                          {a.status === 'ARCHIVED' ? <Text variant="muted" style={{ fontSize: 11 }}>已归档</Text> : null}
                        </View>
                      </View>
                      <Text style={{ fontSize: 16, fontWeight: '700', fontVariant: ['tabular-nums'], color: negative ? colors.expense : colors.foreground }} numberOfLines={1}>
                        {formatMoney(a.balance)}
                      </Text>
                    </View>
                    {/* 操作按钮(直接置于列表卡片,对齐预算/账本页) */}
                    <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', marginTop: 12, borderTopWidth: 1, borderTopColor: colors.hairline, paddingTop: 10 }}>
                      <Pressable onPress={() => openEdit(a)} style={opBtn}>
                        <Pencil size={13} color={colors.foreground} />
                        <Text style={{ fontSize: 12, color: colors.foreground }}>编辑</Text>
                      </Pressable>
                      <Pressable onPress={() => openAdjust(a)} style={opBtn}>
                        <SlidersHorizontal size={13} color={colors.foreground} />
                        <Text style={{ fontSize: 12, color: colors.foreground }}>调整</Text>
                      </Pressable>
                      <Pressable onPress={() => openHistory(a)} style={opBtn} disabled={historyLoadingId === a.id}>
                        {historyLoadingId === a.id
                          ? <ActivityIndicator size="small" color={colors.foreground} />
                          : <TrendingUp size={13} color={colors.foreground} />}
                        <Text style={{ fontSize: 12, color: colors.foreground }}>记录</Text>
                      </Pressable>
                      <Pressable onPress={() => toggleArchive(a)} style={opBtn}>
                        {a.status === 'ACTIVE' ? <Archive size={13} color={colors.foreground} /> : <RotateCcw size={13} color={colors.foreground} />}
                        <Text style={{ fontSize: 12, color: colors.foreground }}>{a.status === 'ACTIVE' ? '归档' : '恢复'}</Text>
                      </Pressable>
                      <Pressable onPress={() => remove(a)} style={opBtn}>
                        <Trash2 size={13} color={colors.expense} />
                        <Text style={{ fontSize: 12, color: colors.expense }}>删除</Text>
                      </Pressable>
                    </View>
                  </Card>
                </FadeInView>
              );
            })
          )}
        </ScrollView>
      </View>

      {/* 新增/编辑 */}
      <FormSheet visible={sheet} title={editing ? '编辑账户' : '新建账户'} onClose={() => setSheet(false)} onSave={save} saveLabel={editing ? '保存' : '创建'}>
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ maxHeight: 340 }}>
          <Text style={labelStyle}>账户名称</Text>
          <TextInput value={name} onChangeText={(v) => { setName(v); clearFormError('name'); }} placeholder="如 工资卡" placeholderTextColor={colors.mutedForeground} style={inputStyle} />
          {errorText(formErrors.name)}

          <Text style={labelStyle}>类型</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {TYPE_KEYS.map((t) => {
              const active = type === t;
              return (
                <Pressable key={t} onPress={() => setType(t)} style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: active ? colors.primary : colors.border, backgroundColor: active ? alpha(colors.primary, 0.1) : colors.muted }}>
                  <Text style={{ fontSize: 12, color: active ? colors.primary : colors.mutedForeground, fontWeight: active ? '600' : '400' }}>{ACCOUNT_TYPE_LABELS[t]}</Text>
                </Pressable>
              );
            })}
          </View>

          {!editing && (
            <>
              <Text style={labelStyle}>初始余额</Text>
              <TextInput value={initial} onChangeText={setInitial} placeholder="0.00" placeholderTextColor={colors.mutedForeground} keyboardType="decimal-pad" style={inputStyle} />
            </>
          )}

          <Text style={labelStyle}>卡号/账号</Text>
          <TextInput value={accountNo} onChangeText={setAccountNo} placeholder="选填" placeholderTextColor={colors.mutedForeground} style={inputStyle} />

          <Text style={labelStyle}>开户行</Text>
          <TextInput value={bankName} onChangeText={setBankName} placeholder="选填" placeholderTextColor={colors.mutedForeground} style={inputStyle} />
        </ScrollView>
      </FormSheet>

      {/* 余额调整 */}
      <FormSheet visible={adjusting} title="余额调整" onClose={() => { setAdjusting(false); setEditing(null); setAdjustError(''); }} onSave={saveAdjust} saveLabel="确认调整">
        <Text style={labelStyle}>调整后余额</Text>
        <TextInput value={adjustBalance} onChangeText={(v) => { setAdjustBalance(v); if (adjustError) setAdjustError(''); }} placeholder="0.00" placeholderTextColor={colors.mutedForeground} keyboardType="decimal-pad" style={inputStyle} />
        {errorText(adjustError)}
        <Text style={labelStyle}>备注(选填)</Text>
        <TextInput value={adjustRemark} onChangeText={setAdjustRemark} placeholder="如 更正账单" placeholderTextColor={colors.mutedForeground} style={inputStyle} />
      </FormSheet>

      {/* 调整历史 */}
      <FormSheet visible={historyOpen} title={`调整记录 · ${historyAccount?.name ?? ''}`} onClose={() => { setHistoryOpen(false); setHistoryAccount(null); }}>
        <Text variant="muted" style={{ fontSize: 12, marginBottom: 10 }}>当前余额 {historyAccount ? formatMoney(historyAccount.balance) : '-'}</Text>
        {adjustments.length === 0 ? (
          <Text variant="muted" style={{ textAlign: 'center', paddingVertical: 24, fontSize: 13 }}>暂无调整记录</Text>
        ) : (
          adjustments.map((adj) => (
            <View key={adj.id} style={{ paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.hairline, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <View>
                <Text style={{ fontSize: 13, color: colors.foreground }}>调整后 {formatMoney(adj.balanceAfter)}</Text>
                <Text variant="muted" style={{ fontSize: 11, marginTop: 2 }}>{adj.date}{adj.remark ? ` · ${adj.remark}` : ''}</Text>
              </View>
            </View>
          ))
        )}
      </FormSheet>

      {/* 删除二次确认 */}
      <ConfirmSheet
        visible={!!removing}
        title="删除账户"
        message={`确定要删除「${removing?.name ?? ''}」吗？此操作不可恢复。`}
        onConfirm={confirmRemove}
        onClose={() => setRemoving(null)}
      />
    </Screen>
  );
}