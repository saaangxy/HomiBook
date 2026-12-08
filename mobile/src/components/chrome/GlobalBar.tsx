import { Pressable } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme, alpha, glassSurfaceColor } from '@/theme';
import { Text } from '@/components/ui/Text';
import { TextureSurface } from '@/components/ui/TextureSurface';
import { useUIShell } from './chrome';

// 顶栏:☰ 菜单(开侧边栏) + 当前账本名(开账本弹窗)
// 顶部加 insets.top,避免内容延伸到状态栏后(覆盖通知栏)
export function GlobalBar() {
  const { sidebar, palette } = useTheme();
  const insets = useSafeAreaInsets();
  const { currentLedger, openSidebar, openLedger } = useUIShell();
  const textured = palette.decor.cardImage != null;

  return (
    <TextureSurface
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingTop: insets.top,
        height: 56 + insets.top,
        paddingHorizontal: 12,
        gap: 10,
        backgroundColor: palette.glass ? glassSurfaceColor(palette, 'chrome') : sidebar.background,
        borderBottomWidth: 1,
        borderBottomColor: palette.glass
          ? alpha('#ffffff', palette.mode === 'dark' ? 0.18 : 0.55)
          : textured ? alpha(palette.colors.primary, 0.4) : sidebar.border,
      }}
    >
      <Pressable
        onPress={openSidebar}
        style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', backgroundColor: sidebar.accent }}
      >
        <Text style={{ fontSize: 17, color: sidebar.accentForeground, lineHeight: 20 }}>☰</Text>
      </Pressable>

      <Pressable onPress={openLedger} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flex: 1 }}>
        {/* 显式着色:Text 默认色为内容区 foreground,深色 chrome 面板上不可读 */}
        <Text style={{ fontSize: 16, fontWeight: '600', color: sidebar.foreground }}>{currentLedger.name}</Text>
        <Text style={{ color: sidebar.accentForeground, fontSize: 11 }}>▾</Text>
      </Pressable>
    </TextureSurface>
  );
}