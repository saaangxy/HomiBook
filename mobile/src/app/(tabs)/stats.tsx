import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useTheme, alpha, useChartColors, glassCardStyle } from '@/theme';
import { ThemeIcon } from '@/components/ui/ThemeIcon';
import { useIsFocused } from 'expo-router';
import {
  RefreshControl, ScrollView, View, Pressable, ActivityIndicator, FlatList, } from 'react-native';
import { Screen } from '@/components/Screen';
import { useTabBarInset } from '@/hooks/useTabBarInset';
import Animated from 'react-native-reanimated';
import {
  TrendingUp, TrendingDown, Wallet, PieChart as PieIcon, Activity, Search, ChevronLeft, ChevronRight, ChevronDown, Users, X, } from 'lucide-react-native';

import { Text } from '@/components/ui/Text';
import { LoadingState } from '@/components/ui/LoadingState';
import { useAppearStyle } from '@/components/ui/useAppearAnimation';
import { FormSheet } from '@/components/chrome/FormSheet';
import { DatePicker } from '@/components/ui/DatePicker';
import { RecordRow } from '@/components/RecordRow';
import { useRecords } from '@/stores/records';
import { useUIShell, usePageRefresh } from '@/components/chrome/chrome';
import {
  fetchMonthlyTrend, fetchBalanceHistory, fetchAccounts, fetchGroupSummary, fetchCategoryTrend, fetchSummary, fetchRecordsPaged, fetchBookMembers, fetchBudgets, type GroupSummaryItem, type CategoryTrendResult, } from '@/services/records';
import { fetchRecurring } from '@/services/recurring';
import { currentMonthDateRange, fetchPeriodSummary, monthDateRange, yearDateRange } from '@/services/stats';
import { computeRadarMetrics, computeTimeRadar } from '@/lib/financial-health';
import { accountLabel, isMultiOwnerAccounts } from '@homibook/core';


import type { BudgetItem, LedgerMember, RadarMetric, RecordItem, RecordSummary } from '@/types';

import { TripleLineChart, AreaLineChart, MultiLineChart, StackedBarChart, DonutChart, TimeRadar, CW } from '@/components/charts';

// ── Tab 定义:对齐网页端 4 视图 ──
type StatsTab = 'overview' | 'yearly' | 'monthly' | 'free';
const TABS: { key: StatsTab; label: string }[] = [
  { key: 'overview', label: '首页' },
  { key: 'yearly', label: '年度' },
  { key: 'monthly', label: '月度' },
  { key: 'free', label: '自由' },
];

/** 汇总占位值:时间段数据未就绪时不要再回退到全量 summary,否则会短暂显示错误口径的金额 */
const ZERO_SUMMARY: RecordSummary = { income: 0, expense: 0, transfer: 0, netIncome: 0 };

/**
 * 账户余额变化的时间范围。后端 granularity 只支持 daily / monthly:
 * 一年按日会有 365 个点太密,故用月度;短周期用日粒度才看得出变化。
 */
const BALANCE_RANGES = [
  { key: '60d', label: '近60天', days: 59, granularity: 'daily' as const },
  { key: '180d', label: '近半年', days: 179, granularity: 'daily' as const },
  { key: '1y', label: '近一年', days: 364, granularity: 'monthly' as const },
];

// ════════════════════════════════════════
function SummaryCard({ icon: Icon, iconKey, label, value, color }: {
  icon: typeof TrendingUp; iconKey: string; label: string; value: number; color: string;
}) {
  const { colors, palette } = useTheme();
  return (
    <View style={[{ flex: 1, padding: 12, borderRadius: 12, gap: 6, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }, glassCardStyle(palette)]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <View style={{ width: 28, height: 28, borderRadius: 8, backgroundColor: alpha(color, 0.12), alignItems: 'center', justifyContent: 'center' }}>
          <ThemeIcon name={iconKey} fallback={Icon} size={15} color={color} />
        </View>
        <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{label}</Text>
      </View>
      <Text style={{ fontSize: 17, fontWeight: '700', color: colors.foreground }}>¥{value.toLocaleString()}</Text>
    </View>
  );
}

function ChartCard({ title, children }: { title: string; children: React.ReactNode }) {
  const { colors, palette } = useTheme();
  return (
    <View style={[{ backgroundColor: colors.card, borderRadius: 14, padding: 14, borderWidth: 1, borderColor: colors.border, gap: 10, overflow: 'hidden' }, glassCardStyle(palette)]}>
      <Text style={{ fontSize: 15, fontWeight: '600', color: colors.foreground }}>{title}</Text>
      {children}
    </View>
  );
}

// 图表点击后的选中信息块(名称+金额+取消+查看流水)
function SelectionBlock({ label, amount, color, onCancel, onDetail }: {
  label: string; amount: number; color: string; onCancel: () => void; onDetail: () => void;
}) {
  const { colors } = useTheme();
  // 入场动画(共享值驱动,替代 entering —— 见 useAppearAnimation.ts 顶部说明)
  const appearAnim = useAppearStyle({ active: true, offsetY: 8 });
  return (
    <Animated.View style={[{ marginTop: 8, borderRadius: 10, borderWidth: 1, borderColor: alpha(color, 0.4), backgroundColor: alpha(color, 0.08), padding: 10, gap: 8 }, appearAnim]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: color }} />
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground, flex: 1 }} numberOfLines={1}>{label}</Text>
        <Text style={{ fontSize: 14, fontWeight: '700', color }}>{amount.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</Text>
        <Pressable hitSlop={8} onPress={onCancel}>
          <X size={15} color={colors.mutedForeground} />
        </Pressable>
      </View>
      <Pressable onPress={onDetail} style={{ paddingVertical: 8, borderRadius: 8, alignItems: 'center', backgroundColor: colors.primary }}>
        <Text style={{ fontSize: 12.5, fontWeight: '600', color: colors.primaryForeground }}>查看流水</Text>
      </Pressable>
    </Animated.View>
  );
}

// ════════════════════════════════════════
// 主页面
// ════════════════════════════════════════
export default function StatsPage() {
  const tabBarInset = useTabBarInset();
  const { colors, palette } = useTheme();
  const cc = useChartColors();
  const { summary, refresh, accounts } = useRecords();
  // 刷新时机:切到本页时(isFocused)重拉各视图数据
  const isFocused = useIsFocused();
  const { currentLedger } = useUIShell();
  const bookId = currentLedger.id;
  const [tab, setTab] = useState<StatsTab>('overview');
  // 账本成员(归属筛选选项)
  const [members, setMembers] = useState<LedgerMember[]>([]);
  // 成员列表(归属筛选选项)
  useEffect(() => {
    if (!bookId) { setMembers([]); return; }
    fetchBookMembers(bookId).then(setMembers).catch(() => setMembers([]));
  }, [bookId]);
  const activeAccounts = useMemo(() => accounts.filter((a) => a.status === 'ACTIVE'), [accounts]);
  const multiOwnerAccounts = isMultiOwnerAccounts(accounts);
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [month, setMonth] = useState(now.getMonth() + 1);
  const [analysisType, setAnalysisType] = useState<'EXPENSE' | 'INCOME' | 'TRANSFER'>('EXPENSE');
  // 自由筛选
  const [freeDateFrom, setFreeDateFrom] = useState('');
  const [freeDateTo, setFreeDateTo] = useState('');
  const [freeAccountIds, setFreeAccountIds] = useState<string[]>([]);
  const [freeOwnerIds, setFreeOwnerIds] = useState<string[]>([]);
  const [freeSearched, setFreeSearched] = useState(false);
  // 搜索时固化的筛选参数(对齐 web searchParams:修改条件需重新点击搜索)
  const [freeParams, setFreeParams] = useState<{ dateFrom?: string; dateTo?: string; accountId?: string; ownerId?: string }>({});

  // 真实数据:月度趋势 / 资产净值 / 财务健康雷达
  const [trend, setTrend] = useState<{ months: string[]; income: number[]; expense: number[] }>({ months: [], income: [], expense: [] });
  const [netWorth, setNetWorth] = useState<{ dates: string[]; values: number[] }>({ dates: [], values: [] });
  const [balance, setBalance] = useState<{ dates: string[]; series: { name: string; data: number[] }[] }>({ dates: [], series: [] });
  const [radar, setRadar] = useState<RadarMetric[]>([]);
  /** 概览顶部汇总:与首页默认卡片同口径(本月),避免两处「首页」数字对不上 */
  const [overviewSummary, setOverviewSummary] = useState<RecordSummary>(ZERO_SUMMARY);
  // 账户余额变化选中的账户(默认取前 5 个 ACTIVE,之后由用户决定)
  const [balanceAccountIds, setBalanceAccountIds] = useState<string[]>([]);
  const balanceDefaultedRef = useRef(false);
  const [balanceRange, setBalanceRange] = useState<(typeof BALANCE_RANGES)[number]['key']>('60d');
  // 账户选择弹层开关
  const [balancePickerOpen, setBalancePickerOpen] = useState(false);


  /** 概览首屏加载态:只在第一次数据到齐前为 true,之后的切页/记账刷新都是静默更新 */
  const [overviewLoading, setOverviewLoading] = useState(true);

  /**
   * 账户余额变化(近60天,按日):独立于 loadOverview —— 切换选中账户时只重拉这一张图,
   * 不触发整屏 loading(月度趋势/净值/雷达都无需重算)。
   */
  useEffect(() => {
    // 未选账户时不请求(渲染层显示「请选择账户」),避免在 effect 体内同步 setState
    if (!bookId || balanceAccountIds.length === 0) return;
    let cancelled = false;
    const range = BALANCE_RANGES.find((r) => r.key === balanceRange) ?? BALANCE_RANGES[0];
    const nowD = new Date();
    const p2 = (n: number) => String(n).padStart(2, '0');
    const dateTo = `${nowD.getFullYear()}-${p2(nowD.getMonth() + 1)}-${p2(nowD.getDate())}`;
    const startD = new Date(nowD.getFullYear(), nowD.getMonth(), nowD.getDate() - range.days);
    const dateFrom = `${startD.getFullYear()}-${p2(startD.getMonth() + 1)}-${p2(startD.getDate())}`;
    fetchBalanceHistory(bookId, {
      accountIds: balanceAccountIds.join(','), granularity: range.granularity, dateFrom, dateTo,
    }).then((dailyHist) => {
      if (cancelled) return;
      if (dailyHist.length === 0) { setBalance({ dates: [], series: [] }); return; }
      const multiOwner = isMultiOwnerAccounts(accounts);
      setBalance({
        dates: dailyHist[0].balances.map((b) => b.date),
        series: dailyHist.map((a) => {
          const acct = accounts.find((x) => x.id === a.accountId);
          return { name: acct ? accountLabel(acct, multiOwner) : a.accountName, data: a.balances.map((b) => b.balance) };
        }),
      });
    }).catch(() => { /* 忽略:图区自会显示暂无数据 */ });
    return () => { cancelled = true; };
  }, [bookId, balanceAccountIds, accounts, balanceRange]);

  // 概览数据(近12个月口径,对齐 web StatsOverview.load)
  const loadOverview = useCallback(async () => {
    if (!bookId) return;
    const nowD = new Date();
    const p2 = (n: number) => String(n).padStart(2, '0');
    const dateTo = `${nowD.getFullYear()}-${p2(nowD.getMonth() + 1)}-${p2(nowD.getDate())}`;
    const startD = new Date(nowD.getFullYear(), nowD.getMonth() - 11, 1);
    const dateFrom = `${startD.getFullYear()}-${p2(startD.getMonth() + 1)}-01`;
    // (账户余额变化的 dailyFrom 已随逻辑移到下方独立 effect)
    const [trendRes, accountsRes, loans, passive, insurance, monthSum] = await Promise.all([
      fetchMonthlyTrend(bookId, dateFrom, dateTo),
      fetchAccounts(bookId).catch(() => []),
      fetchRecurring(bookId).catch(() => []),
      // 被动收入(投资收益,分红) 与 保费支出(保险) 用于 7 维评分
      fetchSummary(bookId, { type: 'INCOME', categoryCode: '投资收益,分红', dateFrom, dateTo }),
      fetchSummary(bookId, { type: 'EXPENSE', categoryCode: '保险', dateFrom, dateTo }),
      // 顶部汇总与首页「本月」共用统计口径
      fetchPeriodSummary(bookId, currentMonthDateRange()),
    ]);
    setTrend(trendRes);
    setOverviewSummary(monthSum);
    // 资产净值趋势:汇总所有 ACTIVE 账户余额(月度,对齐 web)
    const active = accountsRes.filter((a) => a.status === 'ACTIVE');
    if (active.length > 0) {
      const hist = await fetchBalanceHistory(bookId, { accountIds: active.map((a) => a.id).join(','), granularity: 'monthly', dateFrom, dateTo });
      if (hist.length > 0) {
        const dates = hist[0].balances.map((b) => b.date);
        setNetWorth({ dates, values: dates.map((_, i) => hist.reduce((s, a) => s + (a.balances[i]?.balance ?? 0), 0)) });
      } else {
        setNetWorth({ dates: [], values: [] });
      }
    } else {
      setNetWorth({ dates: [], values: [] });
    }
    // 账户余额变化(近60天)已改由下方独立 effect 按「用户选中的账户」拉取,这里只做首次默认选中
    if (!balanceDefaultedRef.current) {
      balanceDefaultedRef.current = true;
      setBalanceAccountIds(active.slice(0, 5).map((a) => a.id));
    }
    // 财务健康评估(7维)
    setRadar(computeRadarMetrics({
      accounts: accountsRes,
      loans: loans.filter((l) => l.recurringType === 'LOAN' && l.active),
      summary,
      passiveIncome: passive.income,
      insuranceExpense: insurance.expense,
    }));
  }, [bookId, summary]);

  useEffect(() => {
    if (!isFocused) return;
    let cancel = false;
    // 内联 async runner:finally 里撤首屏占位(失败也不会卡 loading),卸载后不再 setState
    const run = async () => {
      try {
        await loadOverview();
      } finally {
        if (!cancel) setOverviewLoading(false);
      }
    };
    void run();
    return () => { cancel = true; };
  }, [isFocused, loadOverview]);

  // ── 时间视图数据(对齐 web StatsTimeView/AnalysisPanel):时间段 + 分组汇总 + 分类趋势 ──
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const range = useMemo(() => {
    if (tab === 'yearly') return yearDateRange(year);
    if (tab === 'monthly') return monthDateRange(year, month);
    return { dateFrom: freeParams.dateFrom ?? '', dateTo: freeParams.dateTo ?? '' };
  }, [tab, year, month, freeParams]);

  const [analysis, setAnalysis] = useState<{ category: GroupSummaryItem[]; owner: GroupSummaryItem[]; account: GroupSummaryItem[] }>({ category: [], owner: [], account: [] });
  const [stacked, setStacked] = useState<CategoryTrendResult>({ periods: [], categories: [] });
  const [rangeSummary, setRangeSummary] = useState<RecordSummary | null>(null);
  const [timeLoading, setTimeLoading] = useState(false);
  const [analysisLoading, setAnalysisLoading] = useState(false);
  const [pieSelected, setPieSelected] = useState<{ groupBy: 'category' | 'ownerId' | 'accountId'; item: GroupSummaryItem } | null>(null);

  /**
   * 饼图/选中块的标签:账户分组的 label 由后端给「账户名」,多归属人账本下同名账户
   * (如各人的「微信」)在环形图里分不开 —— 按 key(账户 id)反查账户补上归属人;其它分组原样返回。
   */
  const pieLabelOf = (groupBy: 'category' | 'ownerId' | 'accountId', d: GroupSummaryItem) => {
    if (groupBy !== 'accountId') return d.label;
    const acc = accounts.find((a) => a.id === d.key);
    return acc ? accountLabel(acc, multiOwnerAccounts) : d.label;
  };
  const [barSelected, setBarSelected] = useState<{ periodIdx: number; catIdx: number } | null>(null);

  const isTimeTab = tab === 'yearly' || tab === 'monthly' || (tab === 'free' && freeSearched);
  // 自由筛选的账户/归属(搜索时固化,仅自由 tab 生效)
  const freeAccountId = tab === 'free' ? freeParams.accountId : undefined;
  const freeOwnerId = tab === 'free' ? freeParams.ownerId : undefined;
  // 时间段财务健康 5 维(真实计算,对齐 web StatsTimeView)
  const [timeRadar, setTimeRadar] = useState<RadarMetric[]>([]);

  // 时间视图主体:分类趋势 + 汇总 + 5维雷达(不随分析面板类型变化)
  const loadTimeView = useCallback(() => {
    if (!bookId || !isTimeTab) return;
    if (tab !== 'free' && (!range.dateFrom || !range.dateTo)) return;
    let cancel = false;
    setTimeLoading(true);
    setBarSelected(null);
    const trendParams = tab === 'yearly'
      ? { granularity: 'monthly' as const, year, dateFrom: range.dateFrom, dateTo: range.dateTo }
      : tab === 'monthly'
        ? { granularity: 'daily' as const, year, month, dateFrom: range.dateFrom, dateTo: range.dateTo }
        : { granularity: 'daily' as const, dateFrom: range.dateFrom, dateTo: range.dateTo };
    Promise.all([
      fetchCategoryTrend(bookId, { type: 'EXPENSE', ...trendParams, accountId: freeAccountId, ownerId: freeOwnerId }),
      fetchPeriodSummary(bookId, { dateFrom: range.dateFrom, dateTo: range.dateTo }, { accountId: freeAccountId, ownerId: freeOwnerId }),
      // 5维雷达数据源:固定预算 / 活跃贷款 / 被动收入(投资收益,分红)
      fetchBudgets(bookId).catch(() => []),
      fetchRecurring(bookId).catch(() => []),
      fetchSummary(bookId, { type: 'INCOME', categoryCode: '投资收益,分红', dateFrom: range.dateFrom, dateTo: range.dateTo, accountId: freeAccountId, ownerId: freeOwnerId }),
    ]).then(([trendRes, sum, budgets, loans, passive]) => {
      if (cancel) return;
      // 过滤全零分类(对齐 web)
      setStacked({ periods: trendRes.periods, categories: trendRes.categories.filter((c) => c.data.some((v) => v > 0)) });
      setRangeSummary(sum);
      // ── 5维雷达(对齐 web fetchBudgetHealth + computeRadar) ──
      const fixed = (budgets as BudgetItem[]).filter((b) => b.type === 'FIXED' && b.month != null);
      const inScope = fixed.filter((b) => {
        if (tab === 'yearly') return b.year === year;
        if (tab === 'monthly') return b.year === year && b.month === month;
        // free:预算所在月与所选范围相交
        if (!range.dateFrom || !range.dateTo) return false;
        const bFrom = `${b.year}-${pad2(b.month!)}-01`;
        const bTo = `${b.year}-${pad2(b.month!)}-${new Date(b.year, b.month!, 0).getDate()}`;
        return bFrom <= range.dateTo && bTo >= range.dateFrom;
      });
      const totalBudgeted = inScope.reduce((s, b) => s + b.amount, 0);
      const totalActual = inScope.reduce((s, b) => s + b.actualAmount, 0);
      const budgetHealth = totalBudgeted === 0 ? 100 : Math.max(0, Math.round((1 - Math.max(0, totalActual - totalBudgeted) / totalBudgeted) * 100));
      const monthlyPayment = loans.filter((l) => l.recurringType === 'LOAN' && l.active).reduce((s, l) => s + (l.amount ?? 0), 0);
      const monthsInPeriod = range.dateFrom && range.dateTo
        ? Math.max(1, (new Date(range.dateTo).getFullYear() - new Date(range.dateFrom).getFullYear()) * 12 + (new Date(range.dateTo).getMonth() - new Date(range.dateFrom).getMonth()) + 1)
        : 1;
      setTimeRadar(computeTimeRadar({ summary: sum, budgetHealth, monthlyPayment, monthsInPeriod, passiveIncome: passive.income }));
    }).finally(() => { if (!cancel) setTimeLoading(false); });
    return () => { cancel = true; };
  }, [bookId, isTimeTab, range.dateFrom, range.dateTo, tab, year, month, freeAccountId, freeOwnerId]);

  useEffect(() => {
    if (!isFocused) return;
    const cleanup = loadTimeView();
    return typeof cleanup === 'function' ? cleanup : undefined;
  }, [isFocused, loadTimeView]); // 切到本页时即时重拉

  // 分析面板:分组汇总随类型/时间段独立刷新(对齐 web AnalysisPanel,不触发整页 loading)
  const loadAnalysis = useCallback(() => {
    if (!bookId || !isTimeTab) return;
    if (tab !== 'free' && (!range.dateFrom || !range.dateTo)) return;
    let cancel = false;
    setPieSelected(null);
    setAnalysisLoading(true);
    Promise.all([
      fetchGroupSummary(bookId, { type: analysisType, groupBy: 'category', dateFrom: range.dateFrom, dateTo: range.dateTo, accountId: freeAccountId, ownerId: freeOwnerId }),
      fetchGroupSummary(bookId, { type: analysisType, groupBy: 'ownerId', dateFrom: range.dateFrom, dateTo: range.dateTo, accountId: freeAccountId, ownerId: freeOwnerId }),
      fetchGroupSummary(bookId, { type: analysisType, groupBy: 'accountId', dateFrom: range.dateFrom, dateTo: range.dateTo, accountId: freeAccountId, ownerId: freeOwnerId }),
    ]).then(([category, owner, account]) => {
      if (cancel) return;
      setAnalysis({ category, owner, account });
    }).finally(() => { if (!cancel) setAnalysisLoading(false); });
    return () => { cancel = true; };
  }, [bookId, isTimeTab, range.dateFrom, range.dateTo, analysisType, freeAccountId, freeOwnerId]);

  useEffect(() => {
    if (!isFocused) return;
    const cleanup = loadAnalysis();
    return typeof cleanup === 'function' ? cleanup : undefined;
  }, [isFocused, loadAnalysis]);

  // 记一笔/编辑保存后由 RecordModal 直接调用:按当前视图重拉数据
  const reloadPage = useCallback(() => {
    loadOverview();
    loadTimeView();
    loadAnalysis();
  }, [loadOverview, loadTimeView, loadAnalysis]);
  usePageRefresh(reloadPage);

  // ── 图表详情弹层:点击「查看流水」后上滑分页加载流水(对齐 web Dialog) ──
  const [detail, setDetail] = useState<{ title: string; params: Record<string, unknown> } | null>(null);
  const [detailRecords, setDetailRecords] = useState<RecordItem[]>([]);
  const [detailTotal, setDetailTotal] = useState(0);
  const [detailPage, setDetailPage] = useState(1);
  const [detailLoading, setDetailLoading] = useState(false);
  const PAGE_SIZE = 20;

  // append=false 重置列表(第1页);append=true 追加(上滑加载更多)
  const loadDetailPage = useCallback(async (page: number, params: Record<string, unknown>, append = false) => {
    setDetailLoading(true);
    try {
      const res = await fetchRecordsPaged(bookId, { page, pageSize: PAGE_SIZE, ...params } as any);
      setDetailRecords((prev) => (append ? [...prev, ...res.records] : res.records));
      setDetailTotal(res.total);
      setDetailPage(page);
    } finally {
      setDetailLoading(false);
    }
  }, [bookId]);

  const openPieDetail = (sel: { groupBy: 'category' | 'ownerId' | 'accountId'; item: GroupSummaryItem }) => {
    const params: Record<string, unknown> = {
      type: analysisType,
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
      // 自由筛选下继承账户/归属(对应 groupBy 时被选中项覆盖,对齐 web)
      ...(tab === 'free' ? { accountId: freeParams.accountId, ownerId: freeParams.ownerId } : {}),
      ...(sel.groupBy === 'category' ? { categoryCode: sel.item.key } : {}),
      ...(sel.groupBy === 'accountId' ? { accountId: sel.item.key } : {}),
      ...(sel.groupBy === 'ownerId' ? { ownerId: sel.item.key } : {}),
    };
    setDetail({ title: pieLabelOf(sel.groupBy, sel.item), params });
    loadDetailPage(1, params);
  };

  const openBarDetail = (sel: { periodIdx: number; catIdx: number }) => {
    const period = stacked.periods[sel.periodIdx];
    const cat = stacked.categories[sel.catIdx];
    if (!period || !cat) return;
    // period 长度7 → 整月;长度10 → 单日(web 同规则)
    const isMonth = period.length === 7;
    const y = Number(period.slice(0, 4));
    const m = Number(period.slice(5, 7));
    const last = new Date(y, m, 0).getDate();
    const params: Record<string, unknown> = {
      type: 'EXPENSE',
      dateFrom: isMonth ? `${period}-01` : period,
      dateTo: isMonth ? `${period}-${last}` : period,
      ...(cat.code ? { categoryCode: cat.code } : {}),
    };
    setDetail({ title: `${period} · ${cat.name}`, params });
    loadDetailPage(1, params);
  };

  const [refreshing, setRefreshing] = useState(false);
  // 下拉刷新:重拉 store + 概览数据(趋势/净值/雷达)
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([refresh(), loadOverview()]);
    } finally {
      setRefreshing(false);
    }
  }, [refresh, loadOverview]);

  const monthlyLabels = useMemo(
    () => trend.months.map((m) => `${Number(m.slice(5, 7))}月`),
    [trend.months],
  );
  const netWorthLabels = useMemo(
    () => netWorth.dates.map((d) => (d.length > 7 ? d.slice(5) : d)),
    [netWorth.dates],
  );
  const balanceLabels = useMemo(
    () => balance.dates.map((d) => (d.length > 7 ? d.slice(5) : d)),
    [balance.dates],
  );
  /** 时间段汇总:只认区间查询结果,未就绪时用 0 占位(不回退全量) */
  const timeSummary = rangeSummary ?? ZERO_SUMMARY;

  // ── 首页(Overview):对齐网页 StatsOverview ──
  const renderOverview = () => {
    // 数据未就绪时不渲染空图表:否则会先画一堆空坐标轴 + ¥0 汇总卡,数据到达后整块重排
    if (overviewLoading) return <LoadingState paddingVertical={90} text="正在加载统计数据..." />;
    return (
    <View style={{ gap: 16 }}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <SummaryCard icon={TrendingUp} iconKey="income" label="本月收入" value={overviewSummary.income} color={cc.income} />
        <SummaryCard icon={TrendingDown} iconKey="expense" label="本月支出" value={overviewSummary.expense} color={cc.expense} />
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <SummaryCard icon={Activity} iconKey="net" label="本月结余" value={overviewSummary.netIncome} color={overviewSummary.netIncome >= 0 ? cc.income : cc.expense} />
        <SummaryCard icon={Wallet} iconKey="transfer" label="本月转账" value={overviewSummary.transfer} color={cc.transfer} />
      </View>

      <ChartCard title="月度收支趋势">
        <TripleLineChart income={trend.income} expense={trend.expense} labels={monthlyLabels} />
      </ChartCard>

      <ChartCard title="资产净值趋势">
        {/* 加高画布:倾斜 x 轴标签需要更大的底部留白 */}
        <AreaLineChart data={netWorth.values} labels={netWorthLabels} color={colors.primary} height={224} />
      </ChartCard>

      <ChartCard title="账户余额变化">
        {/* 时间范围:后端粒度只支持 daily/monthly,短周期按日、一年按月度 */}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {BALANCE_RANGES.map((r) => {
            const on = balanceRange === r.key;
            return (
              <Pressable
                key={r.key}
                onPress={() => setBalanceRange(r.key)}
                style={{
                  paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1,
                  borderColor: on ? colors.primary : colors.border,
                  backgroundColor: on ? alpha(colors.primary, 0.12) : colors.card,
                }}
              >
                <Text style={{ fontSize: 12, color: on ? colors.primary : colors.mutedForeground }}>{r.label}</Text>
              </Pressable>
            );
          })}
        </View>
        {/* 账户名偏长,摊在卡片里很占地方:这里只显示「已选 N 个账户」,具体选哪些在弹层里看 */}
        <Pressable
          onPress={() => setBalancePickerOpen(true)}
          style={{
            alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 4,
            paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1,
            borderColor: colors.border, backgroundColor: colors.muted,
          }}
        >
          <Text style={{ fontSize: 12, color: balanceAccountIds.length > 0 ? colors.foreground : colors.mutedForeground }}>
            {balanceAccountIds.length > 0 ? `已选 ${balanceAccountIds.length} 个账户` : '选择账户'}
          </Text>
          <ChevronDown size={12} color={colors.mutedForeground} />
        </Pressable>
        {balanceAccountIds.length === 0 ? (
          <Text variant="muted" style={{ fontSize: 12, textAlign: 'center', paddingVertical: 40 }}>请选择账户</Text>
        ) : (
          <MultiLineChart series={balance.series} labels={balanceLabels} />
        )}
      </ChartCard>

      <ChartCard title="财务健康评估(7维)">
        <View style={{ alignItems: 'center' }}>
          <TimeRadar metrics={radar} size={Math.min(CW, 300)} />
        </View>
        <View style={{ gap: 6, marginTop: 8 }}>
          {radar.map(m => (
            <View key={m.name} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: m.value >= 80 ? colors.income : m.value >= 50 ? colors.warning : colors.expense }} />
              <Text style={{ fontSize: 12, color: colors.mutedForeground, flex: 1 }}>{m.name}</Text>
              <Text style={{ fontSize: 12, fontWeight: '600', color: colors.foreground }}>{m.value}分</Text>
              <Text style={{ fontSize: 11, color: colors.mutedForeground, flex: 1.2, textAlign: 'right' }}>{m.detail}</Text>
            </View>
          ))}
        </View>
      </ChartCard>
    </View>
    );
  };

  // ── 年度/月度/自由:对齐网页 StatsTimeView ──
  const renderTimeView = (mode: 'yearly' | 'monthly' | 'free') => (
    <View style={{ gap: 16 }}>
      {/* 时间选择器 */}
      {mode === 'yearly' && (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <Pressable onPress={() => setYear(y => y - 1)} style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: colors.muted }}>
            <ChevronLeft size={18} color={colors.foreground} />
          </Pressable>
          <Text style={{ fontSize: 16, fontWeight: '600', color: colors.foreground, minWidth: 80, textAlign: 'center' }}>{year} 年</Text>
          <Pressable onPress={() => setYear(y => y + 1)} style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: colors.muted }}>
            <ChevronRight size={18} color={colors.foreground} />
          </Pressable>
        </View>
      )}
      {mode === 'monthly' && (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
          <Pressable onPress={() => setMonth(m => m > 1 ? m - 1 : 12)} style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: colors.muted }}>
            <ChevronLeft size={18} color={colors.foreground} />
          </Pressable>
          <Pressable onPress={() => setYear(y => y - 1)} style={{ paddingHorizontal: 8, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: colors.muted }}>
            <Text style={{ fontSize: 13, color: colors.foreground }}>‹ {year}</Text>
          </Pressable>
          <Text style={{ fontSize: 16, fontWeight: '600', color: colors.foreground, minWidth: 60, textAlign: 'center' }}>{month} 月</Text>
          <Pressable onPress={() => setYear(y => y + 1)} style={{ paddingHorizontal: 8, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: colors.muted }}>
            <Text style={{ fontSize: 13, color: colors.foreground }}>{year} ›</Text>
          </Pressable>
          <Pressable onPress={() => setMonth(m => m < 12 ? m + 1 : 1)} style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 8, backgroundColor: colors.muted }}>
            <ChevronRight size={18} color={colors.foreground} />
          </Pressable>
        </View>
      )}
      {/* 自由筛选(对齐 web:日期范围 + 账户/成员多选,点搜索后固化查询) */}
      {mode === 'free' && (
        <View style={{ gap: 12 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, color: colors.mutedForeground, marginBottom: 4 }}>开始日期</Text>
              <DatePicker value={freeDateFrom} onChange={(v) => setFreeDateFrom(v.slice(0, 10))} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 11, color: colors.mutedForeground, marginBottom: 4 }}>结束日期</Text>
              <DatePicker value={freeDateTo} onChange={(v) => setFreeDateTo(v.slice(0, 10))} />
            </View>
          </View>
          {/* 账户(可多选,不选=全部) */}
          {activeAccounts.length > 0 && (
            <View>
              <Text style={{ fontSize: 11, color: colors.mutedForeground, marginBottom: 6 }}>账户(可多选,不选=全部)</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {activeAccounts.map((a) => {
                  const active = freeAccountIds.includes(a.id);
                  return (
                    <Pressable
                      key={a.id}
                      onPress={() => setFreeAccountIds((list) => (list.includes(a.id) ? list.filter((x) => x !== a.id) : [...list, a.id]))}
                      style={{
                        paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                        borderColor: active ? colors.primary : colors.border,
                        backgroundColor: active ? alpha(colors.primary, 0.12) : colors.card,
                      }}
                    >
                      <Text style={{ fontSize: 12, color: active ? colors.primary : colors.foreground, fontWeight: active ? '600' : '400' }}>{accountLabel(a, multiOwnerAccounts)}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
          {/* 成员(可多选,不选=全部) */}
          {members.length > 0 && (
            <View>
              <Text style={{ fontSize: 11, color: colors.mutedForeground, marginBottom: 6 }}>成员(可多选,不选=全部)</Text>
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {members.map((m) => {
                  const uid = m.userId || m.id;
                  const active = freeOwnerIds.includes(uid);
                  return (
                    <Pressable
                      key={m.id}
                      onPress={() => setFreeOwnerIds((list) => (list.includes(uid) ? list.filter((x) => x !== uid) : [...list, uid]))}
                      style={{
                        paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                        borderColor: active ? colors.primary : colors.border,
                        backgroundColor: active ? alpha(colors.primary, 0.12) : colors.card,
                      }}
                    >
                      <Text style={{ fontSize: 12, color: active ? colors.primary : colors.foreground, fontWeight: active ? '600' : '400' }}>{m.nickname}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
          <Pressable
            onPress={() => {
              setFreeParams({
                dateFrom: freeDateFrom || undefined,
                dateTo: freeDateTo || undefined,
                accountId: freeAccountIds.length ? freeAccountIds.join(',') : undefined,
                ownerId: freeOwnerIds.length ? freeOwnerIds.join(',') : undefined,
              });
              setFreeSearched(true);
            }}
            style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 10, borderRadius: 10, backgroundColor: colors.primary }}
          >
            <Search size={16} color={colors.primaryForeground} />
            <Text style={{ color: colors.primaryForeground, fontWeight: '600', fontSize: 14 }}>搜索</Text>
          </Pressable>
        </View>
      )}

      {/* 自由筛选未搜索提示 */}
      {mode === 'free' && !freeSearched ? (
        <ChartCard title="提示">
          <View style={{ alignItems: 'center', paddingVertical: 20 }}>
            <Search size={32} color={colors.mutedForeground} />
            <Text style={{ fontSize: 14, color: colors.mutedForeground, marginTop: 8 }}>设置筛选条件后点击搜索</Text>
          </View>
        </ChartCard>
      ) : (
        <>
          {/* 汇总卡片(时间段) */}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <SummaryCard icon={TrendingUp} iconKey="income" label="总收入" value={timeSummary.income} color={cc.income} />
            <SummaryCard icon={TrendingDown} iconKey="expense" label="总支出" value={timeSummary.expense} color={cc.expense} />
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <SummaryCard icon={Activity} iconKey="net" label="净收入" value={timeSummary.netIncome} color={timeSummary.netIncome >= 0 ? cc.income : cc.expense} />
            <SummaryCard icon={Wallet} iconKey="transfer" label="转账总额" value={timeSummary.transfer} color={cc.transfer} />
          </View>

          {timeLoading ? (
            <View style={{ paddingVertical: 40, alignItems: 'center' }}>
              <ActivityIndicator size="large" color={colors.primary} />
            </View>
          ) : (
            <>
          {/* 5维雷达(时间段真实计算) */}
          <ChartCard title="财务健康评估(5维)">
            <View style={{ alignItems: 'center' }}>
              <TimeRadar metrics={timeRadar} size={Math.min(CW, 260)} />
            </View>
            <View style={{ gap: 6, marginTop: 8 }}>
              {timeRadar.map(m => (
                <View key={m.name} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: m.value >= 80 ? colors.income : m.value >= 50 ? colors.warning : colors.expense }} />
                  <Text style={{ fontSize: 12, color: colors.mutedForeground, flex: 1 }}>{m.name}</Text>
                  <Text style={{ fontSize: 12, fontWeight: '600', color: colors.foreground }}>{m.value}分</Text>
                  <Text style={{ fontSize: 11, color: colors.mutedForeground, flex: 1.2, textAlign: 'right' }}>{m.detail}</Text>
                </View>
              ))}
            </View>
          </ChartCard>

          {/* 分析面板:支出/收入/转账 × 分类/成员/账户 饼图(点击查看流水) */}
          <ChartCard title="分析面板">
            {/* 类型切换 */}
            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 8 }}>
              {([
                { key: 'EXPENSE', label: '支出', color: cc.expense },
                { key: 'INCOME', label: '收入', color: cc.income },
                { key: 'TRANSFER', label: '转账', color: cc.transfer },
              ] as const).map(t => (
                <Pressable key={t.key} onPress={() => { setAnalysisType(t.key); setPieSelected(null); }} style={{
                  flex: 1, paddingVertical: 7, alignItems: 'center', borderRadius: 8,
                  backgroundColor: analysisType === t.key ? alpha(t.color, 0.12) : colors.muted,
                  borderWidth: 1, borderColor: analysisType === t.key ? t.color : 'transparent',
                }}>
                  <Text style={{ fontSize: 12, fontWeight: '600', color: analysisType === t.key ? t.color : colors.mutedForeground }}>{t.label}</Text>
                </Pressable>
              ))}
            </View>
            {analysisLoading ? (
              <View style={{ paddingVertical: 40, alignItems: 'center' }}>
                <ActivityIndicator size="large" color={colors.primary} />
              </View>
            ) : (
            [
              { groupBy: 'category' as const, title: '分类占比', icon: PieIcon, data: analysis.category },
              { groupBy: 'ownerId' as const, title: '归属占比', icon: Users, data: analysis.owner },
              { groupBy: 'accountId' as const, title: '支付账户占比', icon: Wallet, data: analysis.account },
            ].map(({ groupBy, title, icon: Icon, data }) => {
              const selIdx = pieSelected?.groupBy === groupBy ? data.findIndex((d) => d.key === pieSelected.item.key) : -1;
              const sel = pieSelected?.groupBy === groupBy ? pieSelected.item : null;
              return (
                <View key={groupBy} style={{ marginBottom: 16 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginBottom: 6, justifyContent: 'center' }}>
                    <Icon size={12} color={colors.mutedForeground} />
                    <Text style={{ fontSize: 12, color: colors.mutedForeground }}>{title}</Text>
                  </View>
                  {data.length === 0 ? (
                    <Text style={{ fontSize: 12, color: colors.mutedForeground, textAlign: 'center', paddingVertical: 20 }}>暂无数据</Text>
                  ) : (
                    <DonutChart
                      data={data.map((d) => ({ name: pieLabelOf(groupBy, d), value: d.amount }))}
                      size={Math.min(CW, 180)}
                      selectedIndex={selIdx >= 0 ? selIdx : null}
                      onSelect={(i) => setPieSelected({ groupBy, item: data[i] })}
                    />
                  )}
                  {sel && (
                    <SelectionBlock
                      label={pieLabelOf(groupBy, sel)}
                      amount={sel.amount}
                      color={cc.COLORS[(selIdx >= 0 ? selIdx : 0) % cc.COLORS.length]}
                      onCancel={() => setPieSelected(null)}
                      onDetail={() => openPieDetail({ groupBy, item: sel })}
                    />
                  )}
                </View>
              );
            })
            )}
          </ChartCard>

          {/* 堆叠柱状图 */}
          <ChartCard title={mode === 'yearly' ? '各月分类支出构成' : '每日分类支出构成'}>
            {stacked.periods.length === 0 ? (
              <Text style={{ fontSize: 12, color: colors.mutedForeground, textAlign: 'center', paddingVertical: 20 }}>暂无数据</Text>
            ) : (
              <StackedBarChart
                periods={stacked.periods}
                categories={stacked.categories.map((c) => ({ name: c.name, data: c.data }))}
                selectedIndex={barSelected}
                onSelect={(periodIdx, catIdx) => setBarSelected({ periodIdx, catIdx })}
              />
            )}
            {barSelected && stacked.categories[barSelected.catIdx] && (
              <SelectionBlock
                label={`${stacked.periods[barSelected.periodIdx]} · ${stacked.categories[barSelected.catIdx].name}`}
                amount={stacked.categories[barSelected.catIdx].data[barSelected.periodIdx] ?? 0}
                color={cc.COLORS[barSelected.catIdx % cc.COLORS.length]}
                onCancel={() => setBarSelected(null)}
                onDetail={() => openBarDetail(barSelected)}
              />
            )}
          </ChartCard>
            </>
          )}
        </>
      )}
    </View>
  );

  return (
    <Screen>
      {/* Tab 栏:4视图对齐网页端 */}
      <View style={{
        paddingHorizontal: 16, paddingTop: 8, paddingBottom: 4,
        backgroundColor: palette.glass ? 'transparent' : colors.background, zIndex: 10,
      }}>
        <View style={{ flexDirection: 'row', backgroundColor: colors.muted, borderRadius: 12, padding: 3, gap: 2 }}>
          {TABS.map(t => {
            const active = tab === t.key;
            return (
              <Pressable key={t.key} onPress={() => setTab(t.key)} style={{
                flex: 1, paddingVertical: 8, alignItems: 'center', borderRadius: 10,
                backgroundColor: active ? colors.card : 'transparent',
              }}>
                <Text style={{ fontSize: 13, fontWeight: '600', color: active ? colors.primary : colors.mutedForeground }}>{t.label}</Text>
              </Pressable>
            );
          })}
        </View>
      </View>

      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 40 + tabBarInset }} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}>
        {tab === 'overview' && renderOverview()}
        {tab === 'yearly' && renderTimeView('yearly')}
        {tab === 'monthly' && renderTimeView('monthly')}
        {tab === 'free' && renderTimeView('free')}
      </ScrollView>

      {/* 账户余额变化:账户多选弹层(卡片里只展示已选,避免 20+ 个 chip 摊满整屏) */}
      <FormSheet visible={balancePickerOpen} title="选择账户" onClose={() => setBalancePickerOpen(false)} scrollBody>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <Text variant="muted" style={{ fontSize: 12 }}>已选 {balanceAccountIds.length} / {activeAccounts.length}</Text>
          <View style={{ flexDirection: 'row', gap: 16 }}>
            <Pressable onPress={() => setBalanceAccountIds(activeAccounts.map((a) => a.id))}>
              <Text style={{ fontSize: 12, color: colors.primary }}>全选</Text>
            </Pressable>
            <Pressable onPress={() => setBalanceAccountIds([])}>
              <Text style={{ fontSize: 12, color: colors.mutedForeground }}>清空</Text>
            </Pressable>
          </View>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingBottom: 8 }}>
          {activeAccounts.map((a) => {
            const on = balanceAccountIds.includes(a.id);
            return (
              <Pressable
                key={a.id}
                onPress={() => setBalanceAccountIds((list) => (on ? list.filter((x) => x !== a.id) : [...list, a.id]))}
                style={{
                  paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1,
                  borderColor: on ? colors.primary : colors.border,
                  backgroundColor: on ? alpha(colors.primary, 0.12) : colors.card,
                }}
              >
                <Text style={{ fontSize: 12, color: on ? colors.primary : colors.mutedForeground }}>
                  {accountLabel(a, multiOwnerAccounts)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </FormSheet>

      {/* 图表选中项的流水详情弹层(对齐 web Dialog:标题 + 流水列表,上滑分页) */}
      <FormSheet visible={!!detail} title={detail?.title ?? '流水详情'} onClose={() => setDetail(null)}>
        {detailLoading && detailRecords.length === 0 ? (
          <View style={{ paddingVertical: 40, alignItems: 'center' }}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : detailRecords.length === 0 ? (
          <Text style={{ fontSize: 13, color: colors.mutedForeground, textAlign: 'center', paddingVertical: 32 }}>该范围内暂无流水</Text>
        ) : (
          <FlatList
            style={{ maxHeight: 480 }}
            data={detailRecords}
            keyExtractor={(r) => r.id}
            renderItem={({ item }) => <RecordRow record={item} />}
            ItemSeparatorComponent={() => <View style={{ height: 10 }} />}
            onEndReached={() => {
              if (detail && !detailLoading && detailPage * PAGE_SIZE < detailTotal) {
                loadDetailPage(detailPage + 1, detail.params, true);
              }
            }}
            onEndReachedThreshold={0.25}
            showsVerticalScrollIndicator={false}
            ListFooterComponent={
              <View style={{ paddingVertical: 12, alignItems: 'center' }}>
                {detailLoading ? (
                  <ActivityIndicator size="small" color={colors.primary} />
                ) : (
                  <Text style={{ fontSize: 11, color: colors.mutedForeground }}>
                    {detailPage * PAGE_SIZE >= detailTotal ? `已加载全部 ${detailTotal} 条` : '上滑加载更多'}
                  </Text>
                )}
              </View>
            }
          />
        )}
      </FormSheet>
    </Screen>
  );
}
