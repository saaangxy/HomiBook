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
  VOICE_MODE_LABELS,
  readVoicePrefs,
  refreshVoiceEnabled,
  saveCloudConfigId,
  saveVoiceEnabled,
  saveVoiceMode,
  voiceApi,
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

// 语音记账设置页：识别方式（云供应商 / 服务器 ASR / App 本地 ASR）、云 ASR 配置（可公开）、
// 服务器与本地离线模型（下载 / 停止 / 加载·卸载内存 / 删除文件）。模型与配置就绪后，AI 助手输入框的麦克风才可用。

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`;
}

const MODE_META: Record<VoiceMode, { label: string; desc: string; Icon: typeof Cloud }> = {
  cloud: { label: VOICE_MODE_LABELS.cloud, desc: '后端代理转发云识别接口，可配置多个并公开共享', Icon: Cloud },
  server: { label: VOICE_MODE_LABELS.server, desc: '服务器离线识别，模型下载一次全站共享', Icon: Server },
  local: { label: VOICE_MODE_LABELS.local, desc: '手机离线识别，需先下载模型（约 230 MB，仅 Android / iOS）', Icon: Smartphone },
};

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
  const [formError, setFormError] = useState('');
  const [formSaving, setFormSaving] = useState(false);

  // 服务器模型
  const [serverStatus, setServerStatus] = useState<VoiceModelStatus | null>(null);
  const [serverBusy, setServerBusy] = useState(false);
  const [serverError, setServerError] = useState('');
  // 本地模型（外部 store 订阅）
  const localModel = useSyncExternalStore(subscribeLocalVoiceModel, getLocalVoiceModelSnapshot, getLocalVoiceModelSnapshot);
  const [localBusy, setLocalBusy] = useState(false);

  const aliveRef = useRef(true);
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
      setServerError('');
    } catch (e: any) {
      if (aliveRef.current) setServerError(e?.message ?? '读取服务器模型状态失败');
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
      setPrefsLoaded(true);
    })();
    // 延后一帧触发拉取，避免在 effect 体内同步 setState（react-hooks/set-state-in-effect）
    const timer = setTimeout(() => {
      void loadConfigs();
      void loadServerStatus();
      void refreshLocalModelState();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadConfigs, loadServerStatus]);

  // 服务器模型下载中：轮询进度
  useEffect(() => {
    if (!serverStatus?.downloading) return;
    const timer = setInterval(() => { void loadServerStatus(); }, 1000);
    return () => clearInterval(timer);
  }, [serverStatus?.downloading, loadServerStatus]);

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
    setFormError('');
    setFormOpen(true);
  };

  const openEdit = (c: VoiceAsrConfig) => {
    setEditing(c);
    setForm({ name: c.name, baseURL: c.baseURL, model: c.model, apiKey: '', shared: c.shared });
    setFormError('');
    setFormOpen(true);
  };

  const submitConfig = async () => {
    if (formSaving) return;
    const baseURL = form.baseURL.trim();
    const model = form.model.trim();
    if (!baseURL || !/^https?:\/\//i.test(baseURL)) {
      setFormError('请填写 http/https 开头的接口地址');
      return;
    }
    if (!model) {
      setFormError('请填写模型名称');
      return;
    }
    setFormSaving(true);
    setFormError('');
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
    } catch (e: any) {
      setFormError(e?.message ?? '保存失败');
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
    setServerError('');
    try {
      const st = await fn();
      if (aliveRef.current) setServerStatus(st);
      if (okMsg) showToast(okMsg);
    } catch (e: any) {
      const msg = e?.message ?? '操作失败';
      if (aliveRef.current) setServerError(msg);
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

  const modeStatus = useMemo<Record<VoiceMode, { ready: boolean; pending?: boolean; text: string }>>(() => {
    const cloudReady = !!configs.find((c) => c.id === cloudConfigId && c.baseURL && c.model);
    const serverReady = !!serverStatus?.installed;
    const localReady = !!localModel.installed;
    return {
      cloud: { ready: cloudReady, text: cloudReady ? '已配置' : '未配置' },
      server: {
        ready: serverReady,
        pending: !!serverStatus?.downloading || serverStatus?.phase === 'verifying',
        text: serverReady
          ? (serverStatus?.loaded ? '已加载' : '已下载')
          : serverStatus?.downloading
            ? `下载中 ${Math.round((serverStatus.progress || 0) * 100)}%`
            : serverStatus?.downloadedBytes
              ? `已停止 ${Math.round((serverStatus.progress || 0) * 100)}%`
              : '未下载',
      },
      local: {
        ready: localReady,
        pending: localModel.downloading,
        text: localReady ? '已就绪' : localModel.downloading ? `下载中 ${Math.round((localModel.progress || 0) * 100)}%` : localModel.downloadedBytes ? `已停止 ${Math.round((localModel.progress || 0) * 100)}%` : '未下载',
      },
    };
  }, [configs, cloudConfigId, serverStatus, localModel]);

  if (!prefsLoaded) {
    return (
      <Screen scroll>
        <View style={{ paddingHorizontal: 20, paddingTop: insets.top + 8 }}>
          <Text variant="muted">加载中…</Text>
        </View>
      </Screen>
    );
  }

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
          <Card className="px-5 py-4 mb-4">
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 15, fontWeight: '600' }}>启用语音记账</Text>
                <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>关闭后输入框隐藏麦克风，长按输入框也不再触发语音输入</Text>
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
          <Card className="px-5 py-4 mb-4">
            <Text style={{ fontSize: 15, fontWeight: '600', marginBottom: 4 }}>识别方式</Text>
            <Text variant="muted" style={{ fontSize: 11.5, marginBottom: 10 }}>模型/配置就绪后才能录音转写</Text>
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
                      padding: 12, borderRadius: 12, borderWidth: 1,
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
                  <ErrorText msg={formError} />
                  <LabeledInput label="名称（可选）" value={form.name} onChangeText={(v) => setForm((f) => ({ ...f, name: v }))} placeholder="例如：SiliconFlow SenseVoice" />
                  <LabeledInput label="接口地址 Base URL" value={form.baseURL} onChangeText={(v) => setForm((f) => ({ ...f, baseURL: v }))} placeholder="https://api.siliconflow.cn/v1" />
                  <LabeledInput label="语音识别模型" value={form.model} onChangeText={(v) => setForm((f) => ({ ...f, model: v }))} placeholder="FunAudioLLM/SenseVoiceSmall 或 whisper-1" />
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
                    <Btn title="取消" variant="secondary" onPress={() => { setFormOpen(false); setEditing(null); }} />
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
            <Card className="px-5 py-4 mb-4">
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                <View style={{ width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                  <HardDrive size={16} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '600' }}>服务器离线语音模型</Text>
                  <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                    {serverStatus?.displayName ?? 'SenseVoiceSmall INT8'} · 约 {formatBytes(serverStatus?.totalBytes ?? 0)}（下载一次全站共享）
                  </Text>
                </View>
                {serverStatus && (
                  <StatusChip
                    ok={serverStatus.installed}
                    pending={serverStatus.downloading || serverStatus.phase === 'verifying'}
                    text={serverPhaseLabel(serverStatus)}
                  />
                )}
              </View>
              <Text variant="muted" style={{ fontSize: 11.5, lineHeight: 17, marginBottom: 10 }}>
                服务器离线识别，下载一次全站共享；卸载只释放内存、不删文件。
              </Text>
              <ErrorText msg={serverError || serverStatus?.error || ''} />
              {serverStatus && (serverStatus.downloading || serverStatus.phase === 'verifying' || (!serverStatus.installed && serverStatus.downloadedBytes > 0)) && (
                <View style={{ gap: 6, marginTop: 10 }}>
                  <ProgressBar progress={serverStatus.progress} />
                  <Text variant="muted" style={{ fontSize: 11.5 }}>
                    {serverStatus.phase === 'verifying' ? '正在校验文件完整性…' : serverStatus.downloading ? `下载中 ${formatBytes(serverStatus.downloadedBytes)} / ${formatBytes(serverStatus.totalBytes)}` : `已停止 ${formatBytes(serverStatus.downloadedBytes)} / ${formatBytes(serverStatus.totalBytes)}（可继续下载）`}
                    {serverStatus.currentFile ? ` · ${serverStatus.currentFile}` : ''}
                  </Text>
                </View>
              )}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                {!serverStatus?.installed && !serverStatus?.downloading && (
                  <Btn
                    title={serverStatus?.downloadedBytes ? '继续下载' : '下载模型'}
                    onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.startServerModelDownload()); }}
                    loading={serverBusy}
                  />
                )}
                {serverStatus?.downloading && (
                  <Btn
                    title="停止下载"
                    variant="secondary"
                    onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.stopServerModelDownload(), '已停止下载（分片保留可续传）'); }}
                    loading={serverBusy}
                  />
                )}
                {serverStatus?.installed && serverStatus?.loaded && (
                  <Btn
                    title="卸载"
                    variant="secondary"
                    onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.unloadServerModel(), '已卸载（模型文件保留，可随时重新加载）'); }}
                    loading={serverBusy}
                  />
                )}
                {serverStatus?.installed && !serverStatus?.loaded && (
                  <Btn
                    title="加载"
                    onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.loadServerModel(), '模型已加载'); }}
                    loading={serverBusy}
                  />
                )}
                {(serverStatus?.installed || (serverStatus?.downloadedBytes ?? 0) > 0) && !serverStatus?.downloading && isAdmin && (
                  <Btn title="删除模型文件" variant="danger" onPress={confirmDeleteServer} loading={serverBusy} />
                )}
                {serverStatus?.phase === 'error' && (
                  <Btn title="重试下载" variant="secondary" onPress={() => { haptics.tap(); void runServerAction(() => voiceApi.startServerModelDownload()); }} loading={serverBusy} />
                )}
              </View>
              <Text variant="muted" style={{ fontSize: 11, marginTop: 8 }}>卸载只释放内存，识别时会自动重新加载；删除模型文件需管理员权限。</Text>
            </Card>
          </FadeInView>
        )}

        {/* App 本地 ASR 模型 */}
        {mode === 'local' && (
          <FadeInView index={2}>
            <Card className="px-5 py-4 mb-4">
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                <View style={{ width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: alpha(colors.primary, 0.12) }}>
                  <Smartphone size={16} color={colors.primary} />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 15, fontWeight: '600' }}>手机本地离线语音模型</Text>
                  <Text variant="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                    {localModel.displayName || 'SenseVoiceSmall INT8'} · 约 {formatBytes(localModel.totalBytes || 239549735)}（下载到本机，离线可用）
                  </Text>
                </View>
                {localModel.totalBytes > 0 && (
                  <StatusChip
                    ok={localModel.installed}
                    pending={localModel.downloading || localModel.phase === 'verifying'}
                    text={localModel.installed ? '已就绪' : localModel.downloading ? '下载中' : localModel.phase === 'verifying' ? '校验中' : localModel.phase === 'paused' ? '已停止' : localModel.phase === 'error' ? '下载失败' : '未下载'}
                  />
                )}
              </View>
              <Text variant="muted" style={{ fontSize: 11.5, lineHeight: 17, marginBottom: 10 }}>
                下载到手机后离线识别，与服务器共用同一份模型；支持断点续传、停止与删除。
              </Text>
              <ErrorText msg={localModel.error || ''} />
              {(localModel.downloading || (!localModel.installed && localModel.downloadedBytes > 0)) && (
                <View style={{ gap: 6, marginTop: 10 }}>
                  <ProgressBar progress={localModel.progress} />
                  <Text variant="muted" style={{ fontSize: 11.5 }}>
                    {localModel.phase === 'verifying' ? '正在校验文件完整性…' : localModel.downloading ? `下载中 ${formatBytes(localModel.downloadedBytes)} / ${formatBytes(localModel.totalBytes)}` : `已停止 ${formatBytes(localModel.downloadedBytes)} / ${formatBytes(localModel.totalBytes)}（可继续下载）`}
                    {localModel.currentFile ? ` · ${localModel.currentFile}` : ''}
                  </Text>
                </View>
              )}
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 }}>
                {!localModel.installed && !localModel.downloading && (
                  <Btn title={localModel.downloadedBytes ? '继续下载' : '下载模型'} onPress={startLocalDownload} loading={localBusy} />
                )}
                {localModel.downloading && (
                  <Btn title="停止下载" variant="secondary" onPress={stopLocalDownload} />
                )}
                {(localModel.installed || localModel.downloadedBytes > 0) && !localModel.downloading && (
                  <Btn title="删除模型文件" variant="danger" onPress={confirmUninstallLocal} />
                )}
              </View>
              {localModel.files.length > 0 && (
                <View style={{ marginTop: 10, gap: 4 }}>
                  {localModel.files.map((f) => (
                    <Text key={f.name} variant="muted" style={{ fontSize: 11 }}>
                      {f.ready ? '✓' : '·'} {f.name} · {formatBytes(f.partialBytes)} / {formatBytes(f.bytes)}
                    </Text>
                  ))}
                </View>
              )}
            </Card>
          </FadeInView>
        )}

        <Text variant="muted" style={{ fontSize: 11.5, textAlign: 'center', lineHeight: 17 }}>
          识别结果会填入输入框，可修改后再发送。
        </Text>
      </View>
    </Screen>
  );
}
