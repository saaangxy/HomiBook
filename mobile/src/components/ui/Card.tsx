import { type ReactNode } from 'react';
import { Image, StyleSheet, Text, View, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useTheme, cardShadow, alpha, glassCardStyle } from '@/theme';
import { AnimatedPressable } from '@/components/AnimatedPressable';

interface CardProps {
  children: ReactNode;
  className?: string;
  style?: ViewStyle;
  onPress?: () => void;
  /** gradient: 品牌渐变卡(浅色文字) */
  variant?: 'default' | 'gradient';
  /** 毛玻璃主题下是否使用模糊面(长列表可传 false 省性能) */
  glass?: boolean;
}

// 主题化卡片:圆角/边框/阴影随主题策略(mondrian 实线无影、craft 票据粗边、telegram 发光边)
export function Card({ children, className = '', style, onPress, variant = 'default', glass = true }: CardProps) {
  const { colors, palette } = useTheme();

  // 蕾丝洛可可:金线细框 + 左侧装订金脊;茶室:墨线细框(表装双线);
  // 黑金账簿:金线细框(漆面卡上的金丝);霜玻璃:白/墨发丝边由 palette 的 border 承担,不加框
  const isRococo = palette.id === 'rococo';
  const isWashi = palette.id === 'washi';
  const isNoir = palette.id === 'noir';
  const isCandy = palette.id === 'candy';
  const frameColor =
    variant === 'gradient'
      ? alpha('#ffffff', 0.28)
      : isRococo
        ? alpha(colors.accent, 0.32)
        : isNoir
          ? alpha(colors.primary, 0.2)
          : isCandy
            ? alpha(colors.primary, 0.32)
            : alpha(colors.foreground, 0.13);

  const ornament = isRococo || isWashi || isNoir || isCandy ? (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <View
        style={{
          position: 'absolute',
          left: 5,
          right: 5,
          top: 5,
          bottom: 5,
          borderRadius: Math.max(6, palette.radius.card - 6),
          borderWidth: 1,
          borderColor: frameColor,
        }}
      />
      {isRococo && (
        <>
          <View
            style={{
              position: 'absolute',
              left: 0,
              top: 14,
              bottom: 14,
              width: 2,
              backgroundColor: alpha(variant === 'gradient' ? '#ffffff' : colors.primary, 0.5),
              borderTopRightRadius: 2,
              borderBottomRightRadius: 2,
            }}
          />
          {/* 对角花饰(对齐 web rococo 的 ❧) */}
          <Text style={{ position: 'absolute', top: 1, left: 8, fontSize: 11, lineHeight: 14, color: alpha(variant === 'gradient' ? '#ffffff' : colors.accent, 0.55) }}>❧</Text>
          <Text style={{ position: 'absolute', bottom: 1, right: 8, fontSize: 11, lineHeight: 14, color: alpha(variant === 'gradient' ? '#ffffff' : colors.accent, 0.55), transform: [{ rotate: '180deg' }] }}>❧</Text>
        </>
      )}
      {/* 糖果铺:糖霜虚线内框 + 四角星点(对齐 web candy 的双线描边) */}
      {isCandy && (
        <>
          <View
            style={{
              position: 'absolute',
              left: 8,
              right: 8,
              top: 8,
              bottom: 8,
              borderRadius: Math.max(6, palette.radius.card - 9),
              borderWidth: 1,
              borderStyle: 'dashed',
              borderColor: alpha(variant === 'gradient' ? '#ffffff' : colors.primary, 0.35),
            }}
          />
          <Text style={{ position: 'absolute', top: 4, left: 9, fontSize: 10, lineHeight: 12, color: alpha(variant === 'gradient' ? '#ffffff' : colors.primary, 0.5) }}>✦</Text>
          <Text style={{ position: 'absolute', bottom: 4, right: 9, fontSize: 10, lineHeight: 12, color: alpha(variant === 'gradient' ? '#ffffff' : colors.primary, 0.5) }}>✦</Text>
        </>
      )}
      {/* 茶室:左侧朱色装裱边(对齐 web washi 的 3px 朱线) */}
      {isWashi && (
        <View style={{ position: 'absolute', left: 6, top: 10, bottom: 10, width: 3, borderRadius: 2, backgroundColor: alpha(colors.primary, 0.72) }} />
      )}
      {/* 黑金账簿:对角金饰(对齐 web noir 的 ❖ 角标) */}
      {isNoir && (
        <>
          <Text style={{ position: 'absolute', top: 2, left: 8, fontSize: 9, lineHeight: 12, color: alpha(variant === 'gradient' ? '#ffffff' : colors.primary, 0.5) }}>❖</Text>
          <Text style={{ position: 'absolute', bottom: 2, right: 8, fontSize: 9, lineHeight: 12, color: alpha(variant === 'gradient' ? '#ffffff' : colors.primary, 0.5) }}>❖</Text>
        </>
      )}
    </View>
  ) : null;

  // 内描边（双层像素边框）：innerBorderWidth > 0 时在卡面内侧再画一圈细边
  const innerBorderWidth = palette.cardStyle.innerBorderWidth ?? 0;
  const innerBorder = innerBorderWidth > 0 ? (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, {
        margin: 3,
        borderWidth: innerBorderWidth,
        borderColor: palette.cardStyle.innerBorderColor ?? colors.border,
        borderRadius: Math.max(0, palette.radius.card - 3),
      }]}
    />
  ) : null;

  if (variant === 'gradient') {
    const grad = (
      <LinearGradient
        colors={palette.colors.gradient}
        start={{ x: 0, y: 0 }}
        end={{ x: 1, y: 1 }}
        style={[{ borderRadius: palette.radius.card, overflow: 'hidden' }, style]}
      >
        <View className={className}>{children}</View>
        {innerBorder}
        {ornament}
      </LinearGradient>
    );
    if (onPress) return <AnimatedPressable onPress={onPress}>{grad}</AnimatedPressable>;
    return grad;
  }

  const base: ViewStyle = {
    backgroundColor: colors.card,
    borderRadius: palette.radius.card,
    borderWidth: palette.cardStyle.borderWidth,
    // 洛可可的卡片描边走香槟金,与输入框等中性边线区分开
    borderColor: palette.id === 'rococo' ? alpha(colors.accent, 0.45) : colors.border,
    ...cardShadow(palette),
  };

  // 有卡片纹理的主题(茶室的宣纸):纹理作为底层铺满卡面,
  // 布局样式(style)与内边距(className)必须落在同一层,否则 flexDirection 等布局不作用于内容
  const cardImage = palette.decor.cardImage;
  if (cardImage != null) {
    const textured = (
      <View style={[base, style, { overflow: 'hidden' }]} className={className}>
        <Image
          source={cardImage}
          resizeMode="cover"
          style={[StyleSheet.absoluteFill, { opacity: palette.decor.cardImageOpacity ?? 0.55 }]}
        />
        {children}
        {innerBorder}
        {ornament}
      </View>
    );
    if (onPress) return <AnimatedPressable onPress={onPress}>{textured}</AnimatedPressable>;
    return textured;
  }

  // 霜玻璃:卡面改用玻璃底色 + 白描边(见 theme/glass.tsx),不再叠绝对定位图层
  if (palette.glass && glass) {
    const glassCard = (
      <View style={[base, style, glassCardStyle(palette)]} className={className}>
        {children}
        {innerBorder}
        {ornament}
      </View>
    );
    if (onPress) return <AnimatedPressable onPress={onPress}>{glassCard}</AnimatedPressable>;
    return glassCard;
  }

  if (onPress) {
    // 注意:样式与 className 必须落在内层 View(而非 AnimatedPressable)上,
    // 否则 flexDirection 等布局样式不作用于子内容,导致按压卡与普通卡布局不一致
    return (
      <AnimatedPressable onPress={onPress}>
        <View style={[base, style]} className={className}>{children}{innerBorder}{ornament}</View>
      </AnimatedPressable>
    );
  }
  return <View style={[base, style]} className={className}>{children}{innerBorder}{ornament}</View>;
}
