import { useEffect, useSyncExternalStore } from 'react';
import { getVoiceEnabledSnapshot, refreshVoiceEnabled, subscribeVoiceEnabled } from '@/services/voice';

/** 语音记账启用开关（本机偏好）：关闭后隐藏麦克风入口且长按输入框不触发语音 */
export function useVoiceEnabled(): boolean {
  const enabled = useSyncExternalStore(subscribeVoiceEnabled, getVoiceEnabledSnapshot, getVoiceEnabledSnapshot);
  // 挂载时从 AsyncStorage 同步一次，避免默认值（启用）与已保存值不一致
  useEffect(() => { void refreshVoiceEnabled(); }, []);
  return enabled;
}
