import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useSharedValue, withTiming } from 'react-native-reanimated';
import { useColorScheme } from 'react-native';
import {
  defaultThemeId,
  getPalette,
  hasPalette,
  paletteOrder,
  setCustomMobilePalettes,
  type CustomMobileThemeDef,
  type Palette,
  type PaletteId,
  type ThemeId,
} from './palettes';

export {
  palettes, paletteOrder, getPalette, hasPalette, setCustomMobilePalettes, getCustomPaletteIds,
  type Palette, type PaletteId, type ThemeColors, type ThemeId, type ThemeSidebarColors, type ThemeDecor,
  type CustomMobileThemeDef, type BuiltinPaletteId,
} from './palettes';
import { motion } from './motion';
export { motion, haptics } from './motion';
export { spacing, pagePadding, typography, cardShadow, sheetShadow, inputTheme, alpha } from './tokens';
export { ThemeBackdrop, SidebarDecor } from './decor';
export { glassSurfaceColor, glassCardStyle } from './glass';
export { useChartColors, semanticTypeColor } from './chart';
export { useTheme, type ThemeContextValue } from './context';
import { ThemeContext, type ThemeContextValue } from './context';

const STORAGE_KEY = 'homibook.theme';
const SYSTEM_LIGHT_KEY = 'homibook.theme.systemLight';
const SYSTEM_DARK_KEY = 'homibook.theme.systemDark';

/** 当前解析主题快照(渲染时写入):供无法使用 Context 的场景读取,如根 ErrorBoundary */
let activePaletteSnapshot: Palette = getPalette('light');
export function getActivePalette(): Palette {
  return activePaletteSnapshot;
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const systemScheme = useColorScheme();
  const [themeId, setThemeIdState] = useState<ThemeId>(defaultThemeId);
  /** 自定义移动端主题 id（从后端拉取后刷新） */
  const [customIds, setCustomIds] = useState<string[]>([]);
  /** 跟随系统映射（本机保存；登录后由账号字段同步覆盖） */
  const [systemLight, setSystemLight] = useState('');
  const [systemDark, setSystemDark] = useState('');

  // 启动时读取持久化主题与映射（登录后由 auth 流程同步账号的 mobileTheme / 映射字段）
  useEffect(() => {
    AsyncStorage.getItem(STORAGE_KEY).then((saved) => {
      if (saved && (saved === 'system' || hasPalette(saved))) setThemeIdState(saved);
    }).catch(() => {});
    AsyncStorage.getItem(SYSTEM_LIGHT_KEY).then((saved) => {
      if (saved) setSystemLight(saved);
    }).catch(() => {});
    AsyncStorage.getItem(SYSTEM_DARK_KEY).then((saved) => {
      if (saved) setSystemDark(saved);
    }).catch(() => {});
  }, []);

  // 选中的自定义主题若已被删除/不可用，回退到跟随系统
  const effectivePref: ThemeId =
    themeId === 'system' || hasPalette(themeId) ? themeId : 'system';
  const resolvedId: PaletteId =
    effectivePref === 'system'
      ? (systemScheme === 'dark'
          ? (systemDark && hasPalette(systemDark) ? systemDark : 'dark')
          : (systemLight && hasPalette(systemLight) ? systemLight : 'light'))
      : effectivePref;
  const palette = getPalette(resolvedId);
  // 写入模块级快照(无 Context 场景兜底)
  activePaletteSnapshot = palette;

  // 切换幕布:解析主题变化时(含 setThemeId/跟随系统/登录下行)用新底色幕布盖住瞬变再快速淡出,
  // 视觉为「沉入新底色 → 浮现新界面」;useLayoutEffect 先于首帧着色,避免露出切换瞬间的闪变
  const mountedRef = useRef(false);
  const curtainOpacity = useSharedValue(0);
  useLayoutEffect(() => {
    if (!mountedRef.current) {
      mountedRef.current = true;
      return;
    }
    curtainOpacity.value = 1;
    curtainOpacity.value = withTiming(0, { duration: 280, easing: motion.easing });
  }, [resolvedId, curtainOpacity]);

  const setThemeId = useCallback((id: ThemeId) => {
    setThemeIdState(id);
    AsyncStorage.setItem(STORAGE_KEY, id).catch(() => {});
  }, []);

  const setSystemMapping = useCallback((light: string | null, dark: string | null) => {
    const nextLight = light && hasPalette(light) ? light : '';
    const nextDark = dark && hasPalette(dark) ? dark : '';
    setSystemLight(nextLight);
    setSystemDark(nextDark);
    AsyncStorage.setItem(SYSTEM_LIGHT_KEY, nextLight).catch(() => {});
    AsyncStorage.setItem(SYSTEM_DARK_KEY, nextDark).catch(() => {});
  }, []);

  const setCustomMobileThemes = useCallback((items: Array<{ id: string; def: CustomMobileThemeDef }>) => {
    const ids = setCustomMobilePalettes(items);
    setCustomIds(ids);
  }, []);

  const paletteIds = useMemo(() => [...paletteOrder, ...customIds], [customIds]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      themeId: effectivePref,
      resolvedId,
      palette,
      colors: palette.colors,
      sidebar: palette.sidebar!,
      fonts: palette.fonts,
      isDark: palette.mode === 'dark',
      setThemeId,
      setDark: (dark) => {
        const id: ThemeId = dark ? 'dark' : 'light';
        setThemeId(id);
      },
      toggleTheme: () => {
        const id: ThemeId = palette.mode === 'dark' ? 'light' : 'dark';
        setThemeId(id);
      },
      paletteIds,
      customPaletteIds: customIds,
      systemLightTheme: systemLight,
      systemDarkTheme: systemDark,
      setSystemMapping,
      setCustomMobileThemes,
    }),
    [effectivePref, resolvedId, palette, paletteIds, customIds, systemLight, systemDark, setThemeId, setSystemMapping, setCustomMobileThemes],
  );

  return (
    <ThemeContext.Provider value={value}>
      {/* flex:1 容器 + 后置幕布兄弟节点:天然覆盖在导航/侧边栏/Toast 之上(RN Modal 除外) */}
      <View style={{ flex: 1 }}>
        {children}
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { backgroundColor: palette.colors.background, opacity: curtainOpacity }]}
        />
      </View>
    </ThemeContext.Provider>
  );
}
