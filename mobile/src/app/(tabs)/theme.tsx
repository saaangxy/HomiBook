import { ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { Check, ChevronLeft, MonitorSmartphone } from 'lucide-react-native';
import { useTheme, haptics, getPalette, alpha, ThemeBackdrop, type Palette } from '@/theme';
import { Screen } from '@/components/Screen';
import { Text } from '@/components/ui/Text';
import { FadeInView } from '@/components/FadeInView';
import { AnimatedPressable } from '@/components/AnimatedPressable';

/** 迷你账页预览:用目标主题自身配色/字体/底纹渲染,所见即所得 */
function ThemePreview({ palette }: { palette: Palette }) {
  const c = palette.colors;
  const pillRadius = palette.radius.button === 999 ? 9 : 3;
  const glass = !!palette.glass;
  return (
    <View style={{ height: 98, borderRadius: 12, overflow: 'hidden', backgroundColor: c.background }}>
      {/* 主题底纹(与真实页面同一套 SVG 装饰) */}
      <ThemeBackdrop palette={palette} />
      <View style={{ flex: 1, padding: 10 }}>
        <View
          style={{
            backgroundColor: glass ? alpha(c.card, 0.58) : c.card,
            borderRadius: Math.min(palette.radius.card, 10),
            padding: 8,
            borderWidth: 1,
            // 卡面材质随主题:霜玻璃白高光边 / 洛可可香槟金线 / 其余走主题边线
            borderColor: glass
              ? alpha('#ffffff', palette.mode === 'dark' ? 0.24 : 0.72)
              : palette.id === 'rococo'
                ? alpha(c.accent, 0.45)
                : c.border,
          }}
        >
          <View style={{ width: '45%', height: 5, borderRadius: 3, backgroundColor: c.mutedForeground, opacity: 0.4 }} />
          <Text
            numberOfLines={1}
            style={{ fontFamily: palette.fonts.numeric, color: c.foreground, fontSize: 17, fontWeight: '700', marginTop: 4 }}
          >
            ¥1,234.56
          </Text>
        </View>
        <View style={{ flexDirection: 'row', gap: 6, marginTop: 8, alignItems: 'center' }}>
          {/* 主按钮:展示主题渐变与圆角 */}
          <LinearGradient
            colors={c.gradient}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={{ flex: 1, height: 16, borderRadius: pillRadius }}
          />
          <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: c.income }} />
          <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: c.expense }} />
        </View>
      </View>
    </View>
  );
}

function ThemeCard({ palette, index }: { palette: Palette; index: number }) {
  const { themeId, setThemeId, colors } = useTheme();
  const active = themeId === palette.id;

  return (
    <FadeInView index={index} style={{ width: '48%' }}>
      <AnimatedPressable
        onPress={() => {
          setThemeId(palette.id);
          haptics.tap();
        }}
        style={{
          borderRadius: 16,
          borderWidth: 2,
          borderColor: active ? colors.primary : colors.border,
          backgroundColor: colors.card,
          padding: 8,
        }}
      >
        <ThemePreview palette={palette} />
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 8, paddingHorizontal: 2 }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 14, fontWeight: '600' }}>{palette.name}</Text>
            <Text variant="muted" style={{ fontSize: 11, marginTop: 1 }} numberOfLines={1}>
              {palette.description}
            </Text>
          </View>
          {active && (
            <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
              <Check size={12} color={colors.primaryForeground} strokeWidth={3} />
            </View>
          )}
        </View>
      </AnimatedPressable>
    </FadeInView>
  );
}

export default function ThemeScreen() {
  const {
    colors, themeId, setThemeId, paletteIds, customPaletteIds,
    systemLightTheme, systemDarkTheme, setSystemMapping,
  } = useTheme();
  const router = useRouter();
  const systemActive = themeId === 'system';
  const mappingRows = [
    {
      label: '系统浅色模式主题',
      fallback: '默认（内置浅色）',
      value: systemLightTheme,
      onChange: (v: string) => setSystemMapping(v || null, systemDarkTheme || null),
    },
    {
      label: '系统深色模式主题',
      fallback: '默认（内置深色）',
      value: systemDarkTheme,
      onChange: (v: string) => setSystemMapping(systemLightTheme || null, v || null),
    },
  ];

  return (
    <Screen scroll tabInset>
      <View className="px-5 pt-4">
        {/* 返回 + 标题 */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <AnimatedPressable
            onPress={() => router.back()}
            style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.muted, alignItems: 'center', justifyContent: 'center' }}
          >
            <ChevronLeft size={18} color={colors.foreground} />
          </AnimatedPressable>
          <Text variant="title">外观主题</Text>
        </View>

        {/* 跟随系统 */}
        <FadeInView>
          <AnimatedPressable
            onPress={() => {
              setThemeId('system');
              haptics.tap();
            }}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              borderRadius: 16,
              borderWidth: 2,
              borderColor: systemActive ? colors.primary : colors.border,
              backgroundColor: colors.card,
              padding: 14,
              marginBottom: 16,
            }}
          >
            <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.muted, alignItems: 'center', justifyContent: 'center' }}>
              <MonitorSmartphone size={18} color={colors.foreground} />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 15, fontWeight: '600' }}>跟随系统</Text>
              <Text variant="muted" style={{ fontSize: 12, marginTop: 1 }}>自动切换浅色 / 深色</Text>
            </View>
            {systemActive && (
              <View style={{ width: 20, height: 20, borderRadius: 10, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' }}>
                <Check size={12} color={colors.primaryForeground} strokeWidth={3} />
              </View>
            )}
          </AnimatedPressable>
        </FadeInView>

        {/* 跟随系统时的浅色/深色主题映射 */}
        <FadeInView>
          <View style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.card, padding: 12, marginBottom: 16 }}>
            <Text style={{ fontSize: 14, fontWeight: '600' }}>跟随系统时使用</Text>
            <Text variant="muted" style={{ fontSize: 11, marginTop: 2 }}>
              系统浅色 / 深色模式下分别使用哪个主题（可选内置或自定义主题）
            </Text>
            {mappingRows.map((row) => (
              <View key={row.label} style={{ marginTop: 10 }}>
                <Text variant="muted" style={{ fontSize: 11, marginBottom: 6 }}>{row.label}</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {[{ id: '', name: row.fallback }, ...paletteIds.map((id) => ({ id, name: getPalette(id).name }))].map((opt) => {
                    const active = row.value === opt.id;
                    return (
                      <AnimatedPressable
                        key={opt.id || 'default'}
                        onPress={() => {
                          row.onChange(opt.id);
                          haptics.tap();
                        }}
                        style={{
                          paddingHorizontal: 12,
                          paddingVertical: 6,
                          borderRadius: 999,
                          borderWidth: 1,
                          borderColor: active ? colors.primary : colors.border,
                          backgroundColor: active ? colors.primary : colors.muted,
                        }}
                      >
                        <Text style={{ fontSize: 12, fontWeight: active ? '600' : '400', color: active ? colors.primaryForeground : colors.foreground }}>
                          {opt.name}
                        </Text>
                      </AnimatedPressable>
                    );
                  })}
                </ScrollView>
              </View>
            ))}
          </View>
        </FadeInView>

        {/* 主题网格 */}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 14 }}>
          {paletteIds.map((id, i) => (
            <ThemeCard key={id} palette={getPalette(id)} index={i + 1} />
          ))}
        </View>

        <Text variant="muted" style={{ fontSize: 12, textAlign: 'center', marginTop: 20, lineHeight: 18 }}>
          主题偏好与系统映射保存在本机;登录后按账号同步（Web 与移动端各自独立选择{customPaletteIds.length > 0 ? `，已加载 ${customPaletteIds.length} 个自定义主题` : ''}）
        </Text>
      </View>
    </Screen>
  );
}
