import { useEffect, useState, type ReactNode } from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

/**
 * 可展开区域：高度 + 透明度过渡（展开向下滑出，收起向上收回）。
 * 内容通过 onLayout 测量自然高度；收起动画结束后卸载，避免折叠状态仍占布局间隙。
 */
export function Collapse({
  open,
  children,
  style,
  duration = 260,
}: {
  open: boolean;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
  duration?: number;
}) {
  const [mounted, setMounted] = useState(open);
  const [contentHeight, setContentHeight] = useState(0);
  const progress = useSharedValue(open ? 1 : 0);

  useEffect(() => {
    if (open) {
      setMounted(true);
      progress.value = withTiming(1, { duration, easing: Easing.bezier(0.2, 0, 0, 1) });
      return;
    }
    progress.value = withTiming(
      0,
      { duration, easing: Easing.bezier(0.2, 0, 0, 1) },
      (finished) => {
        if (finished) runOnJS(setMounted)(false);
      },
    );
  }, [open, progress, duration]);

  const animatedStyle = useAnimatedStyle(() => ({
    height: progress.value * contentHeight,
    opacity: progress.value,
  }));

  if (!mounted) return null;

  return (
    <Animated.View
      pointerEvents={open ? 'auto' : 'none'}
      style={[{ overflow: 'hidden', alignSelf: 'stretch' }, animatedStyle]}
    >
      {/* 绝对定位测量内容自然高度：父容器高度为 0 时子元素也能完成布局并触发 onLayout */}
      <View
        onLayout={(e) => setContentHeight(e.nativeEvent.layout.height)}
        style={[{ position: 'absolute', top: 0, left: 0, right: 0 }, style]}
      >
        {children}
      </View>
    </Animated.View>
  );
}
