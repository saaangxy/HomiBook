import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';

// 语音输入音量条动效：多根竖条按输入电平实时跳动（中间高、两侧低），
// 叠加参考 UI Moments「level bars」（MIT）的错峰缩放相位 0.25 → 1 → 0.5 → 0.25。

/** 相邻条形的相位差（黄金比例，让每根条错开起伏） */
const DELAY_STEP = 0.6180339887;

/** 某根条在整体波形中的权重：中心 1，边缘 0.35 */
function barWeight(index: number, count: number): number {
  if (count <= 1) return 1;
  const k = Math.abs(index - (count - 1) / 2) / ((count - 1) / 2);
  return 0.35 + 0.65 * Math.cos((k * Math.PI) / 2);
}

function Bar({
  delay,
  weight,
  width,
  height,
  color,
  progress,
  amplitude,
}: {
  delay: number;
  weight: number;
  width: number;
  height: number;
  color: string;
  progress: SharedValue<number>;
  amplitude: SharedValue<number>;
}) {
  const animated = useAnimatedStyle(() => {
    const phase = (progress.value + delay) % 1;
    const pulse = interpolate(phase, [0, 0.3, 0.6, 1], [0.25, 1, 0.5, 0.25]);
    // 静音时也保留中间高两侧低的轮廓；有声音时按输入电平放大，最大 1
    const base = (0.12 + 0.22 * weight) * (0.72 + 0.28 * pulse);
    const scale = base + amplitude.value * pulse * weight * 0.6;
    return { transform: [{ scaleY: Math.min(1, Math.max(0.06, scale)) }] };
  });
  return (
    <Animated.View
      style={[{ width, height, borderRadius: 100, backgroundColor: color, opacity: Math.min(1, 0.45 + 0.65 * weight) }, animated]}
    />
  );
}

export function VoiceLevelBars({
  bars = 23,
  height = 32,
  barWidth = 3,
  gap = 3,
  speed = 1.2,
  color = '#fafafa',
  getLevel,
}: {
  /** 条形数量 */
  bars?: number;
  /** 条形最大高度（也是容器高度） */
  height?: number;
  barWidth?: number;
  gap?: number;
  /** 起伏周期（秒） */
  speed?: number;
  color?: string;
  /** 实时输入电平读取函数（0~1）；未传或返回 0 时只有轻微脉动 */
  getLevel?: () => number;
}) {
  const progress = useSharedValue(0);
  const amplitude = useSharedValue(0);
  const levelRef = useRef(0);

  useEffect(() => {
    progress.value = 0;
    progress.value = withRepeat(
      withTiming(1, { duration: speed * 1000, easing: Easing.linear }),
      -1,
      false,
    );
    return () => { cancelAnimation(progress); };
  }, [progress, speed]);

  // JS 线程每 50ms 采样一次麦克风电平，写入共享值驱动 UI 线程的条形缩放（不触发 React 重渲染）
  useEffect(() => {
    levelRef.current = 0;
    const timer = setInterval(() => {
      const raw = Math.max(0, Math.min(1, getLevel ? getLevel() : 0));
      const prev = levelRef.current;
      // 快起慢落，避免波形抖动过于生硬
      const next = prev + (raw - prev) * (raw > prev ? 0.55 : 0.22);
      levelRef.current = next;
      amplitude.value = next;
    }, 50);
    return () => {
      clearInterval(timer);
      amplitude.value = 0;
    };
  }, [getLevel, amplitude]);

  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel="正在输入语音"
      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap, height }}
    >
      {Array.from({ length: bars }, (_, i) => (
        <Bar
          key={i}
          delay={(i * DELAY_STEP) % 1}
          weight={barWeight(i, bars)}
          width={barWidth}
          height={height}
          color={color}
          progress={progress}
          amplitude={amplitude}
        />
      ))}
    </View>
  );
}