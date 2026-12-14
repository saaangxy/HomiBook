import { type ReactNode, type Ref } from 'react';
import { KeyboardAvoidingView, Platform, RefreshControl, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, ThemeBackdrop } from '@/theme';
import { useTabBarInset } from '@/hooks/useTabBarInset';

interface ScreenProps {
  children: ReactNode;
  /** 是否可滚动 */
  scroll?: boolean;
  /** 是否用键盘避让(表单页) */
  keyboard?: boolean;
  /** 下拉刷新中 */
  refreshing?: boolean;
  /** 下拉刷新回调(提供则启用 RefreshControl) */
  onRefresh?: () => void;
  /** 页面上有悬浮胶囊导航时传 true：滚动内容底部多留出导航高度 */
  tabInset?: boolean;
  /** 滚动容器 ref（供页面滚动定位到某区域） */
  scrollRef?: Ref<ScrollView>;
}

// 主题背景 + 安全区 + 可选滚动/键盘避让 + 可选下拉刷新
export function Screen({ children, scroll = false, keyboard = false, refreshing, onRefresh, tabInset = false, scrollRef }: ScreenProps) {
  const { colors, palette } = useTheme();
  const insets = useSafeAreaInsets();
  const tabBarInset = useTabBarInset();
  const bottomPad = Math.max(insets.bottom, 24) + (tabInset ? tabBarInset : 0);
  const refreshControl =
    scroll && onRefresh ? (
      <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={colors.primary} colors={[colors.primary]} />
    ) : undefined;

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      {/* 主题背景纹理(静态装饰,内容之下) */}
      <ThemeBackdrop palette={palette} />
      {keyboard ? (
        <KeyboardAvoidingView
          style={{ flex: 1 }}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        >
          {scroll ? (
            <ScrollView
              ref={scrollRef}
              contentContainerStyle={{ paddingBottom: bottomPad }}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
              refreshControl={refreshControl}
            >
              {children}
            </ScrollView>
          ) : (
            children
          )}
        </KeyboardAvoidingView>
      ) : scroll ? (
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={{ paddingBottom: bottomPad }}
          showsVerticalScrollIndicator={false}
          refreshControl={refreshControl}
        >
          {children}
        </ScrollView>
      ) : (
        children
      )}
    </View>
  );
}
