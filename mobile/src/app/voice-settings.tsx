import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ActivityIndicator, Pressable, Switch, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CheckCircle2, ChevronLeft, Cloud, HardDrive, Pencil, Plus, Server, Smartphone, Trash2, TriangleAlert } from 'lucide-react-native';
import { useTheme, alpha, haptics } from '@/theme';
import { useAuth } from '@/stores/auth';
import { Screen } from '@/components/Screen';
import { Card } from '@/components/ui/Card';
import { Text } from '@/components/ui/Text';
import { FadeInView } from '@/components/FadeInView';
import { ConfirmProvider, useConfirm } from '@/components/chrome/ConfirmSheet';
import { showToast } from '@/components/chrome/Toast';
import { Btn, ErrorText, LabeledInput } from '@/components/settings/shared';
import {
  LOCAL_VOICE_MODEL_LABELS,
  VOICE_MODE_LABELS,
  readVoicePrefs,
  refreshVoiceEnabled,
  saveCloudConfigId,
  saveLocalVoiceModel,
  saveVoiceEnabled,
  saveVoiceMode,
  voiceApi,
  type LocalVoiceModelType,
  type TinyAsrPackStatus,
  type TinyAsrServerStatus,
  type VoiceAsrConfig,
  type VoiceMode,
  type VoiceModelStatus,
} from '@/services/voice';
import { useVoiceEnabled } from '@/hooks/useVoiceEnabled';
import {
  downloadLocalModel,
  getLocalVoiceModelSnapshot,
  refreshLocalModelState,
  stopLocalModelDownload,
  subscribeLocalVoiceModel,
  uninstallLocalModel,
} from '@/services/voice-local';
import {
  deleteLocalTinyAsrPack,
  downloadLocalTinyAsrPack,
  getLocalTinyAsrSnapshot,
  isLocalTinyAsrAvailable,
  loadLocalTinyAsrPack,
  refreshLocalTinyAsrState,
  saveLocalTinyAsrDefaultLang,
  stopLocalTinyAsrDownload,
  subscribeLocalTinyAsr,
  unloadLocalTinyAsr,
} from '@/services/tinyasr-local';

/** 两种离线识别引擎的特性说明 */
const ENGINE_FEATURES: Record<'tinyasr' | 'sensevoice', string> = {
  tinyasr: '支持流式 · 占用资源少 · 效果较差',
  sensevoice: '不支持流式 · 占用资源多 · 效果较好',
};

// 语音记账设置页：识别方式（云供应商 / 服务器 ASR / App 本地 ASR）、云 ASR 配置（可公开）、
// 服务器与本地离线模型（下载 / 停止 / 加载·卸载内存 / 删除文件）。模型与配置就绪后，AI 助手输入框的麦克风才可用。

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

const MODE_META: Record<VoiceMode, { label: string; desc: string; Icon: typeof Cloud }> = {
  cloud: { label: VOICE_MODE_LABELS.cloud, desc: '配置云识别接口（可公开共享）', Icon: Cloud },
  server: { label: VOICE_MODE_LABELS.server, desc: '服务器离线识别，全站共享', Icon: Server },
  local: { label: VOICE_MODE_LABELS.local, desc: '手机离线识别（Android / iOS）', Icon: Smartphone },
};

/** 语言包默认折叠：已下载全部显示，未下载按排序展示前几个 */
const COLLAPSED_UNDOWNLOADED_COUNT = 5;
function collapseTinyPacks<T extends { downloaded: boolean }>(packs: T[], showAll: boolean): T[] {
  if (showAll) return packs;
  let rest = 0;
  return packs.filter((p) => p.downloaded || rest++ < COLLAPSED_UNDOWNLOADED_COUNT);
}

function serverPhaseLabel(st: VoiceModelStatus | null): string {
  if (!st) return '未下载';
  if (st.installed) return st.loaded ? '已加载' : '已下载';
  if (st.downloading) return '下载中';
  if (st.phase === 'verifying') return '校验中';
  if (st.phase === 'paused') return '已停止';
  if (st.phase === 'error') return '下载失败';
  return '未下载';
}

function StatusChip({ ok, pending, text }: { ok: boolean; pending?: boolean; text: string }) {
  const { colors } = useTheme();
  const color = ok ? colors.primary : pending ? colors.transfer : colors.mutedForeground;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: alpha(color, 0.12) }}>
      {ok ? <CheckCircle2 size={11} color={color} /> : <TriangleAlert size={11} color={color} />}
      <Text style={{ fontSize: 10.5, fontWeight: '600', color }}>{text}</Text>
    </View>
  );
}

function ProgressBar({ progress }: { progress: number }) {
  const { colors } = useTheme();
  const pct = Math.max(0, Math.min(1, progress));
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.muted, overflow: 'hidden' }}>
      <View style={{ height: 8, width: `${Math.round(pct * 100)}%`, borderRadius: 4, backgroundColor: colors.primary }} />
    </View>
  );
}

export default function VoiceSettingsScreen() {
  return (
    <ConfirmProvider>
      <VoiceSettingsContent />
    </ConfirmProvider>
  );
}

function VoiceSettingsContent() {
  const { colors } = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const confirm = useConfirm();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const voiceEnabled = useVoiceEnabled();

  const [mode, setMode] = useState<VoiceMode>('server');
  const [cloudConfigId, setCloudConfigId] = useState<string | null>(null);
  const [prefsLoaded, setPrefsLoaded] = useState(false);

  // 云 ASR 配置
  const [configs, setConfigs] = useState<VoiceAsrConfig[]>([]);
  const [configsLoading, setConfigsLoading] = useState(false);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<VoiceAsrConfig | null>(null);
  const [form, setForm] = useState({ name: '', baseURL: '', model: '', apiKey: '', shared: false });
  const [formErrors, setFormErrors] = useState<Record<string, string>>({});
  const [formSaving, setFormSaving] = useState(false);

  // 服务器模型
  const [serverStatus, setServerStatus] = useState<VoiceModelStatus | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  // 本地模型（外部 store 订阅）
  const localModelStatus = useSyncExternalStore(subscribeLocalVoiceModel, getLocalVoiceModelSnapshot, getLocalVoiceModelSnapshot);
  const [localBusy, setLocalBusy] = useState(false);
  /** 本地识别引擎选择（SenseVoice / TinyASR，默认 SenseVoice） */
  const [localModel, setLocalModel] = useState<LocalVoiceModelType>('sensevoice');

  // 服务器 TinyASR（外部状态轮询）
  const [tinyServer, setTinyServer] = useState<TinyAsrServerStatus | null>(null);
  const [tinyServerBusy, setTinyServerBusy] = useState(false);
  // 本地 TinyASR（外部 store 订阅）
  const localTiny = useSyncExternalStore(subscribeLocalTinyAsr, getLocalTinyAsrSnapshot, getLocalTinyAsrSnapshot);
  const [localTinyBusy, setLocalTinyBusy] = useState(false);
  const localTinyAvailable = isLocalTinyAsrAvailable();
  /** 语言包列表是否展开全部（默认只显示已下载 + 排序靠前的几个） */
  const [showAllPacks, setShowAllPacks] = useState(false);

  const aliveRef = useRef(true);
  const serverStatusErrRef = useRef(false);
  const tinyServerStatusErrRef = useRef(false);
  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const loadConfigs = useCallback(async () => {
    setConfigsLoading(true);
    try {
      const list = await voiceApi.listAsrConfigs();
      if (!aliveRef.current) return;
      setConfigs(list);
      setCloudConfigId((prev) => {
        if (prev && list.some((c) => c.id === prev)) return prev;
        const first = list.find((c) => c.baseURL && c.model) ?? list[0] ?? null;
        if (first) saveCloudConfigId(first.id).catch(() => {});
        return first ? first.id : null;
      });
    } catch (e: any) {
      showToast(`加载云语音识别配置失败: ${e?.message ?? '未知错误'}`);
    } finally {
      if (aliveRef.current) setConfigsLoading(false);
    }
  }, []);

  const loadServerStatus = useCallback(async () => {
    try {
      const st = await voiceApi.fetchServerModelStatus();
      if (!aliveRef.current) return;
      setServerStatus(st);
      serverStatusErrRef.current = false;
    } catch (e: any) {
      if (aliveRef.current && !serverStatusErrRef.current) {
        serverStatusErrRef.current = true;
        showToast(e?.message ?? '读取服务器模型状态失败');
      }
    }
  }, []);

  const loadTinyServerStatus = useCallback(async () => {
    try {
      const st = await voiceApi.fetchTinyAsrStatus();
      if (!aliveRef.current) return;
      setTinyServer(st);
      tinyServerStatusErrRef.current = false;
    } catch (e: any) {
      if (aliveRef.current && !tinyServerStatusErrRef.current) {
        tinyServerStatusErrRef.current = true;
        showToast(e?.message ?? '读取服务器 TinyASR 状态失败');
      }
    }
  }, []);

  // 初始化：读取偏好、配置、服务器状态、本地模型状态
  useEffect(() => {
    void (async () => {
      const prefs = await readVoicePrefs();
      await refreshVoiceEnabled();
      if (!aliveRef.current) return;
      setMode(prefs.mode);
      setCloudConfigId(prefs.cloudConfigId);
      setLocalModel(prefs.localModel);
      setPrefsLoaded(true);
    })();
    // 延后一帧触发拉取，避免在 effect 体内同步 setState（react-hooks/set-state-in-effect）
    const timer = setTimeout(() => {
      void loadConfigs();
      void loadServerStatus();
      void loadTinyServerStatus();
      void refreshLocalModelState();
      void refreshLocalTinyAsrState();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadConfigs, loadServerStatus, loadTinyServerStatus]);

  // 服务器模型下载中：轮询进度
  useEffect(() => {
    if (!serverStatus?.downloading) return;
    const timer = setInterval(() => { void loadServerStatus(); }, 1000);
    return () => clearInterval(timer);
  }, [serverStatus?.downloading, loadServerStatus]);

  // TinyASR 语言包下载中：轮询进度（同时刷新 SenseVoice 激活状态）
  useEffect(() => {
    if (!tinyServer?.downloading) return;
    const timer = setInterval(() => {
      void loadTinyServerStatus();
      void loadServerStatus();
    }, 1000);
    return () => clearInterval(timer);
  }, [tinyServer?.downloading, loadTinyServerStatus, loadServerStatus]);

  const toggleEnabled = async (next: boolean) => {
    haptics.tap();
    try {
      await saveVoiceEnabled(next);
      showToast(next ? '已启用语音记账' : '已关闭语音记账');
    } catch {
      showToast('保存失败，请重试');
    }
  };

  const selectMode = async (m: VoiceMode) => {
    if (m === mode) return;
    haptics.tap();
    try {
      // 先落盘再更新界面，保存失败时不会出现「看似已切换、重进又变回原样」
      await saveVoiceMode(m);
      setMode(m);
      showToast(`已切换为${VOICE_MODE_LABELS[m]}`);
    } catch {
      showToast('识别方式保存失败，请重试');
    }
  };

  const selectCloudConfig = async (c: VoiceAsrConfig) => {
    haptics.tap();
    setCloudConfigId(c.id);
    await saveCloudConfigId(c.id);
  };

  // ── 云 ASR 配置 CRUD ──
  const openAdd = () => {
    setEditing(null);
    setForm({ name: '', baseURL: '', model: '', apiKey: '', shared: false });
    setFormErrors({});
    setFormOpen(true);
  };

  const openEdit = (c: VoiceAsrConfig) => {
    setEditing(c);
    setForm({ name: c.name, baseURL: c.baseURL, model: c.model, apiKey: '', shared: c.shared });
    setFormErrors({});
    setFormOpen(true);
  };

  const submitConfig = async () => {
    if (formSaving) return;
    const baseURL = form.baseURL.trim();
    const model = form.model.trim();
    const errs: Record<string, string> = {};
    if (!baseURL || !/^https?:\/\//i.test(baseURL)) errs.baseURL = '请填写 http/https 开头的接口地址';
    if (!model) errs.model = '请填写模型名称';
    if (Object.keys(errs).length > 0) {
      setFormErrors(errs);
      return;
    }
    setFormErrors({});
    setFormSaving(true);
    try {
      if (editing) {
        const updated = await voiceApi.updateAsrConfig(editing.id, {
          name: form.name.trim() || undefined,
          baseURL,
          model,
          ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
          shared: form.shared,
        });
        setConfigs((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        showToast('配置已更新');
      } else {
        const created = await voiceApi.createAsrConfig({
          name: form.name.trim() || undefined,
          baseURL,
          model,
          apiKey: form.apiKey.trim() || undefined,
          shared: form.shared,
        });
        setConfigs((prev) => [...prev, created]);
        if (!cloudConfigId) {
          setCloudConfigId(created.id);
          await saveCloudConfigId(created.id);
        }
        showToast('配置已创建');
      }
      setFormOpen(false);
      setEditing(null);
      setFormErrors({});
    } catch (e: any) {
      showToast(e?.message ?? '保存失败');
    } finally {
      setFormSaving(false);
    }
  };

  const confirmDeleteConfig = (c: VoiceAsrConfig) => {
    confirm({
      title: '删除云语音识别配置',
      message: `确定要删除「${c.name || c.model}」吗？使用该配置的其他账号将需要重新选择。`,
      holdToConfirm: true,
      onConfirm: async () => {
        try {
          await voiceApi.deleteAsrConfig(c.id);
          setConfigs((prev) => {
            const next = prev.filter((x) => x.id !== c.id);
            if (cloudConfigId === c.id) {
              const fallback = next.find((x) => x.baseURL && x.model) ?? next[0] ?? null;
              setCloudConfigId(fallback ? fallback.id : null);
              saveCloudConfigId(fallback ? fallback.id : null).catch(() => {});
            }
            return next;
          });
          showToast('配置已删除');
        } catch (e: any) {
          showToast(`删除失败: ${e?.message ?? '未知错误'}`);
        }
      },
    });
  };

  // ── 服务器模型操作 ──
  const runServerAction = async (fn: () => Promise<VoiceModelStatus>, okMsg?: string) => {
    if (serverBusy) return;
    setServerBusy(true);
    try {
      const st = await fn();
      if (aliveRef.current) setServerStatus(st);
      if (okMsg) showToast(okMsg);
    } catch (e: any) {
      const msg = e?.message ?? '操作失败';
      showToast(msg);
    } finally {
      if (aliveRef.current) setServerBusy(false);
    }
  };

  const confirmDeleteServer = () => {
    confirm({
      title: '删除服务器语音模型文件',
      message: '将停止下载并删除服务器上的离线模型文件（约 230MB），所有使用「服务器 ASR」的用户都需要重新下载后才能识别。',
      holdToConfirm: true,
      onConfirm: async () => {
        await runServerAction(() => voiceApi.uninstallServerModel(), '服务器模型文件已删除');
      },
    });
  };

  // ── 本地模型操作 ──
  const startLocalDownload = () => {
    haptics.tap();
    setLocalBusy(true);
    void downloadLocalModel()
      .then(() => {
        if (aliveRef.current) {
          const snap = getLocalVoiceModelSnapshot();
          if (snap.phase === 'error') showToast(snap.error || '本地模型下载失败');
          else if (snap.installed) showToast('本地语音模型已就绪');
        }
      })
      .finally(() => { if (aliveRef.current) setLocalBusy(false); });
  };

  const stopLocalDownload = () => {
    haptics.tap();
    void stopLocalModelDownload();
  };

  const confirmUninstallLocal = () => {
    confirm({
      title: '删除本地语音模型文件',
      message: '将删除手机上的离线语音模型（约 230MB），需要重新下载才能使用「App 本地 ASR」。',
      holdToConfirm: true,
      onConfirm: async () => {
        await uninstallLocalModel();
        showToast('本地模型文件已删除');
      },
    });
  };

  const selectLocalModel = async (m: LocalVoiceModelType) => {
    if (m === localModel) return;
    haptics.tap();
    try {
      await saveLocalVoiceModel(m);
      setLocalModel(m);
      showToast(`已切换本地识别引擎为 ${LOCAL_VOICE_MODEL_LABELS[m]}`);
    } catch {
      showToast('识别引擎保存失败，请重试');
    }
  };

  // ── 服务器 TinyASR 操作 ──
  const runTinyServerAction = async (fn: () => Promise<TinyAsrServerStatus>, okMsg?: string) => {
    if (tinyServerBusy) return;
    setTinyServerBusy(true);
    try {
      const st = await fn();
      if (aliveRef.current) setTinyServer(st);
      void loadServerStatus();
      if (okMsg) showToast(okMsg);
    } catch (e: any) {
      const msg = e?.message ?? '操作失败';
      showToast(msg);
    } finally {
      if (aliveRef.current) setTinyServerBusy(false);
    }
  };

  const confirmDeleteTinyServerPack = (pack: TinyAsrPackStatus) => {
    confirm({
      title: '删除 TinyASR 语言包',
      message: `将删除服务器上的语言包「${pack.name}」（${formatBytes(pack.bytes)}）；如正在加载会先卸载，删除后需重新下载。`,
      holdToConfirm: true,
      onConfirm: async () => {
        await runTinyServerAction(() => voiceApi.deleteTinyAsrPack(pack.id), `已删除语言包「${pack.name}」`);
      },
    });
  };

  const changeTinyServerDefaultLang = async (lang: string) => {
    if (!lang || tinyServerBusy) return;
    setTinyServerBusy(true);
    try {
      await voiceApi.saveTinyAsrDefaultLang(lang);
      showToast('默认语言已保存');
      await loadTinyServerStatus();
    } catch (e: any) {
      const msg = e?.message ?? '保存失败';
      showToast(msg);
    } finally {
      if (aliveRef.current) setTinyServerBusy(false);
    }
  };

  // ── 本地 TinyASR 操作 ──
  const runLocalTinyAction = async (fn: () => Promise<unknown>, okMsg?: string) => {
    if (localTinyBusy) return;
    setLocalTinyBusy(true);
    try {
      await fn();
      if (okMsg) showToast(okMsg);
    } catch (e: any) {
      showToast(e?.message || '操作失败');
    } finally {
      if (aliveRef.current) setLocalTinyBusy(false);
      void refreshLocalTinyAsrState();
    }
  };

  const startLocalTinyDownload = (packId: string) => {
    haptics.tap();
    setLocalTinyBusy(true);
    void downloadLocalTinyAsrPack(packId)
      .then(() => {
        if (!aliveRef.current) return;
        const snap = getLocalTinyAsrSnapshot();
        if (snap.phase === 'error') showToast(snap.error || 'TinyASR 语言包下载失败');
        else if (snap.installedPacks.includes(packId)) showToast('TinyASR 语言包已就绪');
      })
      .finally(() => { if (aliveRef.current) setLocalTinyBusy(false); });
  };

  const stopLocalTinyDownload = () => {
    haptics.tap();
    void stopLocalTinyAsrDownload();
  };

  const confirmDeleteLocalTinyPack = (pack: { id: string; name: string; bytes: number }) => {
    confirm({
      title: '删除本地 TinyASR 语言包',
      message: `将删除手机上的语言包「${pack.name}」（${formatBytes(pack.bytes)}）；如正在加载会先卸载，删除后需重新下载。`,
      holdToConfirm: true,
      onConfirm: async () => {
        await deleteLocalTinyAsrPack(pack.id);
        showToast('本地语言包已删除');
      },
    });
  };

  const modeStatus = useMemo<Record<VoiceMode, { ready: boolean; pending?: boolean; text: string }>>(() => {
    const cloudReady = !!configs.find((c) => c.id === cloudConfigId && c.baseURL && c.model);
    const serverReady = !!serverStatus?.installed || !!tinyServer?.loaded;
    const localReady = localModel === 'tinyasr'
      ? localTiny.installedPacks.length > 0
      : !!localModelStatus.installed;
    const localPending = localModel === 'tinyasr' ? localTiny.downloading : localModelStatus.downloading;
    const localProgress = localModel === 'tinyasr' ? localTiny.progress : localModelStatus.progress;
    const localHasPartial = localModel === 'tinyasr'
      ? localTiny.packs.some((p) => !p.downloaded && p.partialBytes > 0)
      : localModelStatus.downloadedBytes > 0;
    return {
      cloud: { ready: cloudReady, text: cloudReady ? '已配置' : '未配置' },
      server: {
        ready: serverReady,
        pending: !!serverStatus?.downloading || serverStatus?.phase === 'verifying' || !!tinyServer?.downloading,
        text: serverStatus?.loaded
          ? '已加载 SenseVoice'
          : tinyServer?.loaded
            ? `已加载 ${tinyServer.loadedPackId ?? 'TinyASR'}`
            : serverStatus?.installed
              ? '已下载'
              : tinyServer?.installedPacks.length
                ? `已下载 ${tinyServer.installedPacks.length} 个包`
                : serverStatus?.downloading || tinyServer?.downloading
                  ? `下载中 ${Math.round((((serverStatus?.downloading ? serverStatus.progress : tinyServer?.progress) || 0) * 100))}%`
                  : (serverStatus?.downloadedBytes || tinyServer?.downloadedBytes)
                    ? '已停止'
                    : '未下载',
      },
      local: {
        ready: localReady,
        pending: localPending,
        text: localReady
          ? (localModel === 'tinyasr' ? `已下载 ${localTiny.installedPacks.length} 个包` : '已就绪')
          : localPending
            ? `下载中 ${Math.round((localProgress || 0) * 100)}%`
            : localHasPartial
              ? '已停止'
              : '未下载',
      },
    };
  }, [configs, cloudConfigId, serverStatus, localModel, localModelStatus, localTiny, tinyServer]);

  if (!prefsLoaded) {
    return (
      <Screen scroll>
        <View style={{ paddingHorizontal: 20, paddingTop: insets.top + 8 }}>
          <Text variant="muted">加载中…</Text>
        </View>
      </Screen>
    );
  }

  // 语言包默认折叠：已下载全部显示，未下载按排序展示前几个
  const visibleServerPacks = tinyServer ? collapseTinyPacks(tinyServer.packs, showAllPacks) : [];
  const visibleLocalPacks = collapseTinyPacks(localTiny.packs, showAllPacks);

  return (
    <Screen scroll>
      <View style={{ paddingHorizontal: 20, paddingTop: insets.top + 8, paddingBottom: 36 }}>
        {/* 返回 + 标题 */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 16 }}>
          <Pressable
            onPress={() => router.back()}
            style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.muted, alignItems: 'center', justifyContent: 'center' }}
          >
            <ChevronLeft size={18} color={colors.foreground} />
          </Pressable>
          <Text style={{ fontSize: 20, fontWeight: '700' }}>语音记账</Text>
        </View>

        {/* 启用开关 */}
        <FadeInView index={1}>
          <Card className="px-4 py-3.5 mb-4">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600' }}>启用语音记账</Text>
                <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>关闭后隐藏麦克风并停用长按语音</Text>
              </View>
              <Switch
                value={voiceEnabled}
                onValueChange={(v) => { void toggleEnabled(v); }}
                trackColor={{ true: colors.primary }}
                thumbColor="#fff"
              />
            </View>
          </Card>
        </FadeInView>

        {/* 识别方式 */}
        <FadeInView index={1}>
          <Card className="px-4 py-3.5 mb-4">
            <Text style={{ fontSize: 15, fontWeight: '600', marginBottom: 10 }}>识别方式</Text>
            <View style={{ gap: 8 }}>
              {(Object.keys(MODE_META) as VoiceMode[]).map((m) => {
                const meta = MODE_META[m];
                const active = mode === m;
                const st = modeStatus[m];
                return (
                  <Pressable
                    key={m}
                    onPress={() => { void selectMode(m); }}
                    style={{
                      flexDirection: 'row', alignItems: 'center', gap: 10,
                      padding: 10, borderRadius: 12, borderWidth: 1,
                      borderColor: active ? colors.primary : colors.border,
                      backgroundColor: active ? alpha(colors.primary, 0.08) : colors.elevated,
                    }}
                  >
                    <View style={{ width: 34, height: 34, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(active ? colors.primary : colors.mutedForeground, 0.12) }}>
                      <meta.Icon size={17} color={active ? colors.primary : colors.mutedForeground} />
                    </View>
                    <View style={{ flex: 1, gap: 2 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Text style={{ fontSize: 14, fontWeight: '600', color: active ? colors.primary : colors.foreground }}>{meta.label}</Text>
                        <StatusChip ok={st.ready} pending={st.pending} text={st.text} />
                      </View>
                      <Text variant="muted" style={{ fontSize: 11, lineHeight: 16 }}>{meta.desc}</Text>
                    </View>
                    <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: active ? colors.primary : colors.border, alignItems: 'center', justifyContent: 'center' }}>
                      {active && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary }} />}
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </Card>
        </FadeInView>

        {/* 云供应商配置 */}
        {mode === 'cloud' && (
          <FadeInView index={2}>
            <Card className="px-5 py-4 mb-4">
              <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '600' }}>云语音识别配置</Text>
                  <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>API Key 只存服务端；公开后其他账号可选用</Text>
                </View>
                <Pressable
                  onPress={() => { haptics.tap(); openAdd(); }}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.primary }}
                >
                  <Plus size={13} color={colors.primaryForeground} />
                  <Text style={{ fontSize: 12, color: colors.primaryForeground, fontWeight: '600' }}>新增</Text>
                </Pressable>
              </View>

              {formOpen && (
                <View style={{ gap: 10, padding: 12, borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.elevated, marginBottom: 12 }}>
                  <Text style={{ fontSize: 13.5, fontWeight: '600' }}>{editing ? '编辑云语音识别配置' : '新增云语音识别配置'}</Text>
                  <LabeledInput label="名称（可选）" value={form.name} onChangeText={(v) => setForm((f) => ({ ...f, name: v }))} placeholder="例如：SiliconFlow SenseVoice" />
                  <LabeledInput label="接口地址 Base URL" value={form.baseURL} onChangeText={(v) => { setForm((f) => ({ ...f, baseURL: v })); setFormErrors((e) => ({ ...e, baseURL: '' })); }} placeholder="https://api.siliconflow.cn/v1" error={formErrors.baseURL} />
                  <LabeledInput label="语音识别模型" value={form.model} onChangeText={(v) => { setForm((f) => ({ ...f, model: v })); setFormErrors((e) => ({ ...e, model: '' })); }} placeholder="FunAudioLLM/SenseVoiceSmall 或 whisper-1" error={formErrors.model} />
                  <LabeledInput
                    label={`API Key${editing ? '（留空表示不修改）' : ''}`}
                    value={form.apiKey}
                    onChangeText={(v) => setForm((f) => ({ ...f, apiKey: v }))}
                    secure
                    placeholder="输入 API Key"
                  />
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 12.5, fontWeight: '500' }}>公开给他人使用</Text>
                      <Text variant="muted" style={{ fontSize: 11 }}>其他账号可直接选用（看不到 API Key）</Text>
                    </View>
                    <Pressable
                      onPress={() => setForm((f) => ({ ...f, shared: !f.shared }))}
                      style={{ width: 40, height: 22, borderRadius: 11, backgroundColor: form.shared ? colors.primary : colors.muted, justifyContent: 'center', paddingHorizontal: 2 }}
                    >
                      <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: '#fff', alignSelf: form.shared ? 'flex-end' : 'flex-start' }} />
                    </Pressable>
                  </View>
                  <View style={{ flexDirection: 'row', gap: 10 }}>
                    <Btn title="取消" variant="secondary" onPress={() => { setFormOpen(false); setEditing(null); setFormErrors({}); }} />
                    <Btn title="保存" onPress={() => { void submitConfig(); }} loading={formSaving} />
                  </View>
                </View>
              )}

              {configsLoading && configs.length === 0 ? (
                <ActivityIndicator size="small" color={colors.primary} style={{ paddingVertical: 12 }} />
              ) : configs.length === 0 ? (
                <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: 12 }}>
                  暂无配置，点击「新增」添加
                </Text>
              ) : (
                <View style={{ gap: 8 }}>
                  {configs.map((c) => {
                    const active = cloudConfigId === c.id;
                    return (
                      <Pressable
                        key={c.id}
                        onPress={() => { void selectCloudConfig(c); }}
                        style={{
                          flexDirection: 'row', alignItems: 'center', gap: 10,
                          borderWidth: 1, borderColor: active ? colors.primary : colors.border,
                          borderRadius: 12, padding: 12,
                          backgroundColor: active ? alpha(colors.primary, 0.06) : 'transparent',
                        }}
                      >
                        <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: active ? colors.primary : colors.border, alignItems: 'center', justifyContent: 'center' }}>
                          {active && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary }} />}
                        </View>
                        <View style={{ flex: 1, gap: 2 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <Text style={{ fontSize: 13.5, fontWeight: '600' }} numberOfLines={1}>{c.name || c.model}</Text>
                            {c.shared && (
                              <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: alpha(colors.primary, 0.14) }}>
                                <Text style={{ fontSize: 10, color: colors.primary, fontWeight: '600' }}>公开</Text>
                              </View>
                            )}
                            {!c.isOwner && c.ownerName ? (
                              <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: colors.muted }}>
                                <Text style={{ fontSize: 10, color: colors.mutedForeground }}>来自 {c.ownerName}</Text>
                              </View>
                            ) : null}
                            {!c.isOwner && (
                              <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: colors.muted }}>
                                <Text style={{ fontSize: 10, color: colors.mutedForeground }}>只读</Text>
                              </View>
                            )}
                          </View>
                          <Text variant="muted" style={{ fontSize: 11 }} numberOfLines={1}>
                            {c.model}{c.baseURL ? ` · ${c.baseURL}` : ''}{c.hasApiKey ? ' · Key 已配置' : ' · 无需 Key'}
                          </Text>
                        </View>
                        {c.isOwner && (
                          <>
                            <Pressable hitSlop={6} onPress={() => { haptics.tap(); openEdit(c); }} style={{ width: 30, height: 30, alignItems: 'center', justifyContent: 'center' }}>
                              <Pencil size={14} color={colors.mutedForeground} />
                            </Pressable>
                            <Pressable hitSlop={6} onPress={() => confirmDeleteConfig(c)} style={{ width: 30, height: 30, alignItems: 'center', justifyContent: 'center' }}>
                              <Trash2 size={14} color={colors.expense} />
                            </Pressable>
                          </>
                        )}
                      </Pressable>
                    );
                  })}
                </View>
              )}
            </Card>
          </FadeInView>
        )}

        {/* 服务器 ASR 模型 */}
        {mode === 'server' && (
          <FadeInView index={2}>
            <Card className="px-4 py-3.5 mb-4">
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                  <HardDrive size={15} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '600' }}>SenseVoice</Text>
                  <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                    {ENGINE_FEATURES.sensevoice} · 约 {formatBytes(serverStatus?.totalBytes ?? 0)}
                  </Text>
                </View>
                {serverStatus && (
                  <StatusChip
                    ok={serverStatus.installed}
                    pending={serverStatus.downloading || serverStatus.phase === 'verifying'}
                    text={serverStatus.activeEngine === 'sensevoice' && serverStatus.loaded ? '已加载' : serverPhaseLabel(serverStatus)}
                  />
                )}
              </View>
              {!isAdmin && (
                <Text variant="muted" style={{ fontSize: 11, marginTop: 8 }}>仅管理员可操作</Text>
              )}
              <ErrorText msg={serverStatus?.error || ''} />
              {serverStatus && (serverStatus.downloading || serverStatus.phase === 'verifying' || (!serverStatus.installed && serverStatus.downloadedBytes > 0)) && (
                <View style={{ gap: 6, marginTop: 10 }}>
                  <ProgressBar progress={serverStatus.progress} />
                  <Text variant="muted" style={{ fontSize: 11.5 }}>
                    {serverStatus.phase === 'verifying' ? '正在校验文件完整性…' : serverStatus.downloading ? `下载中 ${formatBytes(serverStatus.downloadedBytes)} / ${formatBytes(serverStatus.totalBytes)}` : `已停止 ${formatBytes(serverStatus.downloadedBytes)} / ${formatBytes(serverStatus.totalBytes)}（可继续下载）`}
                    {serverStatus.currentFile ? ` · ${serverStatus.currentFile}` : ''}
                  </Text>
                </View>
              )}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                {isAdmin && !serverStatus?.installed && !serverStatus?.downloading && (
                  <Btn
                    size="sm"
                    title={serverStatus?.downloadedBytes ? '继续' : '下载'}
                    onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.startServerModelDownload()); }}
                    loading={serverBusy}
                  />
                )}
                {isAdmin && serverStatus?.downloading && (
                  <Btn
                    size="sm"
                    title="停止"
                    variant="secondary"
                    onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.stopServerModelDownload(), '已停止下载（分片保留可续传）'); }}
                    loading={serverBusy}
                  />
                )}
                {isAdmin && serverStatus?.installed && serverStatus?.loaded && (
                  <Btn
                    size="sm"
                    title="卸载"
                    variant="secondary"
                    onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.unloadServerModel(), '已卸载（模型文件保留，可随时重新加载）'); }}
                    loading={serverBusy}
                  />
                )}
                {isAdmin && serverStatus?.installed && !serverStatus?.loaded && (
                  <Btn
                    size="sm"
                    title="加载"
                    onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.loadServerModel(), '模型已加载'); }}
                    loading={serverBusy}
                  />
                )}
                {(serverStatus?.installed || (serverStatus?.downloadedBytes ?? 0) > 0) && !serverStatus?.downloading && isAdmin && (
                  <Btn size="sm" title="删除" variant="danger" onPress={confirmDeleteServer} loading={serverBusy} />
                )}
                {isAdmin && serverStatus?.phase === 'error' && (
                  <Btn size="sm" title="重试" variant="secondary" onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.startServerModelDownload()); }} loading={serverBusy} />
                )}
              </View>
            </Card>
          </FadeInView>
        )}

        {/* 服务器 TinyASR 模型（按语言包下载，单活加载） */}
        {mode === 'server' && (
          <FadeInView index={2}>
            <Card className="px-4 py-3.5 mb-4">
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                  <HardDrive size={15} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '600' }}>TinyASR</Text>
                  <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>{ENGINE_FEATURES.tinyasr} · 按语言包下载</Text>
                </View>
                {tinyServer && (
                  <StatusChip
                    ok={tinyServer.loaded || tinyServer.installedPacks.length > 0}
                    pending={tinyServer.downloading || tinyServer.phase === 'verifying'}
                    text={tinyServer.loaded
                      ? `已加载 ${tinyServer.loadedPackId ?? ''}`
                      : tinyServer.downloading
                        ? '下载中'
                        : tinyServer.installedPacks.length > 0
                          ? `已下载 ${tinyServer.installedPacks.length} 个包`
                          : '未下载'}
                  />
                )}
              </View>
              {tinyServer && !tinyServer.nativeAvailable && (
                <ErrorText msg="服务器未部署 TinyASR 原生扩展，无法加载语言包（需包含 Rust 原生扩展的部署版本）" />
              )}
              <ErrorText msg={tinyServer?.error || ''} />
              {tinyServer && (tinyServer.downloading || tinyServer.phase === 'verifying') && (
                <View style={{ gap: 6, marginTop: 10 }}>
                  <ProgressBar progress={tinyServer.progress} />
                  <Text variant="muted" style={{ fontSize: 11.5 }}>
                    {tinyServer.phase === 'verifying' ? '正在校验并解压模型文件…' : `下载中 ${formatBytes(tinyServer.downloadedBytes)} / ${formatBytes(tinyServer.totalBytes)}`}
                    {tinyServer.currentFile ? ` · ${tinyServer.currentFile}` : ''}
                  </Text>
                </View>
              )}
              {/* 默认语言 */}
              <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                <Text style={{ fontSize: 12, fontWeight: '600' }}>默认语言</Text>
                {tinyServer && tinyServer.defaultLanguageOptions.length > 0 ? (
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {tinyServer.defaultLanguageOptions.map((opt) => {
                      const active = tinyServer.defaultLang === opt.code;
                      return (
                        <Pressable
                          key={opt.code}
                          disabled={!isAdmin || tinyServerBusy}
                          onPress={() => { haptics.tap(); void changeTinyServerDefaultLang(opt.code); }}
                          style={{
                            paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1,
                            borderColor: active ? colors.primary : colors.border,
                            backgroundColor: active ? alpha(colors.primary, 0.1) : 'transparent',
                          }}
                        >
                          <Text style={{ fontSize: 11, color: active ? colors.primary : colors.foreground, fontWeight: active ? '600' : '400' }}>{opt.name}</Text>
                        </Pressable>
                      );
                    })}
                  </View>
                ) : (
                  <Text variant="muted" style={{ fontSize: 11 }}>下载任意语言包后可选</Text>
                )}
              </View>
              {/* 语言包列表（已下载优先，其次中文、粤语、英文包；默认折叠） */}
              {tinyServer && tinyServer.packs.length > 0 && (
                <View style={{ marginTop: 10, gap: 6 }}>
                  {visibleServerPacks.map((pack) => {
                    const isDownloading = !!tinyServer.downloading && tinyServer.currentPackId === pack.id;
                    const isLoaded = tinyServer.loadedPackId === pack.id;
                    return (
                      <View
                        key={pack.id}
                        style={{
                          flexDirection: 'row', alignItems: 'center', gap: 8,
                          borderWidth: 1, borderColor: isLoaded ? colors.primary : colors.border,
                          borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7,
                          backgroundColor: isLoaded ? alpha(colors.primary, 0.06) : 'transparent',
                        }}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <Text style={{ fontSize: 12.5, fontWeight: '600' }} numberOfLines={1}>{pack.name}</Text>
                            {isLoaded && <Text style={{ fontSize: 10, color: colors.primary, fontWeight: '600' }}>已加载</Text>}
                            {pack.downloaded && !isLoaded && <Text variant="muted" style={{ fontSize: 10 }}>已下载</Text>}
                          </View>
                          <Text variant="muted" style={{ fontSize: 10.5 }}>
                            {formatBytes(pack.bytes)}
                            {isDownloading && tinyServer.totalBytes > 0 ? ` · 下载中 ${Math.round((tinyServer.progress || 0) * 100)}%` : ''}
                            {!pack.downloaded && !isDownloading && pack.partialBytes > 0 ? ` · 已下载 ${formatBytes(pack.partialBytes)}（可续传）` : ''}
                          </Text>
                        </View>
                        {isAdmin && (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            {!pack.downloaded && !isDownloading && (
                              <Btn size="sm" title={pack.partialBytes > 0 ? '继续' : '下载'} disabled={tinyServerBusy} onPress={() => { haptics.tap(); void runTinyServerAction(() => voiceApi.startTinyAsrDownload(pack.id)); }} />
                            )}
                            {isDownloading && (
                              <Btn size="sm" title="停止" variant="secondary" disabled={tinyServerBusy} onPress={() => { haptics.tap(); void runTinyServerAction(() => voiceApi.stopTinyAsrDownload(), '已停止下载（分片保留可续传）'); }} />
                            )}
                            {pack.downloaded && !isLoaded && (
                              <Btn size="sm" title="加载" disabled={tinyServerBusy || !tinyServer.nativeAvailable} onPress={() => { haptics.tap(); void runTinyServerAction(() => voiceApi.loadTinyAsrPack(pack.id), `已加载语言包「${pack.name}」`); }} />
                            )}
                            {isLoaded && (
                              <Btn size="sm" title="卸载" variant="secondary" disabled={tinyServerBusy} onPress={() => { haptics.tap(); void runTinyServerAction(() => voiceApi.unloadTinyAsr(), '已卸载（模型文件保留）'); }} />
                            )}
                            {pack.downloaded && (
                              <Btn size="sm" title="删除" variant="danger" disabled={tinyServerBusy} onPress={() => confirmDeleteTinyServerPack(pack)} />
                            )}
                          </View>
                        )}
                      </View>
                    );
                  })}
                  {(visibleServerPacks.length < tinyServer.packs.length || showAllPacks) && (
                    <Pressable onPress={() => setShowAllPacks((v) => !v)} style={{ paddingVertical: 6, alignItems: 'center' }}>
                      <Text style={{ fontSize: 11.5, color: colors.primary, fontWeight: '600' }}>
                        {showAllPacks ? '收起' : `展开全部 ${tinyServer.packs.length} 个语言包`}
                      </Text>
                    </Pressable>
                  )}
                </View>
              )}
            </Card>
          </FadeInView>
        )}

        {/* App 本地 ASR：识别引擎选择（SenseVoice / TinyASR） */}
        {mode === 'local' && (
          <>
            <FadeInView index={2}>
              <Card className="px-4 py-3.5 mb-4">
                <Text style={{ fontSize: 15, fontWeight: '600', marginBottom: 10 }}>本地识别引擎</Text>
                <View style={{ gap: 8 }}>
                  {(['sensevoice', 'tinyasr'] as LocalVoiceModelType[]).map((m) => {
                    const active = localModel === m;
                    const unsupported = m === 'tinyasr' && !localTinyAvailable;
                    return (
                      <Pressable
                        key={m}
                        onPress={() => { void selectLocalModel(m); }}
                        style={{
                          flexDirection: 'row', alignItems: 'center', gap: 10,
                          padding: 10, borderRadius: 12, borderWidth: 1,
                          borderColor: active ? colors.primary : colors.border,
                          backgroundColor: active ? alpha(colors.primary, 0.08) : colors.elevated,
                        }}
                      >
                        <View style={{ flex: 1, gap: 2 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                            <Text style={{ fontSize: 14, fontWeight: '600', color: active ? colors.primary : colors.foreground }}>{LOCAL_VOICE_MODEL_LABELS[m]}</Text>
                            <Text variant="muted" style={{ fontSize: 11 }}>{ENGINE_FEATURES[m]}</Text>
                            {unsupported && <Text style={{ fontSize: 10.5, color: colors.expense }}>当前设备不支持</Text>}
                          </View>
                          <Text variant="muted" style={{ fontSize: 11, lineHeight: 16 }}>
                            {m === 'sensevoice' ? '整段识别 · 约 230 MB' : '流式识别 · 按语言包下载（单包约 30~38MB）'}
                          </Text>
                        </View>
                        <View style={{ width: 18, height: 18, borderRadius: 9, borderWidth: 2, borderColor: active ? colors.primary : colors.border, alignItems: 'center', justifyContent: 'center' }}>
                          {active && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors.primary }} />}
                        </View>
                      </Pressable>
                    );
                  })}
                </View>
              </Card>
            </FadeInView>

            {/* 本地 SenseVoice 模型 */}
            {localModel === 'sensevoice' && (
              <FadeInView index={2}>
                <Card className="px-4 py-3.5 mb-4">
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View style={{ width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                      <Smartphone size={15} color={colors.primary} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 15, fontWeight: '600' }}>SenseVoice</Text>
                      <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                        {ENGINE_FEATURES.sensevoice} · 约 {formatBytes(localModelStatus.totalBytes || 239549735)}
                      </Text>
                    </View>
                    {localModelStatus.totalBytes > 0 && (
                      <StatusChip
                        ok={localModelStatus.installed}
                        pending={localModelStatus.downloading || localModelStatus.phase === 'verifying'}
                        text={localModelStatus.installed ? '已就绪' : localModelStatus.downloading ? '下载中' : localModelStatus.phase === 'verifying' ? '校验中' : localModelStatus.phase === 'paused' ? '已停止' : localModelStatus.phase === 'error' ? '下载失败' : '未下载'}
                      />
                    )}
                  </View>
                  <ErrorText msg={localModelStatus.error || ''} />
                  {(localModelStatus.downloading || (!localModelStatus.installed && localModelStatus.downloadedBytes > 0)) && (
                    <View style={{ gap: 6, marginTop: 10 }}>
                      <ProgressBar progress={localModelStatus.progress} />
                      <Text variant="muted" style={{ fontSize: 11.5 }}>
                        {localModelStatus.phase === 'verifying' ? '正在校验文件完整性…' : localModelStatus.downloading ? `下载中 ${formatBytes(localModelStatus.downloadedBytes)} / ${formatBytes(localModelStatus.totalBytes)}` : `已停止 ${formatBytes(localModelStatus.downloadedBytes)} / ${formatBytes(localModelStatus.totalBytes)}（可继续下载）`}
                        {localModelStatus.currentFile ? ` · ${localModelStatus.currentFile}` : ''}
                      </Text>
                    </View>
                  )}
                  <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                    {!localModelStatus.installed && !localModelStatus.downloading && (
                      <Btn size="sm" title={localModelStatus.downloadedBytes ? '继续' : '下载'} onPress={startLocalDownload} loading={localBusy} />
                    )}
                    {localModelStatus.downloading && (
                      <Btn size="sm" title="停止" variant="secondary" onPress={stopLocalDownload} />
                    )}
                    {(localModelStatus.installed || localModelStatus.downloadedBytes > 0) && !localModelStatus.downloading && (
                      <Btn size="sm" title="删除" variant="danger" onPress={confirmUninstallLocal} />
                    )}
                  </View>
                </Card>
              </FadeInView>
            )}

            {/* 本地 TinyASR 语言包 */}
            {localModel === 'tinyasr' && (
              <FadeInView index={2}>
                <Card className="px-4 py-3.5 mb-4">
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                    <View style={{ width: 30, height: 30, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                      <Smartphone size={15} color={colors.primary} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 15, fontWeight: '600' }}>TinyASR</Text>
                      <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>{ENGINE_FEATURES.tinyasr} · 按语言包下载</Text>
                    </View>
                    <StatusChip
                      ok={localTiny.installedPacks.length > 0}
                      pending={localTiny.downloading || localTiny.phase === 'verifying'}
                      text={localTiny.loadedPackId
                        ? `已加载 ${localTiny.loadedPackId}`
                        : localTiny.downloading
                          ? '下载中'
                          : localTiny.installedPacks.length > 0
                            ? `已下载 ${localTiny.installedPacks.length} 个包`
                            : '未下载'}
                    />
                  </View>
                  {!localTinyAvailable && (
                    <Text variant="muted" style={{ fontSize: 11.5, marginTop: 8, color: colors.expense }}>
                      当前设备不支持本地 TinyASR，将回退 SenseVoice / 服务器 / 云供应商
                    </Text>
                  )}
                  <ErrorText msg={localTiny.error || ''} />
                  {localTiny.downloading && (
                    <View style={{ gap: 6, marginTop: 10 }}>
                      <ProgressBar progress={localTiny.progress} />
                      <Text variant="muted" style={{ fontSize: 11.5 }}>
                        {localTiny.phase === 'verifying' ? '正在校验并解压模型文件…' : `下载中 ${formatBytes(localTiny.downloadedBytes)} / ${formatBytes(localTiny.totalBytes)}`}
                        {localTiny.currentFile ? ` · ${localTiny.currentFile}` : ''}
                      </Text>
                    </View>
                  )}
                  {/* 本机默认语言 */}
                  {(() => {
                    const manifest = localTiny.manifest;
                    const langs: { code: string; name: string }[] = [];
                    if (manifest) {
                      // localTiny.packs 已按「已下载 → 中文 → 粤语 → 英文包 → 其它」排序
                      for (const pack of localTiny.packs) {
                        if (!pack.downloaded) continue;
                        for (const code of pack.languages) {
                          if (!langs.some((l) => l.code === code)) langs.push({ code, name: manifest.languageNames[code] || code });
                        }
                      }
                    }
                    return (
                      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
                        <Text style={{ fontSize: 12, fontWeight: '600' }}>默认语言</Text>
                        {langs.length > 0 ? (
                          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {langs.map((opt) => {
                              const active = localTiny.defaultLang === opt.code;
                              return (
                                <Pressable
                                  key={opt.code}
                                  onPress={() => { haptics.tap(); void saveLocalTinyAsrDefaultLang(opt.code).catch(() => showToast('保存失败，请重试')); }}
                                  style={{
                                    paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, borderWidth: 1,
                                    borderColor: active ? colors.primary : colors.border,
                                    backgroundColor: active ? alpha(colors.primary, 0.1) : 'transparent',
                                  }}
                                >
                                  <Text style={{ fontSize: 11, color: active ? colors.primary : colors.foreground, fontWeight: active ? '600' : '400' }}>{opt.name}</Text>
                                </Pressable>
                              );
                            })}
                          </View>
                        ) : (
                          <Text variant="muted" style={{ fontSize: 11 }}>下载任意语言包后可选</Text>
                        )}
                      </View>
                    );
                  })()}
                  {/* 语言包列表（已下载优先，其次中文、粤语、英文包；默认折叠） */}
                  {localTiny.packs.length > 0 && (
                    <View style={{ marginTop: 10, gap: 6 }}>
                      {visibleLocalPacks.map((pack) => {
                        const isDownloading = !!localTiny.downloading && localTiny.currentPackId === pack.id;
                        const isLoaded = localTiny.loadedPackId === pack.id;
                        return (
                          <View
                            key={pack.id}
                            style={{
                              flexDirection: 'row', alignItems: 'center', gap: 8,
                              borderWidth: 1, borderColor: isLoaded ? colors.primary : colors.border,
                              borderRadius: 10, paddingHorizontal: 10, paddingVertical: 7,
                              backgroundColor: isLoaded ? alpha(colors.primary, 0.06) : 'transparent',
                            }}
                          >
                            <View style={{ flex: 1, gap: 2 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                <Text style={{ fontSize: 12.5, fontWeight: '600' }} numberOfLines={1}>{pack.name}</Text>
                                {isLoaded && <Text style={{ fontSize: 10, color: colors.primary, fontWeight: '600' }}>已加载</Text>}
                                {pack.downloaded && !isLoaded && <Text variant="muted" style={{ fontSize: 10 }}>已下载</Text>}
                              </View>
                              <Text variant="muted" style={{ fontSize: 10.5 }}>
                                {formatBytes(pack.bytes)}
                                {isDownloading && localTiny.totalBytes > 0 ? ` · 下载中 ${Math.round((localTiny.progress || 0) * 100)}%` : ''}
                                {!pack.downloaded && !isDownloading && pack.partialBytes > 0 ? ` · 已下载 ${formatBytes(pack.partialBytes)}（可续传）` : ''}
                              </Text>
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                              {!pack.downloaded && !isDownloading && (
                                <Btn size="sm" title={pack.partialBytes > 0 ? '继续' : '下载'} disabled={localTinyBusy || !localTinyAvailable} onPress={() => startLocalTinyDownload(pack.id)} />
                              )}
                              {isDownloading && (
                                <Btn size="sm" title="停止" variant="secondary" onPress={stopLocalTinyDownload} />
                              )}
                              {pack.downloaded && !isLoaded && (
                                <Btn size="sm" title="加载" disabled={localTinyBusy || !localTinyAvailable} onPress={() => { haptics.tap(); void runLocalTinyAction(() => loadLocalTinyAsrPack(pack.id), `已加载语言包「${pack.name}」`); }} />
                              )}
                              {isLoaded && (
                                <Btn size="sm" title="卸载" variant="secondary" disabled={localTinyBusy} onPress={() => { haptics.tap(); void runLocalTinyAction(() => unloadLocalTinyAsr(), '已卸载（模型文件保留）'); }} />
                              )}
                              {pack.downloaded && (
                                <Btn size="sm" title="删除" variant="danger" disabled={localTinyBusy} onPress={() => confirmDeleteLocalTinyPack(pack)} />
                              )}
                            </View>
                          </View>
                        );
                      })}
                      {(visibleLocalPacks.length < localTiny.packs.length || showAllPacks) && (
                        <Pressable onPress={() => setShowAllPacks((v) => !v)} style={{ paddingVertical: 6, alignItems: 'center' }}>
                          <Text style={{ fontSize: 11.5, color: colors.primary, fontWeight: '600' }}>
                            {showAllPacks ? '收起' : `展开全部 ${localTiny.packs.length} 个语言包`}
                          </Text>
                        </Pressable>
                      )}
                    </View>
                  )}
                </Card>
              </FadeInView>
            )}
          </>
        )}
      </View>
    </Screen>
  );
}
