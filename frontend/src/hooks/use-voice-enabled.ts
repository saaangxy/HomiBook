import { useSyncExternalStore } from 'react'
import { getVoiceEnabledSnapshot, subscribeVoiceEnabled } from '@/api/voice'

/** 语音记账启用开关（本机偏好）：关闭后隐藏麦克风入口且长按输入框不触发语音 */
export function useVoiceEnabled(): boolean {
  return useSyncExternalStore(subscribeVoiceEnabled, getVoiceEnabledSnapshot, getVoiceEnabledSnapshot)
}
