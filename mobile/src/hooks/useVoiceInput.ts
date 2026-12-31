import { useCallback, useEffect, useRef, useState } from 'react';
import { PermissionsAndroid, Platform } from 'react-native';
import { haptics } from '@/theme';
import { showToast } from '@/components/chrome/Toast';
import {
  getVoiceEnabledSnapshot,
  readVoicePrefs,
  transcribeWithBackend,
  voiceApi,
  type LocalVoiceModelType,
  type VoiceMode,
} from '@/services/voice';
import {
  VOICE_MAX_RECORD_SECONDS,
  deleteWavFile,
  getLocalVoiceModelSnapshot,
  hasNativeSherpaModule,
  isVoiceSupportedPlatform,
  refreshLocalModelState,
  startVoiceRecording,
  transcribeLocally,
  writeWavFile,
  type VoiceRecording,
} from '@/services/voice-local';
import {
  isLocalTinyAsrAvailable,
  openLocalTinyAsrStream,
  refreshLocalTinyAsrState,
  transcribeLocalTinyAsr,
  type LocalTinyAsrStreamHandle,
} from '@/services/tinyasr-local';
import { TinyAsrServerStreamClient } from '@/services/voice-stream';

export type VoiceInputStatus = 'idle' | 'preparing' | 'recording' | 'transcribing';

type StreamKind = 'local' | 'server' | null;

/** 长按多久进入语音输入（毫秒） */
export const VOICE_LONG_PRESS_MS = 350;
/** 上滑超过该距离（dp）松手即取消 */
export const VOICE_CANCEL_SLIDE_PX = 48;

let micPermissionGranted = false;

async function ensureMicPermission(): Promise<boolean> {
  if (Platform.OS === 'android') {
    if (micPermissionGranted) return true;
    const perm = PermissionsAndroid.PERMISSIONS.RECORD_AUDIO;
    if (await PermissionsAndroid.check(perm)) {
      micPermissionGranted = true;
      return true;
    }
    const res = await PermissionsAndroid.request(perm, {
      title: '麦克风权限',
      message: '语音记账需要使用麦克风录制你说的话，用于转写成记账文字',
      buttonPositive: '允许',
      buttonNegative: '拒绝',
    });
    if (res === PermissionsAndroid.RESULTS.GRANTED) {
      micPermissionGranted = true;
      return true;
    }
    return false;
  }
  return true;
}

/** 启动录音带超时兜底，避免原生采集启动挂起导致一直停在「准备中」 */
function startVoiceRecordingWithTimeout(ms: number, onChunk?: (samples: Float32Array) => void): Promise<VoiceRecording> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('麦克风启动超时，请重试'));
    }, ms);
    startVoiceRecording({ onChunk }).then((rec) => {
      if (settled) {
        void rec.cancel().catch(() => {});
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve(rec);
    }, (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

/** 校验当前模式是否可用；返回可用配置与长按流式识别类型 */
async function resolveModeReady(): Promise<
  | { ok: true; mode: VoiceMode; cloudConfigId: string | null; localModel: LocalVoiceModelType; streamKind: StreamKind }
  | { ok: false; message: string }
> {
  if (!isVoiceSupportedPlatform()) return { ok: false, message: '当前平台暂不支持语音输入' };
  const prefs = await readVoicePrefs();
  if (!prefs.enabled) {
    return { ok: false, message: '语音记账未启用，请到「设置 → 语音记账」开启' };
  }
  if (prefs.mode === 'local') {
    if (!hasNativeSherpaModule()) {
      return { ok: false, message: 'App 本地 ASR 需要安装 App 后使用（Expo Go 不支持），请改用云供应商或服务器 ASR' };
    }
    if (prefs.localModel === 'tinyasr') {
      if (!isLocalTinyAsrAvailable()) {
        // iOS / 未包含 TinyASR 原生模块：回退 SenseVoice（若已下载）
        await refreshLocalModelState().catch(() => {});
        if (getLocalVoiceModelSnapshot().installed) {
          return { ok: true, mode: 'local', cloudConfigId: null, localModel: 'sensevoice', streamKind: null };
        }
        return { ok: false, message: '当前设备暂不支持本地 TinyASR，请改用 SenseVoice、服务器 ASR 或云供应商' };
      }
      const snap = await refreshLocalTinyAsrState().catch(() => null);
      if (!snap || snap.installedPacks.length === 0) {
        return { ok: false, message: 'TinyASR 语言包尚未下载，请先到「设置 → 语音记账」下载语言包' };
      }
      return { ok: true, mode: 'local', cloudConfigId: null, localModel: 'tinyasr', streamKind: 'local' };
    }
    await refreshLocalModelState().catch(() => {});
    if (!getLocalVoiceModelSnapshot().installed) {
      return { ok: false, message: '本地语音模型尚未下载，请先到「设置 → 语音记账」下载模型' };
    }
    return { ok: true, mode: 'local', cloudConfigId: null, localModel: 'sensevoice', streamKind: null };
  }
  if (prefs.mode === 'cloud') {
    // 使用本机已选配置，不在长按时请求配置列表（避免网络往返造成「正在开启麦克风」等待）；
    // 配置被删除/失效时后端转写会返回明确错误提示。
    const configId = prefs.cloudConfigId;
    if (!configId) return { ok: false, message: '请先到「设置 → 语音记账」配置云语音识别' };
    return { ok: true, mode: 'cloud', cloudConfigId: configId, localModel: prefs.localModel, streamKind: null };
  }
  // 服务器模式：服务器激活 TinyASR 时，长按走 WebSocket 流式识别（点击麦克风仍整段上传）
  let streamKind: StreamKind = null;
  try {
    // 限时查询（不阻塞录音启动）：超时/异常按整段识别处理
    const tiny = await Promise.race([
      voiceApi.fetchTinyAsrStatus(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
    ]);
    if (tiny && tiny.activeEngine === 'tinyasr' && tiny.installedPacks.length > 0) streamKind = 'server';
  } catch { /* 服务器未部署 TinyASR 或网络异常时保持整段识别 */ }
  return { ok: true, mode: 'server', cloudConfigId: null, localModel: prefs.localModel, streamKind };
}

/**
 * 语音记账输入：录制 16kHz 单声道 PCM → 按所选模式转写（云供应商 / 服务器 / App 本地）
 * → 文本回填到聊天输入框（可编辑后再发送，走现有自然语言记账链路）。
 *
 * 手势：输入框长按（pressStart / pressMove / pressEnd / pressCancel）：
 * 长按到时间开始录音，松手自动结束并上传识别，上滑超过阈值后松手取消。
 * 麦克风按钮仍可用 toggle 点击开始/结束（始终整段识别）。
 * 当前模式为 TinyASR（本地或服务器）且可用时，长按走流式识别（面板实时显示文字），
 * 松手直接定稿；流式失败/断线则保留录音，松手后回退整段识别。
 */
export function useVoiceInput(opts: { onText: (text: string) => void }) {
  const [status, setStatus] = useState<VoiceInputStatus>('idle');
  const [elapsed, setElapsed] = useState(0);
  /** 录音中上滑已达到取消阈值 */
  const [cancelHint, setCancelHint] = useState(false);
  /** 流式识别实时文字（已定稿 + 未定稿） */
  const [liveText, setLiveText] = useState('');
  const [mode, setMode] = useState<VoiceMode>('server');
  const statusRef = useRef<VoiceInputStatus>('idle');
  const recordingRef = useRef<VoiceRecording | null>(null);
  const wavRef = useRef<{ uri: string; path: string } | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startedAtRef = useRef(0);
  const pressActiveRef = useRef(false);
  const pressStartYRef = useRef(0);
  const cancelHintRef = useRef(false);
  const abortRef = useRef(false);
  const onTextRef = useRef(opts.onText);
  // 流式识别会话（本地原生会话 / 服务器 WebSocket）
  const localStreamRef = useRef<LocalTinyAsrStreamHandle | null>(null);
  const serverStreamRef = useRef<TinyAsrServerStreamClient | null>(null);
  const streamKindRef = useRef<StreamKind>(null);

  useEffect(() => {
    onTextRef.current = opts.onText;
  }, [opts.onText]);

  const updateStatus = useCallback((next: VoiceInputStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const clearTick = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  }, []);

  const resetCancelHint = useCallback(() => {
    if (!cancelHintRef.current) return;
    cancelHintRef.current = false;
    setCancelHint(false);
  }, []);

  /** 取消并释放当前流式会话 */
  const disposeStreams = useCallback(() => {
    const local = localStreamRef.current;
    localStreamRef.current = null;
    if (local) void local.cancel().catch(() => {});
    const server = serverStreamRef.current;
    serverStreamRef.current = null;
    if (server) {
      try { server.cancel() } catch { /* ignore */ }
    }
    streamKindRef.current = null;
    setLiveText('');
  }, []);

  /** 整段识别（云供应商 / 服务器 / App 本地），统一提示 */
  const transcribeWhole = useCallback(async (samples: Float32Array) => {
    if (samples.length < 1600) {
      showToast('说话时间太短，请再试一次');
      return;
    }
    try {
      const wav = writeWavFile(samples);
      wavRef.current = wav;
      const prefs = await readVoicePrefs();
      let text = '';
      if (prefs.mode === 'local') {
        if (prefs.localModel === 'tinyasr') {
          if (isLocalTinyAsrAvailable()) {
            text = await transcribeLocalTinyAsr(samples);
          } else {
            // iOS / 未包含原生模块：回退本地 SenseVoice（若已下载）
            await refreshLocalModelState().catch(() => {});
            if (!getLocalVoiceModelSnapshot().installed) {
              throw new Error('当前设备不支持本地 TinyASR，且未下载 SenseVoice 模型，请改用服务器 ASR 或云供应商');
            }
            text = await transcribeLocally(wav.path);
          }
        } else {
          await refreshLocalModelState().catch(() => {});
          if (!getLocalVoiceModelSnapshot().installed) {
            throw new Error('本地语音模型尚未下载，请先到「设置 → 语音记账」下载');
          }
          text = await transcribeLocally(wav.path);
        }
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
    }
  }, []);

  /** 结束当前录音：cancelled=true 丢弃，否则停止并转写上传 */
  const finishRecording = useCallback(async (cancelled: boolean) => {
    const rec = recordingRef.current;
    if (!rec) return;
    recordingRef.current = null;
    clearTick();
    setElapsed(0);
    const localStream = localStreamRef.current;
    const serverStream = serverStreamRef.current;
    const streamKind = streamKindRef.current;
    localStreamRef.current = null;
    serverStreamRef.current = null;
    streamKindRef.current = null;
    if (cancelled) {
      if (localStream) void localStream.cancel().catch(() => {});
      if (serverStream) {
        try { serverStream.cancel() } catch { /* ignore */ }
      }
      await rec.cancel().catch(() => {});
      setLiveText('');
      updateStatus('idle');
      return;
    }
    updateStatus('transcribing');
    try {
      if (streamKind === 'local' || streamKind === 'server') {
        // 先停止采集拿到完整录音（流式失败时回退整段识别用）
        let samples: Float32Array | null = null;
        try {
          samples = await rec.stop();
        } catch {
          samples = null;
        }
        let streamText = '';
        try {
          if (streamKind === 'local' && localStream) streamText = await localStream.finish();
          else if (streamKind === 'server' && serverStream) streamText = await serverStream.finish();
        } catch {
          streamText = '';
        }
        if (streamText.trim()) {
          // 流式成功：松手直接定稿，不再二次整段识别
          setLiveText('');
          onTextRef.current(streamText.trim());
          haptics.success();
          return;
        }
        setLiveText('');
        if (samples) {
          await transcribeWhole(samples);
        } else {
          showToast('识别失败：录音已丢失，请重试');
        }
        return;
      }
      const samples = await rec.stop();
      await transcribeWhole(samples);
    } catch (e: any) {
      showToast(`识别失败：${e?.message || '未知错误'}`);
    } finally {
      updateStatus('idle');
    }
  }, [clearTick, transcribeWhole, updateStatus]);

  /** 准备并开始录音（校验模式 + 麦克风权限 + 启动采集）；fromPress 时若途中松手则放弃 */
  const beginPreparation = useCallback(async (fromPress: boolean) => {
    if (statusRef.current !== 'idle') return;
    if (!getVoiceEnabledSnapshot()) return;
    if (fromPress && !pressActiveRef.current) return;
    abortRef.current = false;
    updateStatus('preparing');
    setElapsed(0);
    setLiveText('');
    const abandon = () => {
      disposeStreams();
      setElapsed(0);
      updateStatus('idle');
    };
    const shouldAbort = () => abortRef.current
      || (fromPress && (!pressActiveRef.current || cancelHintRef.current));
    try {
      const ready = await resolveModeReady();
      if (!ready.ok) {
        showToast(ready.message);
        abandon();
        return;
      }
      if (shouldAbort()) {
        abandon();
        return;
      }
      setMode(ready.mode);
      // 长按 + TinyASR 可用：建立流式会话（本地原生会话 / 服务器 WebSocket），录音时边录边推音频
      const streamKind: StreamKind = fromPress ? ready.streamKind : null;
      if (streamKind === 'local') {
        try {
          const handle = await openLocalTinyAsrStream({
            onEvent: (ev) => setLiveText(ev.text),
          });
          localStreamRef.current = handle;
          streamKindRef.current = 'local';
        } catch {
          streamKindRef.current = null;
        }
      } else if (streamKind === 'server') {
        const client = new TinyAsrServerStreamClient({
          onEvent: (ev) => setLiveText(ev.text),
        });
        serverStreamRef.current = client;
        streamKindRef.current = 'server';
        // 不阻塞录音启动：连接建立前的音频块在客户端排队，失败时由松手后的整段识别兜底
        void client.connect().catch(() => { /* finish 会 reject，触发整段识别回退 */ });
      }
      if (shouldAbort()) {
        abandon();
        return;
      }
      if (!(await ensureMicPermission())) {
        showToast('需要麦克风权限才能语音记账');
        abandon();
        return;
      }
      if (shouldAbort()) {
        abandon();
        return;
      }
      const rec = await startVoiceRecordingWithTimeout(8000, (samples) => {
        const kind = streamKindRef.current;
        if (kind === 'local') {
          const handle = localStreamRef.current;
          if (handle) void handle.push(samples).catch(() => { /* 单块推送失败由 finish 统一处理 */ });
        } else if (kind === 'server') {
          const client = serverStreamRef.current;
          if (client) {
            try { client.pushPcm(samples) } catch { /* ignore */ }
          }
        }
      });
      if (shouldAbort()) {
        void rec.cancel().catch(() => {});
        abandon();
        return;
      }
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
          void finishRecording(false);
        }
      }, 1000);
    } catch (e: any) {
      const rec = recordingRef.current;
      recordingRef.current = null;
      if (rec) void rec.cancel().catch(() => {});
      disposeStreams();
      clearTick();
      // 用户已取消（点 X / 松手）时不再弹错误提示
      if (abortRef.current || (fromPress && !pressActiveRef.current)) {
        abandon();
        return;
      }
      showToast(e?.message || '无法开始录音');
      abandon();
    }
  }, [clearTick, disposeStreams, finishRecording, updateStatus]);

  /** 麦克风按钮：点击开始 / 再点结束并上传（始终整段识别） */
  const toggle = useCallback(() => {
    if (statusRef.current === 'idle' && !getVoiceEnabledSnapshot()) return;
    if (statusRef.current === 'recording') {
      void finishRecording(false);
    } else if (statusRef.current === 'idle') {
      void beginPreparation(false);
    }
  }, [beginPreparation, finishRecording]);

  /**
   * 按住开始：delayMs 后进入语音（输入框长按默认 350ms；按麦克风按钮可传 0 立即开始）。
   * y 为按下时的屏幕纵坐标，用于判断上滑取消。
   */
  const pressStart = useCallback((y: number, delayMs: number = VOICE_LONG_PRESS_MS) => {
    if (statusRef.current !== 'idle') return;
    if (!getVoiceEnabledSnapshot()) return;
    if (longPressTimerRef.current) return;
    pressActiveRef.current = true;
    pressStartYRef.current = y;
    cancelHintRef.current = false;
    setCancelHint(false);
    if (delayMs <= 0) {
      void beginPreparation(true);
    } else {
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null;
        void beginPreparation(true);
      }, delayMs);
    }
  }, [beginPreparation]);

  /** 手指移动：长按未触发时大幅移动取消长按；录音/准备中上滑超过阈值标记为「松开取消」 */
  const pressMove = useCallback((y: number) => {
    if (!pressActiveRef.current) return;
    const movedUp = pressStartYRef.current - y;
    if (statusRef.current === 'idle') {
      if (longPressTimerRef.current && Math.abs(movedUp) > 12) {
        clearLongPress();
        pressActiveRef.current = false;
      }
      return;
    }
    if (statusRef.current === 'preparing' || statusRef.current === 'recording') {
      const cancel = movedUp >= VOICE_CANCEL_SLIDE_PX;
      if (cancel !== cancelHintRef.current) {
        cancelHintRef.current = cancel;
        setCancelHint(cancel);
      }
    }
  }, [clearLongPress]);

  /** 松手：长按未触发视为普通点击；录音中按是否上滑决定上传或取消。返回是否曾进入语音（false 表示普通点击） */
  const pressEnd = useCallback((): boolean => {
    if (!pressActiveRef.current) return false;
    pressActiveRef.current = false;
    if (longPressTimerRef.current) {
      clearLongPress();
      resetCancelHint();
      return false;
    }
    const cancelled = cancelHintRef.current;
    resetCancelHint();
    if (statusRef.current === 'recording') {
      void finishRecording(cancelled);
    } else if (statusRef.current === 'preparing') {
      // 准备中松手：放弃本次录音并立即恢复空闲
      abortRef.current = true;
      disposeStreams();
      setElapsed(0);
      updateStatus('idle');
    }
    // transcribing/idle：无操作
    return true;
  }, [clearLongPress, disposeStreams, finishRecording, resetCancelHint, updateStatus]);

  /** 触摸被系统打断（来电/权限弹窗等）：结束并丢弃 */
  const pressCancel = useCallback(() => {
    if (!pressActiveRef.current && statusRef.current !== 'recording' && statusRef.current !== 'preparing') return;
    abortRef.current = true;
    pressActiveRef.current = false;
    clearLongPress();
    resetCancelHint();
    if (statusRef.current === 'recording') {
      void finishRecording(true);
    } else if (statusRef.current === 'preparing') {
      disposeStreams();
      setElapsed(0);
      updateStatus('idle');
    }
  }, [clearLongPress, disposeStreams, finishRecording, resetCancelHint, updateStatus]);

  /** 外部取消（如界面取消按钮）：录音中丢弃，准备中立即中止并恢复空闲 */
  const cancel = useCallback(() => {
    abortRef.current = true;
    pressActiveRef.current = false;
    clearLongPress();
    resetCancelHint();
    if (statusRef.current === 'recording') {
      void finishRecording(true);
    } else if (statusRef.current === 'preparing') {
      disposeStreams();
      setElapsed(0);
      updateStatus('idle');
    }
  }, [clearLongPress, disposeStreams, finishRecording, resetCancelHint, updateStatus]);

  /** 当前输入电平（0~1），未录音时为 0；供音量条动效实时读取 */
  const getLevel = useCallback(() => recordingRef.current?.getLevel() ?? 0, []);

  // 组件卸载（关闭弹窗等）时停止录音并清理定时器
  useEffect(() => () => {
    clearTick();
    clearLongPress();
    pressActiveRef.current = false;
    const rec = recordingRef.current;
    recordingRef.current = null;
    if (rec) void rec.cancel().catch(() => {});
    deleteWavFile(wavRef.current?.uri);
    wavRef.current = null;
    const local = localStreamRef.current;
    localStreamRef.current = null;
    if (local) void local.cancel().catch(() => {});
    const server = serverStreamRef.current;
    serverStreamRef.current = null;
    if (server) {
      try { server.cancel() } catch { /* ignore */ }
    }
    streamKindRef.current = null;
  }, [clearTick, clearLongPress]);

  return {
    status,
    elapsed,
    cancelHint,
    liveText,
    mode,
    toggle,
    cancel,
    getLevel,
    pressStart,
    pressMove,
    pressEnd,
    pressCancel,
  };
}
