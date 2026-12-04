import { type ViewStyle } from 'react-native';
import { alpha } from './tokens';
import type { Palette } from './palettes';

/**
 * 霜玻璃材质。
 *
 * 全部走「容器背景色 + 描边」,不使用绝对定位图层:
 * RN 的绝对定位子视图相对父级 padding box 定位,父级一旦有 padding,
 * absoluteFill 图层就会被内缩成一块(之前首页主卡与各卡片的「内外两层色块」就是这个原因)。
 * 也没有用 expo-blur:Android 无模糊目标时它会退化成一层灰白 tint,把卡面整片染灰。
 */

type GlassTone = 'card' | 'panel' | 'chrome';

/** 玻璃面底色:card 卡片 / panel 弹窗 / chrome 外壳(顶底栏、抽屉),外壳更实以保证文字可读 */
export function glassSurfaceColor(palette: Palette, tone: GlassTone = 'card'): string {
  const dark = palette.mode === 'dark';
  if (tone === 'chrome') return alpha(palette.sidebar!.background, dark ? 0.9 : 0.92);
  if (tone === 'panel') return alpha(dark ? '#1c1c1e' : '#ffffff', dark ? 0.86 : 0.88);
  return alpha(dark ? '#1c1c1e' : '#ffffff', dark ? 0.72 : 0.5);
}

/**
 * 玻璃卡片的 ViewStyle 配方(网页端同款:半透明底、18 圆角、白描边、柔和投影)。
 * 非玻璃主题返回空对象,可无条件 spread。
 */
export function glassCardStyle(palette: Palette): ViewStyle {
  if (!palette.glass) return {};
  const dark = palette.mode === 'dark';
  return {
    backgroundColor: glassSurfaceColor(palette, 'card'),
    borderRadius: 18,
    borderWidth: 1,
    borderColor: alpha('#ffffff', dark ? 0.1 : 0.72),
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOpacity: dark ? 0.5 : 0.22,
    shadowRadius: 16,
    shadowOffset: { width: 0, height: 12 },
    // Android 的 elevation 阴影会围绕轮廓画一圈并从半透明卡面透出来,浅色主题下表现为灰框
    elevation: 0,
  };
}
