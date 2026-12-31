import '@/global.css';
// 全局错误兜底(副作用模块):未处理 rejection / 致命异常的分级提示,须在应用代码前加载
import '@/lib/global-error';
import { useEffect } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { Stack } from 'expo-router/stack';
import { StatusBar } from 'expo-status-bar';
import { AlertTriangle, RefreshCw } from 'lucide-react-native';
import { Text } from '@/components/ui/Text';
import { useFonts } from 'expo-font';
import * as SplashScreen from 'expo-splash-screen';
import { CrimsonText_400Regular, CrimsonText_600SemiBold, CrimsonText_700Bold } from '@expo-google-fonts/crimson-text';
import { JetBrainsMono_400Regular, JetBrainsMono_500Medium, JetBrainsMono_700Bold } from '@expo-google-fonts/jetbrains-mono';
import { CormorantGaramond_400Regular, CormorantGaramond_500Medium, CormorantGaramond_600SemiBold } from '@expo-google-fonts/cormorant-garamond';
import { Fredoka_400Regular, Fredoka_500Medium, Fredoka_600SemiBold } from '@expo-google-fonts/fredoka';
import { BebasNeue_400Regular } from '@expo-google-fonts/bebas-neue';
import { DMSans_400Regular, DMSans_500Medium, DMSans_700Bold } from '@expo-google-fonts/dm-sans';
import { ShareIntentProvider } from 'expo-share-intent';
import { ThemeProvider, useTheme, getActivePalette, alpha } from '@/theme';
import { AuthProvider, useAuth } from '@/stores/auth';
import { LedgerProvider } from '@/stores/ledger';
import { RecordsProvider } from '@/stores/records';
import { UIShellProvider } from '@/components/chrome/chrome';
import { ShareIntakeBridge } from '@/hooks/useShareIntake';
import { SmsAutoBookkeepingBridge } from '@/hooks/useSmsAutoBookkeeping';
import { NotificationIntakeBridge } from '@/hooks/useNotificationIntake';
import { Sidebar, SidebarSwipeArea } from '@/components/chrome/Sidebar';
import { LedgerModal } from '@/components/chrome/LedgerModal';
import { RecordModal } from '@/components/chrome/RecordModal';
import { AIAssistantModal } from '@/components/chrome/AIAssistantModal';
import { AiPetDock } from '@/components/chrome/AiPetDock';
import { ToastHost } from '@/components/chrome/Toast';
import { recordTouchPoint } from '@/lib/last-touch';
import { preloadVoicePrefs, refreshVoiceEnabled } from '@/services/voice';
import { preloadVoiceRuntime } from '@/services/voice-local';
import { restoreLocalTinyAsrState } from '@/services/tinyasr-local';

// native splash 保持到字体就绪(自定义开屏首帧渲染后由下方 hideAsync 隐藏),避免闪现空白页
SplashScreen.preventAutoHideAsync().catch(() => {});

function RootNavigator() {
  const { isLoggedIn } = useAuth();
  const { isDark } = useTheme();

  return (
    <>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Protected guard={!isLoggedIn}>
          <Stack.Screen name="(auth)" />
        </Stack.Protected>
        <Stack.Protected guard={isLoggedIn}>
          <Stack.Screen name="(tabs)" />
        </Stack.Protected>
        <Stack.Screen name="server" options={{ presentation: 'modal' }} />
        {/* 形象工作室：形象类型/市场/参数/动作试播（与 Web 端同名页面能力一致） */}
        <Stack.Screen name="avatar-studio" options={{ presentation: 'modal' }} />
      </Stack>
    </>
  );
}

export default function RootLayout() {
  // Web 端:允许手动设置 colorScheme(darkMode 需为 'class',否则 react-native-css-interop 抛错)
  if (typeof globalThis.window !== 'undefined') {
    (StyleSheet as any).setFlag?.('darkMode', 'class');
  }
  // 主题拉丁字体全量预加载(中文走系统字体回退);加载完成前不渲染,避免闪字
  const [fontsLoaded] = useFonts({
    CrimsonText_400Regular, CrimsonText_600SemiBold, CrimsonText_700Bold,
    JetBrainsMono_400Regular, JetBrainsMono_500Medium, JetBrainsMono_700Bold,
    CormorantGaramond_400Regular, CormorantGaramond_500Medium, CormorantGaramond_600SemiBold,
    Fredoka_400Regular, Fredoka_500Medium, Fredoka_600SemiBold,
    BebasNeue_400Regular,
    DMSans_400Regular, DMSans_500Medium, DMSans_700Bold,
  });

  // 字体就绪后隐藏 native splash(品牌字已合入 splash 图,无需 JS 层开屏)
  useEffect(() => {
    if (fontsLoaded) SplashScreen.hideAsync().catch(() => {});
  }, [fontsLoaded]);

  // 应用启动时若开启了语音记账，预热语音采集（模块加载/音频会话/偏好缓存），
  // 避免首次长按语音才做冷启动初始化而等待很久甚至超时
  useEffect(() => {
    void (async () => {
      const enabled = await refreshVoiceEnabled();
      if (!enabled) return;
      preloadVoicePrefs();
      await preloadVoiceRuntime();
      // 后台恢复上次加载的本地 TinyASR 语言包（不阻塞启动；失败/不支持时静默降级）
      void restoreLocalTinyAsrState();
    })();
  }, []);

  if (!fontsLoaded) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      {/* SafeAreaProvider 需置于最外层,initialWindowMetrics 保证首帧即拿到正确 insets,避免内容覆盖状态栏/底部导航 */}
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        {/* 系统分享接收(Android):Provider 需位于其它 Provider 之前,见 expo-share-intent 文档 */}
        <ShareIntentProvider>
        <ThemeProvider>
          <AuthProvider>
            <LedgerProvider>
              <UIShellProvider>
              <RecordsProvider>
                {/* 页面任意位置右滑拉出抽屉(不遮挡页面点击);抽屉内左滑关闭 */}
                <SidebarSwipeArea>
                  <View
                    style={{ flex: 1 }}
                    onTouchStart={(e) => {
                      const touch = e.nativeEvent.changedTouches[0] ?? e.nativeEvent.touches[0];
                      if (touch) recordTouchPoint(touch.pageX, touch.pageY);
                    }}
                  >
                    <RootNavigator />
                  </View>
                </SidebarSwipeArea>
                {/* 全局覆盖层(置于 RecordsProvider 内,可同时访问 UIShell 与 Records) */}
                <Sidebar />
                <LedgerModal />
                <RecordModal />
                <AIAssistantModal />
                {/* 常驻 AI 桌宠(可拖动/贴边收起,点开全屏助手):挂在布局层,切页不重建模型 */}
                <AiPetDock />
                {/* 分享意图桥接:分享图片 → 上传 → 预置待发附件 → 打开 AI 助手 */}
                <ShareIntakeBridge />
                {/* 短信自动记账桥接:进入前台时静默入账(默认关闭,开关在 设置 → 记账 → 短信记账) */}
                <SmsAutoBookkeepingBridge />
                {/* 通知点击桥接:点「自动记账完成」通知 → 打开对应流水 */}
                <NotificationIntakeBridge />
                <ToastHost />
              </RecordsProvider>
              </UIShellProvider>
            </LedgerProvider>
          </AuthProvider>
        </ThemeProvider>
        </ShareIntentProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

// ── 路由渲染异常兜底(expo-router 内置机制):页面崩溃时展示重试/重载,替代白屏 ──
// 不在 ThemeProvider 子树内(路由级渲染),色值经 getActivePalette 快照读取
export function ErrorBoundary({ error, retry }: { error: Error; retry: () => void }) {
  const c = getActivePalette().colors;
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: c.background, alignItems: 'center', paddingTop: 120 }]}>
      <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: alpha(c.destructive, 0.12), alignItems: 'center', justifyContent: 'center', marginBottom: 16 }}>
        <AlertTriangle size={30} color={c.destructive} />
      </View>
      {/* eslint-disable-next-line react/no-unescaped-entities */}
      <Text style={{ fontSize: 17, fontWeight: '700', color: c.foreground }}>页面出现异常</Text>
      <Text numberOfLines={4} style={{ fontSize: 12, color: c.mutedForeground, textAlign: 'center', marginTop: 6, lineHeight: 18, paddingHorizontal: 8 }}>
        {error?.message || '未知错误'}
      </Text>
      <Pressable
        onPress={retry}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 22, paddingHorizontal: 22, height: 44, borderRadius: 12, backgroundColor: c.foreground }}
      >
        <RefreshCw size={15} color={c.background} />
        <Text style={{ fontSize: 14, fontWeight: '600', color: c.background }}>重试</Text>
      </Pressable>
    </View>
  );
}
