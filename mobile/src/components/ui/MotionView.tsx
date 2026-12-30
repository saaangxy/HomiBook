import { useEffect, type ReactNode } from 'react';
import { type StyleProp, type ViewStyle } from 'react-native';
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withRepeat,
  withTiming,
} from 'react-native-reanimated';
import type { ThemeMotionName } from '@/theme/palettes';

const DEFAULT_DURATION: Record<Exclude<ThemeMotionName, 'none'>, number> = {
  float: 2400,
  bob: 2200,
  sway: 2600,
  pulse: 1600,
  spin: 6000,
  sparkle: 1800,
};

interface MotionViewProps {
  animation?: ThemeMotionName;
  /** 单次周期时长(ms),未指定时按动效类型取默认值 */
  duration?: number;
  /** 起始延迟(ms) */
  delay?: number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}

// 主题元素循环动效：float 上下漂浮 / bob 上下微晃 / sway 左右摇摆 / pulse 呼吸缩放 / spin 旋转 / sparkle 闪烁
// 减少动态效果时直接静止；共享值驱动（不用 entering），与 FadeInView 一致避免冻结恢复后回退
export function MotionView({ animation = 'none', duration, delay = 0, style, children }: MotionViewProps) {
  const reduced = useReducedMotion();
  const active = animation !== 'none' && !reduced;
  const progress = useSharedValue(0);

  useEffect(() => {
    if (!active) {
      cancelAnimation(progress);
      progress.value = 0;
      return;
    }
    const ms = duration ?? DEFAULT_DURATION[animation];
    const easing = animation === 'spin' ? Easing.linear : Easing.inOut(Easing.quad);
    progress.value = withDelay(
      delay,
      withRepeat(withTiming(1, { duration: ms, easing }), -1, animation !== 'spin'),
    );
    return () => cancelAnimation(progress);
  }, [active, animation, duration, delay, progress]);

  const animatedStyle = useAnimatedStyle(() => {
    const p = progress.value;
    switch (animation) {
      case 'float':
        return { transform: [{ translateY: p * -6 }] };
      case 'bob':
        return { transform: [{ translateY: p * -4 }, { rotate: `${p * 4 - 2}deg` }] };
      case 'sway':
        return { transform: [{ rotate: `${p * 10 - 5}deg` }] };
      case 'pulse':
        return { transform: [{ scale: 1 + p * 0.06 }] };
      case 'spin':
        return { transform: [{ rotate: `${p * 360}deg` }] };
      case 'sparkle':
        return { opacity: 1 - p * 0.65, transform: [{ scale: 1 - p * 0.08 }] };
      default:
        return {};
    }
  });

  return (
    <Animated.View pointerEvents="none" style={[style, animatedStyle]}>
      {children}
    </Animated.View>
  );
}
