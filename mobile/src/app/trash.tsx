import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, RefreshControl, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, RotateCcw, Trash2 } from 'lucide-react-native';
import {
  OPERATION_ENTITY_LABELS,
  TRASH_ENTITY_TYPES,
  type TrashEntityType,
  type TrashItem,
  type TrashRef,
  type TrashRestoreConflict,
} from '@homibook/core';
import { useTheme, alpha, haptics } from '@/theme';
import { Screen } from '@/components/Screen';
import { Card } from '@/components/ui/Card';
import { Text } from '@/components/ui/Text';
import { FadeInView } from '@/components/FadeInView';
import { ConfirmSheet } from '@/components/chrome/ConfirmSheet';
import { showToast } from '@/components/chrome/Toast';
import { useUIShell } from '@/components/chrome/chrome';
import { ApiError } from '@/services/http';
import { trashApi } from '@/services/trash';

type FilterType = 'ALL' | TrashEntityType;

const FILTERS: FilterType[] = ['ALL', ...TRASH_ENTITY_TYPES];

function formatDateTime(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function remainingText(expiresAt: string | null): string {
  if (!expiresAt) return '不自动清理';
  const diff = new Date(expiresAt).getTime() - Date.now();
  if (diff <= 0) return '即将清理';
  const days = Math.floor(diff / 86400000);
  if (days >= 1) return `剩余 ${days} 天`;
  const hours = Math.max(1, Math.floor(diff / 3600000));
  return `剩余 ${hours} 小时`;
}

// A6 回收站（移动端）：误删的流水 / 账户 / 预算 / 固定收支，可恢复或彻底删除
export default function TrashScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { colors } = useTheme();
  const { currentLedger } = useUIShell();
  const bookId = currentLedger.id;

  const [items, setItems] = useState<TrashItem[]>([]);
  const [retentionDays, setRetentionDays] = useState(30);
  const [filter, setFilter] = useState<FilterType>('ALL');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);

  // 彻底删除确认 / 恢复冲突确认
  const [purgeTarget, setPurgeTarget] = useState<{ refs: TrashRef[]; emptyAll?: boolean } | null>(null);
  const [conflictTarget, setConflictTarget] = useState<{ refs: TrashRef[]; conflicts: TrashRestoreConflict[] } | null>(null);

  const load = useCallback(async (silent = false) => {
    if (!bookId) {
      setItems([]);
      setLoading(false);
      return;
    }
    if (!silent) setLoading(true);
    try {
      const res = await trashApi.list(bookId, { type: filter });
      setItems(res.items);
      setRetentionDays(res.retentionDays);
    } catch (e: any) {
      showToast(e?.message ?? '加载回收站失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [bookId, filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleRestore = async (refs: TrashRef[], cascade = false) => {
    if (!bookId || refs.length === 0) return;
    setBusy(true);
    try {
      const res = await trashApi.restore(bookId, refs, cascade);
      await haptics.success();
      const depText = res.restoredDependencies.length > 0 ? `，并连带恢复关联账户 ${res.restoredDependencies.length} 个` : '';
      showToast(`已恢复 ${res.restored.length} 项${depText}`);
      setConflictTarget(null);
      await load(true);
    } catch (e: any) {
      if (e instanceof ApiError && e.status === 409) {
        const data = e.data as { conflicts?: TrashRestoreConflict[]; requiresCascade?: boolean } | undefined;
        if (data?.requiresCascade && data.conflicts?.length) {
          setConflictTarget({ refs, conflicts: data.conflicts });
          return;
        }
      }
      showToast(e?.message ?? '恢复失败');
    } finally {
      setBusy(false);
    }
  };

  const handlePurgeConfirm = async () => {
    if (!bookId || !purgeTarget) return;
    setBusy(true);
    try {
      if (purgeTarget.emptyAll) {
        const res = await trashApi.empty(bookId);
        showToast(`已彻底删除 ${res.purgedCount} 项`);
      } else {
        const res = await trashApi.purge(bookId, purgeTarget.refs);
        showToast(`已彻底删除 ${res.purged.length} 项`);
      }
      setPurgeTarget(null);
      await load(true);
    } catch (e: any) {
      showToast(e?.message ?? '彻底删除失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <ScrollView
        contentContainerStyle={{
          paddingHorizontal: 20,
          paddingTop: insets.top + 8,
          paddingBottom: Math.max(insets.bottom, 32),
        }}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => { setRefreshing(true); void load(true); }}
            tintColor={colors.primary}
          />
        }
      >
        {/* 返回 + 标题 + 清空 */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <Pressable
            onPress={() => router.back()}
            style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.muted, alignItems: 'center', justifyContent: 'center' }}
          >
            <ChevronLeft size={18} color={colors.foreground} />
          </Pressable>
          <Text style={{ fontSize: 20, fontWeight: '700', flex: 1 }}>回收站</Text>
          {items.length > 0 && (
            <Pressable
              onPress={() => { haptics.tap(); setPurgeTarget({ refs: [], emptyAll: true }); }}
              disabled={busy}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, backgroundColor: alpha(colors.expense, 0.12) }}
            >
              <Trash2 size={14} color={colors.expense} />
              <Text style={{ fontSize: 13, fontWeight: '600', color: colors.expense }}>清空</Text>
            </Pressable>
          )}
        </View>

        <Text variant="muted" style={{ fontSize: 12, marginBottom: 12, lineHeight: 18 }}>
          误删的流水、账户、预算、固定收支会保留在这里
          {retentionDays > 0 ? `，超过 ${retentionDays} 天将自动彻底删除` : '（不自动清理，需手动清空）'}
        </Text>

        {/* 类型筛选 */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingBottom: 4 }} style={{ marginBottom: 12 }}>
          {FILTERS.map((f) => {
            const active = filter === f;
            return (
              <Pressable
                key={f}
                onPress={() => { haptics.tap(); setFilter(f); }}
                style={{
                  paddingHorizontal: 14,
                  paddingVertical: 7,
                  borderRadius: 999,
                  backgroundColor: active ? colors.primary : colors.muted,
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: '600', color: active ? colors.primaryForeground : colors.foreground }}>
                  {f === 'ALL' ? '全部' : OPERATION_ENTITY_LABELS[f]}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {loading ? (
          <View style={{ paddingVertical: 48, alignItems: 'center' }}>
            <ActivityIndicator color={colors.primary} />
          </View>
        ) : items.length === 0 ? (
          <Card className="px-5 py-8" style={{ alignItems: 'center', gap: 6 }}>
            <Trash2 size={34} color={colors.mutedForeground} />
            <Text style={{ fontSize: 15, fontWeight: '600' }}>回收站是空的</Text>
            <Text variant="muted" style={{ fontSize: 12, textAlign: 'center' }}>
              删除的流水、账户、预算、固定收支会出现在这里，可随时恢复
            </Text>
          </Card>
        ) : (
          items.map((item, idx) => (
            <FadeInView key={`${item.entityType}:${item.id}`} index={Math.min(idx, 6)}>
              <Card className="px-4 py-4 mb-3">
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 6 }}>
                  <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: alpha(colors.primary, 0.12) }}>
                    <Text style={{ fontSize: 11, fontWeight: '600', color: colors.primary }}>
                      {OPERATION_ENTITY_LABELS[item.entityType]}
                    </Text>
                  </View>
                  <Text style={{ fontSize: 15, fontWeight: '600', flex: 1 }} numberOfLines={1}>{item.label}</Text>
                </View>
                {!!item.summary && (
                  <Text variant="muted" style={{ fontSize: 12, marginBottom: 6 }} numberOfLines={2}>{item.summary}</Text>
                )}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
                  <Text variant="muted" style={{ fontSize: 11 }}>删除于 {formatDateTime(item.deletedAt)}</Text>
                  {!!item.deletedByName && <Text variant="muted" style={{ fontSize: 11 }}>删除人 {item.deletedByName}</Text>}
                  <Text variant="muted" style={{ fontSize: 11 }}>{remainingText(item.expiresAt)}</Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <Pressable
                    disabled={busy}
                    onPress={() => { haptics.tap(); void handleRestore([{ entityType: item.entityType, id: item.id }]); }}
                    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, height: 38, borderRadius: 10, backgroundColor: alpha(colors.primary, 0.12), opacity: busy ? 0.5 : 1 }}
                  >
                    <RotateCcw size={14} color={colors.primary} />
                    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.primary }}>恢复</Text>
                  </Pressable>
                  <Pressable
                    disabled={busy}
                    onPress={() => { haptics.tap(); setPurgeTarget({ refs: [{ entityType: item.entityType, id: item.id }] }); }}
                    style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, height: 38, borderRadius: 10, backgroundColor: alpha(colors.expense, 0.12), opacity: busy ? 0.5 : 1 }}
                  >
                    <Trash2 size={14} color={colors.expense} />
                    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.expense }}>彻底删除</Text>
                  </Pressable>
                </View>
              </Card>
            </FadeInView>
          ))
        )}
      </ScrollView>

      {/* 彻底删除 / 清空确认 */}
      <ConfirmSheet
        visible={!!purgeTarget}
        title={purgeTarget?.emptyAll ? '清空回收站' : '彻底删除'}
        message={purgeTarget?.emptyAll
          ? `将彻底删除回收站中的全部 ${items.length} 项内容，操作不可恢复，确定继续吗？`
          : '将彻底删除该内容，操作不可恢复，确定继续吗？'}
        confirmLabel="彻底删除"
        onConfirm={() => { void handlePurgeConfirm(); }}
        onClose={() => { if (!busy) setPurgeTarget(null); }}
      />

      {/* 恢复冲突：关联对象也在回收站，确认后连带恢复 */}
      <ConfirmSheet
        visible={!!conflictTarget}
        title="需要连带恢复关联对象"
        message={conflictTarget
          ? `以下关联对象也在回收站中，恢复所选内容将同时恢复它们：\n${conflictTarget.conflicts.map((c) => `${OPERATION_ENTITY_LABELS[c.entityType]}「${c.label}」`).join('、')}`
          : undefined}
        confirmLabel="连带恢复"
        onConfirm={() => { if (conflictTarget) void handleRestore(conflictTarget.refs, true); }}
        onClose={() => { if (!busy) setConflictTarget(null); }}
      />
    </Screen>
  );
}
