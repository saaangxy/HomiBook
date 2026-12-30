import { useCallback, useEffect, useMemo, useState } from 'react';
import { router, useIsFocused } from 'expo-router';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import { ArrowDownRight, ArrowUpRight, CalendarClock, Camera, ChevronRight, FileUp, MessageSquareText, Plus } from 'lucide-react-native';
import { useTheme, alpha, glassCardStyle } from '@/theme';
import { useAuth } from '@/stores/auth';
import { useAIAvailability } from '@/hooks/useAIAvailability';
import { Screen } from '@/components/Screen';
import { FormSheet } from '@/components/chrome/FormSheet';
import { Card } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { Text } from '@/components/ui/Text';
import { FadeInView } from '@/components/FadeInView';
import { MotionView } from '@/components/ui/MotionView';
import { LoadingState } from '@/components/ui/LoadingState';
import { Collapse } from '@/components/ui/Collapse';
import { fetchBudgets, fetchGroupSummary, type GroupSummaryItem } from '@/services/records';
import { currentMonthDateRange, currentYearDateRange, fetchPeriodSummary } from '@/services/stats';
import { fetchRecurring } from '@/services/recurring';
import { uploadImage } from '@/services/chat';
import { showToast } from '@/components/chrome/Toast';
import { useRecords } from '@/stores/records';
import { useUIShell, usePageRefresh } from '@/components/chrome/chrome';
import { formatMoney, formatMoneyShort } from '@/lib/format';
import type { BudgetItem, RecordSummary, RecurringTransaction } from '@/types';

type Period = '本月' | '当年';

// 首页:收支总览(品牌渐变) + 预算 + AI 助手 + 最近流水;数据消费 useRecords() 唯一数据源
export default function HomeScreen() {
  const { colors, palette } = useTheme();
  const { nickname } = useAuth();
  const [period, setPeriod] = useState<Period>('本月');
  const [activeIdx, setActiveIdx] = useState(0); // 收支总览当前页索引(圆点高亮,实时跟随滑动)
  const [budgets, setBudgets] = useState<BudgetItem[]>([]);
  const [budgetExp, setBudgetExp] = useState(false);
  const [yearIncome, setYearIncome] = useState(0);
  const [yearExpense, setYearExpense] = useState(0);
  /** 本月收支(后端聚合):store 的 summary 是全量口径,「本月收入/支出/结余」必须单独按当月取 */
  const [monthSummary, setMonthSummary] = useState<RecordSummary>({ income: 0, expense: 0, transfer: 0, netIncome: 0 });
  /** 本月支出 Top3 / 固定收支待办（仪表盘数据源） */
  const [topCategories, setTopCategories] = useState<GroupSummaryItem[]>([]);
  const [recurrings, setRecurrings] = useState<RecurringTransaction[]>([]);
  /** 图片记账:拍照/相册选择弹层 */
  const [imagePickerOpen, setImagePickerOpen] = useState(false);
  const { records, refresh, loading: recordsLoading } = useRecords();
  /** 预算/年度收支的首屏加载态(与 store 的流水加载态一起决定是否显示占位) */
  const [extraLoading, setExtraLoading] = useState(true);
  // 刷新时机:切到本页时(isFocused)重拉预算与年度收支
  const isFocused = useIsFocused();
  const { currentLedger, openAI, openRecord, pushPendingShare, openImportSheet } = useUIShell();
  // AI 助手可用性:未启用则整块隐藏;开着但没配模型则提示去配置(与 web 首页同语义)。
  // 传 isFocused:从设置里配好返回到本页时会重读,不必杀进程才生效。
  const ai = useAIAvailability(isFocused);
  const [refreshing, setRefreshing] = useState(false);

  // 下拉刷新:重拉 store(流水/账户/分类) + 预算 + 当年收支
  const onRefresh = useCallback(async () => {
    const bookId = currentLedger.id;
    setRefreshing(true);
    try {
      if (bookId) {
        await Promise.all([
          refresh(),
          fetchBudgets(bookId).then(setBudgets),
          fetchPeriodSummary(bookId, currentYearDateRange()).then((s) => {
            setYearIncome(s.income);
            setYearExpense(s.expense);
          }),
          fetchPeriodSummary(bookId, currentMonthDateRange()).then(setMonthSummary),
          fetchGroupSummary(bookId, { type: 'EXPENSE', groupBy: 'category', ...currentMonthDateRange() }).then(setTopCategories).catch(() => {}),
          fetchRecurring(bookId).then(setRecurrings).catch(() => {}),
        ]);
      } else {
        await refresh();
      }
    } finally {
      setRefreshing(false);
    }
  }, [refresh, currentLedger.id]);

  useEffect(() => {
    const bookId = currentLedger.id;
    if (!isFocused || !bookId) return;
    // 预算 + 年度收支都到齐再撤首屏占位(之后切页回来都是静默刷新,不闪 loading)
    Promise.all([
      fetchBudgets(bookId).then(setBudgets),
      // 当年收支:与统计页「年度」共用同一区间与汇总查询
      fetchPeriodSummary(bookId, currentYearDateRange()).then((s) => {
        setYearIncome(s.income);
        setYearExpense(s.expense);
      }),
      // 本月收支:与统计页「月度」同口径
      fetchPeriodSummary(bookId, currentMonthDateRange()).then(setMonthSummary),
      // 仪表盘:本月支出 Top3 / 固定收支待办(单个失败不拖垮首屏)
      fetchGroupSummary(bookId, { type: 'EXPENSE', groupBy: 'category', ...currentMonthDateRange() }).then(setTopCategories).catch(() => {}),
      fetchRecurring(bookId).then(setRecurrings).catch(() => {}),
    ]).catch(() => {}).finally(() => setExtraLoading(false));
  }, [isFocused, currentLedger.id]); // 切到本页时,预算进度与年度收支即时重算

  // 记一笔/编辑保存后由 RecordModal 直接调用:重拉预算与年度收支
  const reloadPage = useCallback(() => {
    const bookId = currentLedger.id;
    if (!bookId) return;
    fetchBudgets(bookId).then(setBudgets);
    fetchPeriodSummary(bookId, currentYearDateRange()).then((s) => {
      setYearIncome(s.income);
      setYearExpense(s.expense);
    });
    fetchPeriodSummary(bookId, currentMonthDateRange()).then(setMonthSummary);
    fetchGroupSummary(bookId, { type: 'EXPENSE', groupBy: 'category', ...currentMonthDateRange() }).then(setTopCategories).catch(() => {});
    fetchRecurring(bookId).then(setRecurrings).catch(() => {});
  }, [currentLedger.id]);
  usePageRefresh(reloadPage);

  /** 图片记账:选图/拍照 → 上传 → 预填到 AI 聊天(与系统分享链路同构) */
  const pickReceipt = async (camera: boolean) => {
    try {
      const ImagePicker = await import('expo-image-picker');
      const perm = camera
        ? await ImagePicker.requestCameraPermissionsAsync()
        : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!perm.granted) { showToast('需要相机/相册权限'); return; }
      const result = camera
        ? await ImagePicker.launchCameraAsync({ quality: 0.8 })
        : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.8 });
      if (result.canceled || !result.assets?.length) return;
      const asset = result.assets[0];
      showToast('正在上传图片...');
      const up = await uploadImage(asset.uri, asset.fileName || `receipt-${Date.now()}.jpg`, asset.mimeType || 'image/jpeg');
      // 预填到 AI 聊天:与系统分享进入聊天的链路完全一致
      pushPendingShare({
        attachments: [{ id: up.id, uri: up.fullUrl || up.url, fullUrl: up.fullUrl || up.url, originalFilename: asset.fileName || '图片' }],
      });
      openAI();
    } catch (e: any) {
      showToast(`上传失败: ${e?.message || '未知错误'}`);
    }
  };

  // 本月预算项:当年当月 + 年度预算(month:null,与预算管理页当月视图口径一致)
  const now = new Date();
  const monthlyBudgets = useMemo(
    () => budgets.filter((b) => b.year === now.getFullYear() && (b.month === now.getMonth() + 1 || b.month === null)),
    [budgets], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const totalBudget = monthlyBudgets.reduce((s, b) => s + b.amount, 0);
  const totalUsed = monthlyBudgets.reduce((s, b) => s + b.actualAmount, 0);
  const pct = totalBudget ? Math.min(100, Math.round((totalUsed / totalBudget) * 100)) : 0;

  /** 收支总览两页数据(月度/年度) */
  const overviewPages = [
    {
      key: '本月' as Period,
      // 期间写清楚,「月度」两个字看不出是哪个月
      periodLabel: `${now.getFullYear()}年${now.getMonth() + 1}月`,
      income: monthSummary.income,
      expense: monthSummary.expense,
      net: monthSummary.netIncome,
    },
    {
      key: '当年' as Period,
      periodLabel: `${now.getFullYear()}年`,
      income: yearIncome,
      expense: yearExpense,
      net: yearIncome - yearExpense,
    },
  ];
  /** 卡内滑动页宽:不手算(padding 链路容易漏),用 onLayout 实测 ScrollView 视口宽 */
  const [innerW, setInnerW] = useState(0);

  // ── 本月支出 Top3(横条相对宽度用第一名归一) ──
  const topExpense = useMemo(() => topCategories.slice(0, 3), [topCategories]);
  const topExpenseMax = topExpense[0]?.amount ?? 0;

  // ── 超预算预警(对齐 web 首页:≥85% 提醒,≥100% 危险) ──
  const budgetAlerts = useMemo(
    () => monthlyBudgets
      .filter((b) => b.amount > 0 && b.actualAmount / b.amount >= 0.85)
      .sort((a, b) => b.actualAmount / b.amount - a.actualAmount / a.amount),
    [monthlyBudgets],
  );
  /** 超支(≥100%)与接近上限(85%~100%)分别计数 —— 卡片标题角标用 */
  const dangerBudgetCount = budgetAlerts.filter((b) => b.actualAmount >= b.amount).length;
  const warnBudgetCount = budgetAlerts.length - dangerBudgetCount;

  // ── 固定收支待办:下次生成时间在未来 7 天内,按日期升序取前 5 ──
  // 不用 useMemo:内部要取当前时间,放 hook 里会触发 react-hooks/purity(数据量小,重算无妨)
  const recurringDue = (() => {
    const now = new Date().getTime();
    const week = 7 * 24 * 3600 * 1000;
    return recurrings
      .filter((r) => r.active !== false && r.nextGenerateAt)
      .map((r) => ({ ...r, ts: new Date(r.nextGenerateAt as string).getTime() }))
      .filter((r) => r.ts >= now && r.ts - now <= week)
      .sort((a, b) => a.ts - b.ts)
      .slice(0, 5);
  })();



  /** 首屏占位:流水 store 与预算/年度收支全部到齐前,不渲染数据块(避免 ¥0 → 真实值的整体重排) */
  const bootLoading = recordsLoading || extraLoading;

  // AI 助手卡片洞察:基于本月真实数据生成(预算进度优先,否则最高支出分类)
  const insight = useMemo(() => {
    if (totalBudget > 0) {
      if (totalUsed <= 0) return '本月预算尚无消耗，记一笔开始吧';
      return pct >= 100
        ? `本月预算已超支，已使用 ${formatMoney(totalUsed)}`
        : `本月预算已使用 ${pct}%（${formatMoney(totalUsed)}/${formatMoney(totalBudget)}）`;
    }
    const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const byCat = new Map<string, number>();
    for (const r of records) {
      if (r.type !== 'EXPENSE' || r.date.slice(0, 7) !== ym) continue;
      const key = r.categoryName ?? '未分类';
      byCat.set(key, (byCat.get(key) ?? 0) + r.amount);
    }
    const top = [...byCat.entries()].sort((a, b) => b[1] - a[1])[0];
    return top ? `本月「${top[0]}」支出最高，共 ${formatMoney(top[1])}` : '本月暂无支出记录，记一笔开始吧';
  }, [totalBudget, totalUsed, pct, records, now]);

  /** 首页收支总览是品牌渐变主卡:取三个渐变色的最亮一档判断,亮卡用深色文字、暗卡用白字,
   *  避免糖果铺这类浅粉渐变上出现白字、也避免黑金账簿的金箔渐变上压白字 */
  const heroFg = (() => {
    const lums = colors.gradient.map((c) => {
      const m = c.match(/hsl\(\s*[\d.]+\s*,\s*[\d.]+%\s*,\s*([\d.]+)%/);
      return m ? Number(m[1]) : 50;
    });
    return Math.max(...lums) > 62 ? '#2a1b1f' : '#ffffff';
  })();
  const heroMuted = alpha(heroFg, 0.72);
  const heroPanel = alpha(heroFg, 0.14);
  /** 白字渐变上再压一层极淡暗纱,保证浅色主题的亮端也够对比 */
  const heroScrim = heroFg === '#ffffff' ? alpha('#000000', 0.12) : 'transparent';
  const statColors = palette.slots?.statCardColors;
  const decoStyle = (d: NonNullable<NonNullable<typeof palette.slots>['decorations']>[number]) => {
    const size = d.size ?? 48;
    const base = { position: 'absolute' as const, width: size, height: size, opacity: d.opacity ?? 1, zIndex: 5 };
    const ox = d.offsetX ?? 0;
    const oy = d.offsetY ?? 0;
    switch (d.position) {
      case 'top-left': return { ...base, top: oy, left: ox };
      case 'top-right': return { ...base, top: oy, right: ox };
      case 'bottom-left': return { ...base, bottom: oy, left: ox };
      case 'bottom-right': return { ...base, bottom: oy, right: ox };
      default: return { ...base, top: oy, alignSelf: 'center' as const };
    }
  };

  return (
    <Screen scroll tabInset refreshing={refreshing} onRefresh={onRefresh}>
      <View className="px-5 pt-4" style={{ position: 'relative' }}>
        {/* 主题固定装饰图（slots.decorations）：支持循环动效（animation/duration/delay） */}
        {palette.slots?.decorations?.map((d, i) => (
          <MotionView key={`deco-${i}`} animation={d.animation} duration={d.duration} delay={d.delay} style={decoStyle(d)}>
            <ExpoImage source={d.image} style={{ width: '100%', height: '100%' }} contentFit="contain" pointerEvents="none" />
          </MotionView>
        ))}
        {/* 主题顶部横幅（slots.headerBanner） */}
        {palette.slots?.headerBanner ? (
          <MotionView
            animation={palette.slots.motions?.banner?.animation}
            duration={palette.slots.motions?.banner?.duration}
            delay={palette.slots.motions?.banner?.delay}
            style={{ marginBottom: 12 }}
          >
            <ExpoImage
              source={palette.slots.headerBanner}
              style={{ width: '100%', height: 116, borderRadius: palette.radius.card }}
              contentFit="cover"
            />
          </MotionView>
        ) : null}
        {/* 主题插槽：首页主视觉插画 + 气泡文案（自定义主题通过 slots 提供） */}
        {(palette.slots?.homeHero || palette.slots?.homeBannerText) ? (
          <FadeInView>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 }}>
              {palette.slots?.homeHero ? (
                <MotionView
                  animation={palette.slots.motions?.hero?.animation}
                  duration={palette.slots.motions?.hero?.duration}
                  delay={palette.slots.motions?.hero?.delay}
                >
                  <ExpoImage source={palette.slots.homeHero} style={{ width: 92, height: 92 }} contentFit="contain" />
                </MotionView>
              ) : null}
              {palette.slots?.homeBannerText ? (
                <View style={{ flex: 1, paddingHorizontal: 14, paddingVertical: 10, borderRadius: palette.radius.card, borderWidth: 2, borderColor: colors.border, backgroundColor: colors.card }}>
                  <Text style={{ fontSize: 14, fontWeight: '700', lineHeight: 20 }}>{palette.slots.homeBannerText}</Text>
                </View>
              ) : null}
            </View>
          </FadeInView>
        ) : null}

        {/* 问候 + AI 助手融合:问候为主视觉,右上角 AI 入口、下方一行洞察。
            未启用 AI ⇒ 只剩问候;已启用未配置 ⇒ 洞察位提示去设置 */}
        <FadeInView>
          <Pressable
            disabled={!ai.enabled}
            onPress={() => { if (!ai.configured) { router.push('/settings'); return; } openAI(); }}
            className="mb-4"
          >
            {/* 头像在最左,问候/洞察靠右成列 —— 消息列表项的经典布局,视线从头像自然落到文字 */}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
              {ai.enabled && (
                <View style={{ width: 46, height: 46, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                  <Text style={{ fontSize: 24 }}>🤖</Text>
                </View>
              )}
              <View style={{ flex: 1 }}>
                <Text variant="muted" style={{ fontSize: 13 }}>{period === '本月' ? '下午好' : '近况概览'}</Text>
                <Text style={{ fontSize: 22, fontWeight: '700', marginTop: 1 }}>{nickname || '朋友'} 👋</Text>
                {ai.enabled && !bootLoading && (
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 6 }}>
                    <Text variant="muted" style={{ fontSize: 12, flex: 1 }} numberOfLines={1}>
                      {ai.configured ? `💡 ${insight}` : 'AI 助手尚未配置模型，点击前往设置'}
                    </Text>
                    <ChevronRight size={12} color={colors.mutedForeground} />
                  </View>
                )}
              </View>
            </View>
          </Pressable>
        </FadeInView>

        {/* 数据未就绪时统一占位,避免先渲染 ¥0 总览 / 空预算 / 空流水再整体重排 */}
        {bootLoading && <LoadingState paddingVertical={90} text="正在加载账本数据..." />}
        {!bootLoading && (
        <>
        <FadeInView index={1}>
          {/* 卡壳固定,内部横向滑动切换月度/年度 —— 整卡滑动时背景跟着位移,观感很跳 */}
          <Card variant="gradient" style={{ marginBottom: 12 }}>
            {/* 内边距放在内容层:暗纱要铺满整张渐变卡,不能落在带 padding 的容器里(会被内缩成一块) */}
            <View style={{ padding: 12 }}>
            {/* 头部:期间左上、指示点右上 —— 视觉重心上移,底部留给资产行 */}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={{ color: heroMuted, fontSize: 11.5, fontWeight: '600' }}>
                {overviewPages[activeIdx].periodLabel}
              </Text>
              <View style={{ flexDirection: 'row', gap: 5 }}>
                {[0, 1].map((i) => (
                  <View key={i} style={{ width: 5, height: 5, borderRadius: 2.5, backgroundColor: activeIdx === i ? heroFg : alpha(heroFg, 0.35) }} />
                ))}
              </View>
            </View>

            {/* 数字区:卡内滑动,只有结余/收支跟着翻页 */}
            <ScrollView
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onLayout={(e) => setInnerW(e.nativeEvent.layout.width)}
              onScroll={(e) => {
                const idx = Math.round(e.nativeEvent.contentOffset.x / (innerW || 1));
                setActiveIdx(Math.max(0, Math.min(idx, 1)));
              }}
              scrollEventThrottle={16}
              onMomentumScrollEnd={(e) => {
                const idx = Math.round(e.nativeEvent.contentOffset.x / (innerW || 1));
                setActiveIdx(idx);
                setPeriod(idx >= 1 ? '当年' : '本月');
              }}
              style={{ marginTop: 10 }}
            >
              {overviewPages.map((d) => (
                <View key={d.key} style={{ width: innerW || undefined }}>
                  <Text style={{ color: heroMuted, fontSize: 11, marginTop: 8 }}>
                    {d.key === '本月' ? '本月结余' : '本年结余'}
                  </Text>
                  <Text
                    style={{ color: heroFg, fontSize: 32, fontWeight: '800', fontVariant: ['tabular-nums'], marginTop: 1 }}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                  >
                    {formatMoneyShort(d.net)}
                  </Text>

                  {/* 收支两个块:语义色标识,底色与卡片同系;主题 statCardColors 可分别定制收入/支出卡片底色 */}
                  <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                    <View style={{ flex: 1, borderRadius: 12, backgroundColor: statColors?.income ?? heroPanel, paddingVertical: 8, paddingHorizontal: 10 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <ArrowUpRight size={11} color={colors.income} />
                        <Text style={{ color: statColors?.foreground ?? heroMuted, fontSize: 10.5 }}>收入</Text>
                      </View>
                      <Text style={{ color: statColors?.foreground ?? heroFg, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'], marginTop: 2 }}>
                        {formatMoneyShort(d.income)}
                      </Text>
                    </View>
                    <View style={{ flex: 1, borderRadius: 12, backgroundColor: statColors?.expense ?? heroPanel, paddingVertical: 8, paddingHorizontal: 10 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <ArrowDownRight size={11} color={colors.expense} />
                        <Text style={{ color: statColors?.foreground ?? heroMuted, fontSize: 10.5 }}>支出</Text>
                      </View>
                      <Text style={{ color: statColors?.foreground ?? heroFg, fontSize: 14, fontWeight: '700', fontVariant: ['tabular-nums'], marginTop: 2 }}>
                        {formatMoneyShort(d.expense)}
                      </Text>
                    </View>
                  </View>
                </View>
              ))}
            </ScrollView>
            </View>

            {/* 极淡暗纱:压在白字渐变上,保证浅色主题的亮端也够对比 */}
            <View pointerEvents="none" style={[StyleSheet.absoluteFill, { backgroundColor: heroScrim }]} />
            {/* 主题卡片插画（slots.cardIllustrations.hero）：如现金流宝箱 */}
            {palette.slots?.cardIllustrations?.hero ? (
              <MotionView
                animation={palette.slots.motions?.cardArt?.animation}
                duration={palette.slots.motions?.cardArt?.duration}
                delay={palette.slots.motions?.cardArt?.delay}
                style={{ position: 'absolute', right: 8, bottom: 6, width: 68, height: 68, opacity: 0.96 }}
              >
                <ExpoImage
                  source={palette.slots.cardIllustrations.hero}
                  style={{ width: '100%', height: '100%' }}
                  contentFit="contain"
                  pointerEvents="none"
                />
              </MotionView>
            ) : null}
          </Card>
        </FadeInView>

        {/* 快捷操作:四张并排小卡(卡片化后与主卡形成重量层级);「导入」切到流水页并弹出其导入面板 */}
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
          {[
            { icon: Plus, label: '记一笔', onPress: () => openRecord() },
            { icon: FileUp, label: '导入', onPress: () => { openImportSheet(); router.push('/(tabs)/records'); } },
            { icon: MessageSquareText, label: '短信/通知', onPress: () => router.push('/sms-import') },
            { icon: Camera, label: '图片记账', onPress: () => setImagePickerOpen(true) },
          ].map((a) => (
            <Pressable
              key={a.label}
              onPress={a.onPress}
              style={[
                {
                  flex: 1, alignItems: 'center', gap: 7, paddingVertical: 12,
                  borderRadius: palette.radius.input,
                  backgroundColor: colors.card,
                  borderWidth: palette.cardStyle.borderWidth,
                  borderColor: palette.id === 'rococo' ? alpha(colors.accent, 0.42) : colors.border,
                },
                glassCardStyle(palette),
              ]}
            >
              <View
                style={{
                  width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: alpha(colors.primary, 0.12), borderWidth: 1, borderColor: alpha(colors.primary, 0.22),
                }}
              >
                <a.icon size={16} color={colors.primary} />
              </View>
              <Text style={{ fontSize: 11, color: colors.foreground }} numberOfLines={1}>{a.label}</Text>
            </Pressable>
          ))}
        </View>

        {/* 最近流水：横向卡片流（参考内容型 App 的「继续观看」），快速扫一眼最近发生的事 */}
        {records.length > 0 && (
          <FadeInView index={3}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <Text style={{ fontSize: 20, fontWeight: '800' }}>最近流水</Text>
              <Pressable onPress={() => router.push('/(tabs)/records')} style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                <Text variant="muted" style={{ fontSize: 12 }}>全部</Text>
                <ChevronRight size={13} color={colors.mutedForeground} />
              </Pressable>
            </View>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginBottom: 14 }}
              contentContainerStyle={{ gap: 10, paddingRight: 4 }}
            >
              {records.slice(0, 8).map((r) => {
                const isIncome = r.type === 'INCOME';
                const isTransfer = r.type === 'TRANSFER';
                const amountColor = isTransfer ? colors.primary : isIncome ? colors.income : colors.expense;
                const sign = isTransfer ? '' : isIncome ? '+' : '-';
                return (
                  <View
                    key={r.id}
                    style={{
                      width: 148,
                      padding: 12,
                      borderRadius: 16,
                      backgroundColor: colors.card,
                      borderWidth: palette.cardStyle.borderWidth,
                      borderColor: palette.id === 'rococo' ? alpha(colors.accent, 0.42) : colors.border,
                    }}
                  >
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: amountColor }} />
                      <Text style={{ fontSize: 12.5, fontWeight: '600', flex: 1 }} numberOfLines={1}>
                        {r.categoryName || r.categoryCode || '未分类'}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 17, fontWeight: '700', marginTop: 8, color: amountColor, fontVariant: ['tabular-nums'] }} numberOfLines={1}>
                      {sign}{formatMoneyShort(r.amount)}
                    </Text>
                    <Text variant="muted" style={{ fontSize: 10.5, marginTop: 4 }} numberOfLines={1}>
                      {(r.date || '').slice(5, 10)}{r.remark ? ` · ${r.remark}` : ''}
                    </Text>
                  </View>
                );
              })}
            </ScrollView>
          </FadeInView>
        )}

        {/* 预算(当月无预算数据时不展示) */}
        {monthlyBudgets.length > 0 && (
          <FadeInView index={2}>
            <Card className="px-5 py-4 mb-3">
              {/* 点击头部展开/收起本月明细 */}
              <Pressable onPress={() => setBudgetExp((v) => !v)} style={{ gap: 2 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <Text variant="muted" style={{ fontSize: 12 }}>本月总预算</Text>
                      {/* 轻量预警角标:替代原先独立的「预算预警」卡片,与 Web 首页一致 */}
                      {dangerBudgetCount > 0 ? (
                        <Badge tone="danger">⚠ {dangerBudgetCount} 项超支</Badge>
                      ) : warnBudgetCount > 0 ? (
                        <Badge tone="warning">{warnBudgetCount} 项接近上限</Badge>
                      ) : null}
                    </View>
                    <Text style={{ fontSize: 22, fontWeight: '700', fontVariant: ['tabular-nums'], marginTop: 2 }}>{formatMoney(totalBudget)}</Text>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <Text style={{ color: colors.primary, fontSize: 13, fontWeight: '600' }}>{pct}%</Text>
                  </View>
                </View>
                <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.muted, marginTop: 12, overflow: 'hidden' }}>
                  <View style={{ width: `${pct}%`, height: '100%', backgroundColor: colors.primary, borderRadius: 4 }} />
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 8 }}>
                  <Text variant="muted" style={{ fontSize: 11 }}>已用 {formatMoney(totalUsed)}</Text>
                  <Text variant="muted" style={{ fontSize: 11 }}>剩余 {formatMoney(totalBudget - totalUsed)}</Text>
                </View>
              </Pressable>

              <Collapse open={budgetExp}>
                <View style={{ borderTopWidth: 1, borderTopColor: colors.hairline, marginTop: 14, paddingTop: 10 }}>
                  {monthlyBudgets.map((b) => {
                    const bp = b.amount ? Math.min(100, Math.round((b.actualAmount / b.amount) * 100)) : 0;
                    return (
                      <View key={b.id} style={{ marginBottom: 12 }}>
                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 5 }}>
                          <Text style={{ fontSize: 13 }}>{b.name}</Text>
                          <Text variant="muted" style={{ fontSize: 12, fontVariant: ['tabular-nums'] }}>{formatMoney(b.actualAmount)} / {formatMoney(b.amount)}</Text>
                        </View>
                        <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.muted, overflow: 'hidden' }}>
                          <View style={{ width: `${bp}%`, height: '100%', backgroundColor: bp >= 100 ? colors.expense : colors.primary, borderRadius: 3 }} />
                        </View>
                      </View>
                    );
                  })}
                </View>
              </Collapse>
            </Card>
          </FadeInView>
        )}

        {/* 本月支出 Top3(点击右上角跳统计页) */}
        {topExpense.length > 0 && (
          <FadeInView index={6}>
            <Card className="px-5 py-4 mb-3">
              <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
                <Text style={{ fontSize: 14, fontWeight: '600' }}>本月支出 Top{topExpense.length}</Text>
                <Pressable onPress={() => router.push('/(tabs)/stats')} style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                  <Text variant="muted" style={{ fontSize: 11 }}>查看统计</Text>
                  <ChevronRight size={12} color={colors.mutedForeground} />
                </Pressable>
              </View>
              {topExpense.map((c, i) => (
                <View key={c.key} style={{ marginBottom: i === topExpense.length - 1 ? 0 : 10 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}>
                    <Text style={{ fontSize: 12.5, flex: 1, marginRight: 8 }} numberOfLines={1}>{i + 1}. {c.label}</Text>
                    <Text style={{ fontSize: 12.5, fontWeight: '600', fontVariant: ['tabular-nums'] }}>{formatMoneyShort(c.amount)}</Text>
                  </View>
                  <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.muted, overflow: 'hidden' }}>
                    <View
                      style={{ width: `${topExpenseMax ? Math.max(6, Math.round((c.amount / topExpenseMax) * 100)) : 0}%`, height: '100%', backgroundColor: colors.primary, borderRadius: 3 }}
                    />
                  </View>
                </View>
              ))}
            </Card>
          </FadeInView>
        )}

        {/* 固定收支待办:未来 7 天内将生成,仅在有项时展示 */}
        {recurringDue.length > 0 && (
          <FadeInView index={7}>
            <Card className="px-5 py-4 mb-3">
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                <CalendarClock size={14} color={colors.primary} />
                <Text style={{ fontSize: 14, fontWeight: '600' }}>近 7 天固定收支</Text>
              </View>
              {recurringDue.map((r, i) => (
                <View
                  key={r.id}
                  style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 8, borderTopWidth: i > 0 ? 1 : 0, borderTopColor: colors.hairline }}
                >
                  <Text style={{ fontSize: 12.5, flex: 1, marginRight: 8 }} numberOfLines={1}>
                    {r.categoryCode || '未分类'}{r.accountName ? ` · ${r.accountName}` : ''}
                  </Text>
                  <Text variant="muted" style={{ fontSize: 12, fontVariant: ['tabular-nums'] }}>
                    {(r.nextGenerateAt as string).slice(5, 10)} · {formatMoneyShort(r.amount)}
                  </Text>
                </View>
              ))}
            </Card>
          </FadeInView>
        )}



        </>
        )}

        {/* 图片记账:拍照/相册选择(风格与 app 内其它弹层一致) */}
        <FormSheet visible={imagePickerOpen} title="图片记账" onClose={() => setImagePickerOpen(false)}>
          <View style={{ gap: 10, paddingBottom: 8 }}>
            <Pressable
              onPress={() => { setImagePickerOpen(false); void pickReceipt(true); }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 12, backgroundColor: colors.muted }}
            >
              <View style={{ width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                <Camera size={18} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14, fontWeight: '600' }}>拍照</Text>
                <Text variant="muted" style={{ fontSize: 11.5, marginTop: 1 }}>拍摄小票/收据,自动识别金额与日期</Text>
              </View>
            </Pressable>
            <Pressable
              onPress={() => { setImagePickerOpen(false); void pickReceipt(false); }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderRadius: 12, backgroundColor: colors.muted }}
            >
              <View style={{ width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                <FileUp size={18} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 14, fontWeight: '600' }}>从相册选择</Text>
                <Text variant="muted" style={{ fontSize: 11.5, marginTop: 1 }}>选择已保存的小票或账单截图</Text>
              </View>
            </Pressable>
          </View>
        </FormSheet>
      </View>
    </Screen>
  );
}
