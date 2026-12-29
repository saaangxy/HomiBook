import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, ScrollView, TextInput, useWindowDimensions, View, type ViewStyle } from 'react-native';
import Animated, {
  Easing, interpolate, useAnimatedProps, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withSpring, withTiming,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, CheckCircle2, ChevronDown, FileText } from 'lucide-react-native';
import { useTheme, alpha, haptics, motion, semanticTypeColor } from '@/theme';
import { Text } from '@/components/ui/Text';
import { TextureSurface } from '@/components/ui/TextureSurface';
import { FormSheet } from '@/components/chrome/FormSheet';
import { ChipSelect } from '@/components/ui/ChipSelect';
import { notifyPageRefresh } from '@/components/chrome/chrome';
import { showToast } from '@/components/chrome/Toast';
import { importExportApi } from '@/services/settings';
import { useRecords } from '@/stores/records';
import { useAuth } from '@/stores/auth';
import { fetchBookMembers } from '@/services/records';
import {
  analyzeImportCsv, confirmImport, isBillFile, previewImport, type DictEntry, type ImportPreviewResult, type ParsedImportRow, } from '@/services/import';
import {
  ACCOUNT_TYPE_LABELS, IMPORT_COLUMN_FIELDS, IMPORT_SOURCE_DEFS, IMPORT_TYPE_LABELS, TYPE_TO_GROUP,
  adoptSuggestedAccountResolutions, autoDetectColumns, autoDetectTypeMapping, canProceedImport,
  computeImportProgress, detectTypeValues, initAccountResolutions, isColumnMappingValid, matchAccountInPool,
  mergeAccountCreations, type AccountResolution, type ImportColumnField, type ImportSource, accountLabel,
  buildCategoryResolutionKey, findBestCategoryResolution, initCategoryResolutionDrafts,
  toAccountResolutionPayload, toCategoryResolutionEntries, toCategoryResolutionPayload,
  toUnrecognizedResolutionPayload, applyUnrecognizedAccountDefaults, collectPendingAccountNames,
  matchImportOwnerMember,
  type CategoryResolutionDraft, type UnrecognizedResolutionDraft,
} from '@homibook/core';



// 类型语义色随主题(semanticTypeColor);映射未命中等警示色保持固定琥珀
// 收支类型 → 字典组映射(TYPE_TO_GROUP)统一来自 @homibook/core
/** 列表「分页渲染」步长:一次渲染太多行会让移动端列表卡顿(点「加载更多」逐批追加) */
const PREVIEW_PAGE_SIZE = 30;
const CONFIRM_PAGE_SIZE = 50;

const GROUP_LABELS: Record<string, string> = {
  transaction_category_expense: '支出分类',
  transaction_category_income: '收入分类',
  transaction_category_transfer: '转账分类',
};

type Step = 'source' | 'upload' | 'columnMapping' | 'preview' | 'confirm' | 'result';

// 账户解析类型与默认值初始化统一来自 @homibook/core(与 AI 导入卡共用策略)

// 分类决议草稿的类型与初始化统一来自 @homibook/core（见 import-wizard）

interface PickedFile {
  uri: string;
  name: string;
  size: number;
}

/** 缺转入账户转账的目标账户草稿(与移动端 AI 导入卡同形) */
type TransferDraft = { kind: 'existing'; accountId: string } | { kind: 'new'; name: string; type: string };

/** 底部弹出选项选择器(字段映射/分类/账户/类型共用) */
function OptionPickerSheet({
  visible,
  title,
  options,
  onClose,
  onSelect,
}: {
  visible: boolean;
  title: string;
  options: { value: string; label: string; group?: string }[];
  onClose: () => void;
  onSelect: (value: string) => void;
}) {
  const { colors, palette } = useTheme();
  const textured = palette.decor.cardImage != null;
  const groups = useMemo(() => {
    const g = new Map<string, { value: string; label: string }[]>();
    for (const o of options) {
      const key = o.group ?? '';
      (g.get(key) ?? g.set(key, []).get(key)!).push(o);
    }
    return Array.from(g.entries());
  }, [options]);

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <KeyboardAvoidingView style={{ flex: 1, justifyContent: 'flex-end' }} behavior="padding">
      <Pressable style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.5)' }} onPress={onClose} />
      <TextureSurface style={{ position: 'absolute', left: 0, right: 0, bottom: 0, maxHeight: '65%', backgroundColor: colors.card, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingBottom: 12, borderWidth: textured ? 1 : 0, borderColor: textured ? alpha(colors.primary, 0.35) : 'transparent' }} imageStyle={{ borderTopLeftRadius: 22, borderTopRightRadius: 22 }}>
        <View style={{ alignItems: 'center', paddingTop: 10, paddingBottom: 8 }}>
          <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: colors.muted }} />
          <Text style={{ fontSize: 15, fontWeight: '700', marginTop: 8 }}>{title}</Text>
        </View>
        <ScrollView style={{ maxHeight: 420 }} showsVerticalScrollIndicator={false}>
          {groups.map(([group, items]) => (
            <View key={group || '_'} onStartShouldSetResponder={() => true}>
              {group ? (
                <Text variant="muted" style={{ fontSize: 11, letterSpacing: 1, paddingHorizontal: 20, paddingTop: 10, paddingBottom: 4 }}>{group}</Text>
              ) : null}
              {items.map((o) => (
                <Pressable
                  key={o.value}
                  onPress={() => {
                    haptics.tap();
                    onSelect(o.value);
                    onClose();
                  }}
                  style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 12 }}
                >
                  <Text style={{ fontSize: 14, color: colors.foreground, flex: 1 }}>{o.label}</Text>
                </Pressable>
              ))}
            </View>
          ))}
        </ScrollView>
      </TextureSurface>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const STEP_ORDER: Step[] = ['source', 'upload', 'columnMapping', 'preview', 'confirm', 'result'];

/** 步骤切换过渡：按 step 重挂载播放滑入 + 淡入（下一步从右、上一步从左） */
function StepTransition({ direction, children }: { direction: 'next' | 'prev'; children: ReactNode }) {
  const progress = useSharedValue(0);
  useEffect(() => {
    progress.value = withTiming(1, { duration: motion.duration.slow, easing: motion.easing });
  }, [progress]);
  const style = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [{ translateX: (1 - progress.value) * (direction === 'next' ? 20 : -20) }],
  }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

const AnimatedPath = Animated.createAnimatedComponent(Path);

/** 成功动效里的星光点：错峰闪烁 */
function SparkleDot({ delay, style }: { delay: number; style: ViewStyle }) {
  const { colors } = useTheme();
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = withDelay(delay, withRepeat(withTiming(1, { duration: 1300, easing: Easing.inOut(Easing.ease) }), -1, true));
  }, [delay, p]);
  const anim = useAnimatedStyle(() => ({
    opacity: p.value * 0.9,
    transform: [{ scale: 0.5 + p.value * 0.7 }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      style={[{ position: 'absolute', width: 6, height: 6, borderRadius: 3, backgroundColor: colors.income }, style, anim]}
    />
  );
}

/** 导入完成成功动效：徽章回弹 + 勾选描边 + 光环扩散 + 星光闪烁 + 文案上浮 */
function ImportSuccessView({ imported, accountsCreated }: { imported: number; accountsCreated: number }) {
  const { colors } = useTheme();
  const badge = useSharedValue(0);
  const check = useSharedValue(40);
  const ring = useSharedValue(0);
  const ringDelay = useSharedValue(0);
  const text = useSharedValue(0);

  useEffect(() => {
    badge.value = withSpring(1, motion.spring.bouncy);
    check.value = withDelay(260, withTiming(0, { duration: 420, easing: motion.easing }));
    text.value = withDelay(220, withTiming(1, { duration: 420, easing: motion.easing }));
    ring.value = withRepeat(withTiming(1, { duration: 1600, easing: Easing.out(Easing.quad) }), -1, false);
    ringDelay.value = withDelay(600, withRepeat(withTiming(1, { duration: 1600, easing: Easing.out(Easing.quad) }), -1, false));
  }, [badge, check, ring, ringDelay, text]);

  const badgeStyle = useAnimatedStyle(() => ({
    opacity: Math.min(1, badge.value * 1.5),
    transform: [{ scale: badge.value }],
  }));
  const ringStyle = useAnimatedStyle(() => ({
    opacity: interpolate(ring.value, [0, 0.15, 1], [0, 0.7, 0]),
    transform: [{ scale: interpolate(ring.value, [0, 1], [0.85, 1.7]) }],
  }));
  const ringDelayStyle = useAnimatedStyle(() => ({
    opacity: interpolate(ringDelay.value, [0, 0.15, 1], [0, 0.5, 0]),
    transform: [{ scale: interpolate(ringDelay.value, [0, 1], [0.85, 1.7]) }],
  }));
  const textStyle = useAnimatedStyle(() => ({
    opacity: text.value,
    transform: [{ translateY: (1 - text.value) * 10 }],
  }));
  const checkProps = useAnimatedProps(() => ({ strokeDashoffset: check.value }));

  return (
    <View style={{ alignItems: 'center', paddingVertical: 40 }}>
      <View style={{ width: 112, height: 112, alignItems: 'center', justifyContent: 'center', marginBottom: 8 }}>
        <Animated.View style={[{ position: 'absolute', width: 96, height: 96, borderRadius: 48, borderWidth: 2, borderColor: alpha(colors.income, 0.4) }, ringStyle]} />
        <Animated.View style={[{ position: 'absolute', width: 96, height: 96, borderRadius: 48, borderWidth: 2, borderColor: alpha(colors.income, 0.25) }, ringDelayStyle]} />
        <SparkleDot delay={0} style={{ left: 4, top: 14 }} />
        <SparkleDot delay={300} style={{ right: 2, top: 30, width: 5, height: 5, borderRadius: 2.5 }} />
        <SparkleDot delay={550} style={{ left: 10, bottom: 20, width: 5, height: 5, borderRadius: 2.5 }} />
        <SparkleDot delay={550} style={{ right: 8, bottom: 8 }} />
        <Animated.View
          style={[
            {
              width: 72, height: 72, borderRadius: 36, backgroundColor: colors.income,
              alignItems: 'center', justifyContent: 'center',
              shadowColor: colors.income, shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 4 }, elevation: 5,
            },
            badgeStyle,
          ]}
        >
          <Svg width={40} height={40} viewBox="0 0 52 52">
            <AnimatedPath
              d="M14 27.5 L22.5 36 L38 18"
              stroke="#ffffff"
              strokeWidth={5}
              strokeLinecap="round"
              strokeLinejoin="round"
              fill="none"
              strokeDasharray={[40, 40]}
              animatedProps={checkProps}
            />
          </Svg>
        </Animated.View>
      </View>
      <Animated.View style={[{ alignItems: 'center' }, textStyle]}>
        <Text style={{ fontSize: 17, fontWeight: '700' }}>成功导入 {imported} 条记录</Text>
        {accountsCreated > 0 ? (
          <Text variant="muted" style={{ fontSize: 13, marginTop: 6 }}>同时创建了 {accountsCreated} 个新账户</Text>
        ) : null}
      </Animated.View>
    </View>
  );
}

interface ImportSheetProps {
  visible: boolean;
  onClose: () => void;
  bookId: string;
  dictCodes: DictEntry[];
  /**
   * 预置预览(短信等无文件来源):传入后直接进入「预览处理」步骤,
   * 跳过 来源/上传/列映射 三步;source 也由它固定(如 'sms')。
   * 关闭时由调用方清空,下次打开会重新应用。
   */
  presetPreview?: { source: string; preview: ImportPreviewResult } | null;
  /**
   * 预置预览的服务端裁决(短信 / 通知记账提供:→ /api/sms/check)。
   * 短信路径没有文件,无法用 /records/import/check;由它把当前决议交给服务端,
   * 服务端用与文件导入同一套 remapImportRows 判定能否继续。
   * 缺省时退回本地判定(与 core canProceedImport 同源)。
   */
  presetServerCheck?: (input: {
    ownerId?: string;
    accountResolutions: {
      sourceAccountName: string;
      action: 'create' | 'existing';
      targetAccountId?: string;
      targetAccountName?: string;
      accountType?: string;
    }[];
    categoryResolutions: {
      sourceCategory: string;
      targetCategoryCode: string;
      recordType?: string;
      payerContains?: string;
      descriptionContains?: string;
    }[];
    unrecognizedResolutions: {
      rowIndex: number;
      type?: string;
      accountId?: string;
      toAccountId?: string;
      categoryCode?: string;
    }[];
    transferResolutions?: { rowIndex: number; toAccountId?: string; toAccountName?: string; toAccountType?: string }[];
    ownerResolutions?: { sourceOwnerName: string; targetOwnerId?: string; useDefault?: boolean }[];
    confirmSkipUnrecognized: boolean;
  }) => Promise<{ canProceed: boolean; blockReasons: string[] }>;
  /** 导入成功回调(短信页据此把已导入的候选移出列表) */
  onImported?: (result: { imported: number; accountsCreated: number }) => void;
}

// 流水导入向导(复刻 web ImportDialog):来源 → 上传 → (CSV 列映射) → 预览处理 → 确认 → 结果
export function ImportSheet({ visible, onClose, bookId, dictCodes, presetPreview, presetServerCheck, onImported }: ImportSheetProps) {
  const { colors, palette } = useTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const { accounts } = useRecords();
  const isPreset = !!presetPreview;

  // 内容区高度上限:整屏 − 上下安全区 − (把手+标题+底部按钮+内边距 ≈ 210)。
  // 用动态值替代原先硬编码的 520:小屏/横屏下弹窗总高会超过窗口,底部按钮被裁掉。
  const scrollMaxHeight = Math.max(220, windowHeight - insets.top - insets.bottom - 210);

  const [step, setStep] = useState<Step>('source');
  // 步骤切换方向:决定内容区是从右滑入(下一步)还是从左滑入(上一步)
  const [stepDir, setStepDir] = useState<'next' | 'prev'>('next');
  const [source, setSource] = useState<ImportSource>('alipay');
  const [file, setFile] = useState<PickedFile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // CSV 分析结果
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [csvSampleRows, setCsvSampleRows] = useState<Record<string, string>[]>([]);
  const [csvTotalRows, setCsvTotalRows] = useState(0);
  const [headerRow, setHeaderRow] = useState<string>('');
  const [columnMapping, setColumnMapping] = useState<Partial<Record<ImportColumnField, string>>>({});
  const [typeMapping, setTypeMapping] = useState<Record<string, string>>({});
  /** 无收支类型列时的整表固定类型；'' = 按金额正负推断 */
  const [fixedType, setFixedType] = useState('');
  const [picker, setPicker] = useState<{ kind: 'column' | 'type-value' | 'acct-type' | 'account' | 'category' | 'owner' | 'owner-map' | 'unrec-type' | 'unrec-acct' | 'unrec-toacct' | 'unrec-cat' | 'transfer-toacct' | 'transfer-toacct-type' | 'owner-confirm' | 'prev-type' | 'prev-cat' | 'prev-acct'; key?: string } | null>(null);

  // 预览结果
  const [preview, setPreview] = useState<ImportPreviewResult | null>(null);
  // 分页渲染:可见条数(点「加载更多」逐批追加,避免一次渲染几百行导致卡顿)
  const [prevVisible, setPrevVisible] = useState(PREVIEW_PAGE_SIZE);
  // 预览列表筛选(参考 web:类型/原始分类/账户)
  const [prevFilterType, setPrevFilterType] = useState('');
  const [prevFilterCategory, setPrevFilterCategory] = useState('');
  const [prevFilterAccount, setPrevFilterAccount] = useState('');
  const [confirmVisible, setConfirmVisible] = useState(CONFIRM_PAGE_SIZE);
  const [accountRes, setAccountRes] = useState<Record<string, AccountResolution>>({});
  const [categoryRes, setCategoryRes] = useState<Record<string, CategoryResolutionDraft>>({});
  // toAccountId(转入账户)仅在类型为「转账」时使用
  const [unrecognizedRes, setUnrecognizedRes] = useState<Record<number, UnrecognizedResolutionDraft>>({});
  // 未识别行「同意跳过」需用户显式勾选(门禁见 core canProceedImport)
  const [agreeSkipUnrecognized, setAgreeSkipUnrecognized] = useState(false);
  // 缺转入账户的转账行:逐行/批量指定已有账户或新建转入目标账户
  const [transferRes, setTransferRes] = useState<Record<number, TransferDraft>>({});
  // 归属人列映射:来源归属人名 → 成员 id 或 '__default__'(不按列分配)
  const [ownerRes, setOwnerRes] = useState<Record<string, string>>({});

  // 确认导入
  const [selectedOwnerId, setSelectedOwnerId] = useState('__self__');
  const [bookMembers, setBookMembers] = useState<{ userId: string; name: string }[]>([]);
  const [importResult, setImportResult] = useState<{ imported: number; accountsCreated: number } | null>(null);

  const allDictItems = dictCodes;

  // 打开时拉取账本成员(归属人选择)
  useEffect(() => {
    if (visible && bookId) {
      fetchBookMembers(bookId)
        .then((ms) => setBookMembers(ms.map((m) => ({ userId: m.userId || m.id, name: m.nickname }))))
        .catch(() => {});
    }
  }, [visible, bookId]);

  // 实际归属人(多成员账本下,候选/匹配切换到归属人名下账户)
  const auth = useAuth();
  const currentUserId = auth.user?.id ?? '';
  const effectiveOwnerId = selectedOwnerId === '__self__' ? currentUserId : selectedOwnerId;
  const ownerPool = useMemo(
    () => accounts.filter((a) => a.status === 'ACTIVE' && (!effectiveOwnerId || a.ownerId === effectiveOwnerId)),
    [accounts, effectiveOwnerId],
  );
  const multiOwnerAccounts = new Set(accounts.filter((a) => a.ownerId).map((a) => a.ownerId)).size > 1;

  // 预览筛选:候选(原始分类/账户去重)与过滤结果(同 web filteredRecords)
  const previewCategories = useMemo(
    () => (preview ? (Array.from(new Set(preview.records.map((r) => r.categoryCode).filter(Boolean))) as string[]) : []),
    [preview],
  );
  const previewAccounts = useMemo(
    () => (preview ? (Array.from(new Set(preview.records.map((r) => r.accountName).filter(Boolean))) as string[]) : []),
    [preview],
  );
  const filteredPreview = preview
    ? preview.records.filter((r) => {
        if (prevFilterType && r.type !== prevFilterType) return false;
        if (prevFilterCategory && r.categoryCode !== prevFilterCategory) return false;
        if (prevFilterAccount && r.accountName !== prevFilterAccount) return false;
        return true;
      })
    : [];

  const reset = () => {
    setStep('source');
    setStepDir('next');
    setSource('alipay');
    setFile(null);
    setLoading(false);
    setError('');
    setCsvHeaders([]);
    setCsvSampleRows([]);
    setCsvTotalRows(0);
    setHeaderRow('');
    setColumnMapping({});
    setTypeMapping({});
    setFixedType('');
    setPicker(null);
    setPreview(null);
    setPrevVisible(PREVIEW_PAGE_SIZE);
    setPrevFilterType('');
    setPrevFilterCategory('');
    setPrevFilterAccount('');
    setConfirmVisible(CONFIRM_PAGE_SIZE);
    setAccountRes({});
    setCategoryRes({});
    setUnrecognizedRes({});
    setAgreeSkipUnrecognized(false);
    setTransferRes({});
    setOwnerRes({});
    setSelectedOwnerId('__self__');
    setImportResult(null);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  /** 按步骤顺序切换并记录方向，供内容区滑入动画区分「下一步 / 上一步」 */
  const goStep = (next: Step) => {
    setStepDir(STEP_ORDER.indexOf(next) >= STEP_ORDER.indexOf(step) ? 'next' : 'prev');
    setStep(next);
  };

  const pickFile = async () => {
    const DocumentPicker = await import('expo-document-picker');
    // 不按 MIME 过滤(说明见 services/import.ts:isBillFile):Android SAF 对 CSV 报的 MIME
    // 不统一(text/plain、application/octet-stream、text/comma-separated-values…),按
    // 'text/csv' 过滤会让 CSV 在系统选择器里不可见。放开后按扩展名校验并给出提示。
    const result = await DocumentPicker.getDocumentAsync({
      multiple: false,
      copyToCacheDirectory: true,
      type: '*/*',
    });
    if (result.canceled || !result.assets?.length) return null;
    const asset = result.assets[0];
    const name = asset.name || 'bill.csv';
    if (!isBillFile(name)) {
      setError(`不支持的格式「${name}」:请选择 CSV / XLS / XLSX / PDF 格式的账单文件`);
      return null;
    }
    return { uri: asset.uri, name, size: asset.size ?? 0 };
  };

  // ── 步骤流转 ──

  const goUpload = async (src: ImportSource) => {
    setSource(src);
    // 切换来源重新进入上传步骤时,清空上一次选择的文件
    setFile(null);
    setError('');
    goStep('upload');
    await haptics.tap();
  };

  const handlePickFile = async () => {
    try {
      const f = await pickFile();
      if (f) {
        setFile(f);
        setError('');
      }
    } catch (e: any) {
      setError(e.message);
    }
  };

  const handleAnalyze = async () => {
    if (!file) return;
    setLoading(true);
    setError('');
    try {
      const hr = headerRow.trim() ? parseInt(headerRow.trim(), 10) : undefined;
      const result = await analyzeImportCsv(file.uri, file.name, Number.isNaN(hr as number) ? undefined : hr);
      const headers = result.headers.filter((h) => h !== '');
      setCsvHeaders(headers);
      setCsvSampleRows(result.sampleRows);
      setCsvTotalRows(result.totalRows);
      const detected = (result.columnMapping as Partial<Record<ImportColumnField, string>> | undefined) ?? autoDetectColumns(result.headers);
      setColumnMapping(detected);
      if (detected.type) {
        setTypeMapping((result.typeMapping as Record<string, string> | undefined) ?? autoDetectTypeMapping(detectTypeValues(detected.type, result.sampleRows)) as Record<string, string>);
      } else {
        setTypeMapping({});
      }
      goStep('columnMapping');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const handleParse = async () => {
    if (!file || !bookId) return;
    setLoading(true);
    setError('');
    try {
      const result = await previewImport(file.uri, file.name, {
        source,
        accountBookId: bookId,
        columnMapping: source === 'csv' ? columnMapping : undefined,
        typeMapping: source === 'csv' ? typeMapping : undefined,
        headerRow: source === 'csv' && headerRow.trim() ? parseInt(headerRow.trim(), 10) : undefined,
        fixedType: source === 'csv' && fixedType ? fixedType : undefined,
      });
      applyPreview(result);
      goStep('preview');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  const applyPreview = (result: ImportPreviewResult) => {
    setPreview(result);
    // 新预览重置列表筛选与展开状态
    setPrevFilterType('');
    setPrevFilterCategory('');
    setPrevFilterAccount('');
    setPrevVisible(PREVIEW_PAGE_SIZE);
    // 初始化账户解析:有候选默认选第一个,无候选默认新建(统一策略见 core initAccountResolutions)
    setAccountRes(initAccountResolutions(result.unmatchedAccounts));
    // 初始化分类解析（移动端默认不保存规则，与改造前的 save:false 一致）
    setCategoryRes(initCategoryResolutionDrafts(result.unmatchedCategories, {
      saveByDefault: false,
      dictItems: result.allDictItems,
    }));
    setUnrecognizedRes({});
    setTransferRes({});
    setOwnerRes({});
  };

  // 预置预览(短信路径):打开即落到「预览处理」步骤(与文件向导共用同一套预览/确认 UI)
  useEffect(() => {
    if (!visible || !presetPreview) return;
    setSource(presetPreview.source as ImportSource);
    applyPreview(presetPreview.preview);
    goStep('preview');
  }, [visible, presetPreview]);

  // 切换归属人后:已选的已有账户/新建账户归属切换到该归属人名下
  const handleOwnerChange = (ownerId: string) => {
    setSelectedOwnerId(ownerId);
    const targetId = ownerId === '__self__' ? currentUserId : ownerId;
    const pool = accounts.filter((a) => a.status === 'ACTIVE' && (!targetId || a.ownerId === targetId));
    // 用当前 accountRes 直接算(而非函数式更新),以便把新决议一并交给服务端重新裁决
    const next: Record<string, AccountResolution> = {};
    for (const [key, res] of Object.entries(accountRes)) {
      if (res.action === 'existing' && res.accountId) {
        const acc = accounts.find((a) => a.id === res.accountId);
        const rematched = acc ? matchAccountInPool(acc.name, pool, targetId) : null;
        next[key] = { action: 'existing', accountId: rematched?.id ?? '' };
      } else {
        next[key] = res;
      }
    }
    setAccountRes(next);
    // 归属人会改变服务端裁决(账户池不同):按新归属人 + 新决议重新裁决
    void runServerCheck({ ownerId, accountResolutions: next });
  };

  // ── 组装确认数据(对齐 web buildImportData) ──

  // 分类决议条目(复合键已解析):记录分类与保存规则共用同一份
  const categoryEntries = useMemo(() => toCategoryResolutionEntries(categoryRes), [categoryRes]);

  const findBestResolution = (sourceCategory: string, recordType: string, payer: string | null, remark: string | null): string | null =>
    findBestCategoryResolution(categoryEntries, { sourceCategory, recordType, payer, remark });

  // 可映射的分类:排除只出现在「类型未识别」记录上的分类
  // (它们走「需手动处理」区块,否则会"列不出来又挡住门禁")
  const mappableCategories = (preview?.unmatchedCategories ?? []).filter((uc) => uc.types.some((t) => t !== 'UNKNOWN'));

  // 建议新建名(已归一)去重后的账户数:同一张卡的多个 CSV 变体将合并为同一个账户
  const distinctSuggestedAccounts = new Set(
    (preview?.unmatchedAccounts ?? []).map((ua) => ua.suggestedName?.trim() || ua.csvName),
  ).size;

  // 本次将新建的账户(与已有账户同名的已排除):「需手动处理」行的账户下拉可选它们
  const pendingAccountNames = collectPendingAccountNames(accountRes, ownerPool.map((a) => a.name));
  const unrecognizedAccountOptions = [
    ...ownerPool.map((a) => ({ value: a.id, label: accountLabel(a, multiOwnerAccounts) })),
    ...pendingAccountNames.map((name) => ({ value: name, label: `新建：${name}` })),
  ];
  // 未识别行的有效决议:未手选账户的行按「本行源账户在上方账户映射中的结果」带入默认账户
  const effectiveUnrecognizedRes = applyUnrecognizedAccountDefaults(
    unrecognizedRes, preview?.unrecognizedRecords ?? [], accountRes,
  );

  // ── 缺转入账户的转账:逐行/批量指定或新建转入目标账户(与 AI 导入卡同口径) ──
  const missingToTransfers = preview?.missingToTransfers ?? [];
  const pendingNewAccountTypes: Record<string, string> = {};
  for (const res of Object.values(accountRes)) {
    if (res.action === 'create' && res.name && !(res.name in pendingNewAccountTypes)) pendingNewAccountTypes[res.name] = res.type || 'OTHER';
  }
  const isTransferTargetResolved = (t?: TransferDraft) =>
    !!t && (t.kind === 'existing' ? !!t.accountId : !!t.name.trim());
  // 行是否已有转入目标:本次指定 / 上方账户映射已处理 / 归属人账户池有同名账户
  const isTransferRowResolved = (r: ParsedImportRow) => {
    if (isTransferTargetResolved(transferRes[r.rowIndex ?? -1])) return true;
    const name = r.toAccountName;
    if (!name) return false;
    const ar = accountRes[name];
    if (ar?.action === 'existing') return !!ar.accountId;
    if (ar?.action === 'create') return !!ar.name.trim();
    return ownerPool.some((a) => a.name === name) || pendingAccountNames.includes(name);
  };
  const buildTransferResolutions = (): { rowIndex: number; toAccountId?: string; toAccountName?: string; toAccountType?: string }[] => {
    const out: { rowIndex: number; toAccountId?: string; toAccountName?: string; toAccountType?: string }[] = [];
    for (const [rowIndex, t] of Object.entries(transferRes)) {
      // 只提交仍缺转入账户的行(账户映射改动后行可能已解决)
      const idx = Number(rowIndex);
      if (!missingToTransfers.some((r) => r.rowIndex === idx)) continue;
      if (t.kind === 'existing') {
        if (t.accountId) out.push({ rowIndex: idx, toAccountId: t.accountId });
      } else {
        const name = t.name.trim();
        if (name) out.push({ rowIndex: idx, toAccountName: name, toAccountType: t.type || 'OTHER' });
      }
    }
    return out;
  };
  const unresolvedTransferCount = missingToTransfers.filter((r) => !isTransferRowResolved(r)).length;

  // ── 归属人列映射(账单归属人名称 → 账本成员) ──
  const ownerMembers = preview?.members ?? [];
  const ownerMatched = preview?.ownerMatched ?? {};
  const ownerNames = Array.from(new Set(
    [...(preview?.records ?? []), ...(preview?.unrecognizedRecords ?? [])]
      .map((r) => (r.ownerName || '').trim())
      .filter(Boolean),
  ));
  const ownerRowCounts = new Map<string, number>();
  for (const r of [...(preview?.records ?? []), ...(preview?.unrecognizedRecords ?? [])]) {
    const name = (r.ownerName || '').trim();
    if (name) ownerRowCounts.set(name, (ownerRowCounts.get(name) || 0) + 1);
  }
  const ownerSelectValue = (name: string) => {
    const chosen = ownerRes[name];
    if (chosen) return chosen;
    const matched = ownerMatched[name];
    if (matched !== undefined) return matched === '' ? '__default__' : matched;
    return matchImportOwnerMember(name, ownerMembers) ?? '';
  };
  const ownerLabelOf = (value: string) => {
    if (value === '__default__') return '默认归属人';
    return ownerMembers.find((m) => m.id === value)?.name
      ?? bookMembers.find((m) => m.userId === value)?.name
      ?? '选择归属人';
  };
  const unresolvedOwnerCount = ownerNames.filter((n) => !ownerSelectValue(n)).length;
  const buildOwnerResolutions = (): { sourceOwnerName: string; targetOwnerId?: string; useDefault?: boolean }[] => {
    const out: { sourceOwnerName: string; targetOwnerId?: string; useDefault?: boolean }[] = [];
    for (const [sourceOwnerName, v] of Object.entries(ownerRes)) {
      if (v === '__default__') out.push({ sourceOwnerName, useDefault: true });
      else if (v) out.push({ sourceOwnerName, targetOwnerId: v });
    }
    return out;
  };
  const resolveRecordOwnerId = (ownerName?: string | null): string | undefined => {
    const name = (ownerName || '').trim();
    if (!name) return undefined;
    const chosen = ownerRes[name];
    if (chosen === '__default__') return undefined; // 回退整批归属人
    if (chosen) return chosen;
    if (ownerMatched[name] !== undefined) return ownerMatched[name] || undefined;
    return matchImportOwnerMember(name, ownerMembers) || undefined;
  };

  // 导入进度(待处理/已映射/将跳过;口径统一在 core computeImportProgress)
  const progress = computeImportProgress({
    unmatchedAccounts: preview?.unmatchedAccounts ?? [],
    accountResolutions: accountRes,
    // 同一源分类可能出现在多种收支类型下,每种类型各一条决议(与 web 向导口径一致)
    categoryResolutions: mappableCategories.flatMap((uc) => {
      const types = uc.types.filter((t) => t !== 'UNKNOWN');
      return (types.length > 0 ? types : ['EXPENSE']).map((type) => ({
        sourceCategory: uc.sourceCategory,
        targetCode: categoryRes[buildCategoryResolutionKey(uc.sourceCategory, type)]?.targetCode,
      }));
    }),
    unrecognizedRecords: preview?.unrecognizedRecords ?? [],
    unrecognizedResolutions: effectiveUnrecognizedRes,
  });
  // 注:第一步的放行判定已收敛到服务端(见 goConfirm 的 canProceed),此处 progress 仅用于展示

  // 服务端裁决结果(唯一标准):canProceed + 逐条原因
  const [serverCheck, setServerCheck] = useState<{ canProceed: boolean; reasons: string[]; skippedCount: number } | null>(null);
  const [checking, setChecking] = useState(false);

  /**
   * 让服务端按当前决议裁决 —— 「能否继续」的唯一来源(前端不再自行判定)。
   * override 用于归属人切换:那时 state 还没更新,必须显式传入新的归属人与决议。
   */
  const runServerCheck = async (override?: {
    ownerId?: string;
    accountResolutions?: Record<string, AccountResolution>;
  }): Promise<boolean> => {
    if (!bookId) {
      setServerCheck({ canProceed: false, reasons: ['账本未就绪，请稍后重试'], skippedCount: 0 });
      return false;
    }

    // 决议先构造:预置预览(服务端复核)与文件路径(上传复核)用的是同一份
    const effectiveOwner = override?.ownerId ?? selectedOwnerId;
    const ownerId = effectiveOwner === '__self__' ? undefined : effectiveOwner;
    const accountResForServer = toAccountResolutionPayload(override?.accountResolutions ?? accountRes);
    const catResForServer = toCategoryResolutionPayload(categoryEntries);
    const unrecResForServer = toUnrecognizedResolutionPayload(effectiveUnrecognizedRes);
    const transferResForServer = buildTransferResolutions();
    const ownerResForServer = buildOwnerResolutions();

    // 预置预览(短信 / 通知记账)没有上传文件,/import/check 用不了。
    // 由调用方提供 presetServerCheck(→ /api/sms/check),服务端用**同一套** remapImportRows 裁决,
    // 保证「能否进入下一步」在文件导入与短信导入之间口径一致。
    if (!file) {
      if (presetServerCheck) {
        setServerCheck(null);
        setChecking(true);
        try {
          const res = await presetServerCheck({
            ownerId,
            accountResolutions: accountResForServer,
            categoryResolutions: catResForServer,
            unrecognizedResolutions: unrecResForServer,
            transferResolutions: transferResForServer,
            ownerResolutions: ownerResForServer,
            confirmSkipUnrecognized: agreeSkipUnrecognized,
          });
          setServerCheck({
            canProceed: res.canProceed,
            reasons: res.blockReasons ?? [],
            skippedCount: progress.willSkip,
          });
          return res.canProceed;
        } catch {
          setServerCheck({ canProceed: false, reasons: ['服务端校验失败，请重试'], skippedCount: 0 });
          return false;
        } finally {
          setChecking(false);
        }
      }

      // 兜底(调用方未提供服务端裁决):本地判定,与服务端共用 core canProceedImport,结论一致。
      // 注意:少这一层的话,「待选择」的账户会被 buildImportData 静默按源账户名新建。
      if (!canProceedImport(progress, { agreeSkipUnrecognized })) {
        const reasons: string[] = [];
        const accountsLeft = progress.accountsTotal - progress.accountsResolved;
        const categoriesLeft = progress.categoriesTotal - progress.categoriesResolved;
        if (accountsLeft > 0) {
          reasons.push(`${accountsLeft} 个账户未指定,请选已有账户或点「全部采纳建议」`);
        }
        if (categoriesLeft > 0) reasons.push(`${categoriesLeft} 个分类未映射`);
        if (progress.willSkip > 0 && !agreeSkipUnrecognized) {
          reasons.push(`${progress.willSkip} 条未识别记录未补全,请补全或勾选「同意跳过」`);
        }
        setServerCheck({ canProceed: false, reasons, skippedCount: progress.willSkip });
        return false;
      }
      setServerCheck({ canProceed: true, reasons: [], skippedCount: progress.willSkip });
      return true;
    }

    setServerCheck(null);
    setChecking(true);

    try {
      const res = await previewImport(file.uri, file.name, {
        source,
        accountBookId: bookId,
        columnMapping: source === 'csv' ? columnMapping : undefined,
        typeMapping: source === 'csv' ? typeMapping : undefined,
        headerRow: source === 'csv' && headerRow.trim() ? parseInt(headerRow.trim(), 10) : undefined,
        fixedType: source === 'csv' && fixedType ? fixedType : undefined,
        resolutions: {
          ownerId,
          accountResolutions: accountResForServer,
          categoryResolutions: catResForServer,
          unrecognizedResolutions: unrecResForServer,
          transferResolutions: transferResForServer,
          ownerResolutions: ownerResForServer,
          confirmSkipUnrecognized: agreeSkipUnrecognized,
        },
      });
      // 服务端裁决是唯一标准:它放行才进入第二步,否则留在当前步并展示原因
      setServerCheck({
        canProceed: res.canProceed ?? false,
        reasons: res.blockReasons ?? [],
        skippedCount: res.skipped?.unrecognized ?? 0,
      });
      return res.canProceed ?? false;
    } catch {
      // 拿不到服务端裁决时不放行(不使用本地兜底判定)
      setServerCheck({ canProceed: false, reasons: ['服务端校验失败，请重试'], skippedCount: 0 });
      return false;
    } finally {
      setChecking(false);
    }
  }

  /** 「下一步」:服务端裁决通过才进入第二步 */
  const goConfirm = async () => {
    if (!(await runServerCheck())) return;
    goStep('confirm');
    await haptics.tap();
  };

  /** 唯一标准 = 服务端裁决:未拿到结果或明确不放行都视为阻断 */
  const serverBlocked = !serverCheck || !serverCheck.canProceed;

  const buildImportData = () => {
    /** 账户 id / 新建账户名 → 展示名(确认页账户列展示「映射后账户名」;多归属人账本带上归属人) */
    const accountNameOf = (id?: string | null) => {
      if (!id) return undefined;
      const a = accounts.find((x) => x.id === id);
      return a ? accountLabel(a, multiOwnerAccounts) : id;
    };

    // 待创建账户(合并同名) + 归属人
    const rawCreations = (preview?.unmatchedAccounts ?? [])
      .filter((ua) => accountRes[ua.csvName]?.action === 'create')
      .map((ua) => {
        const res = accountRes[ua.csvName] as { action: 'create'; name: string; type: string };
        return { csvName: ua.csvName, name: res.name, type: res.type };
      });
    const accountCreations = mergeAccountCreations(rawCreations).map((c) => ({
      csvName: c.csvName,
      name: c.name,
      type: c.type,
      bankName: c.bankName ?? undefined,
      accountNo: c.accountNo ?? undefined,
      ownerId: effectiveOwnerId || undefined,
    }));
    // 「需处理」里新建的转入目标账户(不成对写账户映射规则,csvName 置空)
    const transferNewCreations = new Map<string, { name: string; type: string }>();
    for (const [rowIndex, t] of Object.entries(transferRes)) {
      if (t.kind === 'existing') continue;
      if (!missingToTransfers.some((r) => r.rowIndex === Number(rowIndex))) continue;
      const name = t.name.trim();
      if (!name || accountCreations.some((c) => c.name === name) || transferNewCreations.has(name)) continue;
      transferNewCreations.set(name, { name, type: t.type || 'OTHER' });
    }
    for (const c of transferNewCreations.values()) {
      accountCreations.push({ csvName: '', name: c.name, type: c.type, bankName: undefined, accountNo: undefined, ownerId: effectiveOwnerId || undefined });
    }

    // 记录列表(账户重映射 + 分类条件化映射 + 归属人)
    const remapAccount = (accountId: string | null | undefined): string => {
      if (!accountId) return '';
      const acc = accounts.find((a) => a.id === accountId);
      if (!acc) return accountId;
      return matchAccountInPool(acc.name, ownerPool, effectiveOwnerId)?.id || accountId;
    };

    const records = (preview?.records ?? []).map((r) => {
      // 用户/AI 决议优先:第一步「已匹配的账户」被改动时,覆盖后端预解析的 accountId
      let accountId = '';
      if (r.accountName) {
        const res = accountRes[r.accountName];
        if (res?.action === 'existing') accountId = res.accountId;
        else if (res?.action === 'create') accountId = res.name;
      }
      if (!accountId) accountId = remapAccount(r.accountId || undefined);
      if (!accountId && r.accountName) {
        accountId = matchAccountInPool(r.accountName, ownerPool, effectiveOwnerId)?.id || r.accountName;
      }

      let toAccountId: string | undefined;
      // 「需处理」里对缺转入账户转账的逐行指定优先
      const transferTarget = r.type === 'TRANSFER' && missingToTransfers.some((m) => m.rowIndex === r.rowIndex)
        ? transferRes[r.rowIndex ?? -1]
        : undefined;
      if (transferTarget?.kind === 'existing' && transferTarget.accountId) {
        toAccountId = transferTarget.accountId;
      } else if (transferTarget?.kind === 'new' && transferTarget.name.trim()) {
        toAccountId = transferTarget.name.trim();
      }
      if (!toAccountId && r.toAccountName) {
        const res = accountRes[r.toAccountName];
        if (res?.action === 'existing') toAccountId = res.accountId;
        else if (res?.action === 'create') toAccountId = res.name;
      }
      if (!toAccountId) toAccountId = remapAccount(r.toAccountId || undefined) || undefined;
      if (!toAccountId && r.toAccountName) {
        toAccountId = matchAccountInPool(r.toAccountName, ownerPool, effectiveOwnerId)?.id || r.toAccountName;
      }

      const userResolution = r.categoryCode ? findBestResolution(r.categoryCode, r.type, r.payer ?? null, r.remark ?? null) : null;
      return {
        date: r.date,
        type: r.type,
        amount: r.amount,
        accountId,
        toAccountId,
        categoryCode: userResolution || r.mappedCategoryCode || r.categoryCode || null,
        payer: r.payer ?? undefined,
        remark: r.remark ?? undefined,
        tags: r.tags ?? [],
        ownerId: resolveRecordOwnerId(r.ownerName) || (selectedOwnerId === '__self__' ? undefined : selectedOwnerId),
        _accountName: r.accountName,
        _toAccountName: r.toAccountName,
      };
    });

    // 未识别行的账户是用户在预览页现选的,ID → 展示名要单独解析
    const unrecognizedAccountName = (id?: string) => {
      if (!id) return undefined;
      const a = accounts.find((x) => x.id === id);
      return a ? accountLabel(a, multiOwnerAccounts) : id;
    };

    // 未识别记录(已设置类型+账户的)
    const resolvedUnrecognized = (preview?.unrecognizedRecords ?? [])
      .filter((r) => {
        const res = effectiveUnrecognizedRes[r.rowIndex ?? -1];
        // 转账必须指定转入账户,否则该行仍算未设置(跳过)
        return res?.type && res?.accountId && (res.type !== 'TRANSFER' || !!res.toAccountId);
      })
      .map((r) => {
        const res = effectiveUnrecognizedRes[r.rowIndex ?? -1];
        return {
          date: r.date,
          type: res.type,
          amount: r.amount,
          accountId: res.accountId,
          toAccountId: res.type === 'TRANSFER' ? res.toAccountId : undefined,
          categoryCode: res.categoryCode || r.mappedCategoryCode || r.categoryCode || null,
          payer: r.payer ?? undefined,
          remark: r.remark ?? undefined,
          ownerId: resolveRecordOwnerId(r.ownerName) || (selectedOwnerId === '__self__' ? undefined : selectedOwnerId),
          // 确认页记录列表展示用;不在这里解析成名称,转账行会显示成解析出来的旧账户名(或「-」)
          _accountName: unrecognizedAccountName(res.accountId),
          _toAccountName: res.type === 'TRANSFER' ? unrecognizedAccountName(res.toAccountId) : undefined,
        };
      });

    // 保存的分类/账户映射规则(与 web 一致,随确认提交持久化)
    const accountIdToName = new Map<string, string>();
    for (const a of accounts) accountIdToName.set(a.id, a.name);
    for (const c of accountCreations) accountIdToName.set(c.name, c.name);
    const accountMappingSet = new Map<string, { sourceAccountName: string; targetAccountName: string }>();
    for (const r of records as any[]) {
      const csvName = r._accountName;
      if (!csvName) continue;
      const targetName = accountIdToName.get(r.accountId) || r.accountId;
      if (targetName === csvName) continue;
      const key = `${csvName}||${targetName}`;
      if (!accountMappingSet.has(key)) accountMappingSet.set(key, { sourceAccountName: csvName, targetAccountName: targetName });
    }

    const newMappings = toCategoryResolutionPayload(categoryEntries, { onlySaved: true });
    // 归属人映射规则:只保存用户显式指定的成员映射(「默认归属人」不落规则)
    const newOwnerMappings = Object.entries(ownerRes).flatMap(([sourceOwnerName, v]) =>
      v && v !== '__default__' ? [{ sourceOwnerName, targetOwnerId: v }] : [],
    );

    const allRecords = (records as any[]).concat(resolvedUnrecognized);
    return {
      payload: {
        accountBookId: bookId,
        source,
        // _accountName / _toAccountName 只用于确认页展示,提交前剥离
        records: allRecords.map(({ _accountName, _toAccountName, ...r }) => r),
        accountCreations,
        newMappings,
        newAccountMappings: Array.from(accountMappingSet.values()),
        newOwnerMappings,
        // 跳过的未识别行数 + 显式确认(服务端前置校验要求)
        skippedUnrecognized: progress.willSkip,
        confirmSkipUnrecognized: agreeSkipUnrecognized,
      },
      allCount: records.length + resolvedUnrecognized.length,
      // 展示用列表:账户列展示「映射后账户名」(查不到 id 时回退原始 CSV 名)
      displayRecords: allRecords.map(({ _accountName, _toAccountName, ...r }) => ({
        ...r,
        accountName: accountNameOf(r.accountId) ?? _accountName,
        toAccountName: accountNameOf(r.toAccountId) ?? _toAccountName,
      })),
    };
  };

  // F 项:「仅保存规则(本次不导入)」—— 复用设置页的保存接口(已做归一化)
  const [rulesSaved, setRulesSaved] = useState(false);
  const handleSaveRulesOnly = async () => {
    const { payload } = buildImportData();
    const newMappings = payload.newMappings ?? [];
    const newAccountMappings = payload.newAccountMappings ?? [];
    const newOwnerMappings = payload.newOwnerMappings ?? [];
    if (newMappings.length === 0 && newAccountMappings.length === 0 && newOwnerMappings.length === 0) {
      showToast('当前没有需要保存的新规则');
      return;
    }
    setLoading(true);
    try {
      if (newMappings.length > 0) await importExportApi.saveMappings(newMappings.map((m) => ({ ...m, source })));
      if (newAccountMappings.length > 0) await importExportApi.saveAccountMappings(newAccountMappings.map((m) => ({ ...m, source })));
      if (newOwnerMappings.length > 0) await importExportApi.saveOwnerMappings(newOwnerMappings.map((m) => ({ ...m, source })));
      setRulesSaved(true);
      showToast('规则已保存');
    } catch (e: any) {
      showToast(`保存规则失败: ${e?.message ?? '未知错误'}`);
    } finally {
      setLoading(false);
    }
  };

  const handleConfirm = async () => {
    const { payload, allCount } = buildImportData();
    if (allCount === 0) return;
    setLoading(true);
    setError('');
    try {
      const result = await confirmImport(payload);
      setImportResult(result);
      goStep('result');
      await haptics.success();
      notifyPageRefresh();
      onImported?.(result);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };

  // ── 选择器选项 ──

  const pickerOptions: { value: string; label: string; group?: string }[] = (() => {
    if (!picker) return [];
    if (picker.kind === 'column') {
      const field = IMPORT_COLUMN_FIELDS.find((f) => f.key === picker.key);
      const options = csvHeaders.map((h) => ({ value: h, label: h }));
      return field?.required ? options : [{ value: '__none__', label: '不映射' }, ...options];
    }
    if (picker.kind === 'acct-type') {
      return Object.entries(ACCOUNT_TYPE_LABELS).map(([k, v]) => ({ value: k, label: v as string }));
    }
    if (picker.kind === 'account') {
      return ownerPool.map((a) => ({ value: a.id, label: accountLabel(a, multiOwnerAccounts) }));
    }
    if (picker.kind === 'category') {
      // key 为 `源分类::记录类型`,按类型限定分类字典分组
      const type = picker.key ? picker.key.split('::')[1] : null;
      const group = type ? TYPE_TO_GROUP[type] : null;
      return allDictItems
        .filter((d) => !group || d.group === group)
        .map((d) => ({ value: d.code, label: d.label, group: GROUP_LABELS[d.group] }));
    }
    if (picker.kind === 'unrec-type') {
      return Object.entries(IMPORT_TYPE_LABELS).map(([k, v]) => ({ value: k, label: v }));
    }
    if (picker.kind === 'unrec-acct') {
      return unrecognizedAccountOptions;
    }
    if (picker.kind === 'unrec-toacct') {
      // 转入账户:排除已选的转出账户(转账两端不能是同一个账户)
      const from = picker.key !== undefined ? effectiveUnrecognizedRes[Number(picker.key)]?.accountId : undefined;
      return unrecognizedAccountOptions.filter((o) => o.value !== from);
    }
    if (picker.kind === 'unrec-cat') {
      const res = picker.key ? unrecognizedRes[Number(picker.key)] : undefined;
      const group = res?.type ? TYPE_TO_GROUP[res.type] : null;
      return allDictItems
        .filter((d) => !group || d.group === group)
        .map((d) => ({ value: d.code, label: d.label, group: GROUP_LABELS[d.group] }));
    }
    if (picker.kind === 'transfer-toacct') {
      // 已有账户 + 上方账户映射将新建的账户;逐行时可再选「新建账户…」填名称与类型
      const row = picker.key === '__all__' ? undefined : missingToTransfers.find((x) => String(x.rowIndex ?? -1) === picker.key);
      const opts = [
        ...ownerPool.map((a) => ({ value: a.id, label: accountLabel(a, multiOwnerAccounts) })),
        ...pendingAccountNames.map((name) => ({ value: `pending:${name}`, label: `新建：${name}` })),
      ].filter((o) => !row?.accountId || o.value !== row.accountId);
      return picker.key === '__all__' ? opts : [...opts, { value: '__new__', label: '＋ 新建账户…' }];
    }
    if (picker.kind === 'transfer-toacct-type') {
      return Object.entries(ACCOUNT_TYPE_LABELS).map(([k, v]) => ({ value: k, label: v as string }));
    }
    if (picker.kind === 'owner-map') {
      const members = ownerMembers.length > 0
        ? ownerMembers
        : bookMembers.map((m) => ({ id: m.userId, name: m.name }));
      return [
        ...members.map((m) => ({ value: m.id, label: m.name })),
        { value: '__default__', label: '默认归属人（不按列分配）' },
      ];
    }
    if (picker.kind === 'owner') {
      return [
        { value: '__self__', label: '本人(默认)' },
        ...bookMembers.map((m) => ({ value: m.userId, label: m.name })),
      ];
    }
    if (picker.kind === 'prev-type') {
      return [
        { value: '', label: '全部' },
        ...Object.entries(IMPORT_TYPE_LABELS).map(([k, v]) => ({ value: k, label: v })),
      ];
    }
    if (picker.kind === 'prev-cat') {
      return [{ value: '', label: '全部' }, ...previewCategories.map((c) => ({ value: c, label: c }))];
    }
    if (picker.kind === 'prev-acct') {
      return [{ value: '', label: '全部' }, ...previewAccounts.map((a) => ({ value: a, label: a }))];
    }
    return [];
  })();

  const onPickerSelect = (value: string) => {
    if (!picker) return;
    const key = picker.key;
    if (picker.kind === 'column' && key) {
      setColumnMapping((p) => {
        const next = { ...p };
        if (value === '__none__') delete next[key as ImportColumnField];
        else next[key as ImportColumnField] = value;
        return next;
      });
      if (key === 'type') {
        if (value === '__none__') setTypeMapping({});
        else setTypeMapping(autoDetectTypeMapping(detectTypeValues(value, csvSampleRows)) as Record<string, string>);
      }
    } else if (picker.kind === 'type-value' && key) {
      setTypeMapping((p) => ({ ...p, [key]: value }));
    } else if (picker.kind === 'acct-type' && key) {
      setAccountRes((p) => {
        const res = p[key];
        return res?.action === 'create' ? { ...p, [key]: { ...res, type: value } } : p;
      });
    } else if (picker.kind === 'account' && key) {
      setAccountRes((p) => ({ ...p, [key]: { action: 'existing', accountId: value } }));
    } else if (picker.kind === 'category' && key) {
      setCategoryRes((p) => ({ ...p, [key]: { ...p[key], targetCode: value } }));
    } else if (picker.kind === 'unrec-type' && key !== undefined) {
      setUnrecognizedRes((p) => ({ ...p, [Number(key)]: { ...p[Number(key)], type: value, categoryCode: '' } }));
    } else if (picker.kind === 'unrec-acct' && key !== undefined) {
      // 手选账户后不再被上方映射覆盖(accountTouched)
      setUnrecognizedRes((p) => ({ ...p, [Number(key)]: { ...p[Number(key)], accountId: value, accountTouched: true } }));
    } else if (picker.kind === 'unrec-toacct' && key !== undefined) {
      setUnrecognizedRes((p) => ({ ...p, [Number(key)]: { ...p[Number(key)], toAccountId: value } }));
    } else if (picker.kind === 'unrec-cat' && key !== undefined) {
      setUnrecognizedRes((p) => ({ ...p, [Number(key)]: { ...p[Number(key)], categoryCode: value } }));
    } else if (picker.kind === 'transfer-toacct') {
      let target: TransferDraft | null = null;
      if (value === '__new__') target = { kind: 'new', name: '', type: 'OTHER' };
      else if (value.startsWith('pending:')) {
        const name = value.slice(8);
        target = { kind: 'new', name, type: pendingNewAccountTypes[name] || 'OTHER' };
      } else if (value) target = { kind: 'existing', accountId: value };
      if (target) {
        if (key === '__all__') {
          setTransferRes((p) => {
            const next = { ...p };
            for (const r of missingToTransfers) next[r.rowIndex ?? -1] = target!;
            return next;
          });
        } else {
          setTransferRes((p) => ({ ...p, [Number(key)]: target! }));
        }
      }
    } else if (picker.kind === 'transfer-toacct-type' && key !== undefined) {
      setTransferRes((p) => {
        const cur = p[Number(key)];
        if (!cur || cur.kind !== 'new') return p;
        return { ...p, [Number(key)]: { ...cur, type: value } };
      });
    } else if (picker.kind === 'owner-map' && key !== undefined) {
      setOwnerRes((p) => ({ ...p, [key]: value }));
    } else if (picker.kind === 'owner') {
      handleOwnerChange(value);
    } else if (picker.kind === 'prev-type') {
      setPrevFilterType(value);
    } else if (picker.kind === 'prev-cat') {
      setPrevFilterCategory(value);
    } else if (picker.kind === 'prev-acct') {
      setPrevFilterAccount(value);
    }
    // 决议变更(账户/分类/未识别行处置)后作废上一次的服务端复核结论:
    // 否则用户改完决议仍看到过期红字,误以为「改了也没用」
    if (['acct-type', 'account', 'category', 'owner-map'].includes(picker.kind) || picker.kind.startsWith('unrec-') || picker.kind.startsWith('transfer-')) {
      setServerCheck(null);
    }
  };

  const pickerTitle =
    picker?.kind === 'column' ? `选择「${IMPORT_COLUMN_FIELDS.find((f) => f.key === picker.key)?.label}」对应的列`
    : picker?.kind === 'type-value' ? '映射为收支类型'
    : picker?.kind === 'acct-type' ? '账户类型'
    : picker?.kind === 'account' ? '选择已有账户'
    : picker?.kind === 'category' ? '选择目标分类'
    : picker?.kind === 'unrec-type' ? '记录类型'
    : picker?.kind === 'unrec-acct' ? '选择账户'
    : picker?.kind === 'unrec-toacct' ? '选择转入账户'
    : picker?.kind === 'unrec-cat' ? '选择分类'
    : picker?.kind === 'transfer-toacct' ? (picker.key === '__all__' ? '批量设置转入账户' : '选择转入账户')
    : picker?.kind === 'transfer-toacct-type' ? '账户类型'
    : picker?.kind === 'owner-map' ? `选择「${picker.key ?? ''}」的归属人`
    : picker?.kind === 'prev-type' ? '按类型筛选'
    : picker?.kind === 'prev-cat' ? '按原始分类筛选'
    : picker?.kind === 'prev-acct' ? '按账户筛选'
    : '选择归属人';

  const STEP_TITLE: Record<Step, string> = {
    source: '导入 · 选择来源',
    upload: '导入 · 上传文件',
    columnMapping: '导入 · 列映射',
    preview: '导入 · 预览处理',
    confirm: '导入 · 确认',
    result: '导入 · 完成',
  };

  return (
    <>
      <FormSheet visible={visible} title={STEP_TITLE[step]} onClose={handleClose}>
        <StepTransition key={step} direction={stepDir}>
        <ScrollView style={{ maxHeight: scrollMaxHeight }} contentContainerStyle={{ paddingBottom: 8 }} showsVerticalScrollIndicator={false}>
          {error ? (
            <View style={{ padding: 10, borderRadius: 10, backgroundColor: alpha(colors.expense, 0.1), marginBottom: 12 }}>
              <Text style={{ fontSize: 12, color: colors.expense }}>{error}</Text>
            </View>
          ) : null}

          {/* ── Step 1: 来源 ── */}
          {step === 'source' &&
            IMPORT_SOURCE_DEFS.map((def) => {
              const selected = source === def.key;
              return (
                <Pressable
                  key={def.key}
                  onPress={() => {
                    setSource(def.key);
                    haptics.tap();
                  }}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    padding: 14,
                    borderRadius: 14,
                    borderWidth: 1.5,
                    borderColor: selected ? colors.primary : colors.border,
                    backgroundColor: selected ? alpha(colors.primary, 0.08) : colors.card,
                    marginBottom: 10,
                  }}
                >
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 15, fontWeight: '600' }}>{def.label}</Text>
                    <Text variant="muted" style={{ fontSize: 11, marginTop: 2 }}>{def.description}</Text>
                  </View>
                  {selected ? <CheckCircle2 size={20} color={colors.primary} /> : null}
                </Pressable>
              );
            })}

          {/* ── Step 2: 上传 ── */}
          {step === 'upload' ? (
            <>
              <Pressable
                onPress={handlePickFile}
                style={{
                  paddingVertical: 30,
                  borderRadius: 14,
                  borderWidth: 1.5,
                  borderStyle: 'dashed',
                  borderColor: colors.border,
                  alignItems: 'center',
                  justifyContent: 'center',
                  marginBottom: 12,
                }}
              >
                <FileText size={30} color={colors.mutedForeground} style={{ marginBottom: 8 }} />
                {file ? (
                  <>
                    <Text style={{ fontSize: 13, fontWeight: '600' }} numberOfLines={1}>{file.name}</Text>
                    <Text variant="muted" style={{ fontSize: 11, marginTop: 4 }}>
                      {(file.size / 1024).toFixed(1)} KB · 点击重新选择
                    </Text>
                  </>
                ) : (
                  <>
                    <Text style={{ fontSize: 13, fontWeight: '600' }}>点击选择{source === 'wechat' ? ' Excel' : source === 'csv' ? ' CSV / Excel / PDF' : ' CSV'} 文件</Text>
                    <Text variant="muted" style={{ fontSize: 11, marginTop: 4 }}>支持 {source === 'wechat' ? '.xlsx' : source === 'csv' ? '.csv / .xls / .xlsx / .pdf' : '.csv'} 格式,最大 10MB</Text>
                  </>
                )}
              </Pressable>
              <Text variant="muted" style={{ fontSize: 11, marginBottom: 12 }}>
                {source === 'csv' ? '开始解析后需配置列映射' : '将使用内置解析器自动识别账单格式'}
              </Text>
            </>
          ) : null}

          {/* ── Step 3: 列映射(仅 CSV) ── */}
          {step === 'columnMapping' ? (
            <>
              <Text variant="muted" style={{ fontSize: 11, marginBottom: 10 }}>
                {file?.name} · {csvTotalRows} 行数据 · {csvHeaders.length} 列
              </Text>
              <Text variant="muted" style={{ fontSize: 12, marginBottom: 6 }}>表头行号(留空自动检测)</Text>
              <TextInput
                value={headerRow}
                onChangeText={setHeaderRow}
                keyboardType="number-pad"
                placeholder="自动检测"
                placeholderTextColor={colors.mutedForeground}
                style={{
                  height: 42,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: colors.border,
                  paddingHorizontal: 12,
                  fontSize: 14,
                  color: colors.foreground,
                  backgroundColor: colors.card,
                  marginBottom: 6,
                }}
              />
              <Pressable
                onPress={handleAnalyze}
                style={{ alignSelf: 'flex-start', paddingHorizontal: 12, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.muted, marginBottom: 14, marginTop: 6 }}
              >
                <Text style={{ fontSize: 12, color: colors.foreground }}>重新分析</Text>
              </Pressable>

              <Text variant="muted" style={{ fontSize: 12, marginBottom: 6 }}>系统字段映射</Text>
              {IMPORT_COLUMN_FIELDS.map((f) => (
                <Pressable
                  key={f.key}
                  onPress={() => {
                    setPicker({ kind: 'column', key: f.key });
                    haptics.tap();
                  }}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    paddingVertical: 11,
                    paddingHorizontal: 12,
                    borderRadius: 10,
                    borderWidth: 1,
                    borderColor: columnMapping[f.key] ? colors.primary : colors.border,
                    marginBottom: 8,
                  }}
                >
                  <Text style={{ fontSize: 13, flex: 1 }}>
                    {f.required ? <Text style={{ color: colors.expense }}>* </Text> : null}
                    {f.label}
                  </Text>
                  <Text style={{ fontSize: 12, color: columnMapping[f.key] ? colors.primary : colors.mutedForeground }} numberOfLines={1}>
                    {columnMapping[f.key] || '未选择'}
                  </Text>
                  <ChevronDown size={14} color={colors.mutedForeground} style={{ marginLeft: 6 }} />
                </Pressable>
              ))}

              {/* 类型值映射 */}
              {columnMapping.type ? (
                <>
                  <Text variant="muted" style={{ fontSize: 12, marginVertical: 6 }}>收支类型值映射</Text>
                  {detectTypeValues(columnMapping.type, csvSampleRows).map((v) => (
                    <View key={v} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      <Text style={{ fontSize: 13, flex: 1 }} numberOfLines={1}>{v}</Text>
                      {!typeMapping[v] ? (
                        <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(colors.warning, 0.15) }}>
                          <Text style={{ fontSize: 10, color: colors.warning }}>未映射</Text>
                        </View>
                      ) : null}
                      <ChipSelect
                        value={typeMapping[v] ?? ''}
                        onChange={(val) => setTypeMapping((p) => ({ ...p, [v]: val }))}
                        options={[
                          { value: 'EXPENSE', label: '支出' },
                          { value: 'INCOME', label: '收入' },
                          { value: 'TRANSFER', label: '转账' },
                        ]}
                      />
                    </View>
                  ))}
                </>
              ) : (
                <>
                  <Text variant="muted" style={{ fontSize: 12, marginVertical: 6 }}>收支类型（未映射类型列）</Text>
                  <ChipSelect
                    value={fixedType || '__sign__'}
                    onChange={(val) => setFixedType(val === '__sign__' ? '' : val)}
                    options={[
                      { value: '__sign__', label: '按金额正负' },
                      { value: 'EXPENSE', label: '固定支出' },
                      { value: 'INCOME', label: '固定收入' },
                      { value: 'TRANSFER', label: '固定转账' },
                    ]}
                  />
                  <Text variant="muted" style={{ fontSize: 10, marginTop: 4, marginBottom: 8 }}>
                    按金额正负：负数=支出、正数=收入；若金额全为正数且都是支出请选择「固定支出」
                  </Text>
                </>
              )}

              {/* 样本预览 */}
              <Text variant="muted" style={{ fontSize: 12, marginVertical: 6 }}>数据预览(前 {Math.min(5, csvSampleRows.length)} 行)</Text>
              {csvSampleRows.map((row, i) => (
                <View key={i} style={{ paddingVertical: 6, borderTopWidth: 1, borderTopColor: colors.hairline }}>
                  <Text variant="muted" style={{ fontSize: 10 }} numberOfLines={2}>
                    {Object.values(row).filter(Boolean).join(' | ')}
                  </Text>
                </View>
              ))}
            </>
          ) : null}

          {/* ── Step 4: 预览处理 ── */}
          {step === 'preview' && preview ? (
            <>
              {/* 统计摘要 */}
              <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
                {[
                  { label: '待处理', value: progress.pending + unresolvedTransferCount + unresolvedOwnerCount, color: colors.expense },
                  { label: '已映射', value: progress.mapped, color: colors.income },
                  { label: '将跳过', value: progress.willSkip, color: colors.warning },
                ].map((s) => (
                  <View key={s.label} style={{ flex: 1, padding: 10, borderRadius: 12, backgroundColor: colors.muted, alignItems: 'center' }}>
                    <Text style={{ fontSize: 18, fontWeight: '700' }}>{s.value}</Text>
                    <Text variant="muted" style={{ fontSize: 10, marginTop: 2 }}>{s.label}</Text>
                  </View>
                ))}
              </View>

              {preview.stats.errors.length > 0 ? (
                <View style={{ padding: 10, borderRadius: 10, backgroundColor: colors.muted, marginBottom: 12 }}>
                  <Text variant="muted" style={{ fontSize: 11 }}>
                    {preview.stats.errors.length} 条被跳过: {preview.stats.errors.slice(0, 3).join('; ')}
                    {preview.stats.errors.length > 3 ? ' …' : ''}
                  </Text>
                </View>
              ) : null}

              {/* 已匹配账户 */}
              {Object.keys(preview.accountMappings ?? {}).length > 0 ? (
                <View style={{ marginBottom: 12 }}>
                  <Text style={{ fontSize: 13, fontWeight: '600', marginBottom: 6, color: colors.income }}>
                    已匹配的账户 ({Object.keys(preview.accountMappings ?? {}).length})
                  </Text>
                  {Object.entries(preview.accountMappings ?? {}).map(([csvName, targetName]) => {
                    const overridden = accountRes[csvName];
                    // 展示名带归属人(与 web「已匹配的账户」同口径):用户决议的账户 id 优先,否则按名字在账户池里找
                    const matchedId = overridden?.action === 'existing' ? overridden.accountId : undefined;
                    const matched = (matchedId ? accounts.find((a) => a.id === matchedId) : undefined)
                      ?? ownerPool.find((a) => a.name === targetName)
                      ?? accounts.find((a) => a.name === targetName);
                    const targetLabel = matched ? accountLabel(matched, multiOwnerAccounts) : targetName;
                    return (
                      <Pressable
                        key={csvName}
                        onPress={() => setPicker({ kind: 'account', key: csvName })}
                        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 6 }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: '500', flex: 1 }} numberOfLines={1}>{csvName}</Text>
                        <Text variant="muted" style={{ fontSize: 12 }}>→</Text>
                        <Text style={{ fontSize: 12, color: overridden ? colors.primary : colors.income }} numberOfLines={1}>
                          {targetLabel}
                        </Text>
                        {overridden ? <Text style={{ fontSize: 10, color: colors.mutedForeground }}>已改</Text> : null}
                      </Pressable>
                    );
                  })}
                </View>
              ) : null}

              {/* 未匹配账户 */}
              {preview.unmatchedAccounts.length > 0 ? (
                <View style={{ marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 4 }}>
                    <Text style={{ fontSize: 13, fontWeight: '600', flex: 1 }}>
                      未匹配的账户 ({preview.unmatchedAccounts.length})
                      {distinctSuggestedAccounts < preview.unmatchedAccounts.length
                        ? ` · 归一后 ${distinctSuggestedAccounts} 个`
                        : ''}
                    </Text>
                    <Pressable
                      onPress={() => {
                        setAccountRes((p) => adoptSuggestedAccountResolutions(preview.unmatchedAccounts, p));
                        haptics.tap();
                      }}
                      style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}
                    >
                      <Text style={{ fontSize: 11 }}>全部采纳建议</Text>
                    </Pressable>
                  </View>
                  <Text variant="muted" style={{ fontSize: 11, marginBottom: 8 }}>
                    同一账户可能有多个名称变体,设为相同名称即可合并为一个账户
                  </Text>
                  {preview.unmatchedAccounts.map((ua) => {
                    const res = accountRes[ua.csvName];
                    return (
                      <View key={ua.csvName} style={{ padding: 10, borderRadius: 12, backgroundColor: colors.muted, marginBottom: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                          <Text style={{ fontSize: 13, fontWeight: '600', flex: 1 }} numberOfLines={1}>{ua.csvName}</Text>
                          {!res ? (
                            <Text style={{ fontSize: 10, color: colors.expense }}>待选择</Text>
                          ) : res.isDefault ? (
                            <Text style={{ fontSize: 10, color: colors.mutedForeground }}>建议</Text>
                          ) : null}
                          <Pressable
                            onPress={() => {
                              setAccountRes((p) =>
                                res?.action === 'create'
                                  ? { ...p, [ua.csvName]: { action: 'existing', accountId: ownerPool[0]?.id ?? '' } }
                                  : { ...p, [ua.csvName]: { action: 'create', name: ua.suggestedName, type: ua.suggestedType || 'OTHER' } },
                              );
                              haptics.tap();
                            }}
                            style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}
                          >
                            <Text style={{ fontSize: 11, color: colors.foreground }}>
                              {res?.action === 'create' ? '用已有' : '新建'}
                            </Text>
                          </Pressable>
                        </View>
                        {res?.action === 'create' ? (
                          <View style={{ gap: 6 }}>
                            <TextInput
                              value={res.name}
                              onChangeText={(t) =>
                                setAccountRes((p) => {
                                  const cur = p[ua.csvName];
                                  return cur?.action === 'create' ? { ...p, [ua.csvName]: { ...cur, name: t } } : p;
                                })
                              }
                              placeholder="账户名称"
                              placeholderTextColor={colors.mutedForeground}
                              style={{ height: 38, borderRadius: 10, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10, fontSize: 12, color: colors.foreground, backgroundColor: colors.card }}
                            />
                            <Pressable
                              onPress={() => setPicker({ kind: 'acct-type', key: ua.csvName })}
                              style={{ alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 4 }}
                            >
                              <Text style={{ fontSize: 12 }} numberOfLines={1}>
                                {ACCOUNT_TYPE_LABELS[res.type as keyof typeof ACCOUNT_TYPE_LABELS] ?? res.type}
                              </Text>
                              <ChevronDown size={12} color={colors.mutedForeground} />
                            </Pressable>
                          </View>
                        ) : (
                          <Pressable
                            onPress={() => setPicker({ kind: 'account', key: ua.csvName })}
                            style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', gap: 4 }}
                          >
                            <Text style={{ fontSize: 12, color: (res as any)?.accountId ? colors.foreground : colors.mutedForeground, flex: 1 }} numberOfLines={1}>
                              {(() => {
                                const a = accounts.find((x) => x.id === (res as any)?.accountId);
                                return a ? accountLabel(a, multiOwnerAccounts) : '选择已有账户...';
                              })()}
                            </Text>
                            <ChevronDown size={12} color={colors.mutedForeground} />
                          </Pressable>
                        )}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {/* 未映射分类 */}
              {mappableCategories.length > 0 ? (
                <View style={{ marginBottom: 12 }}>
                  <Text style={{ fontSize: 13, fontWeight: '600', marginBottom: 4 }}>
                    未映射的分类 ({mappableCategories.length})
                  </Text>
                  <Text variant="muted" style={{ fontSize: 11, marginBottom: 8 }}>
                    为源分类选择目标系统分类;勾选保存后,后续导入自动映射
                  </Text>
                  {mappableCategories.flatMap((uc) => {
                    // 同一源分类可能出现在多种收支类型下(如「转账」既有支出行又有转账行),每种类型各一条决议:
                    // 只建一条会让另一种类型的行永远未映射(与 web 向导口径一致)。
                    const types = uc.types.filter((t) => t !== 'UNKNOWN');
                    return (types.length > 0 ? types : ['EXPENSE']).map((type) => {
                    const key = buildCategoryResolutionKey(uc.sourceCategory, type);
                    const cr = categoryRes[key];
                    const typeLabel = IMPORT_TYPE_LABELS[type as keyof typeof IMPORT_TYPE_LABELS] ?? type;
                    const typeColor = semanticTypeColor(colors, type, colors.mutedForeground);
                    return (
                      <View key={key} style={{ padding: 10, borderRadius: 12, backgroundColor: (uc.unmatchedRowCount ?? 0) > 0 ? alpha(colors.warning, 0.08) : colors.muted, borderWidth: (uc.unmatchedRowCount ?? 0) > 0 ? 1 : 0, borderColor: (uc.unmatchedRowCount ?? 0) > 0 ? colors.warning : 'transparent', marginBottom: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                          <Text style={{ fontSize: 13, fontWeight: '600', flex: 1 }} numberOfLines={1}>{uc.sourceCategory}</Text>
                          {(uc.unmatchedRowCount ?? 0) > 0 && (
                            <Text style={{ fontSize: 10, color: colors.warning }}>{uc.unmatchedRowCount} 行未覆盖</Text>
                          )}
                          <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(typeColor, 0.12) }}>
                            <Text style={{ fontSize: 10, color: typeColor }}>{typeLabel}</Text>
                          </View>
                        </View>
                        {(uc.unmatchedRowCount ?? 0) > 0 && uc.hasRules && (
                          <Text style={{ fontSize: 10, color: colors.warning, marginBottom: 6 }}>
                            已有映射规则但未覆盖该分类的全部行，请补充兜底规则或调整条件
                          </Text>
                        )}
                        {uc.sameNameWrongGroup && (
                          <Text style={{ fontSize: 10, color: colors.warning, marginBottom: 6 }}>
                            同名分类不在当前收支类型分组，请重新选择目标分类
                          </Text>
                        )}
                        <View style={{ gap: 6, marginBottom: 6 }}>
                          <TextInput
                            value={cr?.payerContains ?? ''}
                            onChangeText={(t) => setCategoryRes((p) => ({ ...p, [key]: { ...p[key], payerContains: t } }))}
                            placeholder="交易方包含(选填,命中才使用该规则)"
                            placeholderTextColor={colors.mutedForeground}
                            style={{ height: 38, borderRadius: 10, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10, fontSize: 12, color: colors.foreground, backgroundColor: colors.card }}
                          />
                          <TextInput
                            value={cr?.descriptionContains ?? ''}
                            onChangeText={(t) => setCategoryRes((p) => ({ ...p, [key]: { ...p[key], descriptionContains: t } }))}
                            placeholder="说明包含(选填)"
                            placeholderTextColor={colors.mutedForeground}
                            style={{ height: 38, borderRadius: 10, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10, fontSize: 12, color: colors.foreground, backgroundColor: colors.card }}
                          />
                        </View>
                        <Pressable
                          onPress={() => setPicker({ kind: 'category', key })}
                          style={{ paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: cr?.targetCode ? colors.primary : colors.border, flexDirection: 'row', alignItems: 'center', marginBottom: 6 }}
                        >
                          <Text style={{ fontSize: 12, color: cr?.targetCode ? colors.primary : colors.mutedForeground, flex: 1 }} numberOfLines={1}>
                            {allDictItems.find((d) => d.code === cr?.targetCode)?.label ?? '选择目标分类'}
                          </Text>
                          <ChevronDown size={12} color={colors.mutedForeground} />
                        </Pressable>
                        <Pressable
                          onPress={() => {
                            setCategoryRes((p) => ({ ...p, [key]: { ...p[key], save: !p[key]?.save } }));
                            haptics.tap();
                          }}
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}
                        >
                          <View style={{ width: 18, height: 18, borderRadius: 5, borderWidth: 1.5, borderColor: cr?.save ? colors.primary : colors.border, backgroundColor: cr?.save ? colors.primary : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                            {cr?.save ? <Check size={12} color={colors.primaryForeground} /> : null}
                          </View>
                          <Text variant="muted" style={{ fontSize: 11 }}>保存为映射规则</Text>
                        </Pressable>
                      </View>
                    );
                    });
                  })}
                </View>
              ) : null}

              {/* 归属人列映射 */}
              {ownerNames.length > 0 ? (
                <View style={{ marginBottom: 12 }}>
                  <Text style={{ fontSize: 13, fontWeight: '600', marginBottom: 4 }}>
                    归属人映射 ({ownerNames.length})
                  </Text>
                  <Text variant="muted" style={{ fontSize: 11, marginBottom: 8 }}>
                    为账单「归属人」列的名称指定账本成员,导入时按行写入记录归属人
                  </Text>
                  {ownerNames.map((name) => {
                    const value = ownerSelectValue(name);
                    const member = ownerMembers.find((m) => m.id === value);
                    const memberLabel = member?.name
                      ?? bookMembers.find((m) => m.userId === value)?.name
                      ?? (value === '__default__' ? '默认归属人' : null);
                    return (
                      <View key={name} style={{ padding: 10, borderRadius: 12, backgroundColor: colors.muted, marginBottom: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                          <Text style={{ fontSize: 13, fontWeight: '600', flex: 1 }} numberOfLines={1}>{name}</Text>
                          <Text variant="muted" style={{ fontSize: 11 }}>{ownerRowCounts.get(name) ?? 0} 行</Text>
                          {value && value !== '__default__' ? (
                            <Text style={{ fontSize: 10, color: colors.income }}>{ownerRes[name] ? '已指定' : '已匹配'}</Text>
                          ) : value === '__default__' ? (
                            <Text variant="muted" style={{ fontSize: 10 }}>默认</Text>
                          ) : (
                            <Text style={{ fontSize: 10, color: colors.warning }}>待指定</Text>
                          )}
                        </View>
                        <Pressable
                          onPress={() => {
                            setPicker({ kind: 'owner-map', key: name });
                            haptics.tap();
                          }}
                          style={{ ...pickerBtnStyle, borderColor: value ? colors.primary : colors.border }}
                        >
                          <Text style={{ fontSize: 12, flex: 1, color: value ? colors.foreground : colors.mutedForeground }} numberOfLines={1}>
                            {value ? ownerLabelOf(value) : '选择归属人...'}
                          </Text>
                          <ChevronDown size={12} color={colors.mutedForeground} />
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {/* 缺转入账户的转账 */}
              {missingToTransfers.length > 0 ? (
                <View style={{ marginBottom: 12 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.warning, flex: 1 }}>
                      转账缺少转入账户 ({missingToTransfers.length})
                    </Text>
                    <Pressable
                      onPress={() => {
                        setPicker({ kind: 'transfer-toacct', key: '__all__' });
                        haptics.tap();
                      }}
                      style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1, borderColor: colors.border }}
                    >
                      <Text style={{ fontSize: 11 }}>批量设置转入账户</Text>
                    </Pressable>
                  </View>
                  <Text variant="muted" style={{ fontSize: 11, marginBottom: 8 }}>
                    为转账逐行指定转入账户,也可新建转入账户(随导入一起创建)
                  </Text>
                  {missingToTransfers.map((r) => {
                    const t = transferRes[r.rowIndex ?? -1];
                    const resolved = isTransferRowResolved(r);
                    const toAccount = t?.kind === 'existing' ? accounts.find((x) => x.id === t.accountId) : undefined;
                    const toLabel = t?.kind === 'existing'
                      ? (toAccount ? `转入 → ${accountLabel(toAccount, multiOwnerAccounts)}` : '转入 → 已选账户')
                      : t?.kind === 'new'
                        ? (t.name.trim() ? `转入 → 新建：${t.name.trim()}` : '转入账户（新建）')
                        : '选择转入账户';
                    const newTypeLabel = t?.kind === 'new' ? (ACCOUNT_TYPE_LABELS as Record<string, string>)[t.type] || t.type : '账户类型';
                    return (
                      <View
                        key={r.rowIndex ?? -1}
                        style={{
                          padding: 10,
                          borderRadius: 12,
                          borderWidth: 1,
                          marginBottom: 8,
                          borderColor: resolved ? alpha(colors.income, 0.4) : alpha(colors.warning, 0.5),
                          backgroundColor: resolved ? alpha(colors.income, 0.05) : colors.muted,
                        }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                          <Text style={{ fontSize: 13, fontWeight: '700' }}>{r.amount.toFixed(2)}</Text>
                          <Text variant="muted" style={{ fontSize: 11 }}>{r.date.replace('T', ' ').slice(0, 16)}</Text>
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
                        <Text variant="muted" style={{ fontSize: 11, marginBottom: 6 }} numberOfLines={1}>
                          {[r.accountName, r.toAccountName ? `→ ${r.toAccountName}` : '', r.payer, r.remark].filter(Boolean).join(' · ') || '—'}
                        </Text>
                        <View style={{ flexDirection: 'row', gap: 6 }}>
                          <Pressable
                            onPress={() => {
                              setPicker({ kind: 'transfer-toacct', key: String(r.rowIndex ?? -1) });
                              haptics.tap();
                            }}
                            style={{ ...pickerBtnStyle, flex: 1, borderColor: t ? colors.primary : colors.border }}
                          >
                            <Text style={{ fontSize: 11, flex: 1, color: t ? colors.foreground : colors.mutedForeground }} numberOfLines={1}>{toLabel}</Text>
                            <ChevronDown size={10} color={colors.mutedForeground} />
                          </Pressable>
                          {t?.kind === 'new' && (
                            <Pressable
                              onPress={() => {
                                setPicker({ kind: 'transfer-toacct-type', key: String(r.rowIndex ?? -1) });
                                haptics.tap();
                              }}
                              style={{ ...pickerBtnStyle, flex: 0.8 }}
                            >
                              <Text style={{ fontSize: 11 }} numberOfLines={1}>{newTypeLabel}</Text>
                              <ChevronDown size={10} color={colors.mutedForeground} />
                            </Pressable>
                          )}
                        </View>
                        {t?.kind === 'new' && (
                          <TextInput
                            value={t.name}
                            onChangeText={(v) => setTransferRes((prev) => ({ ...prev, [r.rowIndex ?? -1]: { ...t, name: v } }))}
                            placeholder="新转入账户名称"
                            placeholderTextColor={colors.mutedForeground}
                            style={{ height: 38, borderRadius: 10, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 10, fontSize: 12, color: colors.foreground, backgroundColor: colors.card, marginTop: 6 }}
                          />
                        )}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {/* 未识别记录 */}
              {preview.unrecognizedRecords.length > 0 ? (
                <View style={{ marginBottom: 12 }}>
                  <Text style={{ fontSize: 13, fontWeight: '600', marginBottom: 4 }}>
                    需手动处理的记录 ({preview.unrecognizedRecords.length})
                  </Text>
                  <Text variant="muted" style={{ fontSize: 11, marginBottom: 8 }}>
                    无法自动识别类型,请设置类型/账户/分类;类型选「转账」时还需指定转入账户。未设置的将被跳过
                  </Text>
                  {progress.willSkip > 0 ? (
                    <Pressable
                      onPress={() => {
                        setAgreeSkipUnrecognized((v) => !v);
                        // 勾选改变裁决结果,作废上一次复核结论(否则勾完红字还挂着)
                        setServerCheck(null);
                        haptics.tap();
                      }}
                      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 }}
                    >
                      <View
                        style={{
                          width: 16,
                          height: 16,
                          borderRadius: 4,
                          borderWidth: 1,
                          borderColor: agreeSkipUnrecognized ? colors.primary : colors.border,
                          backgroundColor: agreeSkipUnrecognized ? colors.primary : 'transparent',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        {agreeSkipUnrecognized ? <Check size={11} color={colors.primaryForeground} /> : null}
                      </View>
                      <Text style={{ fontSize: 11 }}>同意跳过未设置的 {progress.willSkip} 条记录</Text>
                    </Pressable>
                  ) : null}
                  {preview.unrecognizedRecords.map((r) => {
                    // 有效决议:未手选账户的行已按上方账户映射带入默认值
                    const res = effectiveUnrecognizedRes[r.rowIndex ?? -1];
                    // 转账还要有转入账户才算设置完成(否则该行会被跳过)
                    const isResolved = !!res?.type && !!res?.accountId && (res.type !== 'TRANSFER' || !!res.toAccountId);
                    const isTransfer = res?.type === 'TRANSFER';
                    const typeLabel = res?.type ? IMPORT_TYPE_LABELS[res.type as keyof typeof IMPORT_TYPE_LABELS] ?? res.type : '类型';
                    // 账户引用可能是 id(已有账户),也可能是本次将新建账户的目标名
                    const fromAccount = accounts.find((x) => x.id === res?.accountId);
                    const fromIsPending = !!res?.accountId && !fromAccount && pendingAccountNames.includes(res.accountId);
                    const fromLabel = fromAccount
                      ? accountLabel(fromAccount, multiOwnerAccounts)
                      : fromIsPending ? `新建：${res!.accountId}` : isTransfer ? '转出账户' : '账户';
                    const toAccount = accounts.find((x) => x.id === res?.toAccountId);
                    const toIsPending = !!res?.toAccountId && !toAccount && pendingAccountNames.includes(res.toAccountId);
                    const toLabel = toAccount
                      ? `转入 → ${accountLabel(toAccount, multiOwnerAccounts)}`
                      : toIsPending ? `转入 → 新建：${res!.toAccountId}` : '转入账户';
                    const catLabel = allDictItems.find((d) => d.code === res?.categoryCode)?.label ?? '分类';
                    // 一个选择器按钮(kind 决定打开哪个 picker);三个选择器等宽,文字占满左侧、
                    // 箭头统一靠右(此前「类型」按内容自适应,与另两个 flex:1 的宽度参差)
                    const pickBtn = (kind: 'unrec-type' | 'unrec-acct' | 'unrec-toacct' | 'unrec-cat', label: string, filled: boolean) => (
                      <Pressable
                        onPress={() => setPicker({ kind, key: String(r.rowIndex) })}
                        style={{ ...pickerBtnStyle, flex: 1 }}
                      >
                        <Text style={{ fontSize: 11, flex: 1, color: filled ? colors.foreground : colors.mutedForeground }} numberOfLines={1}>{label}</Text>
                        <ChevronDown size={10} color={colors.mutedForeground} />
                      </Pressable>
                    );
                    return (
                      <View
                        key={r.rowIndex}
                        style={{
                          padding: 10,
                          borderRadius: 12,
                          borderWidth: 1,
                          marginBottom: 8,
                          borderColor: isResolved ? alpha(colors.income, 0.4) : alpha(colors.warning, 0.5),
                          backgroundColor: isResolved ? alpha(colors.income, 0.05) : colors.muted,
                        }}
                      >
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                          <Text style={{ fontSize: 13, fontWeight: '700' }}>{r.amount.toFixed(2)}</Text>
                          {r.accountName ? <Text variant="muted" style={{ fontSize: 11 }} numberOfLines={1}>{r.accountName}</Text> : null}
                          {r.payer ? <Text variant="muted" style={{ fontSize: 11, marginLeft: 'auto' }} numberOfLines={1}>{r.payer}</Text> : null}
                        </View>
                        {/* 选择器顺序:类型 → 转出账户 → 转入账户 → 分类;转账共 4 项,拆两行避免挤成一团 */}
                        {isTransfer ? (
                          <>
                            <View style={{ flexDirection: 'row', gap: 6, marginBottom: 6 }}>
                              {pickBtn('unrec-type', typeLabel, !!res?.type)}
                              {pickBtn('unrec-acct', fromLabel, !!res?.accountId)}
                            </View>
                            <View style={{ flexDirection: 'row', gap: 6 }}>
                              {pickBtn('unrec-toacct', toLabel, !!res?.toAccountId)}
                              {pickBtn('unrec-cat', catLabel, !!res?.categoryCode)}
                            </View>
                          </>
                        ) : (
                          <View style={{ flexDirection: 'row', gap: 6 }}>
                            {pickBtn('unrec-type', typeLabel, !!res?.type)}
                            {pickBtn('unrec-acct', fromLabel, !!res?.accountId)}
                            {pickBtn('unrec-cat', catLabel, !!res?.categoryCode)}
                          </View>
                        )}
                        {/* 账户没有可选项(无已有账户、无将新建账户):提示去上方账户映射配置 */}
                        {unrecognizedAccountOptions.length === 0 ? (
                          <Text style={{ fontSize: 10.5, color: colors.warning, marginTop: 6 }}>
                            请先在上方账户映射中为「{r.accountName || '该账户'}」配置账户
                          </Text>
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {/* 记录预览(类型/原始分类/账户筛选,同 web) */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                <Text style={{ fontSize: 13, fontWeight: '600', flex: 1 }}>
                  记录预览 ({filteredPreview.length}{filteredPreview.length !== preview.records.length ? ` / 共 ${preview.records.length}` : ''} 条)
                </Text>
              </View>
              <View style={{ flexDirection: 'row', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
                {([
                  { kind: 'prev-type', active: !!prevFilterType, label: `类型: ${prevFilterType ? IMPORT_TYPE_LABELS[prevFilterType as keyof typeof IMPORT_TYPE_LABELS] : '全部'}` },
                  { kind: 'prev-cat', active: !!prevFilterCategory, label: `分类: ${prevFilterCategory || '全部'}` },
                  { kind: 'prev-acct', active: !!prevFilterAccount, label: `账户: ${prevFilterAccount || '全部'}` },
                ] as const).map((f) => (
                  <Pressable
                    key={f.kind}
                    onPress={() => {
                      setPicker({ kind: f.kind });
                      haptics.tap();
                    }}
                    style={{
                      flexDirection: 'row', alignItems: 'center', gap: 4,
                      paddingHorizontal: 10, paddingVertical: 5, borderRadius: 999,
                      borderWidth: 1,
                      borderColor: f.active ? colors.primary : colors.border,
                      backgroundColor: f.active ? alpha(colors.primary, 0.08) : colors.card,
                    }}
                  >
                    <Text style={{ fontSize: 11, color: f.active ? colors.primary : colors.mutedForeground }} numberOfLines={1}>{f.label}</Text>
                    <ChevronDown size={10} color={colors.mutedForeground} />
                  </Pressable>
                ))}
              </View>
              {filteredPreview.slice(0, prevVisible).map((r, i) => (
                <RecordPreviewRow key={r.rowIndex ?? i} r={r} />
              ))}
              {filteredPreview.length > prevVisible ? (
                <Pressable
                  onPress={() => {
                    setPrevVisible((v) => Math.min(v + PREVIEW_PAGE_SIZE, filteredPreview.length));
                    haptics.tap();
                  }}
                  style={{ paddingVertical: 8, alignItems: 'center' }}
                >
                  <Text style={{ fontSize: 12, color: colors.primary }}>加载更多（剩余 {filteredPreview.length - prevVisible} 条）</Text>
                </Pressable>
              ) : prevVisible > PREVIEW_PAGE_SIZE ? (
                <Pressable
                  onPress={() => {
                    setPrevVisible(PREVIEW_PAGE_SIZE);
                    haptics.tap();
                  }}
                  style={{ paddingVertical: 8, alignItems: 'center' }}
                >
                  <Text style={{ fontSize: 12, color: colors.mutedForeground }}>收起</Text>
                </Pressable>
              ) : null}
            </>
          ) : null}

          {/* ── Step 5: 确认 ── */}
          {step === 'confirm' ? <ConfirmStep /> : null}

          {/* ── Step 6: 结果 ── */}
          {step === 'result' && importResult ? (
            <ImportSuccessView imported={importResult.imported} accountsCreated={importResult.accountsCreated} />
          ) : null}
        </ScrollView>
        </StepTransition>

        {/* 底部按钮区(纵向):复核提示独占一行 —— 此前提示与按钮同处 flexDirection:'row' 容器,
            服务端返回的长文案会把「上一步/下一步」挤到 0 宽(表现为「报错后按钮消失」) */}
        <View style={{ marginTop: 12 }}>
          {step === 'preview' && (checking ? (
            <Text variant="muted" style={{ fontSize: 10.5, marginBottom: 6 }}>正在向服务端校验…</Text>
          ) : serverCheck && !serverCheck.canProceed ? (
            <Text variant="muted" style={{ fontSize: 10.5, marginBottom: 6, color: colors.expense }}>
              {serverCheck.reasons.join('；')}
            </Text>
          ) : null)}
          {step === 'confirm' && (checking ? (
            <Text variant="muted" style={{ fontSize: 10.5, marginBottom: 6 }}>正在按当前决议向服务端复核…</Text>
          ) : serverBlocked ? (
            <Text variant="muted" style={{ fontSize: 10.5, marginBottom: 6, color: colors.expense }}>
              {serverCheck?.reasons.join('；') || '服务端未放行，请返回修改'}
            </Text>
          ) : (serverCheck?.skippedCount ?? 0) > 0 ? (
            <Text variant="muted" style={{ fontSize: 10.5, marginBottom: 6, color: colors.warning }}>
              本次将跳过 {serverCheck?.skippedCount ?? 0} 条未识别记录
            </Text>
          ) : null)}

          <View style={{ flexDirection: 'row', gap: 10 }}>
            {!isPreset && step !== 'source' && step !== 'result' ? (
              <Pressable
                onPress={() => {
                  setError('');
                  goStep(step === 'confirm' ? 'preview' : step === 'preview' ? (source === 'csv' ? 'columnMapping' : 'upload') : step === 'columnMapping' ? 'upload' : 'source');
                }}
                style={{ flex: 1, height: 46, borderRadius: palette.radius.button, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}
              >
                <Text style={{ fontSize: 14, fontWeight: '500' }}>上一步</Text>
              </Pressable>
            ) : null}

            {step === 'source' ? (
              <PrimaryBtn label="下一步" onPress={() => goUpload(source)} />
            ) : null}
            {step === 'upload' ? (
              <PrimaryBtn
                label={loading ? '解析中...' : source === 'csv' ? '分析文件' : '开始解析'}
                loading={loading}
                disabled={!file || loading}
                onPress={() => (source === 'csv' ? handleAnalyze() : handleParse())}
              />
            ) : null}
            {step === 'columnMapping' ? (
              <PrimaryBtn
                label={loading ? '解析中...' : '开始解析'}
                loading={loading}
                disabled={loading || !isColumnMappingValid(columnMapping as any)}
                onPress={handleParse}
              />
            ) : null}
            {step === 'preview' ? (
              <PrimaryBtn
                label="下一步:确认导入"
                disabled={checking}
                onPress={goConfirm}
              />
            ) : null}
            {step === 'confirm' ? (
              <PrimaryBtn
                label={loading ? '导入中...' : `确认导入 ${buildImportData().allCount} 条`}
                loading={loading}
                disabled={checking || serverBlocked}
                onPress={handleConfirm}
              />
            ) : null}
            {step === 'result' ? <PrimaryBtn label="完成" onPress={handleClose} /> : null}
          </View>

          {step === 'confirm' ? (
            // 次要操作降级为文字链接:先前做成全宽描边按钮,与上面的主/次按钮同高同形堆三层,视觉笨重
            <Pressable
              onPress={handleSaveRulesOnly}
              disabled={loading}
              style={{ marginTop: 2, paddingVertical: 10, alignItems: 'center', opacity: loading ? 0.6 : 1 }}
            >
              <Text style={{ fontSize: 12.5, color: colors.primary }}>
                {rulesSaved ? '规则已保存' : '仅保存规则（本次不导入）'}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </FormSheet>

      <OptionPickerSheet
        visible={!!picker && picker.kind !== 'owner'}
        title={pickerTitle}
        options={pickerOptions}
        onClose={() => setPicker(null)}
        onSelect={onPickerSelect}
      />
      {/* 归属人选择(preview→confirm 阶段) */}
      <OptionPickerSheet
        visible={picker?.kind === 'owner'}
        title={ownerNames.length > 0 ? '选择默认归属人' : '选择归属人'}
        options={pickerOptions}
        onClose={() => setPicker(null)}
        onSelect={onPickerSelect}
      />
    </>
  );

  function PrimaryBtn({ label, onPress, loading, disabled }: { label: string; onPress: () => void; loading?: boolean; disabled?: boolean }) {
    return (
      <Pressable
        onPress={() => {
          if (!disabled && !loading) {
            haptics.tap();
            onPress();
          }
        }}
        disabled={disabled || loading}
        style={{
          flex: 1.4,
          height: 46,
          borderRadius: palette.radius.button,
          backgroundColor: colors.primary,
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'row',
          gap: 8,
          opacity: disabled || loading ? 0.5 : 1,
        }}
      >
        {loading ? <ActivityIndicator color={colors.primaryForeground} /> : (
          <Text style={{ fontSize: 14, fontWeight: '600', color: colors.primaryForeground }}>{label}</Text>
        )}
      </Pressable>
    );
  }

  /** 确认页(将创建账户 + 归属人 + 收支概览 + 记录列表) */
  function ConfirmStep() {
    const { payload, allCount, displayRecords } = buildImportData();
    const records = displayRecords;
    const income = records.filter((r) => r.type === 'INCOME');
    const expense = records.filter((r) => r.type === 'EXPENSE');
    const transfer = records.filter((r) => r.type === 'TRANSFER');
    const sum = (arr: typeof records) => arr.reduce((s, r) => s + r.amount, 0);

    return (
      <>
        {/* 将创建的账户 */}
        {payload.accountCreations && payload.accountCreations.length > 0 ? (
          <View style={{ marginBottom: 14 }}>
            <Text style={{ fontSize: 13, fontWeight: '600', marginBottom: 6 }}>
              将创建 {payload.accountCreations.length} 个新账户:
            </Text>
            {payload.accountCreations.map((ac, i) => (
              <View key={`${ac.name}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 5 }}>
                <Text style={{ fontSize: 12, fontWeight: '500' }}>{ac.name}</Text>
                {ac.csvName ? <Text variant="muted" style={{ fontSize: 11 }} numberOfLines={1}>({ac.csvName})</Text> : null}
              </View>
            ))}
          </View>
        ) : null}

        {/* 归属人:有归属人列映射时仅作为默认归属人(不覆盖预览阶段按行映射) */}
        <Text variant="muted" style={{ fontSize: 12, marginBottom: 6 }}>
          {ownerNames.length > 0 ? '默认归属人' : '归属人'}
        </Text>
        <Pressable
          onPress={() => setPicker({ kind: 'owner' })}
          style={{ ...pickerBtnStyle, marginBottom: ownerNames.length > 0 ? 4 : 14, paddingVertical: 12 }}
        >
          <Text style={{ fontSize: 13, flex: 1 }}>
            {selectedOwnerId === '__self__' ? '本人(默认)' : bookMembers.find((m) => m.userId === selectedOwnerId)?.name ?? selectedOwnerId}
          </Text>
          <ChevronDown size={14} color={colors.mutedForeground} />
        </Pressable>
        {ownerNames.length > 0 && (
          <Text variant="muted" style={{ fontSize: 10, marginBottom: 14 }}>
            仅用于未指定归属人的记录与新建账户，不会覆盖预览阶段设置的归属人映射
          </Text>
        )}

        {/* 收支概览 */}
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
          {[
            { label: '收入', count: income.length, sum: sum(income), color: colors.income },
            { label: '支出', count: expense.length, sum: sum(expense), color: colors.expense },
            { label: '转账', count: transfer.length, sum: sum(transfer), color: colors.transfer },
          ].map((s) => (
            <View key={s.label} style={{ flex: 1, padding: 10, borderRadius: 12, borderWidth: 1, borderColor: colors.border, alignItems: 'center' }}>
              <Text variant="muted" style={{ fontSize: 10 }}>{s.label}</Text>
              <Text style={{ fontSize: 15, fontWeight: '700', color: s.color, marginTop: 2 }}>{s.count} 条</Text>
              <Text style={{ fontSize: 10, color: s.color }}>{s.sum.toFixed(2)}</Text>
            </View>
          ))}
        </View>

        {/* 记录列表(行渲染同预览) */}
        <Text variant="muted" style={{ fontSize: 11, marginBottom: 6 }}>将导入 {allCount} 条流水记录:</Text>
        {records.slice(0, confirmVisible).map((r, i) => (
          <RecordPreviewRow key={r.rowIndex ?? i} r={r} />
        ))}
        {records.length > confirmVisible ? (
          <Pressable
            onPress={() => {
              setConfirmVisible((v) => Math.min(v + CONFIRM_PAGE_SIZE, records.length));
              haptics.tap();
            }}
            style={{ paddingVertical: 8, alignItems: 'center' }}
          >
            <Text style={{ fontSize: 12, color: colors.primary }}>加载更多（剩余 {records.length - confirmVisible} 条）</Text>
          </Pressable>
        ) : confirmVisible > CONFIRM_PAGE_SIZE ? (
          <Pressable
            onPress={() => {
              setConfirmVisible(CONFIRM_PAGE_SIZE);
              haptics.tap();
            }}
            style={{ paddingVertical: 8, alignItems: 'center' }}
          >
            <Text style={{ fontSize: 12, color: colors.mutedForeground }}>收起</Text>
          </Pressable>
        ) : null}
      </>
    );
  }
}

const pickerBtnStyle = {
  paddingHorizontal: 10,
  paddingVertical: 8,
  borderRadius: 10,
  borderWidth: 1,
  alignItems: 'center',
  flexDirection: 'row',
  gap: 4,
} as const;

/** 单条记录预览行 */
function RecordPreviewRow({ r }: { r: ParsedImportRow }) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 7, borderTopWidth: 1, borderTopColor: colors.hairline }}>
      <Text style={{ fontSize: 11, color: semanticTypeColor(colors, r.type), width: 28 }}>
        {IMPORT_TYPE_LABELS[r.type as keyof typeof IMPORT_TYPE_LABELS] ?? r.type}
      </Text>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 12 }} numberOfLines={1}>
          {r.accountName || '-'}
          {r.toAccountName ? ` → ${r.toAccountName}` : ''}
          {r.payer ? ` · ${r.payer}` : ''}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 1 }}>
          {/* 弱校验命中(同账户+同日+同金额+同方向已存在):提示用,不硬拦 */}
          {r.possibleDuplicate ? (
            <View style={{ paddingHorizontal: 5, paddingVertical: 0.5, borderRadius: 5, backgroundColor: alpha(colors.warning, 0.15) }}>
              <Text style={{ fontSize: 9.5, color: colors.warning }}>疑似重复</Text>
            </View>
          ) : null}
          <Text variant="muted" style={{ fontSize: 10 }} numberOfLines={1}>
            {r.date.replace('T', ' ').slice(0, 16)}
            {r.categoryCode ? ` · ${r.categoryCode}` : ''}
            {r.mappedCategoryCode ? ` → ${r.mappedCategoryCode}` : ''}
            {r.remark ? ` · ${r.remark}` : ''}
          </Text>
        </View>
      </View>
      <Text style={{ fontSize: 12, fontWeight: '600', fontVariant: ['tabular-nums'], color: semanticTypeColor(colors, r.type) }}>
        {r.type === 'EXPENSE' ? '-' : r.type === 'INCOME' ? '+' : ''}{r.amount.toFixed(2)}
      </Text>
    </View>
  );
}
