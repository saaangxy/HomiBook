import { useSafeAreaInsets } from 'react-native-safe-area-context';

/**
 * 悬浮胶囊导航占用的底部高度（药丸 64 + 上下留白 + 底部安全区）。
 *
 * 导航改为绝对定位后不再占布局空间，滚动页需要把它加进 contentContainer 的
 * paddingBottom，否则滚到底时最后一行会被药丸盖住。
 */
export function useTabBarInset(): number {
  const insets = useSafeAreaInsets();
  return 64 + 6 + Math.max(insets.bottom, 10) + 8;
}
