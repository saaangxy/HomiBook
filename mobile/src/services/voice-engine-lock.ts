// 本地识别引擎单活协调：加载本地 SenseVoice 前触发回调（由 tinyasr-local 注册为卸载本地 TinyASR），
// 避免 voice-local 与 tinyasr-local 相互 import 形成循环依赖。

type AsyncHook = () => Promise<void>;

let senseVoiceActivateHook: AsyncHook | null = null;

/** 注册「加载 SenseVoice 前先卸载其它引擎」的回调（tinyasr-local 在初始化时注册） */
export function setSenseVoiceActivateHook(fn: AsyncHook | null): void {
  senseVoiceActivateHook = fn;
}

export async function runSenseVoiceActivateHook(): Promise<void> {
  if (!senseVoiceActivateHook) return;
  try {
    await senseVoiceActivateHook();
  } catch { /* 卸载旧引擎失败不阻塞 SenseVoice 加载 */ }
}
