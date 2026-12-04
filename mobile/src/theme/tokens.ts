import { StyleSheet, type ViewStyle } from 'react-native';
import type { Palette } from './palettes';

// 全局设计 Token(跨主题共享);主题相关值(圆角/阴影策略)走 palette

/** 4px 基数间距 */
export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 } as const;

/** 页面统一水平内边距 */
export const pagePadding = 20;

/** 颜色加透明度:支持 hsl()/hsla()/hex;淡彩底、描边等场景统一走此 */
export function alpha(color: string, a: number): string {
  const hslMatch = color.match(/^hsl\(([^)]+)\)$/);
  if (hslMatch) return `hsla(${hslMatch[1]}, ${a})`;
  const hslaMatch = color.match(/^hsla\(([^,]+,[^,]+,[^,]+),[^)]+\)$/);
  if (hslaMatch) return `hsla(${hslaMatch[1]}, ${a})`;
  if (/^#[0-9a-fA-F]{6}$/.test(color)) {
    return color + Math.round(a * 255).toString(16).padStart(2, '0');
  }
  return color;
}

export const typography = {
  display: { fontSize: 28, fontWeight: '700' as const, letterSpacing: -0.5 },
  title: { fontSize: 20, fontWeight: '700' as const, letterSpacing: -0.3 },
  cardTitle: { fontSize: 16, fontWeight: '600' as const },
  body: { fontSize: 14 },
  caption: { fontSize: 12 },
  calendarMoney: { fontSize: 8.5 },
} as const;

/** 阴影随主题策略生成(mondrian/telegram 硬偏移影,Android 由边框承担轮廓) */
export function cardShadow(palette: Palette): ViewStyle {
  if (palette.cardStyle.shadow === 'none') return {};
  if (palette.cardStyle.shadow === 'tinted') {
    return {
      shadowColor: palette.colors.primary,
      shadowOpacity: 0.18,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 6 },
      elevation: 3,
    };
  }
  // hard:复古主题的方角硬偏移影(对齐 web 3px 3px 0),无模糊
  if (palette.cardStyle.shadow === 'hard') {
    return {
      shadowColor: palette.colors.foreground,
      shadowOpacity: 0.18,
      shadowRadius: 0,
      shadowOffset: { width: 3, height: 3 },
      elevation: 0,
    };
  }
  // soft:浅色淡影 / 深色加大透明度
  const dark = palette.mode === 'dark';
  return {
    shadowColor: dark ? '#000000' : '#0f172a',
    shadowOpacity: dark ? 0.3 : 0.05,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 3 },
    elevation: dark ? 2 : 1,
  };
}

/** 弹窗级重阴影 */
export function sheetShadow(palette: Palette): ViewStyle {
  if (palette.cardStyle.shadow === 'none') return {};
  return {
    shadowColor: '#000000',
    shadowOpacity: palette.mode === 'dark' ? 0.5 : 0.12,
    shadowRadius: 32,
    shadowOffset: { width: 0, height: 12 },
    // 玻璃面板半透明,Android 的 elevation 阴影会从面板四周透出灰边,玻璃主题下关掉
    elevation: palette.glass ? 0 : 8,
  };
}

/**
 * 主题化输入框覆盖层:展开在通用 input 样式之后,只覆盖材质相关字段
 * (底色/描边/圆角由主题决定,内边距与字号仍由调用方管)。
 */
export interface InputThemeStyle {
  backgroundColor?: string;
  borderWidth?: number;
  borderColor?: string;
}

export function inputTheme(palette: Palette): InputThemeStyle {
  const c = palette.colors;
  if (palette.glass) {
    return {
      backgroundColor: alpha(c.card, 0.66),
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: alpha('#ffffff', palette.mode === 'dark' ? 0.2 : 0.7),
    };
  }
  switch (palette.id) {
    case 'noir':
      return { backgroundColor: alpha(c.background, 0.72), borderWidth: 1, borderColor: alpha(c.primary, 0.22) };
    case 'rococo':
      return { backgroundColor: c.card, borderWidth: 1, borderColor: alpha(c.accent, 0.4) };
    case 'washi':
      return { backgroundColor: c.card, borderWidth: 1, borderColor: alpha(c.foreground, 0.18) };
    case 'telegram':
      return { backgroundColor: alpha(c.background, 0.55), borderWidth: 1, borderColor: alpha(c.primary, 0.35) };
    case 'mondrian':
      return { backgroundColor: c.card, borderWidth: 1.5, borderColor: c.border };
    default:
      return {};
  }
}
