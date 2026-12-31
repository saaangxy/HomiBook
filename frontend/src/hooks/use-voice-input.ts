import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  VOICE_MODE_LABELS,
  getVoiceEnabledSnapshot,
  readVoicePrefs,
  saveCloudConfigId,
  voiceApi,
  type VoiceMode,
} from '@/api/voice'
import { getAuthToken } from '@/api/http'
import { encodeWavPcm16, startBrowserRecording, type BrowserRecording } from '@/lib/voice-audio'
import { TinyAsrStreamClient } from '@/lib/voice-stream'

export type VoiceInputStatus = 'idle' | 'preparing' | 'recording' | 'transcribing'

/** 单次录音上限（秒），与移动端一致 */
export const VOICE_MAX_RECORD_SECONDS = 60
/** 长按输入框多久进入语音输入（毫秒） */
export const VOICE_LONG_PRESS_MS = 350
/** 上滑超过该距离（px）松手即取消 */
export const VOICE_CANCEL_SLIDE_PX = 48

async function resolveModeReady(): Promise<
  | { ok: true; mode: VoiceMode; cloudConfigId: string | null; streamTinyAsr: boolean }
  | { ok: false; message: string }
> {
  const prefs = readVoicePrefs()
  if (!prefs.enabled) {
    return { ok: false, message: '语音记账未启用，请到「设置 → 语音记账」开启' }
  }
  if (prefs.mode === 'cloud') {
    let configId = prefs.cloudConfigId
    try {
      const configs = await voiceApi.listAsrConfigs()
      const usable = configs.filter((c) => c.baseURL && c.model)
      if (configId && !usable.some((c) => c.id === configId)) configId = null
      if (!configId && usable.length > 0) {
        configId = usable[0].id
        saveCloudConfigId(configId)
      }
    } catch { /* 下方统一提示 */ }
    if (!configId) {
      return { ok: false, message: '请先在「设置 → AI 与账号 → 语音记账」配置云语音识别' }
    }
    return { ok: true, mode: 'cloud', cloudConfigId: configId, streamTinyAsr: false }
  }
  let streamTinyAsr: boolean
  try {
    const st = await voiceApi.fetchServerModelStatus()
    // 服务器当前激活 TinyASR 时，长按走流式识别（点击麦克风仍整段上传）
    streamTinyAsr = st.activeEngine === 'tinyasr'
    if (!st.installed && !streamTinyAsr) {
      return {
        ok: false,
        message: st.downloading
          ? '服务器语音模型正在下载，请稍候再试'
          : '服务器语音模型尚未下载，请管理员先到「设置 → 语音记账」下载模型，或改用云供应商',
      }
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : ''
    return { ok: false, message: message || '无法连接服务器检查语音模型状态' }
  }
  return { ok: true, mode: 'server', cloudConfigId: null, streamTinyAsr }
}

/**
 * 语音记账输入（Web）：浏览器录音 → 16kHz 单声道 WAV → 按所选模式转写（云供应商 / 服务器 ASR）
 * → 文本回填到 AI 输入框，用户确认后再发送走现有自然语言记账链路。
 *
 * 手势：输入框长按（pressStart / pressMove / pressEnd / pressCancel）：
 * 长按到时间开始录音，松手自动结束并上传识别，上滑超过阈值后松手取消。
 * 麦克风按钮仍可用 toggle 点击开始/结束（始终整段上传）。
 * 服务器激活 TinyASR 时，长按走 WebSocket 流式识别（实时文字显示在面板），松手直接定稿；
 * 流式失败/断线则保留录音并在松手后回退整段识别。
 */
export function useVoiceInput(opts: { onText: (text: string) => void }) {
  const [status, setStatus] = useState<VoiceInputStatus>('idle')
  const [elapsed, setElapsed] = useState(0)
  /** 录音中上滑已达到取消阈值 */
  const [cancelHint, setCancelHint] = useState(false)
  /** 流式识别实时文字（已定稿 + 未定稿） */
  const [liveText, setLiveText] = useState('')
  const [mode, setMode] = useState<VoiceMode>('server')
  const statusRef = useRef<VoiceInputStatus>('idle')
  const recordingRef = useRef<BrowserRecording | null>(null)
  const streamRef = useRef<TinyAsrStreamClient | null>(null)
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const startedAtRef = useRef(0)
  const pressActiveRef = useRef(false)
  const pressStartYRef = useRef(0)
  const cancelHintRef = useRef(false)
  const abortRef = useRef(false)
  const onTextRef = useRef(opts.onText)

  useEffect(() => {
    onTextRef.current = opts.onText
  }, [opts.onText])

  const updateStatus = useCallback((next: VoiceInputStatus) => {
    statusRef.current = next
    setStatus(next)
  }, [])

  const clearTick = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }, [])

  const resetCancelHint = useCallback(() => {
    if (!cancelHintRef.current) return
    cancelHintRef.current = false
    setCancelHint(false)
  }, [])

  const disposeStream = useCallback(() => {
    const stream = streamRef.current
    streamRef.current = null
    if (stream) {
      try { stream.cancel() } catch { /* ignore */ }
    }
    setLiveText('')
  }, [])

  /** 整段识别（云供应商 / 服务器 ASR）；失败/空结果统一提示 */
  const transcribeWhole = useCallback(async (samples: Float32Array) => {
    if (samples.length < 1600) {
      toast.error('说话时间太短，请再试一次')
      return
    }
    try {
      const wav = encodeWavPcm16(samples)
      const prefs = readVoicePrefs()
      let text = ''
      if (prefs.mode === 'cloud') {
        let configId = prefs.cloudConfigId
        if (!configId) {
          const listed = await voiceApi.listAsrConfigs().catch(() => [])
          configId = listed.find((c) => c.baseURL && c.model)?.id ?? null
        }
        if (!configId) throw new Error('请先在「设置 → 语音记账」选择云语音识别配置')
        const res = await voiceApi.transcribe(wav, 'cloud', configId)
        text = (res.text || '').trim()
      } else {
        const res = await voiceApi.transcribe(wav, 'server')
        text = (res.text || '').trim()
      }
      if (!text) {
        toast.error('没有识别到内容，请重试')
      } else {
        onTextRef.current(text)
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : ''
      toast.error(`识别失败：${message || '未知错误'}`)
    }
  }, [])

  /** 结束当前录音：cancelled=true 丢弃，否则停止并转写上传 */
  const finishRecording = useCallback(async (cancelled: boolean) => {
    const rec = recordingRef.current
    if (!rec) return
    recordingRef.current = null
    clearTick()
    setElapsed(0)
    const stream = streamRef.current
    streamRef.current = null
    if (cancelled) {
      try { stream?.cancel() } catch { /* ignore */ }
      rec.cancel()
      setLiveText('')
      updateStatus('idle')
      return
    }
    updateStatus('transcribing')
    if (stream) {
      // 流式识别：松手直接用流式最终文本定稿，不再二次整段识别
      let samples: Float32Array | null
      try {
        samples = await rec.stop()
      } catch {
        samples = null
      }
      try {
        const text = (await stream.finish()).trim()
        if (text) {
          setLiveText('')
          onTextRef.current(text)
          updateStatus('idle')
          return
        }
      } catch {
        // 流式失败/断线：保留录音，回退整段识别
      }
      setLiveText('')
      if (samples) {
        await transcribeWhole(samples)
      } else {
        toast.error('识别失败：录音已丢失，请重试')
      }
      updateStatus('idle')
      return
    }
    try {
      const samples = await rec.stop()
      await transcribeWhole(samples)
    } catch {
      toast.error('识别失败：录音处理异常')
    } finally {
      updateStatus('idle')
    }
  }, [clearTick, transcribeWhole, updateStatus])

  /** 准备并开始录音（校验模式 + 浏览器麦克风权限 + 启动采集）；fromPress 时若途中松手则放弃 */
  const beginPreparation = useCallback(async (fromPress: boolean) => {
    if (statusRef.current !== 'idle') return
    if (!getVoiceEnabledSnapshot()) return
    if (fromPress && !pressActiveRef.current) return
    abortRef.current = false
    updateStatus('preparing')
    setElapsed(0)
    setLiveText('')
    const abandon = () => {
      disposeStream()
      setElapsed(0)
      updateStatus('idle')
    }
    const shouldAbort = () => abortRef.current
      || (fromPress && (!pressActiveRef.current || cancelHintRef.current))
    try {
      const ready = await resolveModeReady()
      if (!ready.ok) {
        toast.error(ready.message)
        abandon()
        return
      }
      if (shouldAbort()) {
        abandon()
        return
      }
      setMode(ready.mode)
      // 长按 + 服务器 TinyASR：建立 WebSocket 流式会话，录音时边录边推 PCM
      if (fromPress && ready.streamTinyAsr && ready.mode === 'server') {
        const token = getAuthToken()
        if (token) {
          try {
            const client = new TinyAsrStreamClient({
              onPartial: (text) => setLiveText(text),
              onCommit: (text) => setLiveText(text),
            })
            client.connect(token)
            streamRef.current = client
          } catch {
            streamRef.current = null
          }
        }
      }
      const rec = await startBrowserRecording({
        onChunk: (samples) => {
          const stream = streamRef.current
          if (stream) {
            try { stream.pushPcm(samples) } catch { /* 单块发送失败不影响录音 */ }
          }
        },
      })
      if (shouldAbort()) {
        rec.cancel()
        abandon()
        return
      }
      recordingRef.current = rec
      startedAtRef.current = Date.now()
      setElapsed(0)
      updateStatus('recording')
      timerRef.current = setInterval(() => {
        const sec = Math.floor((Date.now() - startedAtRef.current) / 1000)
        setElapsed(sec)
        if (sec >= VOICE_MAX_RECORD_SECONDS) {
          // 达到上限自动结束并转写
          void finishRecording(false)
        }
      }, 1000)
    } catch (e) {
      const rec = recordingRef.current
      recordingRef.current = null
      if (rec) rec.cancel()
      disposeStream()
      clearTick()
      const message = e instanceof Error ? e.message : ''
      toast.error(message || '无法开始录音')
      abandon()
    }
  }, [clearTick, disposeStream, finishRecording, updateStatus])

  /** 麦克风按钮：点击开始 / 再点结束并上传（始终整段识别） */
  const toggle = useCallback(() => {
    if (statusRef.current === 'idle' && !getVoiceEnabledSnapshot()) return
    if (statusRef.current === 'recording') {
      void finishRecording(false)
    } else if (statusRef.current === 'idle') {
      void beginPreparation(false)
    }
  }, [beginPreparation, finishRecording])

  /**
   * 按住开始：delayMs 后进入语音（输入框长按默认 350ms；按麦克风按钮可传 0 立即开始）。
   * y 为按下时的屏幕纵坐标，用于判断上滑取消。
   */
  const pressStart = useCallback((y: number, delayMs: number = VOICE_LONG_PRESS_MS) => {
    if (statusRef.current !== 'idle') return
    if (!getVoiceEnabledSnapshot()) return
    if (longPressTimerRef.current) return
    pressActiveRef.current = true
    pressStartYRef.current = y
    cancelHintRef.current = false
    setCancelHint(false)
    if (delayMs <= 0) {
      void beginPreparation(true)
    } else {
      longPressTimerRef.current = setTimeout(() => {
        longPressTimerRef.current = null
        void beginPreparation(true)
      }, delayMs)
    }
  }, [beginPreparation])

  /** 鼠标/手指移动：长按未触发时大幅移动取消长按；录音/准备中上滑超过阈值标记为「松开取消」 */
  const pressMove = useCallback((y: number) => {
    if (!pressActiveRef.current) return
    const movedUp = pressStartYRef.current - y
    if (statusRef.current === 'idle') {
      if (longPressTimerRef.current && Math.abs(movedUp) > 12) {
        clearLongPress()
        pressActiveRef.current = false
      }
      return
    }
    if (statusRef.current === 'preparing' || statusRef.current === 'recording') {
      const cancel = movedUp >= VOICE_CANCEL_SLIDE_PX
      if (cancel !== cancelHintRef.current) {
        cancelHintRef.current = cancel
        setCancelHint(cancel)
      }
    }
  }, [clearLongPress])

  /** 松手：长按未触发视为普通点击；录音中按是否上滑决定上传或取消 */
  const pressEnd = useCallback(() => {
    if (!pressActiveRef.current) return
    pressActiveRef.current = false
    if (longPressTimerRef.current) {
      clearLongPress()
      resetCancelHint()
      return
    }
    const cancelled = cancelHintRef.current
    resetCancelHint()
    if (statusRef.current === 'recording') {
      void finishRecording(cancelled)
    }
    // preparing 阶段：beginPreparation 后续会因 pressActive=false 自动放弃；
    // 长按未触发/transcribing/idle：无操作
  }, [clearLongPress, finishRecording, resetCancelHint])

  /** 指针被系统打断（触摸取消/弹窗）：结束并丢弃 */
  const pressCancel = useCallback(() => {
    if (!pressActiveRef.current && statusRef.current !== 'recording' && statusRef.current !== 'preparing') return
    abortRef.current = true
    pressActiveRef.current = false
    clearLongPress()
    resetCancelHint()
    if (statusRef.current === 'recording') void finishRecording(true)
  }, [clearLongPress, finishRecording, resetCancelHint])

  /** 外部取消（如界面取消按钮）：录音中丢弃，准备中中止 */
  const cancel = useCallback(() => {
    abortRef.current = true
    pressActiveRef.current = false
    clearLongPress()
    resetCancelHint()
    if (statusRef.current === 'recording') {
      void finishRecording(true)
    } else if (statusRef.current === 'preparing') {
      disposeStream()
      setElapsed(0)
      updateStatus('idle')
    }
  }, [clearLongPress, disposeStream, finishRecording, resetCancelHint, updateStatus])

  /** 当前输入电平（0~1），未录音时为 0；供音量条动效实时读取 */
  const getLevel = useCallback(() => recordingRef.current?.getLevel() ?? 0, [])

  // 组件卸载（关闭聊天窗等）时停止录音并清理定时器
  useEffect(() => () => {
    clearTick()
    clearLongPress()
    pressActiveRef.current = false
    const rec = recordingRef.current
    recordingRef.current = null
    if (rec) rec.cancel()
    const stream = streamRef.current
    streamRef.current = null
    if (stream) {
      try { stream.cancel() } catch { /* ignore */ }
    }
  }, [clearTick, clearLongPress])

  return {
    status,
    elapsed,
    cancelHint,
    liveText,
    mode,
    modeLabel: VOICE_MODE_LABELS[mode],
    toggle,
    cancel,
    getLevel,
    pressStart,
    pressMove,
    pressEnd,
    pressCancel,
  }
}
