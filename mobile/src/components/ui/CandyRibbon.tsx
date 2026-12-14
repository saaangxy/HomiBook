import { View, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme';

/** 色带分段配色（与 web 端 [data-theme="candy"] 的重复色带完全一致） */
const SEGMENT_COLORS = [
  'hsl(0, 77%, 74%)',
  'hsl(45, 86%, 72%)',
  'hsl(160, 38%, 75%)',
  'hsl(280, 50%, 78%)',
  'hsl(30, 80%, 75%)',
];
/** 单段宽度(px):固定宽度而非均分,保证不同宽度容器上的条纹节奏一致 */
const SEGMENT_WIDTH = 20;
/** 总段数:足够铺满最宽的容器(超过部分被容器裁掉) */
const SEGMENT_COUNT = 40;

/**
 * 糖果条主题专属的彩虹色带（其他主题不渲染）。
 * 分段式硬色块（一段一个颜色、20px 一段循环），用在顶栏底边、底部导航上沿、侧边栏底边。
 */
export function CandyRibbon({ style }: { style?: StyleProp<ViewStyle> }) {
  const { palette } = useTheme();
  if (palette.id !== 'candy') return null;
  return (
    <View
      pointerEvents="none"
      style={[{ height: 4, flexDirection: 'row', overflow: 'hidden' }, style]}
    >
      {Array.from({ length: SEGMENT_COUNT }, (_, i) => (
        <View
          key={i}
          style={{
            width: SEGMENT_WIDTH,
            height: '100%',
            backgroundColor: SEGMENT_COLORS[i % SEGMENT_COLORS.length],
          }}
        />
      ))}
    </View>
  );
}
