import { Platform } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { voiceApi } from './voice';
import { unloadLocalEngine } from './voice-local';
import { setSenseVoiceActivateHook } from './voice-engine-lock';
import TinyAsr, { type TinyAsrNativeModule } from '../../modules/tinyasr';
import {
  applyTinyAsrEvents,
  createTinyAsrTextState,
  currentTinyAsrText,
  floatToPcm16Base64,
  sortTinyAsrPackStatuses,
  type TinyAsrManifest,
  type TinyAsrPack,
  type TinyAsrSharedFile,
  type TinyAsrStreamEvent,
} from './tinyasr-protocol';

// App 本地 TinyASR：语言包下载（.tzf.gz → 校验 SHA-256 → 解压 .tzf）、单活加载/卸载、
// 本地语种识别（tinylid）、整段识别（tinyasr_file）与流式识别（tinyasr_session）。
// 原生实现见 mobile/modules/tinyasr（仅 Android 首期支持；iOS 返回不可用，由上层回退）。
// 与服务端共用同一份 TinyASR 清单（GET /api/voice/tinyasr/manifest）。

const MANIFEST_CACHE_KEY = 'homibook.voice.tinyasr.manifest.v1';
const ACTIVE_KEY = 'homibook.voice.tinyasr.active';
const DEFAULT_LANG_KEY = 'homibook.voice.tinyasr.defaultLang';
const DIR_SUB = 'voice-models/tinyasr/';
const DEFAULT_LANG_FALLBACK = 'zh';
const LID_MIN_PROBABILITY = 0.35;
const STREAM_FIRST_BUFFER_SAMPLES = Math.round(0.8 * 16000);
const STREAM_FIRST_BUFFER_TIMEOUT_MS = 1500;

export interface LocalTinyAsrPackStatus {
  id: string;
  name: string;
  languages: string[];
  fileName: string;
  bytes: number;
  downloaded: boolean;
  partialBytes: number;
}

export interface LocalTinyAsrSharedStatus {
  name: string;
  output: string;
  bytes: number;
  ready: boolean;
  partialBytes: number;
}

export interface LocalTinyAsrSnapshot {
  manifest: TinyAsrManifest | null;
  packs: LocalTinyAsrPackStatus[];
  sharedFiles: LocalTinyAsrSharedStatus[];
  installedPacks: string[];
  sharedReady: boolean;
  downloading: boolean;
  phase: 'idle' | 'downloading' | 'verifying' | 'paused' | 'error';
  currentPackId: string | null;
  currentFile: string | null;
  downloadedBytes: number;
  totalBytes: number;
  progress: number;
  error: string | null;
  loadedPackId: string | null;
  activePackId: string | null;
  activeLang: string | null;
  defaultLang: string;
  nativeAvailable: boolean;
}

interface ActiveState {
  packId: string;
  lang: string;
  loaded: boolean;
}

function nativeAvailable(): boolean {
  try {
    return Platform.OS === 'android' && !!TinyAsr && TinyAsr.isSupported();
  } catch {
    return false;
  }
}

export function isLocalTinyAsrAvailable(): boolean {
  return nativeAvailable();
}

let snapshot: LocalTinyAsrSnapshot = {
  manifest: null,
  packs: [],
  sharedFiles: [],
  installedPacks: [],
  sharedReady: false,
  downloading: false,
  phase: 'idle',
  currentPackId: null,
  currentFile: null,
  downloadedBytes: 0,
  totalBytes: 0,
  progress: 0,
  error: null,
  loadedPackId: null,
  activePackId: null,
  activeLang: null,
  defaultLang: DEFAULT_LANG_FALLBACK,
  nativeAvailable: false,
};

const listeners = new Set<() => void>();

function emit(patch: Partial<LocalTinyAsrSnapshot>): void {
  snapshot = { ...snapshot, ...patch, nativeAvailable: nativeAvailable() };
  const total = snapshot.totalBytes;
  snapshot.progress = total > 0 ? Math.min(1, snapshot.downloadedBytes / total) : 0;
  listeners.forEach((l) => {
    try { l(); } catch { /* ignore */ }
  });
}

export function subscribeLocalTinyAsr(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLocalTinyAsrSnapshot(): LocalTinyAsrSnapshot {
  return snapshot;
}

// ── 持久化：激活语言包 / 默认语言 ──

let activeState: ActiveState | null = null;
let defaultLangCache: string | null = null;

async function readActive(): Promise<ActiveState | null> {
  try {
    const raw = await AsyncStorage.getItem(ACTIVE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ActiveState> | null;
    if (!parsed?.packId) return null;
    return { packId: parsed.packId, lang: parsed.lang || '', loaded: parsed.loaded === true };
  } catch {
    return null;
  }
}

async function writeActive(state: ActiveState | null): Promise<void> {
  activeState = state;
  try {
    if (state) await AsyncStorage.setItem(ACTIVE_KEY, JSON.stringify(state));
    else await AsyncStorage.removeItem(ACTIVE_KEY);
  } catch { /* ignore */ }
}

export async function getLocalTinyAsrDefaultLang(): Promise<string> {
  if (defaultLangCache) return defaultLangCache;
  try {
    const raw = await AsyncStorage.getItem(DEFAULT_LANG_KEY);
    defaultLangCache = raw?.trim() || DEFAULT_LANG_FALLBACK;
  } catch {
    defaultLangCache = DEFAULT_LANG_FALLBACK;
  }
  return defaultLangCache;
}

export async function saveLocalTinyAsrDefaultLang(lang: string): Promise<void> {
  defaultLangCache = lang;
  await AsyncStorage.setItem(DEFAULT_LANG_KEY, lang);
  emit({ defaultLang: lang });
}

// ── 清单 ──

let manifestCache: TinyAsrManifest | null = null;

async function loadManifest(): Promise<TinyAsrManifest | null> {
  if (manifestCache) return manifestCache;
  try {
    const cached = await AsyncStorage.getItem(MANIFEST_CACHE_KEY);
    if (cached) {
      const parsed = JSON.parse(cached) as TinyAsrManifest;
      if (parsed?.packs?.length) manifestCache = parsed;
    }
  } catch { /* ignore */ }
  try {
    const fresh = await voiceApi.fetchTinyAsrManifest();
    if (fresh?.packs?.length) {
      manifestCache = fresh;
      await AsyncStorage.setItem(MANIFEST_CACHE_KEY, JSON.stringify(fresh)).catch(() => {});
    }
  } catch {
    // 离线时回退缓存清单
  }
  return manifestCache;
}

// ── 文件路径工具 ──

function dirUri(): string {
  return `${FileSystem.documentDirectory}${DIR_SUB}`;
}

/** 本地 TinyASR 模型目录绝对路径（去 file:// 前缀，原生侧 File(path) 使用） */
export function localTinyAsrDirPath(): string {
  return toNativePath(dirUri());
}

function toNativePath(uri: string): string {
  return decodeURIComponent(uri.replace(/^file:\/\//, ''));
}

function uriOf(name: string): string {
  return `${dirUri()}${name}`;
}

function markerUri(name: string): string {
  return `${uriOf(name)}.ok`;
}

async function fileSize(uri: string): Promise<number> {
  try {
    const info = await FileSystem.getInfoAsync(uri);
    if (info.exists && !info.isDirectory && typeof info.size === 'number') return info.size;
  } catch { /* ignore */ }
  return 0;
}

async function isMarkerReady(name: string): Promise<boolean> {
  return (await fileSize(markerUri(name))) > 0;
}

async function isSharedReady(f: TinyAsrSharedFile): Promise<boolean> {
  return (await isMarkerReady(f.output)) && (await fileSize(uriOf(f.output))) > 0;
}

async function isPackDownloaded(pack: TinyAsrPack): Promise<boolean> {
  const out = `${pack.id}.tzf`;
  return (await isMarkerReady(out)) && (await fileSize(uriOf(out))) > 0;
}

async function writeMarker(name: string): Promise<void> {
  await FileSystem.writeAsStringAsync(markerUri(name), String(Date.now())).catch(() => {});
}

// ── 状态扫描 ──

let refreshing: Promise<void> | null = null;

export async function refreshLocalTinyAsrState(): Promise<LocalTinyAsrSnapshot> {
  if (refreshing) {
    await refreshing;
    return snapshot;
  }
  refreshing = (async () => {
    if (!activeState) activeState = await readActive();
    const defaultLang = await getLocalTinyAsrDefaultLang();
    const manifest = await loadManifest();
    if (!manifest) {
      emit({
        defaultLang,
        activePackId: activeState?.packId ?? null,
        activeLang: activeState?.lang || null,
        loadedPackId,
        ...(snapshot.downloading || snapshot.phase === 'error' ? {} : { error: null }),
      });
      return;
    }
    const packs: LocalTinyAsrPackStatus[] = [];
    for (const pack of manifest.packs) {
      const downloaded = await isPackDownloaded(pack);
      const gzReady = await isMarkerReady(`${pack.id}.tzf`);
      const partial = downloaded || gzReady
        ? pack.file.bytes
        : Math.min(await fileSize(`${uriOf(pack.file.name)}.part`), pack.file.bytes);
      packs.push({
        id: pack.id,
        name: pack.name,
        languages: pack.languages,
        fileName: pack.file.name,
        bytes: pack.file.bytes,
        downloaded,
        partialBytes: partial,
      });
    }
    const sharedFiles: LocalTinyAsrSharedStatus[] = [];
    for (const f of manifest.sharedFiles) {
      const ready = await isSharedReady(f);
      const partial = ready
        ? f.bytes
        : Math.min(await fileSize(`${uriOf(f.name)}.part`), f.bytes);
      sharedFiles.push({ name: f.name, output: f.output, bytes: f.bytes, ready, partialBytes: partial });
    }
    const sortedPacks = sortTinyAsrPackStatuses(packs, manifest.packs);
    const installedPacks = sortedPacks.filter((p) => p.downloaded).map((p) => p.id);
    const sharedReady = sharedFiles.every((f) => f.ready);
    emit({
      manifest,
      packs: sortedPacks,
      sharedFiles,
      installedPacks,
      sharedReady,
      defaultLang,
      activePackId: activeState?.packId ?? null,
      activeLang: activeState?.lang || null,
      loadedPackId,
      ...(snapshot.downloading ? {} : { phase: snapshot.phase === 'error' ? 'error' : snapshot.phase === 'paused' ? 'paused' : 'idle' }),
    });
  })();
  try {
    await refreshing;
  } finally {
    refreshing = null;
  }
  return snapshot;
}

// ── 下载 / 停止 / 删除 ──

let downloadRun: Promise<void> | null = null;
let stopRequested = false;
let currentResumable: FileSystem.DownloadResumable | null = null;
let currentPauseData: string | undefined;
const resumeDataMap = new Map<string, string>();

function requireNative(): TinyAsrNativeModule {
  if (!TinyAsr || !nativeAvailable()) {
    throw new Error('当前安装包未包含本地 TinyASR 原生模块（仅 Android 安装包支持），请重新安装 App 或改用 SenseVoice / 服务器 ASR');
  }
  return TinyAsr;
}

async function sha256Of(filePath: string): Promise<string | null> {
  if (!TinyAsr || !nativeAvailable()) return null;
  try {
    return String(await TinyAsr.computeFileSha256(filePath)).toLowerCase();
  } catch {
    return null;
  }
}

/** 下载一个 .gz 文件 → 校验 SHA-256 → 解压为输出文件 → 写完成标记并删除 .gz */
async function downloadGzFile(
  file: { name: string; bytes: number; sha256: string; urls: string[] },
  outputName: string,
  completedBytes: number,
  totalBytes: number,
): Promise<boolean> {
  const native = requireNative();
  if (await isMarkerReady(outputName)) return true;
  const partUri = `${uriOf(file.name)}.part`;
  const partPath = toNativePath(partUri);
  const outPath = toNativePath(uriOf(outputName));

  let lastError: Error | null = null;
  for (const url of file.urls) {
    if (stopRequested) return false;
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
      const digest = await sha256Of(partPath);
      if (digest && digest !== file.sha256) {
        await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => {});
        resumeDataMap.delete(file.name);
        throw new Error(`校验失败（${file.name}）`);
      }
      if (stopRequested) return false;
      await FileSystem.makeDirectoryAsync(dirUri(), { intermediates: true }).catch(() => {});
      await native.gunzipFile(partPath, outPath);
      await writeMarker(outputName);
      // 解压成功后删除 .gz 分片节省空间（状态以标记文件为准）
      await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => {});
      resumeDataMap.delete(file.name);
      emit({ phase: 'downloading' });
      return true;
    } catch (err: any) {
      currentResumable = null;
      lastError = err instanceof Error ? err : new Error(String(err));
      if (stopRequested) return false;
      resumeDataMap.delete(file.name);
      await FileSystem.deleteAsync(partUri, { idempotent: true }).catch(() => {});
    }
  }
  throw lastError ?? new Error('所有下载源均不可用');
}

async function runDownload(packId: string): Promise<void> {
  emit({ downloading: true, phase: 'downloading', error: null, currentPackId: packId, currentFile: null, downloadedBytes: 0, totalBytes: 0 });
  try {
    const manifest = await loadManifest();
    if (!manifest) throw new Error('无法获取 TinyASR 语言包清单，请检查网络后重试');
    const pack = manifest.packs.find((p) => p.id === packId);
    if (!pack) throw new Error('未知的语言包');
    await FileSystem.makeDirectoryAsync(dirUri(), { intermediates: true }).catch(() => {});

    const pendingShared: TinyAsrSharedFile[] = [];
    for (const f of manifest.sharedFiles) {
      if (!(await isSharedReady(f))) pendingShared.push(f);
    }
    const needPack = !(await isPackDownloaded(pack));
    const totalBytes =
      pendingShared.reduce((sum, f) => sum + f.bytes, 0) + (needPack ? pack.file.bytes : 0);
    emit({ totalBytes, manifest });

    let completed = 0;
    for (const f of pendingShared) {
      if (stopRequested) break;
      emit({ currentFile: f.name });
      const ok = await downloadGzFile(f, f.output, completed, totalBytes);
      if (!ok) break;
      completed += f.bytes;
      emit({ downloadedBytes: completed });
      currentPauseData = undefined;
    }
    if (!stopRequested && needPack) {
      emit({ currentFile: pack.file.name });
      const ok = await downloadGzFile(pack.file, `${pack.id}.tzf`, completed, totalBytes);
      if (ok) {
        completed += pack.file.bytes;
        emit({ downloadedBytes: completed });
        currentPauseData = undefined;
      }
    }
    if (stopRequested) {
      emit({ downloading: false, phase: 'paused', currentPackId: null, currentFile: null });
    } else {
      emit({ downloading: false, phase: 'idle', currentPackId: null, currentFile: null, error: null });
      await refreshLocalTinyAsrState();
      // 若持久化的激活语言包就是刚下载的包，且上次处于加载状态，则自动恢复加载
      const active = await readActive();
      if (active?.loaded && active.packId === packId && isLocalTinyAsrAvailable()) {
        await loadLocalTinyAsrPack(packId, active.lang || undefined).catch(() => {});
      }
    }
  } catch (err: any) {
    emit({
      downloading: false,
      phase: stopRequested ? 'paused' : 'error',
      currentPackId: null,
      currentFile: null,
      error: stopRequested ? null : (err?.message || 'TinyASR 语言包下载失败'),
    });
  } finally {
    currentResumable = null;
    currentPauseData = undefined;
    downloadRun = null;
  }
}

/** 开始/继续下载本地 TinyASR 语言包（含公共文件 tinylid / silero_vad） */
export async function downloadLocalTinyAsrPack(packId: string): Promise<void> {
  if (downloadRun) return;
  stopRequested = false;
  emit({ error: null });
  downloadRun = runDownload(packId);
  await downloadRun;
}

/** 停止下载（暂停并保留分片，可继续下载） */
export async function stopLocalTinyAsrDownload(): Promise<void> {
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
    if (snapshot.currentFile) {
      await FileSystem.deleteAsync(`${uriOf(snapshot.currentFile)}.part`, { idempotent: true }).catch(() => {});
      resumeDataMap.delete(snapshot.currentFile);
    }
  }
  await downloadRun?.catch(() => {});
  emit({ downloading: false, phase: 'paused', currentPackId: null, currentFile: null });
}

/** 删除本地 TinyASR 语言包（如正在加载会先卸载） */
export async function deleteLocalTinyAsrPack(packId: string): Promise<void> {
  if (snapshot.currentPackId === packId && downloadRun) {
    await stopLocalTinyAsrDownload();
  }
  if (!activeState) activeState = await readActive();
  if (snapshot.loadedPackId === packId) {
    await unloadLocalTinyAsr();
  }
  const out = `${packId}.tzf`;
  await FileSystem.deleteAsync(uriOf(out), { idempotent: true }).catch(() => {});
  await FileSystem.deleteAsync(markerUri(out), { idempotent: true }).catch(() => {});
  await FileSystem.deleteAsync(`${uriOf(packId)}.tzf.gz.part`, { idempotent: true }).catch(() => {});
  await FileSystem.deleteAsync(`${uriOf(out)}.extracting`, { idempotent: true }).catch(() => {});
  if (activeState?.packId === packId) {
    await writeActive(null);
  }
  await refreshLocalTinyAsrState();
}

// ── 引擎加载 / 卸载（单活） ──

let loadedPackId: string | null = null;
let lidLoaded = false;

/** 加载本地 TinyASR 语言包（会先卸载本地 SenseVoice 与当前语言包） */
export async function loadLocalTinyAsrPack(packId: string, lang?: string): Promise<void> {
  const native = requireNative();
  const manifest = await loadManifest();
  const pack = manifest?.packs.find((p) => p.id === packId);
  if (!pack) throw new Error('未知的 TinyASR 语言包');
  await refreshLocalTinyAsrState();
  if (!snapshot.installedPacks.includes(packId)) {
    throw new Error('TinyASR 语言包尚未下载，请先到「设置 → 语音记账」下载');
  }
  if (!snapshot.sharedReady) {
    throw new Error('TinyASR 公共模型文件（tinylid / silero_vad）尚未就绪，请重新下载语言包');
  }
  // 单活：加载 TinyASR 前释放本地 SenseVoice
  await unloadLocalEngine();
  await native.loadPack(toNativePath(uriOf(`${packId}.tzf`)), toNativePath(uriOf('silero_vad.onnx')), 2);
  loadedPackId = packId;
  const prevLang = activeState?.packId === packId ? activeState.lang : '';
  const chosenLang = lang && pack.languages.includes(lang)
    ? lang
    : (prevLang && pack.languages.includes(prevLang) ? prevLang : pack.languages[0]);
  await writeActive({ packId, lang: chosenLang, loaded: true });
  emit({ loadedPackId: packId, activePackId: packId, activeLang: chosenLang });
}

/** 从内存卸载本地 TinyASR（不删除文件；保留「激活语言包」选择但标记为未加载） */
export async function unloadLocalTinyAsr(): Promise<void> {
  if (TinyAsr && nativeAvailable()) {
    try { await TinyAsr.unloadPack(); } catch { /* ignore */ }
  }
  loadedPackId = null;
  lidLoaded = false;
  if (!activeState) activeState = await readActive();
  if (activeState?.packId) {
    await writeActive({ packId: activeState.packId, lang: activeState.lang || '', loaded: false });
  }
  emit({ loadedPackId: null });
}

/** 应用启动后（开启语音记账时）在后台恢复上次加载的本地 TinyASR 语言包 */
export async function restoreLocalTinyAsrState(): Promise<void> {
  try {
    if (!activeState) activeState = await readActive();
    await getLocalTinyAsrDefaultLang();
    if (!activeState) {
      await refreshLocalTinyAsrState();
      return;
    }
    if (!activeState.loaded) {
      await refreshLocalTinyAsrState();
      return;
    }
    if (!isLocalTinyAsrAvailable()) {
      await writeActive({ ...activeState, loaded: false });
      await refreshLocalTinyAsrState();
      return;
    }
    await refreshLocalTinyAsrState();
    if (!snapshot.installedPacks.includes(activeState.packId) || !snapshot.sharedReady) {
      await writeActive({ ...activeState, loaded: false });
      return;
    }
    await loadLocalTinyAsrPack(activeState.packId, activeState.lang || undefined);
  } catch (err: any) {
    console.warn(`[voice] 恢复本地 TinyASR 加载状态失败: ${err?.message || err}`);
  }
}

// ── 语种识别 ──

function packOfLanguage(lang: string, packs: TinyAsrPack[]): TinyAsrPack | null {
  const exact = packs.find((p) => p.languages.includes(lang));
  if (exact) return exact;
  const base = lang.split('-')[0].toLowerCase();
  return packs.find((p) => p.languages.some((l) => l.split('-')[0].toLowerCase() === base)) ?? null;
}

async function ensureLidLoaded(): Promise<boolean> {
  if (!TinyAsr || !nativeAvailable()) return false;
  if (lidLoaded) return true;
  try {
    const ok = await TinyAsr.loadLid(
      toNativePath(uriOf('tinylid.bin')),
      toNativePath(uriOf('silero_vad.onnx')),
    );
    lidLoaded = !!ok;
    return lidLoaded;
  } catch {
    return false;
  }
}

/** 在已下载语言包范围内检测语种；无 tinylid / 低置信度回退默认语言（默认语言不在已下载包时回退第一个已下载包） */
async function detectLocalLanguage(samples: Float32Array): Promise<{ lang: string; packId: string }> {
  const manifest = await loadManifest();
  await refreshLocalTinyAsrState();
  const downloaded = new Set(snapshot.installedPacks);
  const packs = (manifest?.packs ?? []).filter((p) => downloaded.has(p.id));
  if (packs.length === 0) {
    throw new Error('TinyASR 语言包尚未下载，请先到「设置 → 语音记账」下载语言包');
  }
  const candidates = packs.flatMap((p) => p.languages);
  const def = await getLocalTinyAsrDefaultLang();
  const fallbackPack = packOfLanguage(def, packs) ?? packs[0];
  const fallbackLang = fallbackPack.languages.includes(def) ? def : fallbackPack.languages[0];

  const hasLid = snapshot.sharedReady && (await ensureLidLoaded());
  if (hasLid && samples.length >= 1600) {
    try {
      const res = await TinyAsr!.detectLang(floatToPcm16Base64(samples), candidates.join(','));
      if (res?.lang && res.p >= LID_MIN_PROBABILITY) {
        const matched = packOfLanguage(res.lang, packs);
        if (matched) {
          const lang = matched.languages.includes(res.lang)
            ? res.lang
            : (matched.languages.find((l) => l.split('-')[0] === res.lang.split('-')[0]) ?? matched.languages[0]);
          return { lang, packId: matched.id };
        }
      }
    } catch { /* 语种检测失败回退默认语言 */ }
  }
  return { lang: fallbackLang, packId: fallbackPack.id };
}

/** 用本地 TinyASR 整段识别（tinylid 判语种 → 自动加载匹配语言包 → tinyasr_file 全上下文识别） */
export async function transcribeLocalTinyAsr(samples: Float32Array): Promise<string> {
  const native = requireNative();
  if (samples.length < 1600) throw new Error('录音太短，请重试');
  const { lang, packId } = await detectLocalLanguage(samples);
  if (loadedPackId !== packId) {
    await loadLocalTinyAsrPack(packId, lang);
  } else if (activeState && activeState.lang !== lang) {
    await writeActive({ packId, lang, loaded: true });
    emit({ activeLang: lang });
  }
  const text = await native.transcribeFile(lang, floatToPcm16Base64(samples), 0);
  return (text || '').trim();
}

// ── 本地流式识别 ──

export interface LocalTinyAsrStreamOptions {
  onEvent?: (ev: TinyAsrStreamEvent) => void;
  onLang?: (lang: string) => void;
}

export interface LocalTinyAsrStreamHandle {
  push: (samples: Float32Array) => Promise<void>;
  finish: () => Promise<string>;
  cancel: () => Promise<void>;
}

/**
 * 本地 TinyASR 流式会话：首包缓冲约 0.8s 后判语种 → 加载/复用语言包 → 创建原生会话，
 * 之后边喂边输出 partial/commit；finish 输出 final。失败时由上层回退整段识别。
 */
export async function openLocalTinyAsrStream(opts: LocalTinyAsrStreamOptions = {}): Promise<LocalTinyAsrStreamHandle> {
  const native = requireNative();
  const chunks: Float32Array[] = [];
  let bufferedSamples = 0;
  const createdAt = Date.now();
  let started = false;
  let finished = false;
  let sessionId: string | null = null;
  let chain: Promise<void> = Promise.resolve();
  const state = createTinyAsrTextState();

  const emitPartial = () => {
    const text = currentTinyAsrText(state);
    if (text) {
      try { opts.onEvent?.({ type: 'partial', text }); } catch { /* ignore */ }
    }
  };

  const ensureStarted = async (force: boolean): Promise<void> => {
    if (started) return;
    if (!force) {
      const enough = bufferedSamples >= STREAM_FIRST_BUFFER_SAMPLES;
      const timedOut = Date.now() - createdAt >= STREAM_FIRST_BUFFER_TIMEOUT_MS;
      if (!enough && !timedOut) return;
    }
    const all = new Float32Array(bufferedSamples);
    let offset = 0;
    for (const c of chunks) {
      all.set(c, offset);
      offset += c.length;
    }
    chunks.length = 0;
    bufferedSamples = 0;

    const { lang, packId } = await detectLocalLanguage(all);
    if (loadedPackId !== packId) {
      await loadLocalTinyAsrPack(packId, lang);
    } else if (activeState && activeState.lang !== lang) {
      await writeActive({ packId, lang, loaded: true });
      emit({ activeLang: lang });
    }
    sessionId = await native.startStream(lang);
    started = true;
    try { opts.onLang?.(lang); } catch { /* ignore */ }
    if (all.length > 0) {
      const json = await native.pushStream(sessionId, floatToPcm16Base64(all));
      applyTinyAsrEvents(json, state);
      emitPartial();
    }
  };

  const push = (samples: Float32Array): Promise<void> => {
    const next = chain.then(async () => {
      if (finished) return;
      if (!started) {
        if (samples.length) {
          chunks.push(samples);
          bufferedSamples += samples.length;
        }
        await ensureStarted(false);
        return;
      }
      if (sessionId && samples.length) {
        const json = await native.pushStream(sessionId, floatToPcm16Base64(samples));
        applyTinyAsrEvents(json, state);
        emitPartial();
      }
    });
    chain = next.then(() => undefined, () => undefined);
    return next;
  };

  const finish = (): Promise<string> => {
    const next = chain.then(async () => {
      if (finished) return currentTinyAsrText(state).trim();
      try {
        await ensureStarted(true);
        let json = '[]';
        if (sessionId) {
          const id = sessionId;
          sessionId = null;
          json = await native.finishStream(id);
        }
        applyTinyAsrEvents(json, state);
        const text = currentTinyAsrText(state).trim();
        finished = true;
        try { opts.onEvent?.({ type: 'final', text }); } catch { /* ignore */ }
        return text;
      } catch (err) {
        finished = true;
        throw err;
      } finally {
        if (sessionId) {
          const id = sessionId;
          sessionId = null;
          await native.cancelStream(id).catch(() => {});
        }
      }
    });
    chain = next.then(() => undefined, () => undefined);
    return next;
  };

  const cancel = (): Promise<void> => {
    const next = chain.then(async () => {
      finished = true;
      if (sessionId) {
        const id = sessionId;
        sessionId = null;
        await native.cancelStream(id).catch(() => {});
      }
    });
    chain = next.then(() => undefined, () => undefined);
    return next;
  };

  return { push, finish, cancel };
}

// 单活协调：加载本地 SenseVoice 前先卸载本地 TinyASR（见 voice-engine-lock.ts）
setSenseVoiceActivateHook(async () => {
  if (loadedPackId) await unloadLocalTinyAsr();
});
