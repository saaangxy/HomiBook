import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { cancelAnimation, Easing, interpolate, useAnimatedStyle, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';

/** AI 思考等待指示：回字（Nested Squares，UI Moments 原创加载动效 · MIT） */
export function NestedSquares({ size = 20, color }: { size?: number; color: string }) {
  // 单条时间轴 0→1 循环，三个方框各偏移 1/3 周期，等价于 web 的 -0.33/-0.66 负延迟
  const t = useSharedValue(0);

  useEffect(() => {
    t.value = 0;
    t.value = withRepeat(withTiming(1, { duration: 2900, easing: Easing.bezier(0.3, 0.6, 0.4, 1) }), -1, false);
    return () => cancelAnimation(t);
  }, [t]);

  return (
    <View style={{ width: size, height: size }} pointerEvents="none">
      {[0, 1, 2].map((i) => (
        <NestedSquare key={i} t={t} offset={i / 3} containerSize={size} color={color} />
      ))}
    </View>
  );
}

function NestedSquare({
  t,
  offset,
  containerSize,
  color,
}: {
  t: SharedValue<number>;
  offset: number;
  containerSize: number;
  color: string;
}) {
  // 方框占容器 70%，居中缩放旋转（对齐 web）
  const boxSize = containerSize * 0.7;
  const inset = containerSize * 0.15;
  const borderWidth = Math.max(1, containerSize * 0.035);

  const style = useAnimatedStyle(() => {
    const p = (t.value + offset) % 1;
    return {
      transform: [
        { scale: interpolate(p, [0, 1], [0.15, 1]) },
        { rotate: `${interpolate(p, [0, 1], [0, 90])}deg` },
      ],
      opacity: interpolate(p, [0, 0.2, 1], [0, 1, 0]),
    };
  });

  return (
    <Animated.View
      style={[
        {
          position: 'absolute',
          top: inset,
          left: inset,
          width: boxSize,
          height: boxSize,
          borderWidth,
          borderColor: color,
          borderRadius: boxSize * 0.14,
        },
        style,
      ]}
    />
  );
}
