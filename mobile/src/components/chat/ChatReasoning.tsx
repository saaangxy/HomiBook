import { useEffect, useRef, useState } from 'react';
import { Pressable, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';
import { ChevronDown } from 'lucide-react-native';
import { alpha, haptics, useTheme } from '@/theme';
import { Text } from '@/components/ui/Text';
import { Collapse } from '@/components/ui/Collapse';

interface ChatReasoningProps {
  children: string;
  /** 完成后的标题 */
  label?: string;
  /** 外部指定耗时（如 "12s"），不传则按流式过程自动计时 */
  duration?: string;
  /** 是否仍在流式输出：标题显示流光并隐藏耗时/预览 */
  isStreaming?: boolean;
  defaultIsExpanded?: boolean;
}

function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** 虚线圆脸思考图标（对齐 web ChatReasoning 的 ThinkingIcon） */
function ThinkingIcon({ color }: { color: string }) {
  return (
    <Svg width={14} height={14} viewBox="0 0 14 14" fill="none">
      <Circle cx="7" cy="7" r="5.5" stroke={color} strokeWidth={1.5} strokeDasharray="3 2" />
      <Circle cx="5.5" cy="7" r="0.75" fill={color} />
      <Circle cx="8.5" cy="7" r="0.75" fill={color} />
    </Svg>
  );
}

/**
 * 模型思考内容块（移动端对齐 web ChatReasoning）：
 * 默认折叠为单行「图标 + 标题 + 耗时」，仅点击后高度过渡展开全文；
 * 输出思考内容期间标题行实时展示最新内容（尾部对齐），输出结束后不再展示该行文本。
 */
export function ChatReasoning({
  children,
  label = '思考过程',
  duration: durationProp,
  isStreaming = false,
  defaultIsExpanded = false,
}: ChatReasoningProps) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(defaultIsExpanded);

  const startRef = useRef<number | null>(isStreaming ? Date.now() : null);
  const [elapsed, setElapsed] = useState<number | null>(null);
  useEffect(() => {
    if (isStreaming) {
      if (startRef.current == null) startRef.current = Date.now();
      setElapsed(null);
      return;
    }
    if (startRef.current != null) {
      setElapsed(Math.max(0, Date.now() - startRef.current));
      startRef.current = null;
    }
  }, [isStreaming]);

  const duration = durationProp ?? (elapsed != null ? formatDuration(elapsed) : undefined);
  const preview = children.replace(/\s+/g, ' ').trim();

  // 流式标题呼吸（web 是扫光，移动端用透明度呼吸近似）
  const shimmer = useSharedValue(0);
  useEffect(() => {
    if (isStreaming) {
      shimmer.value = withRepeat(withTiming(1, { duration: 1100, easing: Easing.inOut(Easing.ease) }), -1, true);
    } else {
      cancelAnimation(shimmer);
      shimmer.value = 0;
    }
    return () => cancelAnimation(shimmer);
  }, [isStreaming, shimmer]);
  const labelStyle = useAnimatedStyle(() => ({
    opacity: isStreaming ? 0.45 + shimmer.value * 0.55 : 1,
  }));

  const mutedDim = alpha(colors.mutedForeground, 0.65);

  return (
    <View style={{ maxWidth: '100%' }}>
      <Pressable
        hitSlop={6}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => { haptics.tap(); setExpanded((v) => !v); }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 24, paddingVertical: 2 }}
      >
        <View style={{ width: 16, height: 16, alignItems: 'center', justifyContent: 'center' }}>
          <ThinkingIcon color={colors.mutedForeground} />
        </View>
        <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 4, overflow: 'hidden' }}>
          <Animated.Text
            numberOfLines={1}
            style={[{ fontSize: 12, fontWeight: '500', color: colors.mutedForeground }, labelStyle]}
          >
            {isStreaming ? '思考中' : label}
          </Animated.Text>
          {duration && !isStreaming ? (
            <>
              <Text style={{ fontSize: 12, color: mutedDim }}>·</Text>
              <Text numberOfLines={1} style={{ fontSize: 12, color: mutedDim }}>{duration}</Text>
            </>
          ) : null}
          {!expanded && preview && isStreaming ? (
            <>
              <Text style={{ fontSize: 12, color: mutedDim }}>—</Text>
              {/* ellipsizeMode="head"：超长时从头部省略，始终露出最新（末尾）内容 */}
              <Text numberOfLines={1} ellipsizeMode="head" style={{ flexShrink: 1, fontSize: 12, color: mutedDim }}>
                {preview}
              </Text>
            </>
          ) : null}
        </View>
        <View style={{ width: 14, height: 14, alignItems: 'center', justifyContent: 'center', transform: [{ rotate: expanded ? '180deg' : '0deg' }] }}>
          <ChevronDown size={12} color={alpha(colors.mutedForeground, 0.65)} />
        </View>
      </Pressable>
      <Collapse open={expanded}>
        <View style={{ paddingLeft: 22, paddingTop: 8 }}>
          <Text style={{ fontSize: 12, lineHeight: 18, color: colors.mutedForeground }}>
            {children}
          </Text>
        </View>
      </Collapse>
    </View>
  );
}
