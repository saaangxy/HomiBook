import { Platform, TurboModuleRegistry } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { Paths, File as ExpoFile } from 'expo-file-system';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { voiceApi, type VoiceModelFile, type VoiceModelManifest, type VoiceModelStatus } from './voice';
import { runSenseVoiceActivateHook } from './voice-engine-lock';

// App 本地语音链路：PCM 录音（16kHz 单声道）→ WAV 编码 → 本地 SenseVoice 离线识别。
// 本地模型与服务端共用同一份 manifest（同文件/同大小/SHA-256），可断点续传/停止/卸载；
// 原生推理由 react-native-sherpa-onnx 提供（Android/iOS TurboModule，需 prebuild 重装 App）。

const MANIFEST_CACHE_KEY = 'homibook.voice.manifest.v1';
const LOCAL_MODEL_SUBDIR = 'voice-models/sensevoice/';
/** 本地只需要 SenseVoice 模型与词表（VAD 仅服务端使用） */
const LOCAL_FILE_NAMES = ['model.int8.onnx', 'tokens.txt'];
const MAX_RECORD_SECONDS = 60;

// ── 监听/快照（轻量外部 store，供 useSyncExternalStore 订阅） ──

let snapshot: VoiceModelStatus = {
  modelId: 'sensevoice-small-int8',
  displayName: 'SenseVoiceSmall INT8',
  description: '',
  engine: 'sherpa-onnx',
  license: '',
  installed: false,
  downloading: false,
  phase: 'idle',
  downloadedBytes: 0,
  totalBytes: 0,
  progress: 0,
  currentFile: null,
  error: null,
  files: [],
  updatedAt: null,
};
const listeners = new Set<() => void>();

function emit(patch: Partial<VoiceModelStatus>) {
  snapshot = { ...snapshot, ...patch };
  const total = snapshot.totalBytes;
  snapshot.progress = total > 0 ? Math.min(1, snapshot.downloadedBytes / total) : 0;
  listeners.forEach((l) => {
    try { l(); } catch { /* ignore */ }
  });
}

export function subscribeLocalVoiceModel(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLocalVoiceModelSnapshot(): VoiceModelStatus {
  return snapshot;
}

// ── 模型清单（后端/本地缓存） ──

let manifestCache: VoiceModelManifest | null = null;

async function loadManifest(): Promise<VoiceModelManifest | null> {
  if (manifestCache) return manifestCache;
  try {
    const cached = await AsyncStorage.getItem(MANIFEST_CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached) as VoiceModelManifest;
      if (parsed?.files?.length) manifestCache = parsed;
    }
  } catch { /* ignore */ }
  try {
    const fresh = await voiceApi.fetchModelManifest();
    if (fresh?.files?.length) {
      manifestCache = fresh;
      await AsyncStorage.setItem(MANIFEST_CACHE_KEY, JSON.stringify(fresh)).catch(() => {});
    }
  } catch {
    // 离线时回退缓存清单
  }
  return manifestCache;
}

function localFiles(manifest: VoiceModelManifest): VoiceModelFile[] {
  return manifest.files.filter((f) => LOCAL_FILE_NAMES.includes(f.name));
}

function localDirUri(): string {
  return `${FileSystem.documentDirectory}${LOCAL_MODEL_SUBDIR}`;
}

/** 本地模型目录的绝对文件路径（去掉 file:// 前缀，原生侧 File(path) 使用） */
export function localModelDirPath(): string {
  const uri = localDirUri();
  return decodeURIComponent(uri.replace(/^file:\/\//, ''));
}

function fileUriOf(name: string): string {
  return `${localDirUri()}${name}`;
}

async function fileSize(uri: string): Promise<number> {
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists && !info.isDirectory && typeof info.size === 'number') return info.size;
  } catch { /* ignore */ }
  return 0;
}

async function isFileReady(file: VoiceModelFile): Promise<boolean> {
  return (await fileSize(fileUriOf(file.name))) === file.bytes;
}

// ── 状态扫描 ──

let refreshing: Promise<void> | null = null;

export async function refreshLocalModelState(): Promise<VoiceModelStatus> {
  if (refreshing) return refreshing.then(() => snapshot);
  refreshing = (async () => {
    const manifest = await loadManifest();
    if (!manifest) {
      if (!snapshot.downloading && snapshot.phase !== 'error') {
        emit({ error: '无法获取语音模型清单，请检查网络后重试' });
      }
      return;
    }
    const files = localFiles(manifest);
    const statuses: VoiceModelStatus['files'] = [];
    let downloaded = 0;
    for (const f of files) {
      const ready = await isFileReady(f);
      const part = ready ? 0 : Math.min(await fileSize(`${fileUriOf(f.name)}.part`), f.bytes);
      const partialBytes = ready ? f.bytes : part;
      statuses.push({ name: f.name, bytes: f.bytes, ready, partialBytes });
      downloaded += partialBytes;
    }
    const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
    const installed = statuses.every((f) => f.ready);
    emit({
      ...(snapshot.downloading ? {} : { phase: installed && snapshot.phase !== 'error' ? 'idle' : snapshot.phase }),
      ...(snapshot.phase === 'error' || snapshot.downloading ? {} : { error: null }),
      modelId: manifest.id,
      displayName: manifest.displayName,
      description: manifest.description,
      engine: manifest.engine,
      license: manifest.license,
      installed,
      downloadedBytes: snapshot.downloading ? snapshot.downloadedBytes : downloaded,
      totalBytes,
      files: statuses,
    });
  })();
  try {
    await refreshing;
  } finally {
    refreshing = null;
  }
  return snapshot;
}

// ── 本地模型下载 / 停止 / 卸载 ──

let downloadRun: Promise<void> | null = null;
let stopRequested = false;
let currentResumable: FileSystem.DownloadResumable | null = null;
let currentPauseData: string | undefined;
const resumeDataMap = new Map<string, string>();

async function resolveNativeSherpa(): Promise<any | null> {
  try {
    return TurboModuleRegistry.get('SherpaOnnx') ?? null;
  } catch {
    return null;
  }
}

async function sha256Of(filePath: string): Promise<string | null> {
  const mod = await resolveNativeSherpa();
  if (!mod?.computeFileSha256) return null;
  try {
    return String(await mod.computeFileSha256(filePath)).toLowerCase();
  } catch {
    return null;
  }
}

async function downloadOneFile(
  file: VoiceModelFile,
  completedBytes: number,
  totalBytes: number,
): Promise<boolean> {
  const targetUri = fileUriOf(file.name);
  const partUri = `${targetUri}.part`;
  if (await isFileReady(file)) return true;

  let lastError: Error | null = null;
  for (const url of file.urls) {
    if (stopRequested) return false;
    // 没有可续传的 resumeData 时清掉上一次失败的残留分片，避免拼接坏文件
    if (!resumeDataMap.get(file.name) && (await fileSize(partUri)) > 0) {
      await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => {});
    }
    currentPauseData = resumeDataMap.get(file.name);
    const resumable = FileSystem.createDownloadResumable(
      url,
      partUri,
      {},
      (data) => {
        if (stopRequested) return;
        const written = Math.min(data.totalBytesWritten ?? 0, file.bytes);
        emit({ downloadedBytes: Math.min(totalBytes, completedBytes + written) });
      },
      currentPauseData,
    );
    currentResumable = resumable;
    try {
      const result = currentPauseData ? await resumable.resumeAsync() : await resumable.downloadAsync();
      currentResumable = null;
      if (stopRequested) return false;
      if (!result || result.status < 200 || result.status >= 300) {
        throw new Error(`下载失败（HTTP ${result?.status ?? '无响应'}）`);
      }
      const size = await fileSize(partUri);
      if (size !== file.bytes) throw new Error(`文件大小不符（${size}/${file.bytes}）`);

      emit({ phase: 'verifying', currentFile: file.name });
      const digest = await sha256Of(decodeURIComponent(partUri.replace(/^file:\/\//, '')));
      if (digest && digest !== file.sha256) {
        await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => {});
        resumeDataMap.delete(file.name);
        throw new Error(`校验失败（${file.name}）`);
      }
      if (stopRequested) return false;
      await FileSystem.moveAsync({ from: partUri, to: targetUri });
      resumeDataMap.delete(file.name);
      emit({ phase: 'downloading' });
      return true;
    } catch (err: any) {
      currentResumable = null;
      lastError = err instanceof Error ? err : new Error(String(err));
      if (stopRequested) return false;
      // 换下一个镜像重试（已下好的分片保留，下次由 resumeData 续传或清理重来）
      resumeDataMap.delete(file.name);
      await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => {});
    }
  }
  throw lastError ?? new Error('所有下载源均不可用');
}

async function runDownload(): Promise<void> {
  emit({ downloading: true, phase: 'downloading', error: null, currentFile: null });
  try {
    const manifest = await loadManifest();
    if (!manifest) throw new Error('无法获取语音模型清单，请检查网络后重试');
    const files = localFiles(manifest);
    const totalBytes = files.reduce((sum, f) => sum + f.bytes, 0);
    emit({ totalBytes, modelId: manifest.id, displayName: manifest.displayName, description: manifest.description });
    await FileSystem.makeDirectoryAsync(localDirUri(), { intermediates: true }).catch(() => {});

    let completed = 0;
    for (const file of files) {
      if (stopRequested) break;
      const ready = await isFileReady(file);
      if (ready) {
        completed += file.bytes;
        emit({ downloadedBytes: completed });
        continue;
      }
      emit({ currentFile: file.name });
      const ok = await downloadOneFile(file, completed, totalBytes);
      if (!ok) break;
      completed += file.bytes;
      emit({ downloadedBytes: completed });
      currentPauseData = undefined;
    }
    if (stopRequested) {
      emit({ downloading: false, phase: 'paused', currentFile: null });
    } else {
      await unloadLocalEngine();
      await refreshLocalModelState();
      emit({ downloading: false, phase: 'idle', currentFile: null, error: null });
    }
  } catch (err: any) {
    emit({
      downloading: false,
      phase: stopRequested ? 'paused' : 'error',
      currentFile: null,
      error: stopRequested ? null : (err?.message || '本地模型下载失败'),
    });
  } finally {
    currentResumable = null;
    currentPauseData = undefined;
    downloadRun = null;
  }
}

/** 开始/继续下载本地模型 */
export async function downloadLocalModel(): Promise<void> {
  if (downloadRun) return;
  stopRequested = false;
  emit({ error: null });
  downloadRun = runDownload();
  await downloadRun;
}

/** 停止本地模型下载（暂停并保留分片，可继续下载） */
export async function stopLocalModelDownload(): Promise<void> {
  stopRequested = true;
  try {
    if (currentResumable) {
      const state = await currentResumable.pauseAsync();
      if (state?.resumeData) {
        const fileName = (snapshot.currentFile || '').trim();
        if (fileName) resumeDataMap.set(fileName, state.resumeData);
      }
    }
  } catch {
    // 暂停失败：清掉分片，下次从头下载
    if (snapshot.currentFile) {
      await FileSystem.deleteAsync(`${fileUriOf(snapshot.currentFile)}.part`, { idempotent: true }).catch(() => {});
      resumeDataMap.delete(snapshot.currentFile);
    }
  }
  await downloadRun?.catch(() => {});
  emit({ downloading: false, phase: 'paused', currentFile: null });
}

/** 卸载本地模型：停止下载、释放识别引擎、清空模型目录 */
export async function uninstallLocalModel(): Promise<void> {
  await stopLocalModelDownload();
  await unloadLocalEngine();
  await FileSystem.deleteAsync(localDirUri(), { idempotent: true }).catch(() => {});
  resumeDataMap.clear();
  emit({ installed: false, downloadedBytes: 0, files: [], phase: 'idle', error: null, currentFile: null });
  await refreshLocalModelState();
}

// ── 本地识别引擎（懒加载 / 可释放） ──

interface LocalSttEngine {
  transcribeFile(path: string): Promise<{ text: string }>;
  destroy(): Promise<void>;
}
let sttEngine: LocalSttEngine | null = null;
let sttEngineKey = '';
let sttLoading: Promise<LocalSttEngine> | null = null;
let sttQueue: Promise<unknown> = Promise.resolve();

/** 释放本地 SenseVoice 引擎（单活：加载本地 TinyASR 前调用） */
export async function unloadLocalEngine(): Promise<void> {
  const engine = sttEngine;
  sttEngine = null;
  sttEngineKey = '';
  if (engine) {
    await engine.destroy().catch(() => {});
  }
}

async function ensureLocalEngine() {
  const key = localModelDirPath();
  if (sttEngine && sttEngineKey === key) return sttEngine;
  if (sttLoading) return sttLoading;
  sttLoading = (async () => {
    // 单活：加载本地 SenseVoice 前先卸载本地 TinyASR（由 tinyasr-local 注册的回调）
    await runSenseVoiceActivateHook();
    const nativeModule = await resolveNativeSherpa();
    if (!nativeModule) {
      throw new Error('当前安装包未包含本地语音识别原生模块，请重新安装 App 后再使用');
    }
    const { createSTT } = await import('react-native-sherpa-onnx/stt');
    const engine = await createSTT({
      modelPath: { type: 'file', path: key },
      modelType: 'sense_voice',
      preferInt8: true,
      numThreads: 2,
      modelOptions: { senseVoice: { language: 'auto', useItn: true } },
    });
    sttEngine = engine;
    sttEngineKey = key;
    return engine;
  })();
  try {
    return await sttLoading;
  } finally {
    sttLoading = null;
  }
}

/** 用本地 SenseVoice 识别 WAV 文件（16kHz 单声道）；单飞队列 */
export async function transcribeLocally(wavPath: string): Promise<string> {
  const run = async () => {
    const engine = await ensureLocalEngine();
    if (!engine) throw new Error('本地语音识别引擎不可用');
    const result = await engine.transcribeFile(wavPath);
    return (result?.text || '').trim();
  };
  const next = sttQueue.then(run, run);
  sttQueue = next.then(() => undefined, () => undefined);
  return next;
}

// ── 录音（原生 PCM 采集 16kHz 单声道） ──

export interface VoiceRecording {
  /** 停止并返回 16kHz 单声道浮点采样（[-1, 1]） */
  stop: () => Promise<Float32Array>;
  /** 取消录音并丢弃数据 */
  cancel: () => Promise<void>;
  /** 当前输入电平（0~1，实时 RMS，静音接近 0），用于音量条动效 */
  getLevel: () => number;
}

export function isVoiceSupportedPlatform(): boolean {
  return Platform.OS === 'android' || Platform.OS === 'ios';
}

/** 当前安装包是否包含 Sherpa 原生模块（本地识别与 PCM 采集所需；Expo Go 中为 false） */
export function hasNativeSherpaModule(): boolean {
  try {
    return !!TurboModuleRegistry.get('SherpaOnnx');
  } catch {
    return false;
  }
}

/** 线性插值重采样：仅在硬件实际采样率不是 16kHz 时兜底 */
function resampleLinear(input: Float32Array, fromRate: number, toRate: number): Float32Array {
  const ratio = fromRate / toRate;
  const length = Math.max(1, Math.floor(input.length / ratio));
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const pos = i * ratio;
    const i0 = Math.floor(pos);
    const frac = pos - i0;
    const a = input[i0] ?? 0;
    const b = input[Math.min(input.length - 1, i0 + 1)] ?? a;
    out[i] = a + (b - a) * frac;
  }
  return out;
}

/**
 * Expo Go 等没有 Sherpa 原生模块的环境：云供应商 / 服务器 ASR 只需要麦克风录音，
 * 改用 Expo 内置 expo-audio 的实时 PCM 流（ExpoAudio.AudioStream，16kHz 单声道 float32）。
 */
let cachedExpoAudioModule: any;
let cachedExpoAudioLib: any;
let expoAudioPermissionGranted = false;
let expoAudioModeConfigured = false;
let warmedExpoAudioStream = false;

/** 加载 ExpoAudio 模块/音频会话（幂等）；应用启动时可调用 preloadVoiceRuntime 预热 */
async function ensureExpoAudioModules(): Promise<any | null> {
  if (cachedExpoAudioModule === undefined) {
    try {
      const core = await import('expo-modules-core');
      cachedExpoAudioModule = core.requireNativeModule('ExpoAudio') ?? null;
    } catch {
      cachedExpoAudioModule = null;
    }
  }
  const AudioModule: any = cachedExpoAudioModule;
  if (!AudioModule?.AudioStream) return null;
  if (cachedExpoAudioLib === undefined) {
    try {
      cachedExpoAudioLib = await import('expo-audio');
    } catch {
      cachedExpoAudioLib = null;
    }
  }
  if (cachedExpoAudioLib && !expoAudioModeConfigured) {
    try {
      // 音频会话配置最多等 1.5s，异常/超时不阻塞录音
      await Promise.race([
        cachedExpoAudioLib.setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true }),
        new Promise((_, reject) => setTimeout(() => reject(new Error('setAudioMode timeout')), 1500)),
      ]);
      expoAudioModeConfigured = true;
    } catch { /* 音频会话配置失败不阻塞录音 */ }
  }
  return AudioModule;
}

/**
 * 应用启动时（开启语音记账时）预热语音采集：加载 ExpoAudio 模块、配置音频会话、
 * 预热原生 AudioStream 类与 Sherpa 音频模块，避免首次长按才做冷启动初始化导致等待/超时。
 */
export async function preloadVoiceRuntime(): Promise<void> {
  if (Platform.OS !== 'android' && Platform.OS !== 'ios') return;
  try {
    const AudioModule = await ensureExpoAudioModules();
    if (AudioModule && !warmedExpoAudioStream) {
      warmedExpoAudioStream = true;
      try {
        const stream = new AudioModule.AudioStream({ sampleRate: 16000, channels: 1, encoding: 'float32' });
        try { stream.release?.(); } catch { /* ignore */ }
      } catch { /* 预热失败不影响正常录音 */ }
    }
    if (hasNativeSherpaModule()) {
      try { await import('react-native-sherpa-onnx/audio'); } catch { /* ignore */ }
    }
  } catch { /* 预加载失败不影响正常使用 */ }
}

async function startExpoPcmRecording(onChunk?: (samples: Float32Array) => void): Promise<VoiceRecording> {
  const AudioModule: any = await ensureExpoAudioModules();
  if (!AudioModule?.AudioStream) {
    throw new Error('当前安装包未包含可用的语音采集模块，请更新 Expo Go 或重新安装 App 后再使用');
  }
  // 权限：Android 已由 PermissionsAndroid 处理，避免 ExpoAudio 权限请求在部分环境挂起；iOS 才走系统权限请求
  if (Platform.OS !== 'android' && !expoAudioPermissionGranted) {
    try {
      const perm = await AudioModule.requestRecordingPermissionsAsync?.();
      if (perm && perm.granted === false) throw new Error('需要麦克风权限才能语音记账');
      expoAudioPermissionGranted = true;
    } catch (e: any) {
      if (e?.message === '需要麦克风权限才能语音记账') throw e;
    }
  }

  const stream = new AudioModule.AudioStream({ sampleRate: 16000, channels: 1, encoding: 'float32' });
  const chunks: Float32Array[] = [];
  let total = 0;
  let actualRate = 16000;
  let rateFixed = false;
  let failure: string | null = null;
  /** 实时电平（0~1）：快起慢落的平滑 RMS，驱动音量条动效 */
  let level = 0;
  let stopped = false;

  const pushSamples = (samples: Float32Array) => {
    if (!samples.length) return;
    if (total + samples.length > 16000 * (MAX_RECORD_SECONDS + 1)) return; // 超长兜底，前端会先自动停止
    chunks.push(samples);
    total += samples.length;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const target = Math.min(1, Math.sqrt(sum / samples.length) * 5);
    level = target > level ? level + (target - level) * 0.6 : level + (target - level) * 0.25;
    try { onChunk?.(samples); } catch { /* 流式回调异常不影响录音 */ }
  };

  const onBuffer = (buf: any) => {
    try {
      if (!rateFixed && buf?.sampleRate) {
        // 优先按实际采样率记录：若硬件给的不是 16k，stop 时统一重采样
        actualRate = Number(buf.sampleRate) || 16000;
        rateFixed = true;
      }
      if (!buf?.data) return;
      const raw = new Float32Array(buf.data as ArrayBuffer);
      const channels = Math.max(1, Number(buf.channels) || 1);
      if (channels === 1) {
        pushSamples(raw);
        return;
      }
      const mono = new Float32Array(Math.floor(raw.length / channels));
      for (let i = 0; i < mono.length; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) sum += raw[i * channels + c] || 0;
        mono[i] = sum / channels;
      }
      pushSamples(mono);
    } catch { /* 忽略单个缓冲异常 */ }
  };

  const bufferSub = stream.addListener('audioStreamBuffer', onBuffer);
  const statusSub = stream.addListener('audioStreamStatus', (s: any) => {
    if (s?.error) failure = String(s.error);
  });
  try {
    // 原生 AudioStream.start() 内部同步启动 AudioRecord；不要等待它返回的 Promise，
    // 避免部分环境 Promise 迟迟不 settle 导致长按一直停在准备中/超时。
    const startResult: any = stream.start();
    if (startResult && typeof startResult.catch === 'function') {
      startResult.catch((err: any) => {
        failure = String(err?.message || err || '录音启动失败');
      });
    }
  } catch (err: any) {
    bufferSub?.remove?.();
    statusSub?.remove?.();
    try { stream.stop?.(); } catch { /* ignore */ }
    const msg = String(err?.message || err || '');
    if (/permission/i.test(msg)) throw new Error('需要麦克风权限才能语音记账');
    throw new Error(`无法开始录音：${msg || '未知错误'}`);
  }
  const cleanup = () => {
    if (stopped) return;
    stopped = true;
    bufferSub?.remove?.();
    statusSub?.remove?.();
    try { stream.stop?.(); } catch { /* ignore */ }
    try { stream.release?.(); } catch { /* ignore */ }
  };
  return {
    stop: async () => {
      cleanup();
      if (failure && total === 0) throw new Error(`录音失败：${failure}`);
      let out: Float32Array = new Float32Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
      }
      if (actualRate !== 16000) out = resampleLinear(out, actualRate, 16000);
      return out;
    },
    cancel: async () => {
      cleanup();
    },
    getLevel: () => level,
  };
}

/** 开始录音；有 Sherpa 原生模块时用其 PCM 采集，否则（Expo Go）用 expo-audio 实时 PCM 流 */
export async function startVoiceRecording(opts?: { onChunk?: (samples: Float32Array) => void }): Promise<VoiceRecording> {
  const nativeModule = await resolveNativeSherpa();
  if (!nativeModule) return startExpoPcmRecording(opts?.onChunk);
  const { createPcmLiveStream } = await import('react-native-sherpa-onnx/audio');
  const stream = createPcmLiveStream({ sampleRate: 16000, channelCount: 1 });
  const chunks: Float32Array[] = [];
  let total = 0;
  let failure: string | null = null;
  /** 实时电平（0~1）：快起慢落的平滑 RMS，驱动音量条动效 */
  let level = 0;
  const unsubData = stream.onData((samples) => {
    if (!samples?.length) return;
    if (total + samples.length > 16000 * (MAX_RECORD_SECONDS + 1)) return; // 超长兜底，前端会先自动停止
    chunks.push(samples);
    total += samples.length;
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const target = Math.min(1, Math.sqrt(sum / samples.length) * 5);
    level = target > level ? level + (target - level) * 0.6 : level + (target - level) * 0.25;
    try { opts?.onChunk?.(samples); } catch { /* 流式回调异常不影响录音 */ }
  });
  const unsubError = stream.onError((msg) => { failure = msg || '录音失败'; });
  try {
    await stream.start();
  } catch (err: any) {
    unsubData();
    unsubError();
    const msg = String(err?.message || err || '');
    if (/permission/i.test(msg)) throw new Error('需要麦克风权限才能语音记账');
    throw new Error(`无法开始录音：${msg || '未知错误'}`);
  }
  const cleanup = () => { unsubData(); unsubError(); };
  return {
    stop: async () => {
      await stream.stop().catch(() => {});
      cleanup();
      if (failure && total === 0) throw new Error(`录音失败：${failure}`);
      const out = new Float32Array(total);
      let offset = 0;
      for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
      }
      return out;
    },
    cancel: async () => {
      await stream.stop().catch(() => {});
      cleanup();
    },
    getLevel: () => level,
  };
}

/** 把 16kHz 单声道浮点采样编码为 WAV 文件（PCM16），返回 file:// uri 与无协议路径 */
export function writeWavFile(samples: Float32Array): { uri: string; path: string } {
  const sampleRate = 16000;
  const dataSize = samples.length * 2;
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i++) bytes[offset + i] = text.charCodeAt(i);
  };
  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, 'data');
  view.setUint32(40, dataSize, true);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, Math.round(v * 32767), true);
  }
  const file = new ExpoFile(Paths.cache, `voice-${Date.now()}.wav`);
  try {
    if (file.exists) file.delete();
  } catch { /* ignore */ }
  file.create({ intermediates: true, overwrite: true });
  file.write(bytes);
  const uri = file.uri;
  return { uri, path: decodeURIComponent(uri.replace(/^file:\/\//, '')) };
}

/** 删除临时录音文件（忽略错误） */
export function deleteWavFile(uri: string | null | undefined): void {
  if (!uri) return;
  try {
    const file = new ExpoFile(uri);
    if (file.exists) file.delete();
  } catch { /* ignore */ }
}

export const VOICE_MAX_RECORD_SECONDS = MAX_RECORD_SECONDS;
export const VOICE_SAMPLE_RATE = 16000;
