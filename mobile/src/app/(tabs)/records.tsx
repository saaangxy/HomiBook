import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dayjs from 'dayjs';
import { ActivityIndicator, FlatList, Platform, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { ArrowUpRight, ArrowDownRight, ArrowLeftRight, SlidersHorizontal, X, Copy, Trash2, CopyMinus, FileUp, Download, Save, Share2, ChevronDown, ChevronUp, Undo2, Hash } from 'lucide-react-native';
import * as Clipboard from 'expo-clipboard';
import { useTheme, alpha, haptics, glassCardStyle } from '@/theme';
import { useUIShell, usePageRefresh } from '@/components/chrome/chrome';
import { useRecords } from '@/stores/records';
import { fetchRecordsPaged, fetchSummary, batchOffset } from '@/services/records';
import { Screen } from '@/components/Screen';
import { useTabBarInset } from '@/hooks/useTabBarInset';
import { Card } from '@/components/ui/Card';
import { Text } from '@/components/ui/Text';
import { RecordRow } from '@/components/RecordRow';
import { SwipeRow } from '@/components/SwipeRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { FadeInView } from '@/components/FadeInView';
import { FilterSheet, countActiveFilters, emptyFilters, type RecordFilters } from '@/components/FilterSheet';
import { DedupSheet } from '@/components/DedupSheet';
import { ImportSheet } from '@/components/import/ImportSheet';
import { ConfirmSheet } from '@/components/chrome/ConfirmSheet';
import { showToast } from '@/components/chrome/Toast';
import { FormSheet } from '@/components/chrome/FormSheet';
import { exportRecordsCsv, type ExportMode } from '@/services/import';
import { formatMoneyShort } from '@/lib/format';
import type { RecordItem, RecordSummary } from '@/types';
import { RECORD_TYPE_LABELS as TYPE_LABEL, parseOptionalAmount, optionalText, optionalList, accountLabel, isMultiOwnerAccounts } from '@homibook/core'


/** 列表分页大小:一次只加载 20 条,滚动到底自动加载下一页 */
const PAGE_SIZE = 20;

/** 按 id 去重(保留首次出现顺序):同一 id 出现两次会让同一天的分组里出现重复 React key */
function dedupeById(list: RecordItem[]): RecordItem[] {
  const seen = new Set<string>();
  return list.filter((r) => !seen.has(r.id) && (seen.add(r.id), true));
}

/** 追加下一页:剔除与现有列表重复的记录(并发触底/分页漂移都不会再产生重复 key) */
function appendUnique(prev: RecordItem[], next: RecordItem[]): RecordItem[] {
  const seen = new Set(prev.map((r) => r.id));
  const add = next.filter((r) => !seen.has(r.id) && (seen.add(r.id), true));
  return add.length === 0 ? prev : [...prev, ...add];
}

/**
 * 单日流水卡(列表 cell)。
 *
 * 之前 renderItem 里内联渲染整日卡片 + 内联回调,每次父级重渲染(筛选/分页/汇总变化)
 * 都会把可视区所有 cell 重新渲染一遍 —— 每条流水都带 SwipeRow 手势 + 附件查看器,
 * 成本高,dev 下就报「VirtualizedList: large list that is slow to update」。
 * 这里抽成 memo 组件 + 稳定回调:只要该日数据与回调没变就跳过整棵子树。
 * 注:回调必须是稳定引用(useCallback),否则 memo 形同虚设。
 */
const DayCard = memo(function DayCard({ date, records, index, onClone, onDelete, onOpen, onUnoffset }: {
  date: string;
  records: RecordItem[];
  index: number;
  onClone: (r: RecordItem) => void;
  onDelete: (r: RecordItem) => void;
  onOpen: (r: RecordItem) => void;
  /** 已平账记录:左滑取消平账 */
  onUnoffset: (r: RecordItem) => void;
}) {
  const { colors } = useTheme();
  const copyId = async (r: RecordItem) => {
    try {
      await Clipboard.setStringAsync(r.id);
      haptics.tap();
      showToast('流水 ID 已复制');
    } catch {
      showToast('复制失败');
    }
  };
  return (
    <FadeInView index={index}>
      <Card className="px-5 py-4 mb-4">
        <Text variant="muted" style={{ fontSize: 11, letterSpacing: 1, marginBottom: 12 }}>{date}</Text>
        {records.map((r, i) => (
          <View key={r.id}>
            <SwipeRow
              actions={[
                // 已平账的记录才提供「取消平账」
                ...(r.offsetAt
                  ? [{ key: 'unoffset', label: '取消平账', color: colors.transfer, icon: Undo2, onPress: () => onUnoffset(r) }]
                  : []),
                { key: 'copyId', label: '复制ID', color: colors.muted, fg: colors.foreground, icon: Hash, onPress: () => void copyId(r) },
                { key: 'clone', label: '克隆', color: colors.transfer, icon: Copy, onPress: () => onClone(r) },
                { key: 'del', label: '删除', color: colors.expense, icon: Trash2, onPress: () => onDelete(r) },
              ]}
            >
              <Pressable onPress={() => onOpen(r)}>
                <RecordRow record={r} />
              </Pressable>
            </SwipeRow>
            {i < records.length - 1 && <View style={{ height: 14 }} />}
          </View>
        ))}
      </Card>
    </FadeInView>
  );
});

// 流水管理:单行汇总条 + 高级筛选抽屉(FilterSheet) + 活跃条件胶囊 + 左滑克隆/删除 + 下拉刷新
// 列表走后端分页(20 条/页);记一笔/编辑保存后由 RecordModal 触发静默重拉第一页
export default function RecordsScreen() {
  const tabBarInset = useTabBarInset();
  const { colors, palette } = useTheme();
  const { openRecord, currentLedger, importSheetOpen, closeImportSheet } = useUIShell();
  const bookId = currentLedger.id;
  const { accounts, categories, refresh, cloneRecord, deleteRecord } = useRecords();
  /**
   * 顶部汇总:不再用 store 的全量 summary —— 与 web 流水管理页同口径,
   * 由本页调后端聚合并带上当前筛选条件(筛完顶部数字跟着变)。
   */
  const [summary, setSummary] = useState<RecordSummary>({ income: 0, expense: 0, transfer: 0, netIncome: 0 });
  // 刷新时机:切到本页时(isFocused)检查筛选签名 —— 条件变化才重新加载,同条件回切走静默刷新(无感知延迟)
  const isFocused = useIsFocused();
  const [filters, setFilters] = useState<RecordFilters>(emptyFilters);
  const [filterOpen, setFilterOpen] = useState(false);
  /** 活跃条件胶囊:默认单行横向滚动,展开态换行但限高(见下方 chips 区块) */
  const [chipsExpanded, setChipsExpanded] = useState(false);
  const [dedupOpen, setDedupOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [exportSheetOpen, setExportSheetOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  // ---- 后端分页列表 ----
  const [items, setItems] = useState<RecordItem[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);           // 首屏/筛选切换(阻塞列表)
  const [loadingMore, setLoadingMore] = useState(false);  // 触底加载下一页(列表底部转圈)
  /**
   * 触底加载的**同步**护栏:state(loadingMore)更新是异步的,onEndReached 在同一 tick 连发两次时
   * 两次都会读到 false → 同一页被拉两遍并 append → 同一 id 进同一日期分组 → React 报重复 key。
   */
  const loadingMoreRef = useRef(false);
  /** 列表「代」:首页重拉(筛选/账本切换/下拉刷新)后自增,用于丢弃在途的旧分页响应 */
  const listGenRef = useRef(0);

  // 后端查询条件(账户/分类/转入账户均支持逗号分隔多选,与 web 一致)
  // 空值统一走 core 的 filter-params:空 → undefined(字段不出现),后端才当成「不设条件」。
  const query = useMemo(() => {
    return {
      recordId: optionalText(filters.recordId),
      types: optionalList(filters.types),
      dateFrom: optionalText(filters.dateFrom),
      dateTo: optionalText(filters.dateTo),
      amountFrom: parseOptionalAmount(filters.minAmount),
      amountTo: parseOptionalAmount(filters.maxAmount),
      remark: optionalText(filters.keyword),
      accountId: optionalList(filters.accountIds)?.join(','),
      // 转入账户:转账记录的 accountId 存的是源账户,转入账户单独筛
      toAccountId: optionalList(filters.toAccountIds)?.join(','),
      categoryCode: optionalList(filters.categoryCodes)?.join(','),
      // offsetState 是字面量联合('pending'|'offset'),不能用 optionalText(会退化成 string)
      offsetState: filters.offsetState || undefined,
    };
  }, [filters]);

  const filterKey = useMemo(() => JSON.stringify([bookId, query]), [bookId, query]);
  const loadedKeyRef = useRef('');

  const load = useCallback(async (opts?: { silent?: boolean }) => {
    if (!bookId) return;
    // 首页重拉 → 换代:在途的 loadMore 响应回来后会被丢弃(否则会把旧语义的页追加进新列表)
    const gen = ++listGenRef.current;
    loadingMoreRef.current = false;
    if (!opts?.silent) setLoading(true);
    try {
      const r = await fetchRecordsPaged(bookId, { page: 1, pageSize: PAGE_SIZE, ...query });
      if (gen !== listGenRef.current) return; // 期间又发生了一次重拉,本次结果作废
      // 编辑/新增/删除/下拉刷新都直接替换列表:此前「内容未变则保留旧数组」的优化
      // 只比 id,改类型等字段后会被误判成没变化,导致列表不刷新
      setItems(dedupeById(r.records));
      setPage(1);
      setTotalPages(Math.max(1, Math.ceil(r.total / PAGE_SIZE)));
      loadedKeyRef.current = filterKey;
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }, [bookId, query, filterKey]);

  useEffect(() => {
    if (!isFocused || !bookId) return;
    // 筛选/账本变化 → 带全屏 loading 重新加载;同条件回切页面 → 静默刷新第一页(导入/跨页变更也能及时同步)
    if (loadedKeyRef.current !== filterKey) load();
    else load({ silent: true });
  }, [isFocused, bookId, filterKey, load]);

  /**
   * 顶部四项汇总:与 web 流水管理页同口径 —— 调后端聚合(不受分页上限影响),
   * 并沿用当前筛选条件,筛完数字立即跟着变(原先顶部恒为 store 的全量值,与列表不一致)。
   */
  const loadSummary = useCallback(async () => {
    if (!bookId) return;
    try {
      setSummary(await fetchSummary(bookId, {
        recordId: query.recordId,
        type: optionalList(query.types)?.join(','),
        accountId: query.accountId,
        toAccountId: query.toAccountId,
        categoryCode: query.categoryCode,
        dateFrom: query.dateFrom,
        dateTo: query.dateTo,
        amountFrom: query.amountFrom,
        amountTo: query.amountTo,
        remark: query.remark,
      }));
    } catch { /* 汇总失败不阻塞列表 */ }
  }, [bookId, query]);

  useEffect(() => { loadSummary(); }, [loadSummary]);

  const loadMore = useCallback(() => {
    // 同步 ref 判断:同一 tick 的重复 onEndReached 只有第一次能通过
    if (!bookId || loading || loadingMoreRef.current || page >= totalPages) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    const gen = listGenRef.current;
    const nextPage = page + 1;
    fetchRecordsPaged(bookId, { page: nextPage, pageSize: PAGE_SIZE, ...query })
      .then((r) => {
        // 期间发生首页重拉(筛选/下拉刷新)→ 该页已不属于当前列表,丢弃
        if (gen !== listGenRef.current) return;
        setItems((prev) => appendUnique(prev, r.records));
        setPage((p) => Math.max(p, nextPage));
        setTotalPages(Math.max(1, Math.ceil(r.total / PAGE_SIZE)));
      })
      .finally(() => {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      });
  }, [bookId, loading, page, totalPages, query]);

  // 记一笔/编辑保存后由 RecordModal 直接触发:静默重拉第一页
  const reloadPage = useCallback(() => {
    load({ silent: true });
  }, [load]);
  usePageRefresh(reloadPage);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await refresh();
      if (bookId) await load({ silent: true });
    } finally {
      setRefreshing(false);
    }
  };

  // 多选账户/分类(超过一个时后端不支持)在客户端补过滤 + 按日分组(useMemo 避免每次渲染重算)
  // 注:多选条件下触底加载的页也可能被客户端过滤,极端情况页内条数会偏少,属既有取舍
  const { groups, dates } = useMemo(() => {
    const f = items.filter((r) => {
      if (filters.accountIds.length > 1 && !filters.accountIds.includes(r.accountId)) return false;
      if (filters.categoryCodes.length > 1 && !filters.categoryCodes.includes(r.categoryCode ?? '')) return false;
      return true;
    });
    const g = f.reduce<Record<string, RecordItem[]>>((acc, r) => {
      const day = dayjs(r.date).format('YYYY-MM-DD');
      (acc[day] ??= []).push(r);
      return acc;
    }, {});
    return { groups: g, dates: Object.keys(g).sort((a, b) => (a < b ? 1 : -1)) };
  }, [items, filters]);
  const activeCount = countActiveFilters(filters);
  const hasActiveFilter = activeCount > 0;

  const catLabelMap = useMemo(() => Object.fromEntries(categories.map((x) => [x.code, x.label])), [categories]);

  // 列表 cell(DayCard)已 memo 化,以下回调必须保持稳定引用,否则 memo 形同虚设
  const onClone = useCallback((r: RecordItem) => {
    cloneRecord(r).then(() => load({ silent: true }));
    haptics.success();
  }, [cloneRecord, load]);
  // 删除需二次确认(自定义弹窗),确认后真正删除
  const [confirmRecord, setConfirmRecord] = useState<RecordItem | null>(null);
  const onDelete = useCallback((r: RecordItem) => setConfirmRecord(r), []);
  /** 打开流水详情(稳定引用) */
  const onOpenRecord = useCallback((r: RecordItem) => { haptics.tap(); openRecord(r); }, [openRecord]);

  /** 已平账记录:左滑取消平账(移动端只做「查看 + 取消」,平账动作在 Web / AI 对话) */
  const onUnoffset = useCallback(async (r: RecordItem) => {
    try {
      await batchOffset([r.id], false);
      await haptics.success();
      // 本地即时恢复为未平账,避免整页重拉
      setItems((prev) => prev.map((x) => (x.id === r.id ? { ...x, offsetAt: null } : x)));
    } catch {
      // 失败静默:下次刷新会回到已平账状态
    }
  }, []);

  // renderItem/keyExtractor 稳定化:滚动、加载下一页、汇总变化时不再整批重建 cell
  const renderDay = useCallback(({ item: d, index }: { item: string; index: number }) => (
    <DayCard date={d} records={groups[d]} index={index} onClone={onClone} onDelete={onDelete} onOpen={onOpenRecord} onUnoffset={onUnoffset} />
  ), [groups, onClone, onDelete, onOpenRecord, onUnoffset]);
  const keyExtractorDate = useCallback((d: string) => d, []);
  const onConfirmDelete = () => {
    if (!confirmRecord) return;
    deleteRecord(confirmRecord.id);
    // 本地即时移除(store 刷新由 deleteRecord 内部完成),无需整页重拉
    setItems((prev) => prev.filter((x) => x.id !== confirmRecord.id));
    haptics.warn();
    setConfirmRecord(null);
  };

  // 按当前筛选条件导出 CSV(与 web 一致:筛选即导出范围);方式由导出弹层选择
  const onExport = async (mode: ExportMode) => {
    if (!bookId || exporting) return;
    setExportSheetOpen(false);
    setExporting(true);
    await haptics.tap();
    try {
      await exportRecordsCsv(
        {
          bookId,
          types: filters.types,
          accountIds: filters.accountIds,
          toAccountIds: filters.toAccountIds,
          categoryCodes: filters.categoryCodes,
          dateFrom: optionalText(filters.dateFrom),
          dateTo: optionalText(filters.dateTo),
        },
        mode,
      );
      await haptics.success();
    } catch (e: any) {
      showToast(`导出失败: ${e.message?.slice(0, 200) || '未知错误'}`);
    } finally {
      setExporting(false);
    }
  };

  // 活跃条件胶囊(点 × 单个移除)
  const activeChips: { key: string; label: string; onClear: () => void }[] = [
    ...(filters.recordId.trim()
      ? [{ key: 'recordId', label: `流水ID: ${filters.recordId.trim()}`, onClear: () => setFilters((f) => ({ ...f, recordId: '' })) }]
      : []),
    ...filters.types.map((t) => ({
      key: `t-${t}`,
      label: TYPE_LABEL[t],
      onClear: () => setFilters((f) => ({ ...f, types: f.types.filter((x) => x !== t) })),
    })),
    ...filters.accountIds.map((id) => {
      const acc = accounts.find((a) => a.id === id);
      return {
        key: `a-${id}`,
        // 账户筛选胶囊:多归属人账本下同名账户靠归属人区分
        label: acc ? accountLabel(acc, isMultiOwnerAccounts(accounts)) : id,
        onClear: () => setFilters((f) => ({ ...f, accountIds: f.accountIds.filter((x) => x !== id) })),
      };
    }),
    // 转入账户单独成胶囊:与「账户」是两个维度,只命中转账,文案前缀区分
    ...filters.toAccountIds.map((id) => {
      const acc = accounts.find((a) => a.id === id);
      return {
        key: `ta-${id}`,
        label: `转入:${acc ? accountLabel(acc, isMultiOwnerAccounts(accounts)) : id}`,
        onClear: () => setFilters((f) => ({ ...f, toAccountIds: f.toAccountIds.filter((x) => x !== id) })),
      };
    }),
    ...filters.categoryCodes.map((code) => ({
      key: `c-${code}`,
      label: catLabelMap[code] ?? code,
      onClear: () => setFilters((f) => ({ ...f, categoryCodes: f.categoryCodes.filter((x) => x !== code) })),
    })),
    ...(filters.dateFrom || filters.dateTo
      ? [{ key: 'date', label: `${filters.dateFrom || '…'} ~ ${filters.dateTo || '…'}`, onClear: () => setFilters((f) => ({ ...f, dateFrom: '', dateTo: '' })) }]
      : []),
    ...(filters.minAmount || filters.maxAmount
      ? [{ key: 'amt', label: `¥${filters.minAmount || '0'} ~ ¥${filters.maxAmount || '∞'}`, onClear: () => setFilters((f) => ({ ...f, minAmount: '', maxAmount: '' })) }]
      : []),
    ...(filters.keyword.trim()
      ? [{ key: 'kw', label: `「${filters.keyword.trim()}」`, onClear: () => setFilters((f) => ({ ...f, keyword: '' })) }]
      : []),
    ...(filters.offsetState
      ? [{
          key: 'offsetState',
          label: filters.offsetState === 'offset' ? '只看已平账' : '只看未平账',
          onClear: () => setFilters((f) => ({ ...f, offsetState: '' })),
        }]
      : []),
  ];

  // 单条条件胶囊(限宽 + 省略号:像「农业银行储蓄卡(5172)」这种长标签不会一条吃掉整行)
  const renderChip = (c: { key: string; label: string; onClear: () => void }) => (
    <View key={c.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 12, paddingRight: 8, paddingVertical: 6, borderRadius: 999, backgroundColor: alpha(colors.primary, 0.1), borderWidth: 1, borderColor: alpha(colors.primary, 0.3), maxWidth: 200 }}>
      <Text style={{ fontSize: 12, color: colors.primary, flexShrink: 1 }} numberOfLines={1}>{c.label}</Text>
      <Pressable onPress={c.onClear} hitSlop={6}>
        <X size={12} color={colors.primary} />
      </Pressable>
    </View>
  );

  // 一键清空全部条件
  const clearAllChip = (
    <Pressable onPress={() => { setFilters(emptyFilters); haptics.tap(); }} hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, backgroundColor: colors.muted, borderWidth: 1, borderColor: colors.border }}>
      <Text style={{ fontSize: 12, color: colors.mutedForeground }}>清空</Text>
    </Pressable>
  );

  const summaryCards = [
    { label: '总收入', value: summary.income, icon: ArrowUpRight, color: colors.income },
    { label: '总支出', value: summary.expense, icon: ArrowDownRight, color: colors.expense },
    { label: '转账总额', value: summary.transfer, icon: ArrowLeftRight, color: colors.transfer },
    { label: '净收入', value: summary.netIncome, icon: ArrowUpRight, color: summary.netIncome >= 0 ? colors.income : colors.expense },
  ] as const;

  return (
    <Screen>
      <View style={{ flex: 1, paddingHorizontal: 20, paddingTop: 8 }}>
        {/* 标题栏 */}
        <Text style={{ fontSize: 20, fontWeight: '700', marginBottom: 14 }}>流水管理</Text>

        {/* 汇总条:四项整合为一行,减少纵向空间占用 */}
        <FadeInView>
          <View style={[{ flexDirection: 'row', backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border, borderRadius: 16, marginBottom: 16, overflow: 'hidden' }, glassCardStyle(palette)]}>
            {summaryCards.map(({ label, value, icon: Icon, color }, i) => (
              <View
                key={label}
                style={{ flex: 1, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 4, gap: 5, borderLeftWidth: i > 0 ? 1 : 0, borderLeftColor: colors.hairline }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                  <Icon size={12} color={color} />
                  <Text variant="muted" style={{ fontSize: 10.5 }}>{label}</Text>
                </View>
                <Text style={{ fontSize: 14, fontWeight: '700', color, fontVariant: ['tabular-nums'] }} numberOfLines={1} adjustsFontSizeToFit>
                  {formatMoneyShort(value)}
                </Text>
              </View>
            ))}
          </View>
        </FadeInView>

        {/* 操作入口:四个按钮等分一行,不换行也不依赖滚动测量(ScrollView 里 Text 会被压扁) */}
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center', paddingBottom: 12 }}>
          <Pressable
            onPress={() => {
              setFilterOpen(true);
              haptics.tap();
            }}
            style={{ flex: 1, position: 'relative', justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 7, borderRadius: 999, backgroundColor: colors.muted, borderWidth: 1, borderColor: colors.border }}
          >
            <SlidersHorizontal size={13} color={colors.foreground} />
            <Text style={{ flexShrink: 0, fontSize: 13, color: colors.foreground, fontWeight: '500' }}>筛选</Text>
            {/* 角标绝对定位:不占布局宽度,否则会把后面的按钮挤到下一行 */}
            {activeCount > 0 && (
              <View style={{ position: 'absolute', top: -5, right: -5, minWidth: 16, height: 16, borderRadius: 8, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, borderWidth: 1.5, borderColor: colors.background }}>
                <Text style={{ fontSize: 9, color: colors.primaryForeground, fontWeight: '700' }}>{activeCount}</Text>
              </View>
            )}
          </Pressable>

          {/* 去重入口 */}
          <Pressable
            onPress={() => {
              setDedupOpen(true);
              haptics.tap();
            }}
            style={{ flex: 1, justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 7, borderRadius: 999, backgroundColor: colors.muted, borderWidth: 1, borderColor: colors.border }}
          >
            <CopyMinus size={13} color={colors.foreground} />
            <Text style={{ flexShrink: 0, fontSize: 13, color: colors.foreground, fontWeight: '500' }}>去重</Text>
          </Pressable>

          {/* 导入入口 */}
          <Pressable
            onPress={() => {
              setImportOpen(true);
              haptics.tap();
            }}
            style={{ flex: 1, justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 7, borderRadius: 999, backgroundColor: colors.muted, borderWidth: 1, borderColor: colors.border }}
          >
            <FileUp size={13} color={colors.foreground} />
            <Text style={{ flexShrink: 0, fontSize: 13, color: colors.foreground, fontWeight: '500' }}>导入</Text>
          </Pressable>

          {/* 导出入口 */}
          <Pressable
            onPress={() => {
              setExportSheetOpen(true);
              haptics.tap();
            }}
            disabled={exporting}
            style={{ flex: 1, justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 7, borderRadius: 999, backgroundColor: colors.muted, borderWidth: 1, borderColor: colors.border, opacity: exporting ? 0.5 : 1 }}
          >
            <Download size={13} color={colors.foreground} />
            <Text numberOfLines={1} style={{ flexShrink: 0, fontSize: 13, color: colors.foreground, fontWeight: '500' }}>{exporting ? '导出中…' : '导出'}</Text>
          </Pressable>

        </View>

        {/*
          活跃条件胶囊:独立一行,高度有上界。
          原来它和上面 4 个操作按钮同一个 wrap 容器、且位于列表上方固定区(不参与滚动)——
          条件一多就把整屏吃掉,FlatList 被挤成 0 高度,表现为「页面占满且滚不动」。
          默认:单行横向滚动;展开:换行 + 限高内部滚动(最多约 3 行)。两种形态都吃不满一屏。
        */}
        {activeChips.length > 0 && (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 }}>
            {chipsExpanded ? (
              <ScrollView style={{ flex: 1, maxHeight: 124 }} nestedScrollEnabled showsVerticalScrollIndicator={false}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {activeChips.map(renderChip)}
                  {clearAllChip}
                </View>
              </ScrollView>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }} contentContainerStyle={{ gap: 8, alignItems: 'center', paddingRight: 4 }}>
                {activeChips.map(renderChip)}
                {clearAllChip}
              </ScrollView>
            )}
            {activeChips.length > 1 && (
              <Pressable
                onPress={() => { setChipsExpanded((v) => !v); haptics.tap(); }}
                hitSlop={8}
                style={{ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.muted, borderWidth: 1, borderColor: colors.border }}
              >
                {chipsExpanded ? <ChevronUp size={15} color={colors.foreground} /> : <ChevronDown size={15} color={colors.foreground} />}
              </Pressable>
            )}
          </View>
        )}

        {/* 列表虚拟化:按日期组分项,只渲染可视区,页面切换/长列表不再全量挂载拖慢首帧 */}
        {loading ? (
          <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
            <ActivityIndicator size="large" color={colors.primary} />
          </View>
        ) : (
          <FlatList
            data={dates}
            keyExtractor={keyExtractorDate}
            renderItem={renderDay}
            ListEmptyComponent={
              <EmptyState
                icon="🧾"
                title={hasActiveFilter ? '没有符合条件的流水' : '暂无流水'}
                description={hasActiveFilter ? '试试调整筛选条件' : '记下第一笔,开始管理家庭财务'}
                actionLabel={hasActiveFilter ? undefined : '记一笔'}
                onAction={hasActiveFilter ? undefined : () => openRecord()}
              />
            }
            ListFooterComponent={
              loadingMore ? (
                <View style={{ paddingVertical: 16, alignItems: 'center' }}>
                  <ActivityIndicator size="small" color={colors.primary} />
                </View>
              ) : items.length > 0 && page >= totalPages ? (
                <Text variant="muted" style={{ fontSize: 11, textAlign: 'center', paddingVertical: 14 }}>已加载全部</Text>
              ) : null
            }
            onEndReached={loadMore}
            onEndReachedThreshold={0.4}
            contentContainerStyle={{ paddingBottom: 40 + tabBarInset, flexGrow: 1 }}
            showsVerticalScrollIndicator={false}
            // 渲染预算:每批更小 + 批间隔更长,把一轮渲染切成小块,避免滚动时出现 >500ms 长任务
            initialNumToRender={5}
            maxToRenderPerBatch={4}
            updateCellsBatchingPeriod={80}
            windowSize={5}
            // Android:滚出屏幕的 cell 解除原生挂载(GestureDetector/Animated 视图多的列表收益明显)
            removeClippedSubviews={Platform.OS === 'android'}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />}
          />
        )}
      </View>

      {/* 删除二次确认(自定义弹窗,替代系统 Alert) */}
      <ConfirmSheet
        visible={!!confirmRecord}
        title="删除流水"
        message="确定删除这笔流水吗?删除后不可恢复。"
        onConfirm={onConfirmDelete}
        onClose={() => setConfirmRecord(null)}
      />

      <FilterSheet visible={filterOpen} initial={filters} onApply={setFilters} onClose={() => setFilterOpen(false)} />
      {/* 导出方式选择:保存到设备(SAF,仅 Android)/系统分享 */}
      <FormSheet visible={exportSheetOpen} title="导出 CSV" onClose={() => setExportSheetOpen(false)}>
        {Platform.OS === 'android' ? (
          <Pressable
            onPress={() => onExport('save')}
            disabled={exporting}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 14, borderWidth: 1.5, borderColor: colors.border, marginBottom: 10, opacity: exporting ? 0.5 : 1 }}
          >
            <Save size={20} color={colors.primary} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 15, fontWeight: '600' }}>保存到设备</Text>
              <Text variant="muted" style={{ fontSize: 11, marginTop: 2 }}>选择文件夹后直接写入,再次导出免选择</Text>
            </View>
          </Pressable>
        ) : null}
        <Pressable
          onPress={() => onExport('share')}
          disabled={exporting}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 14, borderWidth: 1.5, borderColor: colors.border, opacity: exporting ? 0.5 : 1 }}
        >
          <Share2 size={20} color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 15, fontWeight: '600' }}>系统分享</Text>
            <Text variant="muted" style={{ fontSize: 11, marginTop: 2 }}>调起分享面板,发送或保存到任意位置</Text>
          </View>
        </Pressable>
      </FormSheet>
      {bookId ? <DedupSheet visible={dedupOpen} onClose={() => setDedupOpen(false)} bookId={bookId} /> : null}
      {bookId ? (
        <ImportSheet
          // 首页「导入」快捷入口经全局开关跨页触发:直接作为可见性来源,避免 effect 内 setState
          visible={importOpen || importSheetOpen}
          onClose={() => { setImportOpen(false); closeImportSheet(); }}
          bookId={bookId}
          dictCodes={categories.map((c) => ({ code: c.code, label: c.label, group: c.type === 'EXPENSE' ? 'transaction_category_expense' : c.type === 'INCOME' ? 'transaction_category_income' : 'transaction_category_transfer' }))}
        />
      ) : null}
    </Screen>
  );
}
