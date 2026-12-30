import { useEffect, useSyncExternalStore } from 'react';
import { getVoiceEnabledSnapshot, preloadVoicePrefs, refreshVoiceEnabled, subscribeVoiceEnabled } from '@/services/voice';
import { preloadVoiceRuntime } from '@/services/voice-local';

/** 语音记账启用开关（本机偏好）：关闭后隐藏麦克风入口且长按输入框不触发语音 */
export function useVoiceEnabled(): boolean {
  const enabled = useSyncExternalStore(subscribeVoiceEnabled, getVoiceEnabledSnapshot, getVoiceEnabledSnapshot);
  // 挂载时从 AsyncStorage 同步一次，避免默认值（启用）与已保存值不一致；同时预热识别方式缓存
  useEffect(() => {
    void refreshVoiceEnabled();
    preloadVoicePrefs();
  }, []);
  // 开启语音时预热录音模块/音频会话（幂等，启动时已预热则直接复用）
  useEffect(() => {
    if (enabled) void preloadVoiceRuntime();
  }, [enabled]);
  return enabled;
}
