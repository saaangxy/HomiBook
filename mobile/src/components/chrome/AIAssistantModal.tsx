import { useEffect } from 'react';
import { BackHandler, KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle } from 'react-native-reanimated';
import { useTheme, alpha } from '@/theme';
import { TextureSurface } from '@/components/ui/TextureSurface';
import { AIAssistant } from '@/components/chat/AIAssistant';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useUIShell } from './chrome';
import { useAppearProgress } from '@/components/ui/useAppearAnimation';
import { useAIAvailability } from '@/hooks/useAIAvailability';

// AI 财务助手全局弹窗:全屏覆盖层(键盘弹出时整体压缩到键盘上方),内嵌完整聊天组件。
// 使用主 window 覆盖层而非 RN Modal:Android 上 Modal 的独立 Dialog 窗口在
// edge-to-edge 全屏设备上高度会被截断(底部缝隙)且部分环境闪退。
export function AIAssistantModal() {
  const { colors, palette } = useTheme();
  const textured = palette.decor.cardImage != null;
  const { aiOpen, closeAI } = useUIShell();
  const insets = useSafeAreaInsets();
  /** AI 助手总开关关闭时不展示聊天弹窗 */
  const ai = useAIAvailability(aiOpen);

  useEffect(() => {
    if (aiOpen && !ai.loading && !ai.enabled) closeAI();
  }, [aiOpen, ai.loading, ai.enabled, closeAI]);

  // Android 返回键关闭(覆盖层需自行拦截返回键)
  useEffect(() => {
    if (!aiOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      closeAI();
      return true;
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiOpen]);

  // 入场动画(共享值驱动,替代 entering —— 见 useAppearAnimation.ts 顶部说明)
  const appear = useAppearProgress({ active: aiOpen });
  const backdropAnim = useAnimatedStyle(() => ({ opacity: appear.value }));
  const sheetAnim = useAnimatedStyle(() => ({
    opacity: appear.value,
    transform: [{ translateY: (1 - appear.value) * 240 }],
  }));

  if (!aiOpen || !ai.enabled) return null;

  return (
    <View style={StyleSheet.absoluteFill}>
      <KeyboardAvoidingView style={{ flex: 1, justifyContent: 'flex-end' }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <Animated.View style={[{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)' }, backdropAnim]}>
          <Pressable style={{ flex: 1 }} onPress={closeAI} />
        </Animated.View>

        <Animated.View
          style={[
            {
              backgroundColor: colors.card,
              // flex 撑满覆盖层:不依赖屏幕高度计算,状态栏区域也能铺满
              flex: 1,
              overflow: 'hidden',
              borderWidth: textured ? 1 : 0,
              borderColor: textured ? alpha(colors.primary, 0.35) : 'transparent',
            },
            sheetAnim,
          ]}
        >
          <TextureSurface style={{ flex: 1 }}>
          {/* 聊天主体(条件挂载,避免与记一笔 AI 模式双实例常驻;标题/关闭由内嵌组件工具行提供)
              shareIntake:全局弹窗独占消费系统分享带入的待发附件
              全屏时自行避让状态栏 */}
          <View style={{ flex: 1, paddingTop: insets.top + 6 }}>
            <AIAssistant onClose={closeAI} shareIntake />
          </View>
          </TextureSurface>
        </Animated.View>
      </KeyboardAvoidingView>
    </View>
  );
}
