import { type ReactNode } from 'react';
import { View, type ViewStyle } from 'react-native';
import { useTheme, alpha } from '@/theme';
import { Text } from './Text';

export type BadgeTone = 'neutral' | 'primary' | 'danger' | 'warning';

/**
 * 主题化小徽章:形状与描边随主题(洛可可金线、茶室朱墨方签、黑金金箔签、霜玻璃胶囊),
 * 语义色仍走 tone(超支红 / 预警琥珀 / 主色),避免主题吃掉状态区分。
 */
export function Badge({ children, tone = 'neutral', style }: {
  children: ReactNode;
  tone?: BadgeTone;
  style?: ViewStyle;
}) {
  const { colors, palette } = useTheme();
  const toneColor =
    tone === 'danger' ? colors.expense
    : tone === 'warning' ? colors.warning
    : tone === 'primary' ? colors.primary
    : colors.mutedForeground;

  // 中性态的主题材质
  const neutral =
    palette.glass
      ? { backgroundColor: alpha(colors.card, 0.62), borderColor: alpha('#ffffff', palette.mode === 'dark' ? 0.22 : 0.7), fg: colors.foreground }
      : palette.id === 'noir'
        ? { backgroundColor: alpha(colors.primary, 0.1), borderColor: alpha(colors.primary, 0.34), fg: colors.primary }
        : palette.id === 'rococo'
          ? { backgroundColor: alpha(colors.accent, 0.12), borderColor: alpha(colors.accent, 0.5), fg: colors.accent }
          : palette.id === 'washi'
            ? { backgroundColor: alpha(colors.primary, 0.06), borderColor: alpha(colors.foreground, 0.22), fg: colors.foreground }
            : { backgroundColor: colors.muted, borderColor: colors.border, fg: colors.mutedForeground };

  const radius = palette.id === 'washi' ? 3 : 999;
  const isNeutral = tone === 'neutral';

  return (
    <View
      style={[
        {
          alignSelf: 'flex-start',
          paddingHorizontal: 6,
          paddingVertical: 1.5,
          borderRadius: radius,
          borderWidth: 1,
          backgroundColor: isNeutral ? neutral.backgroundColor : alpha(toneColor, 0.12),
          borderColor: isNeutral ? neutral.borderColor : alpha(toneColor, 0.3),
        },
        style,
      ]}
    >
      <Text style={{ fontSize: 10, fontWeight: '600', color: isNeutral ? neutral.fg : toneColor }}>{children}</Text>
    </View>
  );
}
