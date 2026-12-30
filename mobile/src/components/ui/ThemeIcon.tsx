import { Image as ExpoImage } from 'expo-image';
import type { LucideIcon } from 'lucide-react-native';
import { useTheme } from '@/theme';

/** 主题功能图标：iconSet 命中时用主题像素图标替换内置 lucide 图标 */
export function ThemeIcon({
  name,
  size = 16,
  color,
  fallback: Fallback,
  strokeWidth,
}: {
  name: string;
  size?: number;
  color?: string;
  fallback: LucideIcon;
  strokeWidth?: number;
}) {
  const { palette } = useTheme();
  const slotIcon = palette.slots?.iconSet?.[name];
  if (slotIcon) {
    return <ExpoImage source={slotIcon} style={{ width: size, height: size }} contentFit="contain" />;
  }
  return <Fallback size={size} color={color} strokeWidth={strokeWidth} />;
}
