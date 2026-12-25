import { useCallback, useEffect, useRef, useState } from 'react';
import { PermissionsAndroid, Platform } from 'react-native';
import { haptics } from '@/theme';
import { showToast } from '@/components/chrome/Toast';
import {
  readVoicePrefs,
  saveCloudConfigId,
  transcribeWithBackend,
  voiceApi,
  type VoiceMode,
} from '@/services/voice';
import {
  VOICE_MAX_RECORD_SECONDS,
  deleteWavFile,
  getLocalVoiceModelSnapshot,
  isVoiceSupportedPlatform,
  refreshLocalModelState,
  startVoiceRecording,
  transcribeLocally,
  writeWavFile,
  type VoiceRecording,
} from '@/services/voice-local';

export type VoiceInputStatus = 'idle' | 'recording' | 'transcribing';

async function ensureMicPermission(): Promise<boolean> {
  if (Platform.OS === 'android') {
    const perm = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
    if (await PermissionsAndroid.check(perm)) return true;
    const res = await PermissionsAndroid.request(perm, {
      title: '麦克风权限',
      message: '语音记账需要使用麦克风录制你说的话，用于转写成记账文字',
      buttonPositive: '允许',
      buttonNegative: '拒绝',
    });
    return res === PermissionsAndroid.RESULTS.GRANTED;
  }
  return true;
}

/** 校验当前模式是否可用；返回可用配置或提示信息 */
async function resolveModeReady(): Promise<{ ok: true; mode: VoiceMode; cloudConfigId: string | null } | { ok: false; message: string }> {
  if (!isVoiceSupportedPlatform()) return { ok: false, message: '当前平台暂不支持语音输入' };
  const prefs = await readVoicePrefs();
  if (prefs.mode === 'local') {
    await refreshLocalModelState().catch(() => {});
    if (!getLocalVoiceModelSnapshot().installed) {
      return { ok: false, message: '本地语音模型尚未下载，请先到「设置 → 语音记账」下载模型' };
    }
    return { ok: true, mode: 'local', cloudConfigId: null };
  }
  if (prefs.mode === 'cloud') {
    let configId = prefs.cloudConfigId;
    try {
      const configs = await voiceApi.listAsrConfigs();
      const usable = configs.filter((c) => c.baseURL && c.model);
      if (configId && !usable.some((c) => c.id === configId)) {
        configId = null; // 原配置被删除或不再公开：回退到第一个可用配置
      }
      if (!configId && usable.length > 0) {
        configId = usable[0].id;
        await saveCloudConfigId(configId);
      }
    } catch { /* 离线等情况交给后端/下面提示 */ }
    if (!configId) return { ok: false, message: '请先到「设置 → 语音记账」配置云语音识别' };
    return { ok: true, mode: 'cloud', cloudConfigId: configId };
  }
  return { ok: true, mode: 'server', cloudConfigId: null };
}

/**
 * 语音记账输入：录制 16kHz 单声道 PCM → 按所选模式转写（云供应商 / 服务器 / App 本地）
 * → 文本回填到聊天输入框（可编辑后再发送，走现有自然语言记账链路）。
 */
export function useVoiceInput(opts: { onText: (text: string) => void }) {
  const [status, setStatus] = useState<VoiceInputStatus>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [mode, setMode] = useState<VoiceMode>('server');
  const recordingRef = useRef<VoiceRecording | null>(null);
  const wavRef = useRef<{ uri: string; path: string } | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef(0);
  const statusRef = useRef<VoiceInputStatus>('idle');
  const onTextRef = useRef(opts.onText);

  // 回调/定时器需要最新值：在 effect 中同步到 ref，避免渲染期间写 ref
  useEffect(() => {
    onTextRef.current = opts.onText;
  }, [opts.onText]);

  const updateStatus = useCallback((next: VoiceInputStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const clearTimer = () => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const cleanupRecording = useCallback(async () => {
    clearTimer();
    const rec = recordingRef.current;
    recordingRef.current = null;
    if (rec) await rec.cancel().catch(() => {});
    deleteWavFile(wavRef.current?.uri);
    wavRef.current = null;
    updateStatus('idle');
    setElapsed(0);
  }, [updateStatus]);

  const stopAndTranscribe = useCallback(async () => {
    const rec = recordingRef.current;
    if (!rec) return;
    recordingRef.current = null;
    clearTimer();
    updateStatus('transcribing');
    setElapsed(0);
    try {
      const samples = await rec.stop();
      if (samples.length < 1600) {
        showToast('说话时间太短，请再试一次');
        updateStatus('idle');
        return;
      }
      const wav = writeWavFile(samples);
      wavRef.current = wav;
      const prefs = await readVoicePrefs();
      let text = '';
      if (prefs.mode === 'local') {
        await refreshLocalModelState().catch(() => {});
        if (!getLocalVoiceModelSnapshot().installed) {
          throw new Error('本地语音模型尚未下载，请先到「设置 → 语音记账」下载');
        }
        text = await transcribeLocally(wav.path);
      } else if (prefs.mode === 'cloud') {
        if (!prefs.cloudConfigId) throw new Error('请先到「设置 → 语音记账」选择云语音识别配置');
        text = await transcribeWithBackend({ fileUri: wav.uri, mode: 'cloud', configId: prefs.cloudConfigId });
      } else {
        text = await transcribeWithBackend({ fileUri: wav.uri, mode: 'server' });
      }
      if (!text.trim()) {
        showToast('没有识别到内容，请重试');
      } else {
        onTextRef.current(text.trim());
        haptics.success();
      }
    } catch (e: any) {
      showToast(`识别失败：${e?.message || '未知错误'}`);
    } finally {
      deleteWavFile(wavRef.current?.uri);
      wavRef.current = null;
      updateStatus('idle');
    }
  }, [updateStatus]);

  const startRecording = useCallback(async () => {
    if (statusRef.current !== 'idle') return;
    const ready = await resolveModeReady();
    if (!ready.ok) {
      showToast(ready.message);
      return;
    }
    setMode(ready.mode);
    if (!(await ensureMicPermission())) {
      showToast('需要麦克风权限才能语音记账');
      return;
    }
    try {
      const rec = await startVoiceRecording();
      recordingRef.current = rec;
      startedAtRef.current = Date.now();
      setElapsed(0);
      updateStatus('recording');
      haptics.tap();
      timerRef.current = setInterval(() => {
        const sec = Math.floor((Date.now() - startedAtRef.current) / 1000);
        setElapsed(sec);
        if (sec >= VOICE_MAX_RECORD_SECONDS) {
          // 达到上限自动结束并转写
          void stopAndTranscribe();
        }
      }, 250);
    } catch (e: any) {
      showToast(e?.message || '无法开始录音');
    }
  }, [stopAndTranscribe, updateStatus]);

  const toggle = useCallback(() => {
    if (statusRef.current === 'recording') {
      void stopAndTranscribe();
    } else if (statusRef.current === 'idle') {
      void startRecording();
    }
  }, [startRecording, stopAndTranscribe]);

  const cancel = useCallback(() => {
    if (statusRef.current === 'recording') void cleanupRecording();
  }, [cleanupRecording]);

  // 组件卸载（关闭弹窗等）时停止录音并清理定时器
  useEffect(() => () => {
    clearTimer();
    const rec = recordingRef.current;
    recordingRef.current = null;
    if (rec) rec.cancel().catch(() => {});
    deleteWavFile(wavRef.current?.uri);
    wavRef.current = null;
  }, []);

  return { status, elapsed, mode, toggle, start: startRecording, stop: stopAndTranscribe, cancel };
}
