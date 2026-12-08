import type { ReactNode } from 'react';
import { ImageBackground, View, type ImageStyle, type StyleProp, type ViewStyle } from 'react-native';
import { useTheme } from '@/theme';

/**
 * 主题材质面:声明了卡片纹理的主题铺一层低透明度纹理,其余主题退化为普通 View。
 * 用 ImageBackground 而不是绝对定位图层 —— 父级带内边距时,图层的位置计算容易出偏差,
 * ImageBackground 的图片始终铺满整块容器。
 */
export function TextureSurface({
  children,
  style,
  imageStyle,
}: {
  children?: ReactNode;
  style?: StyleProp<ViewStyle>;
  imageStyle?: StyleProp<ImageStyle>;
}) {
  const { palette } = useTheme();
  const source = palette.decor.cardImage;
  if (source == null) return <View style={style}>{children}</View>;
  // 深色外框主题可单独压低纹理,避免浅色材质覆盖后改变原本的侧栏/底栏颜色
  const opacity = palette.decor.chromeCardImageOpacity ?? palette.decor.cardImageOpacity ?? 0.55;
  return (
    <ImageBackground
      source={source}
      style={style}
      imageStyle={[{ opacity }, imageStyle]}
    >
      {children}
    </ImageBackground>
  );
}
