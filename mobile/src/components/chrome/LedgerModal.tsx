import { useMemo, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { useRouter } from 'expo-router';
import { Check, ChevronRight, Search } from 'lucide-react-native';
import { useTheme, alpha, motion } from '@/theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '@/components/ui/Text';
import { AnimatedPressable } from '@/components/AnimatedPressable';
import { useUIShell } from './chrome';

/** 账本切换弹层：底部 sheet + 搜索 + 当前账本置顶，账本多时也能快速定位 */
export function LedgerModal() {
  const { colors } = useTheme();
  const { ledgerOpen, closeLedger, ledgers, ledgersLoading, currentLedger, switchLedger } = useUIShell();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const [query, setQuery] = useState('');

  const keyword = query.trim().toLowerCase();
  const filtered = useMemo(
    () => (keyword ? ledgers.filter((l) => l.name.toLowerCase().includes(keyword)) : ledgers),
    [ledgers, keyword],
  );
  const current = filtered.find((l) => l.id === currentLedger.id) ?? null;
  const others = filtered.filter((l) => l.id !== currentLedger.id);
  const showSearch = ledgers.length > 4;

  const openManage = () => {
    closeLedger();
    router.push('/(tabs)/books');
  };

  const renderRow = (l: (typeof ledgers)[number]) => {
    const active = l.id === currentLedger.id;
    return (
      <AnimatedPressable
        key={l.id}
        onPress={() => switchLedger(l.id)}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingVertical: 11,
          paddingHorizontal: 12,
          borderRadius: 16,
          marginBottom: 8,
          backgroundColor: active ? alpha(colors.primary, 0.08) : colors.muted,
          borderWidth: 1,
          borderColor: active ? alpha(colors.primary, 0.35) : 'transparent',
        }}
      >
        <View style={{ width: 42, height: 42, borderRadius: 13, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
          <Text style={{ fontSize: 20 }}>{l.icon || '📒'}</Text>
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text style={{ fontSize: 15, fontWeight: '600' }} numberOfLines={1}>{l.name}</Text>
          <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
            {l.memberCount ? `${l.memberCount} 位成员` : '账本'}
          </Text>
        </View>
        {active ? (
          <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.primary }}>
            <Check size={14} color={colors.primaryForeground} />
          </View>
        ) : (
          <ChevronRight size={16} color={colors.mutedForeground} />
        )}
      </AnimatedPressable>
    );
  };

  return (
    <Modal visible={ledgerOpen} transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={closeLedger}>
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Animated.View entering={FadeIn.duration(180)} style={StyleSheet.absoluteFill}>
          <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)' }} onPress={closeLedger} />
        </Animated.View>

        <Animated.View
          entering={FadeInDown.duration(motion.duration.base).easing(motion.easing)}
          style={{
            maxHeight: '78%',
            backgroundColor: colors.card,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
            paddingHorizontal: 16,
            paddingBottom: Math.max(insets.bottom, 16) + 8,
            shadowColor: '#0f172a',
            shadowOpacity: 0.18,
            shadowRadius: 24,
            shadowOffset: { width: 0, height: -8 },
            elevation: 16,
          }}
        >
          {/* 把手 */}
          <View style={{ alignItems: 'center', paddingTop: 10, paddingBottom: 6 }}>
            <View style={{ width: 36, height: 4, borderRadius: 2, backgroundColor: colors.muted }} />
          </View>

          {/* 标题行 */}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
            <View>
              <Text style={{ fontSize: 18, fontWeight: '700' }}>切换账本</Text>
              <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>共 {ledgers.length} 个账本</Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Pressable onPress={openManage} style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 999, borderWidth: 1, borderColor: colors.border }}>
                <Text style={{ fontSize: 12.5, fontWeight: '600' }}>管理</Text>
              </Pressable>
              <Pressable onPress={closeLedger} style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.muted }}>
                <Text style={{ color: colors.mutedForeground, fontSize: 15 }}>✕</Text>
              </Pressable>
            </View>
          </View>

          {/* 账本多时提供搜索 */}
          {showSearch && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, height: 40, borderRadius: 12, backgroundColor: colors.muted, marginBottom: 12 }}>
              <Search size={15} color={colors.mutedForeground} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                placeholder="搜索账本名称"
                placeholderTextColor={colors.mutedForeground}
                style={{ flex: 1, fontSize: 13.5, color: colors.foreground, paddingVertical: 0 }}
              />
            </View>
          )}

          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {ledgersLoading ? (
              <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 24 }}>加载中…</Text>
            ) : filtered.length === 0 ? (
              <View style={{ alignItems: 'center', paddingVertical: 32, gap: 6 }}>
                <Text style={{ fontSize: 28 }}>📒</Text>
                <Text variant="muted" style={{ fontSize: 12.5 }}>{keyword ? '没有匹配的账本' : '还没有账本'}</Text>
              </View>
            ) : (
              <>
                {current && (
                  <>
                    <Text variant="muted" style={{ fontSize: 11, fontWeight: '600', marginBottom: 8 }}>当前账本</Text>
                    {renderRow(current)}
                  </>
                )}
                {others.length > 0 && (
                  <>
                    <Text variant="muted" style={{ fontSize: 11, fontWeight: '600', marginTop: current ? 10 : 0, marginBottom: 8 }}>全部账本</Text>
                    {others.map(renderRow)}
                  </>
                )}
              </>
            )}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}
