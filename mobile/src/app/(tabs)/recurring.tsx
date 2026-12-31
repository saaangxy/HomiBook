import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { ActivityIndicator, Dimensions, FlatList, Keyboard, Pressable, RefreshControl, ScrollView, Switch, TextInput, View } from 'react-native';
import { Plus, ArrowUpRight, ArrowDownRight, ArrowLeftRight, Trash2, FileText, Pencil, History } from 'lucide-react-native';
import { useTheme, alpha } from '@/theme';
import { Screen } from '@/components/Screen';
import { useTabBarInset } from '@/hooks/useTabBarInset';
import { Card } from '@/components/ui/Card';
import { Text } from '@/components/ui/Text';
import { FadeInView } from '@/components/FadeInView';
import { ChipSelect } from '@/components/ui/ChipSelect';
import { DatePicker } from '@/components/ui/DatePicker';
import { RecurringScheduleEditor } from '@/components/ui/RecurringScheduleEditor';
import { TagPicker } from '@/components/ui/TagPicker';
import { FormSheet } from '@/components/chrome/FormSheet';
import { ConfirmSheet } from '@/components/chrome/ConfirmSheet';
import { LoadingState } from '@/components/ui/LoadingState';
import { showToast } from '@/components/chrome/Toast';
import { useUIShell } from '@/components/chrome/chrome';
import {
  createRecurringApi, deleteRecurringApi, fetchRecurring, fetchRecurringExecutionsApi, fetchRepaymentPlanApi, loanPreviewApi,
  retryRecurringExecutionApi, toggleRecurringApi, updateRecurringApi,
} from '@/services/recurring';
import { fetchBudgetTags, fetchRecordTags } from '@/services/records';
import { useRecords } from '@/stores/records';
import { formatMoney, formatMoneyShort } from '@/lib/format';
import type { AccountItem, LoanInterestMethod, LoanPreview, RecordType, RecurringTransaction, RepaymentPlan } from '@/types';
import {
  accountLabel, isMultiOwnerAccounts,
  LOAN_INTEREST_METHOD_LABELS as METHOD_LABELS,
  RECORD_TYPES, RECORD_TYPE_LABELS as TYPE_LABEL, RECURRING_TYPE_LABELS as REC_TYPE_LABELS,
  RECURRING_EXECUTION_STATUS_LABELS, HOLIDAY_POLICY_LABELS,
  describeScheduleRule, inferScheduleRuleFromCron, ruleToCron,
  type RecurringHolidayPolicy, type RecurringScheduleRule,
} from '@homibook/core'
import type { RecurringExecution as CoreRecurringExecution } from '@homibook/core'

const describeRecurringSchedule = (t: RecurringTransaction) => ruleText(t, true);
function ruleText(t: { cron: string; scheduleRule?: RecurringScheduleRule | null; holidayPolicy?: RecurringHolidayPolicy }, withPolicy: boolean) {
  const rule = t.scheduleRule ?? inferScheduleRuleFromCron(t.cron);
  const text = rule ? describeScheduleRule(rule) : `cron(${t.cron})`;
  return withPolicy && t.holidayPolicy && t.holidayPolicy !== 'NONE'
    ? `${text} · ${HOLIDAY_POLICY_LABELS[t.holidayPolicy]}`
    : text;
}



const TYPE_KEYS: RecordType[] = [...RECORD_TYPES];
const TYPE_ICON = { INCOME: ArrowUpRight, EXPENSE: ArrowDownRight, TRANSFER: ArrowLeftRight } as const;
const TYPE_COLOR: Record<RecordType, 'income' | 'expense' | 'transfer'> = { INCOME: 'income', EXPENSE: 'expense', TRANSFER: 'transfer' };

const fmtDateTime = (s?: string | null) => (s ? dayjs(s).format('YYYY/M/D HH:mm:ss') : '-');
/** 列表卡片用的紧凑时间：去掉秒，避免窄屏把「下次执行」挤成两行 */
const fmtScheduleTime = (s?: string | null) => (s ? dayjs(s).format('YYYY/MM/DD HH:mm') : '-');

function omitErrors(errors: Record<string, string>, ...keys: string[]): Record<string, string> {
  let next = errors;
  for (const key of keys) {
    if (next[key]) {
      if (next === errors) next = { ...errors };
      delete next[key];
    }
  }
  return next;
}

/**
 * 贷款列表摘要:总还款(本息合计 = 全部期次月供之和)与剩余本息(未还期次月供之和)。
 * 与还款计划弹窗顶部的口径一致;无计划行(未生成计划)时回退本金口径,避免显示 0。
 */
function loanPlanSummary(t: { loanTotalAmount?: number | null; loanRemainingAmount?: number | null; repaymentPlans?: { totalPayment: number; status: string }[] }) {
  let total = 0;
  let remaining = 0;
  for (const p of t.repaymentPlans ?? []) {
    total += p.totalPayment;
    if (p.status !== 'GENERATED') remaining += p.totalPayment;
  }
  return {
    totalRepay: total || (t.loanTotalAmount ?? 0),
    remainingRepay: total ? remaining : (t.loanRemainingAmount ?? 0),
  };
}

/**
 * 给还款计划行补上「待还利息」= 总利息 − 截至本期的利息累计(最后一期归零)。
 * 贷款预览(全部未还)与已生成计划共用同一算法,保证两处口径一致。
 */
function withInterestLeft<T extends { interest: number }>(list: T[]): (T & { interestLeft: number })[] {
  const total = list.reduce((s, p) => s + p.interest, 0);
  let cum = 0;
  return list.map((p) => {
    cum += p.interest;
    return { ...p, interestLeft: Math.max(0, total - cum) };
  });
}

/** 还款计划表列宽(表头与行共用):表格横向滚动,列给足宽度,金额不再挤压换行 */
const PLAN_COLS = { period: 34, due: 66, total: 64, principal: 62, interest: 62, interestLeft: 66, remaining: 70 } as const;
const PLAN_TABLE_W = Object.values(PLAN_COLS).reduce((s, w) => s + w, 0);

// 固定收支:对齐网页端完整新增/编辑 —— 周期/贷款两种类型、贷款预览与还款计划、全量表单字段
export default function RecurringScreen() {
  const tabBarInset = useTabBarInset();
  const { colors } = useTheme();
  const { currentLedger } = useUIShell();
  const bookId = currentLedger.id;
  // 分类/账户复用 records store
  const { categories: allCategories, accounts: allAccounts, refresh } = useRecords();
  const accounts = useMemo(() => allAccounts.filter((a) => a.status === 'ACTIVE'), [allAccounts]);

  const [items, setItems] = useState<RecurringTransaction[]>([]);

  // 键盘高度:(tabs) 内 FormSheet 的 KeyboardAvoidingView 不生效,编辑表单需手动收缩(同账本管理页方案)
  const winH = useRef(Dimensions.get('window').height).current;
  const [kbH, setKbH] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => setKbH(e.endCoordinates.height));
    const hide = Keyboard.addListener('keyboardDidHide', () => setKbH(0));
    return () => {
      show.remove();
      hide.remove();
    };
  }, []);

  // ── 表单状态 ──
  const [sheet, setSheet] = useState(false);
  const [editing, setEditing] = useState<RecurringTransaction | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState<RecordType>('EXPENSE');
  const [amount, setAmount] = useState('');
  const [accountId, setAccountId] = useState('');
  const [toAccountId, setToAccountId] = useState('');
  const [categoryCode, setCategoryCode] = useState('');
  const [payer, setPayer] = useState('');
  const [remark, setRemark] = useState('');
  const [cron, setCron] = useState('0 0 * * *');
  const [scheduleRule, setScheduleRule] = useState<RecurringScheduleRule>({ kind: 'daily', hour: 0, minute: 0 });
  const [holidayPolicy, setHolidayPolicy] = useState<RecurringHolidayPolicy>('NONE');
  const [recType, setRecType] = useState<'PERIODIC' | 'LOAN'>('PERIODIC');
  const [active, setActive] = useState(true);
  // 贷款字段
  const [loanTotal, setLoanTotal] = useState('');
  const [loanRate, setLoanRate] = useState('');
  const [loanMethod, setLoanMethod] = useState<LoanInterestMethod>('EQUAL_INSTALLMENT');
  const [loanStartDate, setLoanStartDate] = useState('');
  const [loanTermMonths, setLoanTermMonths] = useState('');
  const [loanDay, setLoanDay] = useState(1); // 每月还款日
  const [loanGenerateAll, setLoanGenerateAll] = useState(true); // 全部生成|只生成未还款
  const [tags, setTags] = useState<string[]>(['固定收支']);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // 贷款预览
  const [loanPreview, setLoanPreview] = useState<LoanPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // 执行记录
  const [historyTarget, setHistoryTarget] = useState<RecurringTransaction | null>(null);
  const [historyList, setHistoryList] = useState<CoreRecurringExecution[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [retryingId, setRetryingId] = useState('');

  // 还款计划查看
  const [planTarget, setPlanTarget] = useState<RecurringTransaction | null>(null);
  const [plans, setPlans] = useState<RepaymentPlan[]>([]);
  /** 计划行 + 待还利息(表格与顶部汇总共用同一份计算) */
  const planRows = useMemo(() => withInterestLeft(plans), [plans]);
  /** 已还汇总:status=GENERATED 表示该期已生成流水,即已还 */
  const planPaid = useMemo(() => plans.reduce((acc, p) => {
    if (p.status === 'GENERATED') { acc.principal += p.principal; acc.interest += p.interest; }
    return acc;
  }, { principal: 0, interest: 0 }), [plans]);
  /**
   * 顶部「总额/剩余」按**本息合计**口径(而不是只算本金):
   *   总额 = 全部期次月供之和 = 本金 + 利息;剩余 = 未还期次月供之和。
   * 满足 总额 = 剩余 + 已还本金 + 已还利息。无计划行(未生成计划的老数据)时回退本金口径,避免显示 0。
   */
  const planTotals = useMemo(() => {
    const sum = plans.reduce((acc, p) => ({
      total: acc.total + p.totalPayment,
      remaining: acc.remaining + (p.status === 'GENERATED' ? 0 : p.totalPayment),
    }), { total: 0, remaining: 0 });
    return {
      total: sum.total || (planTarget?.loanTotalAmount ?? 0),
      remaining: sum.total ? sum.remaining : (planTarget?.loanRemainingAmount ?? 0),
    };
  }, [plans, planTarget]);
  /** 正在拉取还款计划的那条(按钮转圈 + 防重复点) */
  const [planLoadingId, setPlanLoadingId] = useState<string | null>(null);
  /** 首屏/切账本的加载态;保存后的静默 reload 不置此态,避免闪 loading */
  const [loading, setLoading] = useState(true);

  // 标签建议(预算标签 + 流水标签)
  useEffect(() => {
    if (!bookId) return;
    Promise.all([fetchBudgetTags(bookId), fetchRecordTags(bookId)]).then(([b, r]) => {
      setTagSuggestions([...new Set([...b, ...r])]);
    }).catch(() => {});
  }, [bookId]);

  const reload = useCallback(async () => {
    if (!bookId) { setLoading(false); return; }
    try {
      setItems(await fetchRecurring(bookId));
    } catch {
      // 失败保留原数据(网络层已统一 toast)
    } finally {
      setLoading(false);
    }
  }, [bookId]);

  // 首次进入/切账本时置 loading(包一层 async:避免在 effect 体内同步 setState)
  useEffect(() => {
    const boot = async () => { setLoading(true); await reload(); };
    void boot();
  }, [reload]);

  const [refreshing, setRefreshing] = useState(false);
  // 下拉刷新:固定收支 + store(分类/账户)
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([fetchRecurring(bookId).then(setItems).catch(() => {}), refresh()]);
    } finally {
      setRefreshing(false);
    }
  }, [bookId, refresh]);

  // 分类选项:按类型过滤(转账用 transfer 字典,缺失时回退为全部)
  const catOptions = useMemo(() => {
    const want = type === 'EXPENSE' ? 'EXPENSE' : type === 'INCOME' ? 'INCOME' : 'TRANSFER';
    let list = allCategories.filter((c) => c.type === want);
    if (list.length === 0) list = allCategories;
    return list.map((c) => ({ value: c.code, label: c.label }));
  }, [allCategories, type]);

  const resetForm = () => {
    setName('');
    setType('EXPENSE');
    setAmount('');
    setAccountId(accounts[0]?.id ?? '');
    setToAccountId(accounts[1]?.id ?? '');
    setCategoryCode('');
    setPayer('');
    setRemark('');
    setCron('0 0 * * *');
    setScheduleRule({ kind: 'daily', hour: 0, minute: 0 });
    setHolidayPolicy('NONE');
    setRecType('PERIODIC');
    setLoanTotal('');
    setLoanRate('');
    setLoanMethod('EQUAL_INSTALLMENT');
    setLoanStartDate('');
    setLoanTermMonths('');
    setLoanDay(1);
    setLoanGenerateAll(true);
    setTags(['固定收支']);
    setActive(true);
    setLoanPreview(null);
    setErrors({});
  };

  const openCreate = () => {
    resetForm();
    setEditing(null);
    setSheet(true);
  };

  const openEdit = (t: RecurringTransaction) => {
    setEditing(t);
    setErrors({});
    setName(t.name ?? '');
    setType(t.type);
    setAmount(t.recurringType !== 'LOAN' && t.amount ? String(t.amount) : '');
    setAccountId(t.accountId);
    setToAccountId(t.toAccountId ?? '');
    setCategoryCode(t.categoryCode ?? '');
    setPayer(t.payer ?? '');
    setRemark(t.remark ?? '');
    setCron(t.cron);
    setScheduleRule(t.scheduleRule ?? inferScheduleRuleFromCron(t.cron) ?? { kind: 'cron', expr: t.cron });
    setHolidayPolicy(t.holidayPolicy ?? 'NONE');
    setRecType(t.recurringType);
    setTags(t.tags?.length ? t.tags : ['固定收支']);
    setActive(t.active);
    if (t.recurringType === 'LOAN') {
      setLoanTotal(t.loanTotalAmount ? String(t.loanTotalAmount) : '');
      setLoanRate(t.loanInterestRate ? String(t.loanInterestRate) : '');
      setLoanMethod(t.loanInterestMethod ?? 'EQUAL_INSTALLMENT');
      setLoanStartDate(t.loanStartDate ? dayjs(t.loanStartDate).format('YYYY-MM-DD') : '');
      setLoanTermMonths(t.loanTermMonths ? String(t.loanTermMonths) : '');
      // 从 cron 解析还款日: 0 0 <day> * *
      setLoanDay(Math.min(31, parseInt(t.cron.split(' ')[2]) || 1));
    }
    setLoanPreview(null);
    setSheet(true);
  };

  // 切换周期/贷款类型时的联动(仅创建模式可切)
  const switchRecType = (t: 'PERIODIC' | 'LOAN') => {
    setRecType(t);
    setLoanPreview(null);
    setErrors({});
    if (t === 'PERIODIC') {
      setLoanTotal(''); setLoanRate(''); setLoanStartDate(''); setLoanTermMonths('');
      setCron('0 0 * * *');
      setScheduleRule({ kind: 'daily', hour: 0, minute: 0 });
      setHolidayPolicy('NONE');
    } else {
      const d = loanStartDate ? dayjs(loanStartDate).date() : 1;
      setLoanDay(d);
      setCron(`0 0 ${d} * *`);
    }
  };

  // 每月还款日 -> cron
  const applyLoanDay = (raw: number) => {
    const d = Math.min(31, Math.max(1, Math.round(raw) || 1));
    setLoanDay(d);
    setCron(`0 0 ${d} * *`);
    setErrors((e) => omitErrors(e, 'loanDay'));
  };

  // 手动计算预览
  const handleLoanPreview = async () => {
    const total = parseFloat(loanTotal);
    const rate = parseFloat(loanRate);
    const months = parseInt(loanTermMonths);
    if (!total || !months || !loanStartDate) return;
    setPreviewLoading(true);
    try {
      const preview = await loanPreviewApi({ total, annualRate: rate || 0, months, startDate: loanStartDate, method: loanMethod });
      setLoanPreview(preview);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '贷款预览失败');
    } finally {
      setPreviewLoading(false);
    }
  };

  // 创建模式下字段变化自动触发预览(debounce 500ms)
  const previewTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (recType !== 'LOAN' || editing) return;
    const total = parseFloat(loanTotal);
    const months = parseInt(loanTermMonths);
    if (!total || !months || !loanStartDate || total <= 0 || months <= 0) {
      setLoanPreview(null);
      return;
    }
    if (previewTimer.current) clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(handleLoanPreview, 500);
    return () => {
      if (previewTimer.current) clearTimeout(previewTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loanTotal, loanRate, loanTermMonths, loanStartDate, loanMethod, recType, editing]);

  // 标签变更:「固定收支」为保护标签,始终保留在首位
  const changeTags = (next: string[]) => setTags(next.includes('固定收支') ? next : ['固定收支', ...next]);

  const toggle = async (t: RecurringTransaction) => {
    await toggleRecurringApi(t.id, !t.active);
    await reload();
  };

  // 删除二次确认(ConfirmSheet 统一替代系统 Alert);先关表单再弹确认(避免叠加)
  const [removing, setRemoving] = useState<RecurringTransaction | null>(null);
  const remove = (t: RecurringTransaction) => {
    setSheet(false);
    setRemoving(t);
  };
  const confirmRemove = async () => {
    const t = removing;
    if (!t) return;
    setRemoving(null);
    await deleteRecurringApi(t.id);
    setEditing(null);
    await reload();
  };

  /**
   * 还款计划:先把数据取回来再弹窗。
   * 期数最多 loanTermMonths 期(可达数百行),先弹窗再等数据会出现「空弹窗 → 数据到达时整块渲染」的卡顿;
   * 期间按钮转圈,失败只 toast 不弹空窗。
   */
  const openPlan = async (t: RecurringTransaction) => {
    if (planLoadingId) return;
    setPlanLoadingId(t.id);
    try {
      const list = await fetchRepaymentPlanApi(t.id);
      setPlans(list);
      setPlanTarget(t);
    } catch {
      showToast('还款计划加载失败，请稍后重试');
    } finally {
      setPlanLoadingId(null);
    }
  };

  const openHistory = async (t: RecurringTransaction) => {
    setHistoryTarget(t);
    setHistoryList([]);
    setHistoryLoading(true);
    try {
      const rows = await fetchRecurringExecutionsApi(t.id, 20);
      setHistoryList(rows);
    } catch (e) {
      showToast(e instanceof Error ? e.message : '执行记录加载失败');
    } finally {
      setHistoryLoading(false);
    }
  };

  const retryExecution = async (exec: CoreRecurringExecution) => {
    if (retryingId) return;
    setRetryingId(exec.id);
    try {
      await retryRecurringExecutionApi(exec.id);
      if (historyTarget) {
        const rows = await fetchRecurringExecutionsApi(historyTarget.id, 20);
        setHistoryList(rows);
      }
      await reload();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '重试失败');
    } finally {
      setRetryingId('');
    }
  };

  const save = async () => {
    const isLoan = recType === 'LOAN';
    const amt = parseFloat(amount);
    const lTotal = parseFloat(loanTotal);
    const lTerm = parseInt(loanTermMonths);
    const nextErrors: Record<string, string> = {};
    if (!name.trim()) nextErrors.name = '请输入名称';
    if (!accountId) nextErrors.account = '请选择账户';
    if (type === 'TRANSFER' && !toAccountId) nextErrors.toAccount = '请选择目标账户';
    if (isLoan && !cron) nextErrors.loanDay = '请设置还款日';
    if (!isLoan && (!amt || amt <= 0)) nextErrors.amount = '请输入有效金额';
    if (isLoan && (!lTotal || !lTerm || !loanStartDate)) nextErrors.loan = '请填写完整的贷款信息';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    setSaving(true);
    try {
      const baseData = {
        name: name.trim(),
        type,
        amount: isLoan ? 0 : amt,
        remark: remark || undefined,
        tags,
        accountId,
        toAccountId: type === 'TRANSFER' ? toAccountId : undefined,
        categoryCode: categoryCode || undefined,
        payer: payer || undefined,
        cron: isLoan ? cron : ruleToCron(scheduleRule),
        recurringType: recType,
        ...(isLoan ? {} : { scheduleRule, holidayPolicy }),
      };
      if (isLoan) {
        const lRate = parseFloat(loanRate);
        if (editing) {
          // 编辑模式:不更新 amount(贷款金额由系统计算);改利率时后端重算未生成期
          const updateData = { ...baseData };
          delete (updateData as { amount?: number }).amount;
          await updateRecurringApi(editing.id, { ...updateData, active, loanInterestRate: lRate || 0 });
        } else {
          await createRecurringApi(bookId, {
            ...baseData,
            loanTotalAmount: lTotal,
            loanInterestRate: lRate || 0,
            loanInterestMethod: loanMethod,
            loanStartDate,
            loanTermMonths: lTerm,
            generateAll: loanGenerateAll,
          });
        }
      } else if (editing) {
        await updateRecurringApi(editing.id, { ...baseData, active });
      } else {
        await createRecurringApi(bookId, baseData);
      }
      setSheet(false);
      setEditing(null);
      resetForm();
      await reload();
    } catch (e) {
      showToast(e instanceof Error ? e.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const opBtn = {
    flexDirection: 'row' as const, alignItems: 'center' as const, gap: 4,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.muted,
  };
  const inputStyle = {
    backgroundColor: colors.elevated, borderWidth: 1, borderColor: colors.border, borderRadius: 14,
    paddingHorizontal: 14, paddingVertical: 11, color: colors.foreground, fontSize: 15,
  };
  const fieldLabel = (t: string) => <Text style={{ fontSize: 12, color: colors.mutedForeground, marginBottom: 6, marginTop: 12 }}>{t}</Text>;
  const errorText = (msg?: string) => (msg ? <Text style={{ fontSize: 11.5, color: colors.expense, marginTop: 4 }}>{msg}</Text> : null);
  // 分段控件(仿网页 inline-flex 按钮)
  const seg = (opts: { key: string; label: string; hintColor?: string }[], cur: string, onPress: (k: string) => void) => (
    <View style={{ flexDirection: 'row', backgroundColor: colors.muted, borderRadius: 10, padding: 3 }}>
      {opts.map((o, i) => {
        const sel = o.key === cur;
        return (
          <Pressable key={o.key} onPress={() => onPress(o.key)} style={[{ flex: 1, paddingVertical: 7, alignItems: 'center', borderRadius: 8 }, i > 0 && { marginLeft: 2 }, { backgroundColor: sel ? colors.card : 'transparent' }]}>
            <Text style={{ fontSize: 13, fontWeight: sel ? '700' : '500', color: sel ? o.hintColor ?? colors.foreground : colors.mutedForeground }}>{o.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );

  const isLoanCreate = recType === 'LOAN' && !editing;

  // 还款计划行(期次/到期日/月供/本金/利息/待还利息/剩余)—— 兼容预览与已生成计划两种数据
  // 列宽见 PLAN_COLS(表格横向滚动,列给足宽度);金额统一走 formatMoneyShort
  const planRow = (p: Pick<RepaymentPlan, 'period' | 'dueDate' | 'totalPayment' | 'principal' | 'interest' | 'remainingPrincipal'> & { interestLeft?: number }) => (
    <View key={`${p.period}-${p.dueDate}`} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
      <Text numberOfLines={1} style={{ width: PLAN_COLS.period, fontSize: 11, color: colors.foreground }}>#{p.period}</Text>
      <Text numberOfLines={1} style={{ width: PLAN_COLS.due, fontSize: 11, color: colors.mutedForeground }}>{dayjs(p.dueDate).format('YYYY-MM-DD')}</Text>
      <Text numberOfLines={1} style={{ width: PLAN_COLS.total, fontSize: 11, color: colors.foreground, textAlign: 'right' }}>{formatMoneyShort(p.totalPayment)}</Text>
      <Text numberOfLines={1} style={{ width: PLAN_COLS.principal, fontSize: 11, color: colors.primary, textAlign: 'right' }}>{formatMoneyShort(p.principal)}</Text>
      <Text numberOfLines={1} style={{ width: PLAN_COLS.interest, fontSize: 11, color: colors.expense, textAlign: 'right' }}>{formatMoneyShort(p.interest)}</Text>
      <Text numberOfLines={1} style={{ width: PLAN_COLS.interestLeft, fontSize: 11, color: colors.expense, textAlign: 'right' }}>{formatMoneyShort(p.interestLeft ?? 0)}</Text>
      <Text numberOfLines={1} style={{ width: PLAN_COLS.remaining, fontSize: 11, color: colors.mutedForeground, textAlign: 'right' }}>{formatMoneyShort(p.remainingPrincipal)}</Text>
    </View>
  );

  return (
    <Screen>
      <View style={{ flex: 1, paddingHorizontal: 20, paddingTop: 8 }}>
        {/* 标题栏 */}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <Text style={{ fontSize: 20, fontWeight: '700' }}>固定收支</Text>
          <Pressable onPress={openCreate} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
            <Plus size={18} color={colors.primary} />
          </Pressable>
        </View>

        <ScrollView contentContainerStyle={{ paddingBottom: 40 + tabBarInset }} showsVerticalScrollIndicator={false} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}>
          {loading ? (
            <LoadingState />
          ) : items.length === 0 ? (
            <Card className="items-center py-12">
              <Text style={{ fontSize: 30, marginBottom: 6 }}>🔁</Text>
              <Text variant="muted">暂无固定收支</Text>
            </Card>
          ) : (
            items.map((t, i) => {
              const Icon = TYPE_ICON[t.type];
              const color = colors[TYPE_COLOR[t.type]];
              // 贷款摘要(总还款/剩余本息):仅 LOAN 时计算(非贷款是空数组循环,开销可忽略)
              const loanSum = t.recurringType === 'LOAN' ? loanPlanSummary(t) : null;
              return (
                <FadeInView key={t.id} index={i}>
                  <Card className="px-5 py-4 mb-3" onPress={() => openEdit(t)}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                      <View style={{ width: 44, height: 44, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(color, 0.12) }}>
                        <Icon size={20} color={color} />
                      </View>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <Text style={{ fontSize: 15, fontWeight: '600' }}>{t.name}</Text>
                          <View style={{ paddingHorizontal: 7, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(color, 0.12) }}>
                            <Text style={{ fontSize: 10, color, fontWeight: '600' }}>{TYPE_LABEL[t.type]}</Text>
                          </View>
                          <Text variant="muted" style={{ fontSize: 10 }}>{REC_TYPE_LABELS[t.recurringType]}</Text>
                        </View>
                        <Text variant="muted" style={{ fontSize: 12, marginTop: 2 }} numberOfLines={1}>
                          {t.type === 'TRANSFER'
                            ? `${t.accountName || '-'} → ${t.toAccountName || '-'}`
                            : `${t.categoryCode || '未分类'} · ${t.accountName || '-'}`}
                        </Text>
                        <Text variant="muted" style={{ fontSize: 11, marginTop: 1 }} numberOfLines={2}>
                          {describeRecurringSchedule(t)}{t.nextGenerateAt ? ` · 下次 ${fmtScheduleTime(t.nextGenerateAt)}` : ''}
                        </Text>
                      </View>
                      {t.recurringType !== 'LOAN' && (
                        <Text style={{ fontSize: 16, fontWeight: '700', fontVariant: ['tabular-nums'], color }} numberOfLines={1}>
                          {t.type === 'INCOME' ? '+' : '-'}{formatMoney(t.amount)}
                        </Text>
                      )}
                    </View>
                    {loanSum && !!t.loanTotalAmount && (
                      <View style={{ marginTop: 8, gap: 2 }}>
                        <Text variant="muted" style={{ fontSize: 11 }}>
                          贷款总额 {formatMoney(t.loanTotalAmount)} · 总还款 {formatMoney(loanSum.totalRepay)}
                        </Text>
                        <Text variant="muted" style={{ fontSize: 11 }}>
                          利率 {t.loanInterestRate ?? 0}% · 剩余(本息) {formatMoney(loanSum.remainingRepay)} · {t.loanTermMonths}期
                        </Text>
                      </View>
                    )}
                    <View style={{ marginTop: 10, gap: 8 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                        <Switch value={t.active} onValueChange={() => toggle(t)} trackColor={{ true: colors.primary }} thumbColor="#fff" />
                        <Text style={{ fontSize: 12, marginLeft: 6, color: t.active ? colors.primary : colors.mutedForeground, fontWeight: '500' }}>{t.active ? '已启用' : '已停用'}</Text>
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {t.recurringType === 'LOAN' && (
                          <Pressable onPress={() => openPlan(t)} style={opBtn} disabled={planLoadingId === t.id}>
                            {planLoadingId === t.id
                              ? <ActivityIndicator size="small" color={colors.foreground} />
                              : <FileText size={13} color={colors.foreground} />}
                            <Text style={{ fontSize: 12, color: colors.foreground }}>还款计划</Text>
                          </Pressable>
                        )}
                        <Pressable onPress={() => void openHistory(t)} style={opBtn}>
                          <History size={13} color={colors.foreground} />
                          <Text style={{ fontSize: 12, color: colors.foreground }}>执行记录</Text>
                        </Pressable>
                        <Pressable onPress={() => openEdit(t)} style={opBtn}>
                          <Pencil size={13} color={colors.foreground} />
                          <Text style={{ fontSize: 12, color: colors.foreground }}>编辑</Text>
                        </Pressable>
                        <Pressable onPress={() => remove(t)} style={opBtn}>
                          <Trash2 size={13} color={colors.expense} />
                          <Text style={{ fontSize: 12, color: colors.expense }}>删除</Text>
                        </Pressable>
                      </View>
                    </View>
                  </Card>
                </FadeInView>
              );
            })
          )}
        </ScrollView>
      </View>

      {/* 新增/编辑 */}
      <FormSheet visible={sheet} title={editing ? '编辑固定收支' : '新增固定收支'} onClose={() => { setSheet(false); setEditing(null); }} onSave={save} saveLabel={editing ? '保存' : '创建'} saveLoading={saving}>
        <ScrollView keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false} style={{ maxHeight: Math.min(460, winH - 260 - kbH) }}>
          {/* 固定收支类型(仅创建可选) */}
          {!editing ? (
            <>
              {fieldLabel('固定收支类型')}
              {seg([{ key: 'PERIODIC', label: '周期' }, { key: 'LOAN', label: '贷款' }], recType, (k) => switchRecType(k as 'PERIODIC' | 'LOAN'))}
            </>
          ) : (
            <Text variant="muted" style={{ fontSize: 12, marginTop: 4 }}>类型:{REC_TYPE_LABELS[recType]}{recType === 'LOAN' ? '(金额由系统按期生成)' : ''}</Text>
          )}

          {fieldLabel('名称')}
          <TextInput value={name} onChangeText={(v) => { setName(v); setErrors((e) => omitErrors(e, 'name')); }} placeholder="如 每月房租" placeholderTextColor={colors.mutedForeground} style={inputStyle} />
          {errorText(errors.name)}

          {/* 启用开关(编辑模式) */}
          {editing && (
            <>
              {fieldLabel('启用状态')}
              {seg([
                { key: 'on', label: '启用', hintColor: colors.income },
                { key: 'off', label: '停用', hintColor: colors.mutedForeground },
              ], active ? 'on' : 'off', (k) => setActive(k === 'on'))}
            </>
          )}

          {/* 类型 + 金额(贷款隐藏金额区块) */}
          {recType !== 'LOAN' && (
            <>
              {fieldLabel('类型')}
              {seg(TYPE_KEYS.map((tk) => ({ key: tk, label: TYPE_LABEL[tk], hintColor: colors[TYPE_COLOR[tk]] })), type, (k) => { setType(k as RecordType); setCategoryCode(''); setErrors((e) => omitErrors(e, 'toAccount')); })}

              {fieldLabel('金额')}
              <TextInput value={amount} onChangeText={(v) => { setAmount(v); setErrors((e) => omitErrors(e, 'amount')); }} placeholder="0.00" placeholderTextColor={colors.mutedForeground} keyboardType="decimal-pad" style={inputStyle} />
              {errorText(errors.amount)}
            </>
          )}

          {/* 账户 */}
          {fieldLabel(type === 'TRANSFER' ? '源账户' : '账户')}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {accounts.map((a: AccountItem) => {
              const selected = accountId === a.id;
              return (
                <Pressable key={a.id} onPress={() => { setAccountId(a.id); setErrors((e) => omitErrors(e, 'account')); }} style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: selected ? colors.primary : colors.border, backgroundColor: selected ? alpha(colors.primary, 0.1) : colors.muted }}>
                  <Text style={{ fontSize: 12, color: selected ? colors.primary : colors.mutedForeground, fontWeight: selected ? '600' : '400' }}>{accountLabel(a, isMultiOwnerAccounts(accounts))}</Text>
                </Pressable>
              );
            })}
          </View>
          {errorText(errors.account)}

          {/* 目标账户(转账) */}
          {type === 'TRANSFER' && (
            <>
              {fieldLabel('目标账户')}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {accounts.filter((a) => a.id !== accountId).map((a) => {
                  const selected = toAccountId === a.id;
                  return (
                    <Pressable key={a.id} onPress={() => { setToAccountId(a.id); setErrors((e) => omitErrors(e, 'toAccount')); }} style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: selected ? colors.primary : colors.border, backgroundColor: selected ? alpha(colors.primary, 0.1) : colors.muted }}>
                      <Text style={{ fontSize: 12, color: selected ? colors.primary : colors.mutedForeground, fontWeight: selected ? '600' : '400' }}>{accountLabel(a, isMultiOwnerAccounts(accounts))}</Text>
                    </Pressable>
                  );
                })}
              </View>
              {errorText(errors.toAccount)}
            </>
          )}

          {/* 分类 */}
          {fieldLabel('分类')}
          <ChipSelect value={categoryCode} onChange={setCategoryCode} options={catOptions} />

          {/* 交易方 */}
          {fieldLabel('交易方')}
          <TextInput value={payer} onChangeText={setPayer} placeholder="选填" placeholderTextColor={colors.mutedForeground} style={inputStyle} />

          {/* 备注 */}
          {fieldLabel('备注')}
          <TextInput value={remark} onChangeText={setRemark} placeholder="添加备注..." placeholderTextColor={colors.mutedForeground} multiline style={[inputStyle, { minHeight: 60, textAlignVertical: 'top' }]} />

          {/* 标签 */}
          {fieldLabel('标签')}
          <TagPicker value={tags} onChange={changeTags} suggestions={tagSuggestions} />

          {/* 贷款字段(仅创建) */}
          {recType === 'LOAN' && editing && (
            <>
              {fieldLabel('年利率(%)')}
              <TextInput value={loanRate} onChangeText={setLoanRate} keyboardType="decimal-pad" placeholderTextColor={colors.mutedForeground} style={inputStyle} />
              <Text variant="muted" style={{ fontSize: 11, marginTop: 6 }}>
                修改利率将重算未生成期还款计划，已生成的期数与流水保持不变
              </Text>
              {errorText(errors.loan)}
            </>
          )}
          {isLoanCreate && (
            <>
              <View style={{ flexDirection: 'row', marginTop: 4, gap: 10 }}>
                <View style={{ flex: 1 }}>
                  {fieldLabel('贷款总额')}
                  <TextInput value={loanTotal} onChangeText={(v) => { setLoanTotal(v); setLoanPreview(null); setErrors((e) => omitErrors(e, 'loan')); }} keyboardType="decimal-pad" placeholderTextColor={colors.mutedForeground} style={inputStyle} />
                </View>
                <View style={{ flex: 1 }}>
                  {fieldLabel('年利率(%)')}
                  <TextInput value={loanRate} onChangeText={(v) => { setLoanRate(v); setLoanPreview(null); }} keyboardType="decimal-pad" placeholderTextColor={colors.mutedForeground} style={inputStyle} />
                </View>
              </View>

              <View style={{ flexDirection: 'row', marginTop: 4, gap: 10 }}>
                <View style={{ flex: 1 }}>
                  {fieldLabel('计息方式')}
                  <ChipSelect
                    value={loanMethod}
                    onChange={(v) => { setLoanMethod(v as LoanInterestMethod); setLoanPreview(null); }}
                    options={[
                      { value: 'EQUAL_INSTALLMENT', label: '等额本息' },
                      { value: 'EQUAL_PRINCIPAL', label: '等额本金' },
                    ]}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  {fieldLabel('还款期数(月)')}
                  <TextInput value={loanTermMonths} onChangeText={(v) => { setLoanTermMonths(v.replace(/[^0-9]/g, '')); setLoanPreview(null); setErrors((e) => omitErrors(e, 'loan')); }} keyboardType="number-pad" placeholderTextColor={colors.mutedForeground} style={inputStyle} />
                </View>
              </View>

              {fieldLabel('开始日期')}
              <DatePicker
                value={loanStartDate}
                onChange={(v) => {
                  setLoanStartDate(v);
                  setLoanPreview(null);
                  setErrors((e) => omitErrors(e, 'loan'));
                  const d = v ? dayjs(v).date() : 1;
                  setLoanDay(d);
                  setCron(`0 0 ${d} * *`);
                }}
              />

              {/* 生成方式 */}
              {fieldLabel('生成方式')}
              {seg([
                { key: 'all', label: '全部生成' },
                { key: 'pending', label: '只生成未还款' },
              ], loanGenerateAll ? 'all' : 'pending', (k) => { setLoanGenerateAll(k === 'all'); setLoanPreview(null); })}
              <Text variant="muted" style={{ fontSize: 11, marginTop: 6 }}>
                {loanGenerateAll ? '将立即为已到期月份创建流水记录' : '仅从下次还款日开始生成流水'}
              </Text>
              {errorText(errors.loan)}

              {/* 预览结果 */}
              {(previewLoading || loanPreview) && (
                <View style={{ marginTop: 12 }}>
                  {previewLoading && <Text variant="muted" style={{ fontSize: 12 }}>正在计算还款计划...</Text>}
                  {loanPreview && (
                    <>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                        <Text style={{ fontSize: 12, color: colors.foreground }}>月还款额: <Text style={{ fontWeight: '700', color: colors.primary }}>{formatMoney(loanPreview.monthlyPayment)}</Text></Text>
                        <Text style={{ fontSize: 12, color: colors.mutedForeground }}>总还款 {formatMoney(loanPreview.totalPayment)}</Text>
                        <Text style={{ fontSize: 12, color: colors.mutedForeground }}>总利息 {formatMoney(loanPreview.totalInterest)}</Text>
                      </View>
                      {loanGenerateAll && (
                        <Text style={{ fontSize: 11, color: colors.primary, marginTop: 4 }}>
                          将立即生成 {loanPreview.plan.filter((p) => !dayjs(p.dueDate).isAfter(dayjs())).length} 期历史流水
                        </Text>
                      )}
                      {/* 预览表同样横向滚动(列宽见 PLAN_COLS),纵向滚动 nestedScrollEnabled 交给内层 */}
                      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                        <ScrollView showsVerticalScrollIndicator={false} style={{ width: PLAN_TABLE_W, maxHeight: 180 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
                          <View style={{ flexDirection: 'row', paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
                            <Text numberOfLines={1} style={{ width: PLAN_COLS.period, fontSize: 10, color: colors.mutedForeground }}>期次</Text>
                            <Text numberOfLines={1} style={{ width: PLAN_COLS.due, fontSize: 10, color: colors.mutedForeground }}>到期日</Text>
                            <Text numberOfLines={1} style={{ width: PLAN_COLS.total, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>月供</Text>
                            <Text numberOfLines={1} style={{ width: PLAN_COLS.principal, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>本金</Text>
                            <Text numberOfLines={1} style={{ width: PLAN_COLS.interest, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>利息</Text>
                            <Text numberOfLines={1} style={{ width: PLAN_COLS.interestLeft, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>待还利息</Text>
                            <Text numberOfLines={1} style={{ width: PLAN_COLS.remaining, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>剩余</Text>
                          </View>
                          {withInterestLeft(loanPreview.plan).map((p) => planRow(p))}
                        </ScrollView>
                      </ScrollView>
                    </>
                  )}
                </View>
              )}
            </>
          )}

          {/* 触发时间 */}
          {fieldLabel('触发时间')}
          {recType === 'LOAN' ? (
            <>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ fontSize: 14, color: colors.mutedForeground }}>每月</Text>
                <TextInput
                  value={String(loanDay)}
                  onChangeText={(v) => applyLoanDay(parseInt(v) || 1)}
                  keyboardType="number-pad"
                  style={[inputStyle, { width: 70, paddingVertical: 8, textAlign: 'center' }]}
                />
                <Text style={{ fontSize: 14, color: colors.mutedForeground }}>号</Text>
              </View>
              {errorText(errors.loanDay)}
            </>
          ) : (
            <RecurringScheduleEditor
              rule={scheduleRule}
              holidayPolicy={holidayPolicy}
              onChange={setScheduleRule}
              onHolidayPolicyChange={setHolidayPolicy}
            />
          )}

        </ScrollView>
      </FormSheet>

      {/* 执行记录 */}
      <FormSheet visible={!!historyTarget} title={`执行记录 · ${historyTarget?.name ?? ''}`} onClose={() => { setHistoryTarget(null); }}>
        <ScrollView showsVerticalScrollIndicator={false} style={{ maxHeight: Math.min(460, winH - 260 - kbH) }}>
          {historyLoading ? (
            <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 16 }}>加载中...</Text>
          ) : historyList.length === 0 ? (
            <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 16 }}>暂无执行记录</Text>
          ) : historyList.map((exec) => (
            <View key={exec.id} style={{ borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, padding: 10, marginBottom: 8, gap: 4 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                <Text style={{ fontSize: 12, fontWeight: '600' }}>{fmtDateTime(exec.scheduledFor)}</Text>
                <Text style={{ fontSize: 10.5, fontWeight: '600', color: exec.status === 'SUCCESS' ? colors.income : colors.expense }}>
                  {RECURRING_EXECUTION_STATUS_LABELS[exec.status]}
                </Text>
                <Text variant="muted" style={{ fontSize: 10.5 }}>第 {exec.attempt} 次尝试</Text>
                {exec.nextRetryAt ? (
                  <Text variant="muted" style={{ fontSize: 10.5 }}>下次重试 {fmtDateTime(exec.nextRetryAt)}</Text>
                ) : null}
                {exec.status === 'FAILED' && (
                  <Pressable
                    onPress={() => void retryExecution(exec)}
                    disabled={retryingId === exec.id}
                    style={{ marginLeft: 'auto', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 8, backgroundColor: colors.muted, opacity: retryingId === exec.id ? 0.5 : 1 }}
                  >
                    <Text style={{ fontSize: 11, color: colors.foreground }}>
                      {retryingId === exec.id ? '重试中...' : '重试'}
                    </Text>
                  </Pressable>
                )}
              </View>
              {exec.error ? <Text style={{ fontSize: 11.5, color: colors.expense }}>{exec.error}</Text> : null}
              {exec.recordId ? <Text variant="muted" style={{ fontSize: 10.5 }}>已生成流水：{exec.recordId}</Text> : null}
            </View>
          ))}
        </ScrollView>
      </FormSheet>

      {/* 还款计划查看(数据在 openPlan 里已取好)。纵向 FlatList 虚拟化(行数可达数百),外层横向滚动让 7 列都给足宽度;
          顶部汇总固定不随表格横向滚,只有表格左右滑 */}
      <FormSheet visible={!!planTarget} title={`还款计划 · ${planTarget?.name ?? ''}`} onClose={() => setPlanTarget(null)}>
        {planTarget && (
          <View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>总额 <Text style={{ fontWeight: '600', color: colors.foreground }}>{formatMoney(planTotals.total)}</Text></Text>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>剩余 <Text style={{ fontWeight: '600', color: colors.foreground }}>{formatMoney(planTotals.remaining)}</Text></Text>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>已还本金 <Text style={{ fontWeight: '600', color: colors.primary }}>{formatMoney(planPaid.principal)}</Text></Text>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>已还利息 <Text style={{ fontWeight: '600', color: colors.expense }}>{formatMoney(planPaid.interest)}</Text></Text>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>方式 <Text style={{ fontWeight: '600', color: colors.foreground }}>{(METHOD_LABELS as Record<string, string>)[planTarget.loanInterestMethod ?? ''] ?? '-'}</Text></Text>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>利率 <Text style={{ fontWeight: '600', color: colors.foreground }}>{planTarget.loanInterestRate ?? 0}%</Text></Text>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <FlatList
                data={planRows}
                keyExtractor={(p) => `${p.period}-${p.dueDate}`}
                renderItem={({ item }) => planRow(item)}
                style={{ width: PLAN_TABLE_W, maxHeight: 420 }}
                showsVerticalScrollIndicator={false}
                initialNumToRender={12}
                windowSize={7}
                ListHeaderComponent={plans.length > 0 ? (
                  <View style={{ flexDirection: 'row', paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: colors.hairline }}>
                    <Text numberOfLines={1} style={{ width: PLAN_COLS.period, fontSize: 10, color: colors.mutedForeground }}>期次</Text>
                    <Text numberOfLines={1} style={{ width: PLAN_COLS.due, fontSize: 10, color: colors.mutedForeground }}>到期日</Text>
                    <Text numberOfLines={1} style={{ width: PLAN_COLS.total, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>月供</Text>
                    <Text numberOfLines={1} style={{ width: PLAN_COLS.principal, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>本金</Text>
                    <Text numberOfLines={1} style={{ width: PLAN_COLS.interest, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>利息</Text>
                    <Text numberOfLines={1} style={{ width: PLAN_COLS.interestLeft, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>待还利息</Text>
                    <Text numberOfLines={1} style={{ width: PLAN_COLS.remaining, fontSize: 10, color: colors.mutedForeground, textAlign: 'right' }}>剩余</Text>
                  </View>
                ) : null}
                ListEmptyComponent={<Text variant="muted" style={{ textAlign: 'center', paddingVertical: 24, fontSize: 13 }}>暂无还款计划</Text>}
              />
            </ScrollView>
          </View>
        )}
      </FormSheet>

      {/* 删除二次确认 */}
      <ConfirmSheet
        visible={!!removing}
        title="删除固定收支"
        message={`确定要删除「${removing?.name ?? ''}」吗？已生成的流水不会被删除。`}
        onConfirm={confirmRemove}
        onClose={() => setRemoving(null)}
      />
    </Screen>
  );
}
