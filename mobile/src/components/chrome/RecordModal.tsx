import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ActivityIndicator, BackHandler, Image, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { ImagePlus, X } from 'lucide-react-native';
import { useTheme, haptics, alpha } from '@/theme';
import { useAppearProgress } from '@/components/ui/useAppearAnimation';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/ui/Text';
import { TextureSurface } from '@/components/ui/TextureSurface';
import { Button } from '@/components/ui/Button';
import { DatePicker } from '@/components/ui/DatePicker';
import { ChipSelect } from '@/components/ui/ChipSelect';
import { TagPicker } from '@/components/ui/TagPicker';
import { ImageLightbox, isImageUrl } from '@/components/ui/AttachmentViewer';
import { showToast } from '@/components/chrome/Toast';
import { AIAssistant } from '@/components/chat/AIAssistant';
import { Live2DPet } from '@/components/chat/Live2DPet';
import { useLive2DAvatar } from '@/hooks/useLive2DAvatar';
import { useChatStore } from '@/stores/chat';
import { useUIShell, notifyPageRefresh } from './chrome';
import { useAIAvailability } from '@/hooks/useAIAvailability';
import { useRecords } from '@/stores/records';
import { useAuth } from '@/stores/auth';
import { fetchBookMembers, fetchRecordTags, fetchBudgetTags, uploadRecordAttachment } from '@/services/records';
import { resolveRemoteUrl } from '@/services/http';
import { accountLabel, isMultiOwnerAccounts } from '@homibook/core';
import dayjs from 'dayjs';

type RecordType = 'EXPENSE' | 'INCOME' | 'TRANSFER';
type Mode = 'manual' | 'ai';

function todayStr() {
  return dayjs().format('YYYY-MM-DDTHH:mm:ss');
}

// 记一笔弹窗:手动/AI 两种模式(共用同一固定外部高度)。
// AI 模式内嵌完整「AI 财务助手」聊天组件(与全局 AI 弹窗共用 components/chat/AIAssistant)
export function RecordModal() {
  const { colors, palette } = useTheme();
  const textured = palette.decor.cardImage != null;
  const { recordOpen, closeRecord, editingRecord, currentLedger } = useUIShell();
  // AI 助手可用性:未启用/未配置时不显示「AI」模式,只留手动(每次打开弹窗重读配置)
  const ai = useAIAvailability(recordOpen);
  const bookId = currentLedger.id;
  const { addRecord, updateRecord, accounts: allAccounts, categories: allCategories } = useRecords();
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const live2dPet = useLive2DAvatar();
  // 对话已经开始(有真实消息)时,桌宠从欢迎区挪到弹窗左上角标题位
  const hasConversation = useChatStore((s) => {
    const data = s.currentSessionId ? s.sessionCache[s.currentSessionId] : null;
    return !!data?.allMessages?.some((m) => m.id !== 'greeting');
  });

  // Android 返回键关闭(Modal 替换为主 window 覆盖层后,需自行拦截返回键)
  useEffect(() => {
    if (!recordOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      close();
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordOpen]);

  // 模式记忆:关闭时是 AI → 下次打开(含重启)仍是 AI;编辑流水强制手动
  const [mode, setMode] = useState<Mode>('manual');
  /** AI 聊天模式:去掉「记一笔」标题,左上角改由桌宠占据 */
  const aiChatMode = mode === 'ai' && ai.ready && !editingRecord;
  const showHeaderPet = aiChatMode && hasConversation && live2dPet.active;
  useEffect(() => {
    AsyncStorage.getItem('homibook.recordmodal.mode').then((v) => {
      if (v === 'manual' || v === 'ai') setMode(v);
    }).catch(() => {});
  }, []);
  useEffect(() => {
    AsyncStorage.setItem('homibook.recordmodal.mode', mode).catch(() => {});
  }, [mode]);

  const [type, setType] = useState<RecordType>('EXPENSE');
  const [amount, setAmount] = useState('0');
  const [saving, setSaving] = useState(false); // 保存中:防重复提交,按钮转 loading
  const [cat, setCat] = useState('餐饮');
  const [accountId, setAccountId] = useState('');
  const [toId, setToId] = useState('');
  const [date, setDate] = useState(todayStr);
  const [remark, setRemark] = useState('');
  const [counterparty, setCounterparty] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [tagSuggestions, setTagSuggestions] = useState<string[]>([]);
  // 归属人:默认本人,选项来自账本成员
  const [ownerId, setOwnerId] = useState('');
  const [members, setMembers] = useState<{ id: string; label: string }[]>([]);
  // 流水附件(编辑回填/本地新增;提交时全量覆盖 attachmentIds,与 web 一致)
  const [formAttachments, setFormAttachments] = useState<{ id: string; url: string; originalFilename: string }[]>([]);
  const [uploadingAtt, setUploadingAtt] = useState(false);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // 加载账本成员(归属人选项)
  useEffect(() => {
    if (!bookId) return;
    fetchBookMembers(bookId).then((ms) => {
      setMembers(ms.map((m) => ({ id: m.userId ?? m.id, label: m.nickname || '成员' })));
    }).catch(() => {});
  }, [bookId]);
  // 加载标签建议(预算标签 + 流水已有标签,去重)
  useEffect(() => {
    if (!bookId) return;
    Promise.all([fetchBudgetTags(bookId), fetchRecordTags(bookId)]).then(([b, r]) => {
      setTagSuggestions([...new Set([...b, ...r])]);
    }).catch(() => {});
  }, [bookId]);

  const categories = allCategories.filter((c) => (type === 'EXPENSE' ? c.type === 'EXPENSE' : c.type === 'INCOME'));
  const accounts = allAccounts.filter((a) => a.status === 'ACTIVE');
  const multiOwnerAccounts = isMultiOwnerAccounts(accounts);
  const account = accounts.find((a) => a.id === accountId) ?? accounts[0];

  // 打开时:编辑模式预填表单;新建则重置默认
  useEffect(() => {
    if (!recordOpen) return;
    setFieldErrors({});
    if (editingRecord) {
      setMode('manual');
      setType(editingRecord.type);
      setAmount(String(editingRecord.amount));
      setCat(editingRecord.categoryCode ?? '餐饮');
      setAccountId(editingRecord.accountId);
      setToId(editingRecord.toAccountId ?? '');
      setDate(editingRecord.date);
      setRemark(editingRecord.remark ?? '');
      setCounterparty(editingRecord.counterparty ?? '');
      setTags(editingRecord.tags ?? []);
      setOwnerId(editingRecord.ownerId ?? user?.id ?? '');
      setFormAttachments(editingRecord.attachments ?? []);
    } else {
      setType('EXPENSE');
      setAmount('0');
      setCat(categories[0]?.code ?? '餐饮');
      setAccountId(accounts[0]?.id ?? '');
      setToId(accounts[1]?.id ?? accounts[0]?.id ?? '');
      setDate(todayStr());
      setRemark('');
      setCounterparty('');
      setTags([]);
      setOwnerId(user?.id ?? '');
      setFormAttachments([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recordOpen, editingRecord]);

  const close = () => {
    closeRecord();
  };

  // 选择并上传流水附件(DocumentPicker 支持所有文件类型,同 web 端无限制;支持多选,单个失败不阻断其余)
  const handlePickAttachments = async () => {
    try {
      const DocumentPicker = await import('expo-document-picker');
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true,
        multiple: true,
        type: '*/*',
      });
      if (result.canceled || !result.assets?.length) return;
      setUploadingAtt(true);
      const uploaded: { id: string; url: string; originalFilename: string }[] = [];
      for (const asset of result.assets) {
        const fileName = asset.name || `attachment-${Date.now()}`;
        try {
          // 直接上传选择器返回的文件(File.upload 原生 IO 可读;复制到原名文件会触发权限限制)
          // 注:后端 originalFilename 取 multipart filename(cache 随机 id + 原扩展名),本次回显用选择器原名
          const up = await uploadRecordAttachment(asset.uri, fileName, asset.mimeType || 'application/octet-stream');
          uploaded.push({ id: up.id, url: up.url || up.fullUrl, originalFilename: fileName });
        } catch (e: any) {
          showToast(`上传失败 ${fileName}: ${e?.message || '未知错误'}`);
        }
      }
      if (uploaded.length > 0) setFormAttachments((prev) => [...prev, ...uploaded]);
      setUploadingAtt(false);
    } catch (e: any) {
      showToast(`选择文件失败: ${e?.message || '未知错误'}`);
      setUploadingAtt(false);
    }
  };

  const clearFieldError = (key: string) => {
    setFieldErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const save = async () => {
    if (saving) return;
    const amt = parseFloat(amount);
    const from = accounts.find((a) => a.id === accountId) ?? accounts[0];
    const to = accounts.find((a) => a.id === toId) ?? accounts[1] ?? accounts[0];
    const nextErrors: Record<string, string> = {};
    if (!amt || amt <= 0) nextErrors.amount = '请输入有效金额';
    if (type === 'TRANSFER' && from?.id === to?.id) nextErrors.transfer = '转出和转入账户不能相同';
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;
    // 归属人:本人(id 为当前用户)时显示"我",否则取成员名
    const ownerLabel = members.find((m) => m.id === ownerId)?.label ?? (ownerId === user?.id ? '我' : '本人');
    const owner = { ownerId: ownerId || user?.id || '', ownerName: ownerId ? ownerLabel : '我' };
    if (type === 'TRANSFER') {
      const payload = {
        type: 'TRANSFER' as const,
        amount: amt,
        date,
        remark: remark.trim() || `转至 ${to?.name ?? ''}`,
        categoryCode: cat || null,
        categoryName: cat || '转账',
        accountId: from?.id ?? '',
        accountName: from?.name ?? '',
        toAccountId: to?.id,
        toAccountName: to?.name,
        counterparty: counterparty.trim() || undefined,
        ...owner,
        tags,
        attachmentIds: formAttachments.map((a) => a.id),
      };
      setSaving(true);
      try {
        if (editingRecord) await updateRecord(editingRecord.id, payload);
        else await addRecord(payload);
        await haptics.success();
        // 保存成功:直接刷新发起编辑的当前页面(仅前台页响应)
        notifyPageRefresh();
        close();
      } finally {
        setSaving(false);
      }
      return;
    }
    const payload = {
      type,
      amount: amt,
      date,
      remark: remark.trim() || null,
      categoryCode: cat,
      categoryName: cat,
      accountId: account?.id ?? '',
      accountName: account?.name ?? '',
      counterparty: counterparty.trim() || undefined,
      ...owner,
      tags,
      attachmentIds: formAttachments.map((a) => a.id),
    };
    setSaving(true);
    try {
      if (editingRecord) await updateRecord(editingRecord.id, payload);
      else await addRecord(payload);
      await haptics.success();
      notifyPageRefresh();
      close();
    } finally {
      setSaving(false);
    }
  };

  const display = amount === '0' ? '0.00' : amount.indexOf('.') >= 0 ? parseFloat(amount).toFixed(2) : amount;
  const amountColor = type === 'EXPENSE' ? colors.expense : type === 'INCOME' ? colors.income : colors.transfer;
  const typeLabel = type === 'EXPENSE' ? '支出' : type === 'INCOME' ? '收入' : '转账';
  // 类型选项(仿网页 Tabs:支出红/收入绿/转账蓝)
  const TYPE_OPTS: { key: RecordType; label: string; color: string }[] = [
    { key: 'EXPENSE', label: '支出', color: colors.expense },
    { key: 'INCOME', label: '收入', color: colors.income },
    { key: 'TRANSFER', label: '转账', color: colors.transfer },
  ];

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
  const chip = (key: string, label: string, active: boolean, onPress: () => void) => (
    <Pressable
      key={key}
      onPress={onPress}
      style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, borderWidth: 1, backgroundColor: active ? colors.primary : colors.muted, borderColor: active ? colors.primary : colors.border }}
    >
      <Text style={{ fontSize: 12, color: active ? colors.primaryForeground : colors.foreground, fontWeight: active ? '600' : '400' }}>{label}</Text>
    </Pressable>
  );
  const fieldLabel = (t: string) => (
    <Text style={{ fontSize: 12, color: colors.mutedForeground, marginBottom: 6, marginTop: 2 }}>{t}</Text>
  );
  const errorText = (msg?: string) => (msg ? <Text style={{ fontSize: 11.5, color: colors.expense, marginTop: 4 }}>{msg}</Text> : null);

  // 入场动画(共享值驱动,替代 entering —— 见 useAppearAnimation.ts 顶部说明)
  const appear = useAppearProgress({ active: recordOpen });
  const backdropAnim = useAnimatedStyle(() => ({ opacity: appear.value }));
  const sheetAnim = useAnimatedStyle(() => ({
    opacity: appear.value,
    transform: [{ translateY: (1 - appear.value) * 240 }],
  }));

  // 主 window 覆盖层(替代 RN Modal):Android 上 Modal 的独立 Dialog 窗口在
  // edge-to-edge 全屏设备上高度会被截断(底部缝隙)且部分环境闪退,改用绝对定位覆盖层
  if (!recordOpen) return null;

  return (
    <View style={StyleSheet.absoluteFill}>
      <KeyboardAvoidingView style={{ flex: 1, justifyContent: 'flex-end' }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Animated.View style={[{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)' }, backdropAnim]}>
          <Pressable style={{ flex: 1 }} onPress={close} />
        </Animated.View>

        <Animated.View
          style={[
            {
              backgroundColor: colors.card,
              // flex 撑满覆盖层:不依赖屏幕高度计算,状态栏区域也能铺满
              flex: 1,
              overflow: 'hidden',
              borderWidth: textured ? 1 : 0,
              borderColor: textured ? alpha(colors.primary, 0.35) : 'transparent',
            },
            sheetAnim,
          ]}
        >
          <TextureSurface
            style={{
              flex: 1,
              paddingHorizontal: 20,
              // 全屏:自行避让状态栏
              paddingTop: insets.top + 14,
              paddingBottom: Math.max(insets.bottom, 18),
            }}
          >
          {/* 弹窗内容容器:占满固定高度,表单滚动、保存按钮常驻底部 */}
          <View style={{ flex: 1 }}>
          {/* 标题行 + 模式切换(编辑模式隐藏)
              AI 聊天模式下不显示「记一笔」,该位置留给左上角的桌宠 */}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            {aiChatMode ? (
              // 标题位改由桌宠占据;还没开始对话时留空,模型在欢迎区展示
              showHeaderPet ? (
                <Live2DPet state={live2dPet} size={88} />
              ) : (
                <View style={{ width: 40, height: 30 }} />
              )
            ) : (
              <Text style={{ fontSize: 18, fontWeight: '700' }}>{editingRecord ? '编辑流水' : '记一笔'}</Text>
            )}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              {/* AI 不可用(未启用/未配置)时不显示模式切换 —— 只留手动,避免点进去用不了 */}
              {!editingRecord && ai.ready && (
                <View style={{ flexDirection: 'row', backgroundColor: colors.muted, borderRadius: 999, padding: 3 }}>
                  {(['manual', 'ai'] as Mode[]).map((md) => {
                    const active = mode === md;
                    return (
                      <Pressable key={md} onPress={() => setMode(md)} style={{ paddingHorizontal: 14, paddingVertical: 5, borderRadius: 999, backgroundColor: active ? colors.foreground : 'transparent' }}>
                        <Text style={{ fontSize: 12, fontWeight: '600', color: active ? colors.background : colors.mutedForeground }}>{md === 'manual' ? '手动' : 'AI'}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              )}
              <Pressable onPress={close} style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.muted }}>
                <Text style={{ color: colors.mutedForeground, fontSize: 15 }}>✕</Text>
              </Pressable>
            </View>
          </View>

          {/* AI 不可用时强制走手动分支:模式记忆(AsyncStorage)可能停在 'ai',
              不放行会渲染成一片空白 */}
          {mode === 'manual' || !ai.ready ? (
          <View style={{ flex: 1 }}>
            <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets nestedScrollEnabled>
              {/* 类型(仿网页 Tabs 分段控件) */}
              {fieldLabel('类型')}
              <View style={{ flexDirection: 'row', backgroundColor: colors.muted, borderRadius: 12, padding: 4, marginBottom: 14 }}>
                {TYPE_OPTS.map((t) => {
                  const active = type === t.key;
                  return (
                    <Pressable
                      key={t.key}
                      onPress={() => { setType(t.key); clearFieldError('transfer'); }}
                      style={{
                        flex: 1, paddingVertical: 10, borderRadius: 9, alignItems: 'center', justifyContent: 'center',
                        backgroundColor: active ? colors.card : 'transparent',
                        shadowColor: '#000', shadowOpacity: active ? 0.08 : 0, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: active ? 2 : 0,
                      }}
                    >
                      <Text style={{ fontSize: 14, fontWeight: active ? '700' : '500', color: active ? t.color : colors.mutedForeground }}>{t.label}</Text>
                    </Pressable>
                  );
                })}
              </View>

              {/* 金额 */}
              <View style={{ marginBottom: 14 }}>
                {fieldLabel('金额')}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Text style={{ fontSize: 24, fontWeight: '700', color: amountColor }}>¥</Text>
                  <TextInput
                    value={amount}
                    onChangeText={(v) => { setAmount(v); clearFieldError('amount'); }}
                    keyboardType="decimal-pad"
                    placeholder="0.00"
                    placeholderTextColor={colors.mutedForeground}
                    style={[{ flex: 1, fontSize: 22, fontWeight: '700', color: amountColor, fontVariant: ['tabular-nums'] }, inputStyle]}
                  />
                </View>
                {errorText(fieldErrors.amount)}
              </View>

              {/* 账户:转账为转出/转入,其余为单账户 */}
              {type === 'TRANSFER' ? (
                <>
                  {fieldLabel('转出账户')}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                    {accounts.map((a) => chip(a.id, accountLabel(a, multiOwnerAccounts), accountId === a.id, () => { setAccountId(a.id); clearFieldError('transfer'); }))}
                  </View>
                  {fieldLabel('转入账户')}
                  <View style={{ marginBottom: 14 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                      {accounts.map((a) => chip(a.id, accountLabel(a, multiOwnerAccounts), toId === a.id, () => { setToId(a.id); clearFieldError('transfer'); }))}
                    </View>
                    {errorText(fieldErrors.transfer)}
                  </View>
                </>
              ) : (
                <>
                  {fieldLabel('账户')}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
                    {accounts.map((a) => chip(a.id, accountLabel(a, multiOwnerAccounts), accountId === a.id, () => setAccountId(a.id)))}
                  </View>
                </>
              )}

              {/* 日期(仿网页 DatePicker) */}
              {fieldLabel('日期')}
              <View style={{ marginBottom: 14 }}>
                <DatePicker value={date} onChange={setDate} />
              </View>

              {/* 分类:胶囊选择(对齐网页,所有类型含转账都显示) */}
              {fieldLabel('分类')}
              <View style={{ marginBottom: 14 }}>
                <ChipSelect
                  value={cat}
                  onChange={setCat}
                  options={categories.map((c) => ({ value: c.code, label: c.label }))}
                />
              </View>

              {/* 标签(对齐网页 TagCombobox:从已有标签下拉选择或新建,多选) */}
              {fieldLabel('标签')}
              <TagPicker value={tags} onChange={setTags} suggestions={tagSuggestions} />

              {/* 交易方 */}
              {fieldLabel('交易方')}
              <TextInput
                value={counterparty}
                onChangeText={setCounterparty}
                placeholder="选填,如商户/对方名称"
                placeholderTextColor={colors.mutedForeground}
                style={[inputStyle, { marginBottom: 14 }]}
              />

              {/* 归属人:所有类型(含转账)都显示,选项为本人+账本成员 */}
              {fieldLabel('归属人')}
              <View style={{ marginBottom: 14 }}>
                <ChipSelect
                  value={ownerId || 'self'}
                  onChange={(v) => setOwnerId(v === 'self' ? '' : v)}
                  options={[{ value: 'self', label: '本人' }, ...members.map((m) => ({ value: m.id, label: m.label }))]}
                />
              </View>

              {/* 备注 */}
              {fieldLabel('备注')}
              <TextInput
                value={remark}
                onChangeText={setRemark}
                placeholder="添加备注..."
                placeholderTextColor={colors.mutedForeground}
                multiline
                style={[inputStyle, { minHeight: 64, textAlignVertical: 'top' }]}
              />

              {/* 附件(小票/发票等):缩略图网格,点图全屏预览,支持多选上传/本地删除(提交时全量覆盖) */}
              {fieldLabel('附件')}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
                {formAttachments.map((att, i) => {
                  const isImg = isImageUrl(att.url);
                  return (
                    <View key={att.id || `${att.url}-${i}`}>
                      <Pressable onPress={() => { if (isImg) setLightboxIdx(formAttachments.filter((a) => isImageUrl(a.url)).findIndex((x) => x.id === (att.id || att.url))); }}>
                        {isImg ? (
                          <Image source={{ uri: resolveRemoteUrl(att.url) }} style={{ width: 64, height: 64, borderRadius: 10, backgroundColor: colors.muted }} />
                        ) : (
                          <View style={{
                            width: 92, height: 64, borderRadius: 10, backgroundColor: colors.muted,
                            alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6,
                          }}>
                            <Text numberOfLines={2} style={{ fontSize: 10, color: colors.mutedForeground }}>{att.originalFilename}</Text>
                          </View>
                        )}
                      </Pressable>
                      {/* 删除:纯本地移除(attachmentIds 全量覆盖后端即同步),与 web 一致 */}
                      <Pressable
                        onPress={() => setFormAttachments((prev) => prev.filter((_, idx) => idx !== i))}
                        hitSlop={8}
                        style={{ position: 'absolute', top: -7, right: -7, width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center' }}
                      >
                        <X size={15} color={colors.expense} />
                      </Pressable>
                    </View>
                  );
                })}
                <Pressable
                  onPress={handlePickAttachments}
                  disabled={uploadingAtt}
                  style={{
                    width: 64, height: 64, borderRadius: 10, borderWidth: 1.5, borderStyle: 'dashed',
                    borderColor: colors.border, alignItems: 'center', justifyContent: 'center',
                    backgroundColor: colors.muted,
                  }}
                >
                  {uploadingAtt ? <ActivityIndicator size="small" color={colors.primary} /> : <ImagePlus size={20} color={colors.mutedForeground} />}
                </Pressable>
              </View>
            </ScrollView>

            {/* 底部操作 */}
            <View style={{ marginTop: 10 }}>
              <Button title={`保存${typeLabel} ¥${display}`} onPress={save} loading={saving} />
            </View>
          </View>
          ) : (
            /* AI 模式:内嵌完整 AI 财务助手(流式/会话抽屉/工具卡,与全局弹窗共用组件) */
            recordOpen && mode === 'ai' && (
              <View style={{ flex: 1, paddingTop: 2 }}>
                {/* 桌宠由弹窗标题位统一渲染，避免聊天组件内再出一个 */}
                <AIAssistant hideChatPet />
              </View>
            )
          )}
          </View>
          </TextureSurface>
        </Animated.View>
      </KeyboardAvoidingView>

      {/* 附件全屏预览(仅手动模式附件区) */}
      {lightboxIdx !== null && formAttachments.some((a) => isImageUrl(a.url)) && (
        <ImageLightbox
          images={formAttachments.filter((a) => isImageUrl(a.url)).map((a) => resolveRemoteUrl(a.url))}
          initialIndex={Math.max(lightboxIdx, 0)}
          onClose={() => setLightboxIdx(null)}
        />
      )}
    </View>
  );
}
