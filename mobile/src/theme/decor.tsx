import { useEffect, type ReactNode } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { Image as ExpoImage } from 'expo-image';
import Animated, {
  cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withSequence, withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Defs, Path, Pattern, Polygon, RadialGradient, Rect, Stop, LinearGradient as SvgLinearGradient } from 'react-native-svg';
import { alpha } from './tokens';
import type { Palette } from './palettes';

// 主题装饰层:按主题渲染背景纹理与侧边栏装饰(对齐 web 端 [data-theme] CSS 装饰层的「重点复刻」)
// 全部为静态 SVG/View,无 Reanimated 驱动(唯一动画是电报机状态灯,且由抽屉开关门控);
// 纹理颜色一律经 alpha() 从主题色派生,遵守「淡彩底色必须用 alpha()」的项目规范。

/** 页面背景纹理(Screen 内容之下,absoluteFill) */
export function ThemeBackdrop({ palette }: { palette: Palette }) {
  const c = palette.colors;
  // 有实景背景图时直接用图,再压一层主题底色保证文字对比(程序化纹理在该主题下让位)
  const bg = palette.decor.backgroundImage;
  if (bg != null) {
    const scrimOpacity = palette.decor.backgroundScrim ?? (palette.mode === 'dark' ? 0.6 : 0.4);
    const patternOpacity = palette.decor.patternOpacity ?? (palette.mode === 'dark' ? 0.14 : 0.1);
    return (
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <ExpoImage source={bg} style={StyleSheet.absoluteFill} contentFit="cover" transition={180} />
        <View
          style={[StyleSheet.absoluteFill, { backgroundColor: alpha(c.background, scrimOpacity) }]}
        />
        {/* 可平铺纹样(冰裂纹/回纹):叠在实景之上,强化主题识别 */}
        {palette.decor.patternImage != null && (
          <Image
            source={palette.decor.patternImage}
            resizeMode="repeat"
            style={[StyleSheet.absoluteFill, { opacity: patternOpacity }]}
          />
        )}
      </View>
    );
  }
  // 无整屏背景图时,程序化底纹之上仍可叠一层可平铺纹样(主题声明了 patternImage 才渲染)
  const pattern = palette.decor.patternImage;
  const patternOpacity = palette.decor.patternOpacity ?? (palette.mode === 'dark' ? 0.14 : 0.1);
  const withPattern = (layer: ReactNode) => {
    if (pattern == null) return layer;
    return (
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {layer}
        <Image
          source={pattern}
          resizeMode="repeat"
          style={[StyleSheet.absoluteFill, { opacity: patternOpacity }]}
        />
      </View>
    );
  };
  switch (palette.decor.backdrop) {
    // 手工记账本:牛皮纸账页横线 + 左缘红墨水线 + 票据纹样
    case 'ledger':
      return withPattern(
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <Pattern id="bdLedgerLine" width="8" height="28" patternUnits="userSpaceOnUse">
              <Rect x="0" y="27" width="8" height="1" fill={alpha(c.border, 0.35)} />
            </Pattern>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#bdLedgerLine)" />
          <Rect x={18} y="0" width="1" height="100%" fill={alpha(c.expense, 0.06)} />
        </Svg>
      );
    // 旧式电报机:CRT 扫描线 + 上方荧光渐变 + 点阵纹样
    case 'scanlines':
      return withPattern(
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <RadialGradient id="bdTgGlow" cx="50%" cy="0%" rx="90%" ry="60%">
              <Stop offset="0%" stopColor={c.primary} stopOpacity={0.07} />
              <Stop offset="100%" stopColor={c.primary} stopOpacity={0} />
            </RadialGradient>
            <Pattern id="bdTgScan" width="4" height="4" patternUnits="userSpaceOnUse">
              <Rect x="0" y="0" width="4" height="2" fill={alpha('#000000', 0.25)} />
            </Pattern>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#bdTgGlow)" />
          <Rect width="100%" height="100%" fill="url(#bdTgScan)" />
        </Svg>
      );
    // 植物记账簿:奶油纸纤维横线 + 干花种子点 + 植物线稿纹样
    case 'fiber':
      return withPattern(
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <Pattern id="bdBotFiber" width="80" height="13" patternUnits="userSpaceOnUse">
              <Rect x="0" y="12" width="80" height="1" fill={alpha(c.foreground, 0.03)} />
            </Pattern>
            <Pattern id="bdBotSeed" width="90" height="70" patternUnits="userSpaceOnUse">
              <Circle cx="12" cy="20" r="1.2" fill={alpha(c.accent, 0.05)} />
              <Circle cx="60" cy="45" r="1" fill={alpha(c.accent, 0.05)} />
              <Circle cx="30" cy="62" r="1.4" fill={alpha(c.accent, 0.04)} />
            </Pattern>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#bdBotFiber)" />
          <Rect width="100%" height="100%" fill="url(#bdBotSeed)" />
        </Svg>
      );
    // 原色构成:24×24 毫米方格纸
    case 'grid':
      return (
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <Pattern id="bdMondGrid" width="24" height="24" patternUnits="userSpaceOnUse">
              <Rect x="23" y="0" width="1" height="24" fill={alpha(c.foreground, 0.1)} />
              <Rect x="0" y="23" width="24" height="1" fill={alpha(c.foreground, 0.1)} />
            </Pattern>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#bdMondGrid)" />
        </Svg>
      );
    // 蕾丝洛可可:左上香槟金光晕 + 右下藕粉光晕 + 金点网格
    case 'lace':
      return (
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <RadialGradient id="bdRcGold" cx="6%" cy="0%" rx="70%" ry="55%">
              <Stop offset="0%" stopColor={c.accent} stopOpacity={0.18} />
              <Stop offset="100%" stopColor={c.accent} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id="bdRcRose" cx="96%" cy="100%" rx="70%" ry="55%">
              <Stop offset="0%" stopColor={c.primary} stopOpacity={0.13} />
              <Stop offset="100%" stopColor={c.primary} stopOpacity={0} />
            </RadialGradient>
            <Pattern id="bdRcDots" width="24" height="24" patternUnits="userSpaceOnUse">
              <Circle cx="3" cy="3" r="0.9" fill={alpha(c.accent, 0.32)} />
            </Pattern>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#bdRcGold)" />
          <Rect width="100%" height="100%" fill="url(#bdRcRose)" />
          <Rect width="100%" height="100%" fill="url(#bdRcDots)" />
        </Svg>
      );
    // 茶室:宣纸横纤维(整屏实景背景缺失时的兜底)
    case 'washi':
      return withPattern(
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <Pattern id="bdWaFiber" width="90" height="9" patternUnits="userSpaceOnUse">
              <Rect x="0" y="8" width="90" height="1" fill={alpha(c.foreground, 0.03)} />
            </Pattern>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#bdWaFiber)" />
        </Svg>
      );
    // 黑金账簿:顶部金色柔光 + 斜向细纹 + 金屑
    case 'gold':
      return (
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <RadialGradient id="bdNrGlow" cx="50%" cy="0%" rx="90%" ry="55%">
              <Stop offset="0%" stopColor={c.primary} stopOpacity={0.16} />
              <Stop offset="100%" stopColor={c.primary} stopOpacity={0} />
            </RadialGradient>
            <Pattern id="bdNrLine" width="6" height="6" patternUnits="userSpaceOnUse">
              <Path d="M0,6 L6,0" stroke={alpha(c.foreground, 0.02)} strokeWidth={1} fill="none" />
            </Pattern>
            <Pattern id="bdNrDust" width="86" height="86" patternUnits="userSpaceOnUse">
              <Circle cx="12" cy="18" r="1" fill={alpha(c.primary, 0.16)} />
              <Circle cx="58" cy="40" r="0.8" fill={alpha(c.primary, 0.12)} />
              <Circle cx="30" cy="66" r="1.2" fill={alpha(c.primary, 0.1)} />
            </Pattern>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#bdNrGlow)" />
          <Rect width="100%" height="100%" fill="url(#bdNrLine)" />
          <Rect width="100%" height="100%" fill="url(#bdNrDust)" />
        </Svg>
      );
    // 霜玻璃:五点彩色柔光壁纸(浅) / 深蓝夜色(深)
    case 'aurora': {
      const light = palette.mode === 'light';
      const sky = light ? 'hsl(203, 100%, 82%)' : 'hsl(214, 92%, 42%)';
      const rose = light ? 'hsl(332, 100%, 88%)' : 'hsl(190, 82%, 30%)';
      const mint = light ? 'hsl(163, 72%, 82%)' : 'hsl(28, 68%, 34%)';
      const amber = light ? 'hsl(43, 100%, 86%)' : 'hsl(226, 78%, 30%)';
      // 深色壁纸压低饱和与不透明度:夜间玻璃卡面偏实,壁纸太亮会把卡面糊成灰褐色
      const o = light ? 0.9 : 0.5;
      return (
        <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
          <Defs>
            <RadialGradient id="bdFrSky" cx="6%" cy="0%" rx="72%" ry="58%">
              <Stop offset="0%" stopColor={sky} stopOpacity={o} />
              <Stop offset="100%" stopColor={sky} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id="bdFrRose" cx="100%" cy="2%" rx="62%" ry="52%">
              <Stop offset="0%" stopColor={rose} stopOpacity={light ? 0.8 : 0.42} />
              <Stop offset="100%" stopColor={rose} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id="bdFrMint" cx="96%" cy="100%" rx="68%" ry="56%">
              <Stop offset="0%" stopColor={mint} stopOpacity={light ? 0.8 : 0.34} />
              <Stop offset="100%" stopColor={mint} stopOpacity={0} />
            </RadialGradient>
            <RadialGradient id="bdFrAmber" cx="0%" cy="100%" rx="56%" ry="48%">
              <Stop offset="0%" stopColor={amber} stopOpacity={light ? 0.75 : 0.4} />
              <Stop offset="100%" stopColor={amber} stopOpacity={0} />
            </RadialGradient>
          </Defs>
          <Rect width="100%" height="100%" fill="url(#bdFrSky)" />
          <Rect width="100%" height="100%" fill="url(#bdFrRose)" />
          <Rect width="100%" height="100%" fill="url(#bdFrMint)" />
          <Rect width="100%" height="100%" fill="url(#bdFrAmber)" />
        </Svg>
      );
    }
    default:
      // 无程序化底纹但声明了平铺纹样时(如植物记账簿的颗粒),仍叠加一层
      return pattern == null ? null : withPattern(null);
  }
}

/** 侧边栏装饰层(面板内容之下,absoluteFill;active=抽屉是否打开,门控状态灯动画) */
export function SidebarDecor({ palette, active }: { palette: Palette; active: boolean }) {
  const c = palette.colors;
  const s = palette.sidebar!;
  switch (palette.id) {
    // 手工记账本:45° 交叉斜纹布面 + 内缩虚线装饰框
    case 'craft':
      return (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg style={StyleSheet.absoluteFill}>
            <Defs>
              <Pattern id="sbCraftWeave" width="8" height="8" patternUnits="userSpaceOnUse">
                <Path d="M-2,2 L2,-2 M0,8 L8,0 M6,10 L10,6" stroke={alpha(s.border, 0.35)} strokeWidth={1} fill="none" />
              </Pattern>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#sbCraftWeave)" />
            <Rect x="2.5%" y="2%" width="95%" height="96%" rx={12} fill="none" stroke={alpha(s.border, 0.4)} strokeWidth={1} strokeDasharray="6 6" />
          </Svg>
        </View>
      );
    // 旧式电报机:面板扫描线 + 顶部荧光 + 脉冲状态灯
    case 'telegram':
      return (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg style={StyleSheet.absoluteFill}>
            <Defs>
              <SvgLinearGradient id="sbTgGlow" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={c.primary} stopOpacity={0.14} />
                <Stop offset="100%" stopColor={c.primary} stopOpacity={0} />
              </SvgLinearGradient>
              <Pattern id="sbTgScan" width="4" height="4" patternUnits="userSpaceOnUse">
                <Rect x="0" y="0" width="4" height="2" fill={alpha('#000000', 0.28)} />
              </Pattern>
            </Defs>
            <Rect width="100%" height="140" fill="url(#sbTgGlow)" />
            <Rect width="100%" height="100%" fill="url(#sbTgScan)" />
          </Svg>
          <View style={{ position: 'absolute', top: 16, right: 16 }}>
            <StatusDot active={active} />
          </View>
        </View>
      );
    // 植物记账簿:纸纤维 + 🌱图章 + 底部信封舌片 + 麻绳圈
    case 'botanical':
      return (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg style={StyleSheet.absoluteFill}>
            <Defs>
              <Pattern id="sbBotFiber" width="80" height="13" patternUnits="userSpaceOnUse">
                <Rect x="0" y="12" width="80" height="1" fill={alpha(s.foreground, 0.05)} />
              </Pattern>
            </Defs>
            <Rect width="100%" height="100%" fill="url(#sbBotFiber)" />
          </Svg>
          <Text style={{ position: 'absolute', top: 72, right: 18, fontSize: 20, opacity: 0.55, transform: [{ rotate: '12deg' }] }}>🌱</Text>
          {/* 底部信封舌片(倒 V 收口) */}
          <Svg
            viewBox="0 0 100 26"
            preserveAspectRatio="none"
            style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 26, width: '100%' }}
          >
            <Polygon points="0,0 100,0 100,21 50,26 0,21" fill={alpha('#000000', 0.12)} />
          </Svg>
          {/* 麻绳圈(舌片上方) */}
          <Svg
            width={22}
            height={22}
            style={{ position: 'absolute', bottom: 30, alignSelf: 'center' }}
          >
            <Circle cx="11" cy="11" r="7" fill="none" stroke={alpha(s.border, 0.6)} strokeWidth={1.5} />
            <Circle cx="11" cy="11" r="4" fill="none" stroke={alpha(s.border, 0.4)} strokeWidth={1} />
          </Svg>
        </View>
      );
    // 原色构成:右缘红蓝原色小块(静态,面板 3px 黑边由 border 承担)
    case 'mondrian':
      return (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <View style={{ position: 'absolute', top: 88, right: 12, width: 14, height: 14, backgroundColor: c.primary, borderWidth: 2, borderColor: c.border }} />
          <View style={{ position: 'absolute', top: 110, right: 12, width: 14, height: 14, backgroundColor: c.accent, borderWidth: 2, borderColor: c.border }} />
        </View>
      );
    // 蕾丝洛可可:金色内缩细框 + 顶部香槟金柔光 + 右上小菱形
    case 'rococo':
      return (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg style={StyleSheet.absoluteFill}>
            <Defs>
              <SvgLinearGradient id="sbRcGlow" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={s.primary} stopOpacity={0.16} />
                <Stop offset="100%" stopColor={s.primary} stopOpacity={0} />
              </SvgLinearGradient>
            </Defs>
            <Rect width="100%" height="180" fill="url(#sbRcGlow)" />
            <Rect
              x="5%"
              y="2%"
              width="90%"
              height="96%"
              rx={4}
              fill="none"
              stroke={alpha(s.primary, 0.28)}
              strokeWidth={1}
            />
          </Svg>
          <View
            style={{
              position: 'absolute',
              top: 78,
              right: 20,
              width: 7,
              height: 7,
              backgroundColor: alpha(s.primary, 0.55),
              transform: [{ rotate: '45deg' }],
            }}
          />
        </View>
      );
    // 茶室:侧栏仅留右上朱印(木质侧栏纹理由 TextureSurface 负责)
    case 'washi':
      return (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <View
            style={{
              position: 'absolute',
              top: 74,
              right: 18,
              width: 18,
              height: 18,
              borderRadius: 2,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: alpha(c.primary, 0.9),
              transform: [{ rotate: '-4deg' }],
            }}
          >
            <Text style={{ fontSize: 10, color: s.foreground }}>家</Text>
          </View>
        </View>
      );
    // 黑金账簿:金色内框 + 顶部柔光 + 右缘三枚金点
    case 'noir':
      return (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Svg style={StyleSheet.absoluteFill}>
            <Defs>
              <SvgLinearGradient id="sbNrGlow" x1="0" y1="0" x2="0" y2="1">
                <Stop offset="0%" stopColor={s.primary} stopOpacity={0.14} />
                <Stop offset="100%" stopColor={s.primary} stopOpacity={0} />
              </SvgLinearGradient>
            </Defs>
            <Rect width="100%" height="180" fill="url(#sbNrGlow)" />
            <Rect x="5%" y="2%" width="90%" height="96%" rx={2} fill="none" stroke={alpha(s.primary, 0.2)} strokeWidth={1} />
          </Svg>
          {[96, 116, 136].map((y) => (
            <View
              key={y}
              style={{ position: 'absolute', top: y, right: 8, width: 4, height: 4, borderRadius: 2, backgroundColor: alpha(s.primary, 0.5) }}
            />
          ))}
        </View>
      );
    default:
      return null;
  }
}

/** 电报机脉冲状态灯:抽屉打开时呼吸闪烁,关闭时静止(避免常驻渲染下的后台空转) */
function StatusDot({ active }: { active: boolean }) {
  const opacity = useSharedValue(1);
  const color = 'hsl(120, 80%, 50%)'; // CRT 荧光绿,电报机主题专属标识色
  useEffect(() => {
    if (active) {
      opacity.value = withRepeat(
        withSequence(
          withTiming(0.25, { duration: 1000, easing: Easing.linear }),
          withTiming(1, { duration: 1000, easing: Easing.linear }),
        ),
        -1,
      );
    } else {
      cancelAnimation(opacity);
      opacity.value = withTiming(1, { duration: 150 });
    }
    return () => cancelAnimation(opacity);
  }, [active, opacity]);
  const dotStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return (
    <Animated.View
      style={[{
        width: 8, height: 8, borderRadius: 4, backgroundColor: color,
        shadowColor: color, shadowOpacity: 0.9, shadowRadius: 5, shadowOffset: { width: 0, height: 0 },
      }, dotStyle]}
    />
  );
}
