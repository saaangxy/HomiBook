import { memo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { Hash, Paperclip } from 'lucide-react-native';
import { Image as ExpoImage } from 'expo-image';
import * as Clipboard from 'expo-clipboard';
import type { RecordItem } from '@/types';
import { useTheme, haptics } from '@/theme';
import { Text } from '@/components/ui/Text';
import { Badge } from '@/components/ui/Badge';
import { AttachmentViewer } from '@/components/ui/AttachmentViewer';
import { showToast } from '@/components/chrome/Toast';
import { formatMoney } from '@/lib/format';
import { RECORD_TYPE_LABELS as TYPE_LABEL } from '@homibook/core';
import { useRecords } from '@/stores/records';
import { accountLabel, isMultiOwnerAccounts } from '@homibook/core';



interface RecordRowProps {
  record: RecordItem;
  showDivider?: boolean;
  /** 列表展示「复制ID」按钮（仅流水管理列表启用） */
  showCopyId?: boolean;
}

// 流水卡片:商家/标题(粗体) + 类型|分类|账户(浅灰) + 备注(浅灰) + 右侧金额
// 有附件时在标题旁显示回形针角标,点击直接弹出附件查看器(网格展示/预览/下载)
// memo:流水列表 cell 内可能挂十几次,父级重渲染(筛选/汇总变化)时按 record 引用跳过
export const RecordRow = memo(function RecordRow({ record, showDivider = false, showCopyId = false }: RecordRowProps) {
  const { colors, palette } = useTheme();
  const [viewerOpen, setViewerOpen] = useState(false);
  const handleCopyId = async (e?: { stopPropagation?: () => void }) => {
    e?.stopPropagation?.();
    try {
      await Clipboard.setStringAsync(record.id);
      haptics.tap();
      showToast('流水 ID 已复制');
    } catch {
      showToast('复制失败');
    }
  };
  const isIncome = record.type === 'INCOME';
  const isTransfer = record.type === 'TRANSFER';
  const amountColor = isTransfer ? colors.transfer : isIncome ? colors.income : colors.expense;
  // 标题:优先用交易方(商家/对方),回退到分类名
  const title = record.counterparty?.trim() || record.categoryName || '未分类';
  const typeLabel = TYPE_LABEL[record.type] ?? '';
  const categoryName = record.categoryName ?? '未分类';
  // 主题插槽：分类名 / 流水类型 → 自定义图标（未配置时保持原有纯文字行）
  const categoryIcon =
    palette.slots?.categoryIcons?.[categoryName] ??
    palette.slots?.categoryIcons?.[record.categoryName ?? ''] ??
    palette.slots?.categoryIcons?.[record.type] ??
    null;
  // 账户列表:用于把账户名区分为「账户名 · 归属人」。
  // 放在这里而不是让各调用方传:RecordRow 有首页/流水/日历/统计明细 4 个使用点,
  // 由组件内部统一反查,口径才一致(代价是 4 处都会订阅 accounts,列表规模小,可接受)
  const accounts = useRecords().accounts;
  const multiOwnerAccounts = isMultiOwnerAccounts(accounts);
  // 账户名:流水数据只有账户名(record.accountName),多归属人账本下同名账户(如各人的「微信」)
  // 分不开 —— 按 accountId 反查账户列表补上归属人;查不到(账户已归档/删除)时回退流水自带的名字
  const accountName = (() => {
    const acc = record.accountId ? accounts.find((a) => a.id === record.accountId) : undefined;
    return acc ? accountLabel(acc, multiOwnerAccounts) : (record.accountName ?? '');
  })();
  const attachments = record.attachments ?? [];
  const attCount = attachments.length;

  return (
    <View>
      <View className="flex-row items-start gap-3 py-1">
        <View className="flex-1">
          <View className="flex-row items-center gap-1.5">
            {categoryIcon ? (
              <ExpoImage source={categoryIcon} style={{ width: 22, height: 22 }} contentFit="contain" />
            ) : null}
            <Text numberOfLines={1} style={{ fontSize: 16, fontWeight: '700', color: colors.foreground }}>
              {title}
            </Text>
            {record.offsetAt && (
              <Badge>已平账</Badge>
            )}
            {attCount > 0 && (
              <Pressable
                hitSlop={6}
                onPress={() => {
                  haptics.tap();
                  setViewerOpen(true);
                }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}
              >
                <Paperclip size={12} color={colors.mutedForeground} />
                {attCount > 1 && (
                  <Text style={{ fontSize: 10, color: colors.mutedForeground }}>{attCount}</Text>
                )}
              </Pressable>
            )}
            {showCopyId && (
              <Pressable
                hitSlop={8}
                onPress={handleCopyId}
                style={{
                  marginLeft: 'auto',
                  flexDirection: 'row', alignItems: 'center', gap: 2,
                  paddingHorizontal: 6, paddingVertical: 2, borderRadius: 999,
                  backgroundColor: colors.muted,
                }}
              >
                <Hash size={11} color={colors.mutedForeground} />
                <Text style={{ fontSize: 10, color: colors.mutedForeground }}>复制ID</Text>
              </Pressable>
            )}
          </View>
          <Text numberOfLines={1} style={{ fontSize: 12, color: colors.mutedForeground, marginTop: 4 }}>
            {typeLabel} | {categoryName} | {accountName}
          </Text>
          {record.remark ? (
            <Text numberOfLines={1} style={{ fontSize: 12, color: colors.mutedForeground, marginTop: 2 }}>
              {record.remark}
            </Text>
          ) : null}
        </View>
        <Text style={{ color: amountColor, fontWeight: '700', fontSize: 16, fontVariant: ['tabular-nums'] }}>
          {isIncome ? '+' : '-'}{formatMoney(record.amount)}
        </Text>
      </View>
      {showDivider && <View className="h-px mt-3" style={{ backgroundColor: colors.hairline }} />}
      {/* 附件查看器:参考 web 端,网格展示 + 点击预览 + 单项下载;无附件时不挂载(省一个视图) */}
      {attCount > 0 && (
        <AttachmentViewer visible={viewerOpen} attachments={attachments} onClose={() => setViewerOpen(false)} />
      )}
    </View>
  );
});
