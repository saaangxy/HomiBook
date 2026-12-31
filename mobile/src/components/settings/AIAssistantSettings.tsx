import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, KeyboardAvoidingView, LayoutAnimation, Modal, PanResponder, Pressable, ScrollView, View } from 'react-native';
import { ChevronDown, GripVertical, Pencil, Plus, Sparkles, Trash2, Zap } from 'lucide-react-native';
import { useTheme, glassCardStyle } from '@/theme';
import { Text } from '@/components/ui/Text';
import {
  aiAdminApi, type ProviderInfo, type ToolInfo, type UserProviderConfig,
} from '@/services/settings';
import { fetchAssistantProfile, updateAssistantProfile } from '@/services/chat';
import { Btn, Chips, ErrorText, Field, FieldRow, LabeledInput, OptionModal, Section } from './shared';
import { useConfirm } from '@/components/chrome/ConfirmSheet';
import { showToast } from '@/components/chrome/Toast';
import { useAuth } from '@/stores/auth';
import { notifyAIAvailabilityChanged } from '@/hooks/useAIAvailability';

const LANGUAGES = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en', label: 'English' },
];

const ENGINE_LABELS: Record<string, string> = {
  deepseek: 'DeepSeek',
  baidu: '百度',
  '360': '360',
  bing: 'Bing',
};
const DEFAULT_SEARCH_ENGINES = ['deepseek', 'baidu', '360', 'bing'];
/** 搜索顺序列表行高（44）与间距（6），拖拽换位按固定步长计算 */
const ENGINE_ROW_STEP = 44 + 6;

const BOOL_OPTIONS = [
  { value: 'false', label: '关闭' },
  { value: 'true', label: '开启' },
];

const testStatusColor = (colors: ReturnType<typeof useTheme>['colors'], status: string) =>
  status === 'pass' ? colors.income : status === 'fail' ? colors.expense : colors.mutedForeground;

const MAX_QUICK_PROMPTS = 6;
const MAX_QUICK_PROMPT_LENGTH = 50;

/** 快捷短语：一行一条，去掉空行并限制条数/单条长度（与 Web 端口径一致） */
function parseQuickPrompts(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, MAX_QUICK_PROMPTS)
    .map((line) => line.slice(0, MAX_QUICK_PROMPT_LENGTH));
}

// AI 助手设置(所有用户可见:助手开关/模型槽位/模型配置/工具管理均为用户级;
// 搜索引擎是服务端级设置,仅管理员可改 → 见下方 isAdmin 判断)
export function AIAssistantSettings() {
  const { colors, palette } = useTheme();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const [loading, setLoading] = useState(true);
  const [autoSaving, setAutoSaving] = useState(false);
  const [error, setError] = useState('');

  const [cfg, setCfg] = useState({
    enabled: false,
    simpleConfigId: null as string | null,
    complexConfigId: null as string | null,
    visionConfigId: null as string | null,
    language: 'zh-CN',
    autoConfirm: false,
    maxSteps: '10',
  });
  const [configs, setConfigs] = useState<UserProviderConfig[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [toolGroups, setToolGroups] = useState<{ label: string; tools: ToolInfo[] }[]>([]);
  const [disabledTools, setDisabledTools] = useState<string[]>([]);
  const [engines, setEngines] = useState<string[]>(DEFAULT_SEARCH_ENGINES);
  const [myDeepseekConfigId, setMyDeepseekConfigId] = useState('');
  const [myDeepseekPickOpen, setMyDeepseekPickOpen] = useState(false);
  // 拖拽排序状态
  const enginesRef = useRef<string[]>(engines);
  enginesRef.current = engines;
  const [dragEngineId, setDragEngineId] = useState<string | null>(null);
  const [engineDropIndex, setEngineDropIndex] = useState<number | null>(null);
  const dragY = useRef(new Animated.Value(0)).current;
  const lift = useRef(new Animated.Value(0)).current;
  const engineDragMetaRef = useRef<{ id: string; startIndex: number; targetIndex: number; before: string[] } | null>(null);
  const enginePanRespondersRef = useRef<Map<string, ReturnType<typeof PanResponder.create>>>(new Map());
  /** 助手个性化（与 Web 端同一份后端配置） */
  const [profile, setProfile] = useState({
    name: '',
    userAddress: '',
    promptInjection: '',
    greeting: '',
    quickPromptsText: '',
  });

  // 模型配置编辑弹窗
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<UserProviderConfig | null>(null);
  const [form, setForm] = useState({ provider: 'deepseek', name: '', apiKey: '', baseURL: '', models: '', temperature: '', maxTokens: '', contextWindow: '', multimodal: false, shared: false });
  const [formError, setFormError] = useState('');
  const [formSaving, setFormSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [prefs, providerList, configList, toolGroupList, engineSettings, assistant] = await Promise.all([
        aiAdminApi.fetchAIConfig(),
        aiAdminApi.fetchProviders(),
        aiAdminApi.fetchProviderConfigs(),
        aiAdminApi.fetchTools(),
        // 普通用户也需要拉取自己的 DeepSeek 搜索配置；全局部分仅管理员可见可改
        aiAdminApi.fetchSearchSettings(),
        fetchAssistantProfile(),
      ]);
      setCfg({
        enabled: prefs.enabled,
        simpleConfigId: prefs.simpleProviderConfigId,
        complexConfigId: prefs.complexProviderConfigId,
        visionConfigId: prefs.visionProviderConfigId,
        language: prefs.language,
        autoConfirm: prefs.autoConfirmCreate,
        maxSteps: String(prefs.maxSteps ?? 10),
      });
      setProviders(providerList);
      setConfigs(configList);
      setToolGroups(toolGroupList);
      setDisabledTools(prefs.disabledTools || []);
      setEngines(engineSettings.engines);
      setMyDeepseekConfigId(engineSettings.myDeepseekConfigId || '');
      setProfile({
        name: assistant.name || '',
        userAddress: assistant.userAddress || '',
        promptInjection: assistant.promptInjection || '',
        greeting: assistant.greeting || '',
        quickPromptsText: (assistant.quickPrompts ?? []).join('\n'),
      });
    } catch (e: any) {
      setError(e?.message ?? '加载 AI 配置失败');
    } finally {
      setLoading(false);
    }
  }, [isAdmin]);

  useEffect(() => { load(); }, [load]);

  // ── 搜索引擎拖拽排序 ──
  const finishEngineDrag = () => {
    const meta = engineDragMetaRef.current;
    if (!meta) return;
    engineDragMetaRef.current = null;
    const { startIndex, targetIndex, before } = meta;
    // 先让拖拽项滑到目标槽位，再落位重排（其余行用 LayoutAnimation 平滑让位）
    Animated.timing(dragY, {
      toValue: (targetIndex - startIndex) * ENGINE_ROW_STEP,
      duration: 150,
      useNativeDriver: false,
    }).start(() => {
      if (targetIndex !== startIndex) {
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
        const next = [...before];
        const [moved] = next.splice(startIndex, 1);
        next.splice(targetIndex, 0, moved);
        enginesRef.current = next;
        setEngines(next);
        aiAdminApi.updateSearchSettings({ engines: next }).catch((e: any) => {
          enginesRef.current = before;
          setEngines(before);
          showToast(`保存失败: ${e?.message ?? '未知错误'}`);
        });
      }
      dragY.setValue(0);
      Animated.spring(lift, { toValue: 0, useNativeDriver: false }).start();
      setDragEngineId(null);
      setEngineDropIndex(null);
    });
  };

  const createEnginePanResponder = (id: string) => {
    let responder = enginePanRespondersRef.current.get(id);
    if (responder) return responder;
    responder = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        const list = enginesRef.current;
        const index = list.indexOf(id);
        if (index < 0) return;
        engineDragMetaRef.current = { id, startIndex: index, targetIndex: index, before: [...list] };
        dragY.setValue(0);
        lift.setValue(0);
        setDragEngineId(id);
        setEngineDropIndex(index);
        Animated.spring(lift, { toValue: 1, useNativeDriver: false, speed: 24, bounciness: 6 }).start();
      },
      onPanResponderMove: (_evt, gesture) => {
        const meta = engineDragMetaRef.current;
        if (!meta) return;
        dragY.setValue(gesture.dy);
        const len = enginesRef.current.length;
        const target = Math.max(0, Math.min(len - 1, Math.round((meta.startIndex * ENGINE_ROW_STEP + gesture.dy) / ENGINE_ROW_STEP)));
        if (target !== meta.targetIndex) {
          meta.targetIndex = target;
          setEngineDropIndex(target);
        }
      },
      onPanResponderRelease: () => finishEngineDrag(),
      onPanResponderTerminate: () => finishEngineDrag(),
    });
    enginePanRespondersRef.current.set(id, responder);
    return responder;
  };

  const selectMyDeepseekConfig = async (value: string) => {
    if (value.startsWith('g:')) {
      setMyDeepseekPickOpen(false);
      const id = value === 'g:__auto__' ? '' : value.slice(2);
      try {
        await aiAdminApi.updateSearchSettings({ deepseekConfigId: id });
        showToast('全站默认配置已保存');
      } catch (e: any) {
        showToast(`保存失败: ${e?.message ?? '未知错误'}`);
      }
      return;
    }
    const id = value === '__follow_global__' ? '' : value.replace(/^p:/, '');
    const prev = myDeepseekConfigId;
    setMyDeepseekConfigId(id);
    setMyDeepseekPickOpen(false);
    try {
      await aiAdminApi.updateMyDeepseekConfig(id);
    } catch (e: any) {
      setMyDeepseekConfigId(prev);
      showToast(`保存失败: ${e?.message ?? '未知错误'}`);
    }
  };

  const providerLabel = (v: string) => providers.find((p) => p.value === v)?.label ?? v;
  const defaultBaseURL = (v: string) => providers.find((p) => p.value === v)?.defaultBaseURL ?? '';
  const configName = (id: string | null) => {
    const c = configs.find((x) => x.id === id);
    return c ? (c.name || providerLabel(c.provider)) : '';
  };

  // ── 自动保存：开关/选择类改动 500ms 内合并提交，文本输入防抖，无需点保存 ──
  const aiHydratedRef = useRef(false);
  const profileHydratedRef = useRef(false);

  useEffect(() => {
    if (loading) return;
    // 首次载入的数据不回写，避免刚打开就发一次保存
    if (!aiHydratedRef.current) {
      aiHydratedRef.current = true;
      return;
    }
    const timer = setTimeout(async () => {
      const modelFor = (configId: string | null) => {
        const c = configs.find((x) => x.id === configId);
        if (!c) return '';
        const list = (c.models || '').split(',').map((m) => m.trim()).filter(Boolean);
        return list[0] || providers.find((p) => p.value === c.provider)?.defaultModels[0] || '';
      };
      setAutoSaving(true);
      try {
        await aiAdminApi.updateAIConfig({
          enabled: cfg.enabled,
          simpleProviderConfigId: cfg.simpleConfigId,
          simpleModel: modelFor(cfg.simpleConfigId),
          complexProviderConfigId: cfg.complexConfigId,
          complexModel: modelFor(cfg.complexConfigId),
          visionProviderConfigId: cfg.visionConfigId,
          visionModel: modelFor(cfg.visionConfigId),
          language: cfg.language,
          autoConfirmCreate: cfg.autoConfirm,
          maxSteps: parseInt(cfg.maxSteps) || 10,
          disabledTools,
        });
        notifyAIAvailabilityChanged();
      } catch (e: any) {
        showToast(`保存失败: ${e?.message ?? '未知错误'}`);
      } finally {
        setAutoSaving(false);
      }
    }, 500);
    return () => clearTimeout(timer);
  }, [loading, cfg, disabledTools, configs, providers]);

  useEffect(() => {
    if (loading) return;
    if (!profileHydratedRef.current) {
      profileHydratedRef.current = true;
      return;
    }
    const timer = setTimeout(async () => {
      setAutoSaving(true);
      try {
        await updateAssistantProfile({
          name: profile.name.trim(),
          userAddress: profile.userAddress.trim(),
          promptInjection: profile.promptInjection,
          greeting: profile.greeting,
          quickPrompts: parseQuickPrompts(profile.quickPromptsText),
        });
      } catch (e: any) {
        showToast(`保存失败: ${e?.message ?? '未知错误'}`);
      } finally {
        setAutoSaving(false);
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [loading, profile]);

  // ── 模型配置 CRUD ──
  const openAdd = () => {
    setEditing(null);
    setForm({ provider: 'deepseek', name: '', apiKey: '', baseURL: defaultBaseURL('deepseek'), models: '', temperature: '', maxTokens: '', contextWindow: '', multimodal: false, shared: false });
    setFormError('');
    setTestMsg(null);
    setFormOpen(true);
  };

  const openEdit = (c: UserProviderConfig) => {
    setEditing(c);
    setForm({
      provider: c.provider,
      name: c.name,
      apiKey: c.apiKey === '****' ? '' : c.apiKey,
      baseURL: c.baseURL,
      models: c.models,
      temperature: c.temperature != null ? String(c.temperature) : '',
      maxTokens: c.maxTokens != null ? String(c.maxTokens) : '',
      contextWindow: c.contextWindow != null ? String(c.contextWindow) : '',
      multimodal: c.multimodal,
      shared: !!c.shared,
    });
    setFormError('');
    setTestMsg(null);
    setFormOpen(true);
  };

  const submitConfig = async () => {
    setFormSaving(true);
    setFormError('');
    try {
      const data = {
        provider: form.provider,
        name: form.name || undefined,
        apiKey: form.apiKey,
        baseURL: form.baseURL,
        temperature: form.temperature ? Number(form.temperature) : null,
        // 上限与后端 context-compress.ts 的 MAX_OUTPUT_TOKENS 一致:填过大会挤掉输入空间导致上游 400
        maxTokens: form.maxTokens ? Math.min(Number(form.maxTokens), 32000) : null,
        contextWindow: form.contextWindow ? Number(form.contextWindow) : null,
        multimodal: form.multimodal,
        shared: form.shared,
        models: form.models,
      };
      if (editing) {
        const updated = await aiAdminApi.updateProviderConfig(editing.id, data);
        setConfigs((prev) => prev.map((c) => (c.id === updated.id ? updated : c)));
        showToast('模型配置已更新');
      } else {
        const created = await aiAdminApi.createProviderConfig(data);
        setConfigs((prev) => [...prev, created]);
        showToast('模型配置已创建');
      }
      setFormOpen(false);
    } catch (e: any) {
      setFormError(e?.message ?? '保存失败');
    } finally {
      setFormSaving(false);
    }
  };

  const testForm = async () => {
    setTesting(true);
    setTestMsg(null);
    try {
      const res = await aiAdminApi.testProviderConnection({
        provider: form.provider,
        apiKey: form.apiKey,
        baseURL: form.baseURL || defaultBaseURL(form.provider),
        model: form.models || undefined,
        configId: editing?.id,
      });
      setTestMsg({ ok: res.success, text: res.message });
    } catch (e: any) {
      setTestMsg({ ok: false, text: e?.message ?? '测试请求失败' });
    } finally {
      setTesting(false);
    }
  };

  const testFromList = async (c: UserProviderConfig) => {
    setTestingId(c.id);
    try {
      const res = await aiAdminApi.testProviderConnection({ provider: c.provider, apiKey: '', baseURL: c.baseURL, model: c.models || undefined, configId: c.id });
      setConfigs((prev) => prev.map((x) => (x.id === c.id ? { ...x, testStatus: res.success ? 'pass' : 'fail' } : x)));
      showToast(res.success ? `测试通过: ${res.message}` : `测试失败: ${res.message}`);
    } catch (e: any) {
      showToast(`测试失败: ${e?.message ?? '测试请求失败'}`);
    } finally {
      setTestingId(null);
    }
  };

  const copyConfig = async (id: string) => {
    try {
      const created = await aiAdminApi.copyProviderConfig(id);
      setConfigs((prev) => [...prev, created]);
    } catch (e: any) {
      showToast(`复制失败: ${e?.message}`);
    }
  };

  // 删除二次确认(ConfirmSheet 已上提到页面层,通过 useConfirm 触发)
  const confirm = useConfirm();
  const confirmDeleteConfig = (c: UserProviderConfig) => {
    confirm({
      title: '删除模型配置',
      message: `确定要删除「${c.name || providerLabel(c.provider)}」吗?`,
      onConfirm: async () => {
        try {
          await aiAdminApi.deleteProviderConfig(c.id);
          setConfigs((prev) => prev.filter((x) => x.id !== c.id));
        } catch (e: any) {
          showToast(`删除失败: ${e?.message}`);
        }
      },
    });
  };


  const [slotPick, setSlotPick] = useState<null | 'simpleConfigId' | 'complexConfigId' | 'visionConfigId'>(null);
  const SLOT_LABELS: Record<string, string> = { simpleConfigId: '简单任务模型', complexConfigId: '复杂任务模型', visionConfigId: '视觉模型' };

  if (loading) {
    return <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 16 }}>加载中...</Text>;
  }

  const slotOptions = configs.map((c) => ({
    value: c.id,
    label: `${c.name || providerLabel(c.provider)}${c.isOwner === false ? `（${c.ownerName || '他人'}公开）` : c.shared ? '（公开）' : ''}`,
  }));
  const noneOption = [{ value: '__none__', label: '未选择' }];
  const deepseekConfigChoices = configs
    .filter((c) => c.provider === 'deepseek')
    .map((c) => ({
      id: c.id,
      label: `${c.name || providerLabel(c.provider)}${c.isOwner === false ? `（${c.ownerName || '他人'}公开）` : c.shared ? '（公开）' : ''}`,
    }));
  const deepseekOptions = [
    { value: '__follow_global__', label: '使用全局配置（跟随管理员默认）' },
    ...deepseekConfigChoices.map((c) => ({ value: `p:${c.id}`, label: c.label })),
    ...(isAdmin
      ? [
          { value: 'g:__auto__', label: '【全站默认】不指定（自动匹配用户可用配置）' },
          ...deepseekConfigChoices.map((c) => ({ value: `g:${c.id}`, label: `【全站默认】${c.label}` })),
        ]
      : []),
  ];
  const deepseekConfigShortLabel = (id: string) => {
    if (!id) return '全局';
    const c = configs.find((x) => x.id === id);
    return c ? (c.name || providerLabel(c.provider)) : '全局';
  };
  const deepseekConfigLabel = (id: string) => {
    if (!id) return '使用全局配置（跟随管理员默认）';
    const c = deepseekConfigChoices.find((x) => x.id === id);
    return c ? c.label : '使用全局配置（跟随管理员默认）';
  };

  return (
    <View style={{ gap: 14 }}>
      <ErrorText msg={error} />

      {/* 启用开关 */}
      <FieldRow label="启用 AI 助手" desc="开启后首页显示聊天窗口,关闭则隐藏">
        <View style={{ width: 140 }}>
          <Chips options={BOOL_OPTIONS.map((o) => ({ value: o.value, label: o.label }))} value={String(cfg.enabled)} onChange={(v) => setCfg((s) => ({ ...s, enabled: v === 'true' }))} />
        </View>
      </FieldRow>

      {/* 模型槽位 */}
      <View style={{ gap: 8 }}>
        <Field label="模型分配" desc="不同复杂度的任务使用不同模型" />
        {([
          { key: 'simpleConfigId' as const, label: '简单任务模型' },
          { key: 'complexConfigId' as const, label: '复杂任务模型' },
          { key: 'visionConfigId' as const, label: '视觉模型(OCR,可选)' },
        ]).map((slot) => (
          <Pressable
            key={slot.key}
            onPress={() => setSlotPick(slot.key)}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 12, backgroundColor: colors.elevated }}
          >
            <Text variant="muted" style={{ fontSize: 12, flex: 1 }}>{slot.label}</Text>
            <Text style={{ fontSize: 12.5, fontWeight: '500' }}>{configName(cfg[slot.key]) || '未选择'}</Text>
          </Pressable>
        ))}
      </View>

      {/* 对话设置 */}
      <View style={{ gap: 10 }}>
        <Field label="对话设置" />
        <FieldRow label="回复语言">
          <View style={{ width: 160 }}>
            <Chips options={LANGUAGES} value={cfg.language} onChange={(v) => setCfg((s) => ({ ...s, language: v }))} />
          </View>
        </FieldRow>
        <FieldRow label="自动确认记账">
          <View style={{ width: 160 }}>
            <Chips options={BOOL_OPTIONS} value={String(cfg.autoConfirm)} onChange={(v) => setCfg((s) => ({ ...s, autoConfirm: v === 'true' }))} />
          </View>
        </FieldRow>
        <LabeledInput label="最大迭代次数(默认 10)" value={cfg.maxSteps} onChangeText={(v) => setCfg((s) => ({ ...s, maxSteps: v }))} keyboardType="numeric" />
      </View>

      {/* 模型配置列表 */}
      <View style={{ gap: 10 }}>
        <FieldRow label={`模型配置 (${configs.length})`} desc="管理 AI 供应商的连接信息；可公开给他人使用（API Key 不回传）">
          <Pressable onPress={openAdd} style={{ flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: colors.primary }}>
            <Plus size={13} color={colors.primaryForeground} />
            <Text style={{ fontSize: 12, color: colors.primaryForeground, fontWeight: '600' }}>新增</Text>
          </Pressable>
        </FieldRow>
        {configs.length === 0 ? (
          <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: 12 }}>暂无模型配置,点击「新增」添加</Text>
        ) : (
          <View style={{ gap: 8 }}>
            {configs.map((c) => {
              const mine = c.isOwner !== false;
              return (
              <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: testStatusColor(colors, c.testStatus) }} />
                <View style={{ flex: 1, gap: 2 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 13, fontWeight: '600', flexShrink: 1 }} numberOfLines={1}>{c.name || providerLabel(c.provider)}</Text>
                    {c.shared && (
                      <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: colors.primary }}>
                        <Text style={{ fontSize: 9.5, color: colors.primaryForeground, fontWeight: '600' }}>公开</Text>
                      </View>
                    )}
                    {!mine && (
                      <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 6, backgroundColor: colors.muted }}>
                        <Text style={{ fontSize: 9.5, color: colors.mutedForeground }}>来自 {c.ownerName || '他人'} · 只读</Text>
                      </View>
                    )}
                  </View>
                  <Text variant="muted" style={{ fontSize: 11 }} numberOfLines={1}>
                    {providerLabel(c.provider)}{c.baseURL ? ` · ${c.baseURL}` : ''}{c.apiKey ? ' · Key 已配置' : ''}{c.multimodal ? ' · 多模态' : ''}
                  </Text>
                </View>
                <Pressable hitSlop={6} disabled={testingId === c.id} onPress={() => testFromList(c)} style={{ width: 30, height: 30, alignItems: 'center', justifyContent: 'center' }}>
                  {testingId === c.id ? <ActivityIndicator size="small" color={colors.primary} /> : <Zap size={14} color={colors.primary} />}
                </Pressable>
                {mine && (
                  <>
                    <Pressable hitSlop={6} onPress={() => openEdit(c)} style={{ width: 30, height: 30, alignItems: 'center', justifyContent: 'center' }}>
                      <Pencil size={14} color={colors.mutedForeground} />
                    </Pressable>
                    <Pressable hitSlop={6} onPress={() => copyConfig(c.id)} style={{ width: 30, height: 30, alignItems: 'center', justifyContent: 'center' }}>
                      <Plus size={14} color={colors.mutedForeground} />
                    </Pressable>
                    <Pressable hitSlop={6} onPress={() => confirmDeleteConfig(c)} style={{ width: 30, height: 30, alignItems: 'center', justifyContent: 'center' }}>
                      <Trash2 size={14} color={colors.expense} />
                    </Pressable>
                  </>
                )}
              </View>
            );})}
          </View>
        )}
      </View>

      {/* 网络搜索：全局顺序/默认配置仅管理员可改；个人 DeepSeek 配置所有用户可选 */}
      {isAdmin && (
        <FieldRow label="搜索引擎" desc="按住手柄拖动调整顺序，失败自动回退；DeepSeek 右侧可选个人配置，弹窗底部可设置全站默认">
          <View style={{ width: 220, gap: 6 }}>
            {engines.map((id, idx) => {
              const isDragging = dragEngineId === id;
              const isDropTarget = engineDropIndex === idx;
              return (
                <Animated.View
                  key={id}
                  style={[
                    {
                      flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
                      height: 44, borderWidth: 1, borderRadius: 10,
                      paddingHorizontal: 10, backgroundColor: colors.elevated,
                      borderColor: isDragging || isDropTarget ? colors.primary : colors.border,
                      zIndex: isDragging ? 10 : 1,
                      elevation: isDragging ? 6 : 0,
                      shadowColor: '#000',
                      shadowOpacity: isDragging ? 0.18 : 0,
                      shadowRadius: isDragging ? 8 : 0,
                      shadowOffset: { width: 0, height: isDragging ? 4 : 0 },
                    },
                    isDragging
                      ? {
                          transform: [
                            { translateY: dragY },
                            { scale: lift.interpolate({ inputRange: [0, 1], outputRange: [1, 1.03] }) },
                          ],
                        }
                      : null,
                  ]}
                >
                  <Text numberOfLines={1} style={{ fontSize: 12.5, color: colors.foreground, flexShrink: 1 }}>
                    {idx + 1}. {ENGINE_LABELS[id] ?? id}
                  </Text>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    {id === 'deepseek' && (
                      <Pressable
                        onPress={() => setMyDeepseekPickOpen(true)}
                        hitSlop={4}
                        style={{
                          flexDirection: 'row', alignItems: 'center', gap: 2, maxWidth: 94,
                          borderWidth: 1, borderColor: colors.border, borderRadius: 7,
                          paddingHorizontal: 6, paddingVertical: 4, backgroundColor: colors.background,
                        }}
                      >
                        <Text numberOfLines={1} style={{ fontSize: 11, color: colors.foreground, maxWidth: 68 }}>
                          {deepseekConfigShortLabel(myDeepseekConfigId)}
                        </Text>
                        <ChevronDown size={12} color={colors.mutedForeground} />
                      </Pressable>
                    )}
                    <View
                      {...createEnginePanResponder(id).panHandlers}
                      style={{ padding: 6 }}
                    >
                      <GripVertical size={16} color={isDragging ? colors.primary : colors.mutedForeground} />
                    </View>
                  </View>
                </Animated.View>
              );
            })}
          </View>
        </FieldRow>
      )}
      {!isAdmin && (
        <FieldRow label="DeepSeek 搜索配置" desc="跟随全局时使用管理员默认配置，未指定则自动匹配你可用且最早创建的 DeepSeek 配置">
          <Pressable
            onPress={() => setMyDeepseekPickOpen(true)}
            style={{
              width: 220, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
              borderWidth: 1, borderColor: colors.border, borderRadius: 10,
              paddingHorizontal: 10, paddingVertical: 8, backgroundColor: colors.elevated,
            }}
          >
            <Text numberOfLines={1} style={{ fontSize: 12.5, color: colors.foreground, flex: 1 }}>
              {deepseekConfigLabel(myDeepseekConfigId)}
            </Text>
            <ChevronDown size={14} color={colors.mutedForeground} />
          </Pressable>
        </FieldRow>
      )}

      {/* 助手个性化(与 Web 端同一份后端配置,放在工具管理上方) */}
      <Section icon={<Sparkles size={15} color={colors.primaryForeground} />} title="助手个性化">
        <Text variant="muted" style={{ fontSize: 11.5 }}>名称会动态注入对话上下文（留空时用已选形象名称）；称呼、提示词注入写入系统提示词；打招呼与快捷短语只影响界面。</Text>
        <LabeledInput
          label="助手名称"
          value={profile.name}
          onChangeText={(v) => setProfile((p) => ({ ...p, name: v }))}
          placeholder="留空使用默认名称"
        />
        <LabeledInput
          label="模型对我的称呼"
          value={profile.userAddress}
          onChangeText={(v) => setProfile((p) => ({ ...p, userAddress: v }))}
          placeholder="例如：主人、小明"
        />
        <LabeledInput
          label="打招呼文本"
          value={profile.greeting}
          onChangeText={(v) => setProfile((p) => ({ ...p, greeting: v }))}
          multiline
          placeholder="新对话欢迎语，可用 {name} 代表助手名称；留空使用默认招呼语"
        />
        <LabeledInput
          label={`快捷短语（一行一条，最多 ${MAX_QUICK_PROMPTS} 条）`}
          value={profile.quickPromptsText}
          onChangeText={(v) => setProfile((p) => ({ ...p, quickPromptsText: v }))}
          multiline
          placeholder={'本月花了多少？\n餐饮超预算了吗？'}
        />
        <LabeledInput
          label="提示词注入"
          value={profile.promptInjection}
          onChangeText={(v) => setProfile((p) => ({ ...p, promptInjection: v }))}
          multiline
          placeholder="人设 / 规则 / 注意事项，会追加到系统提示词"
        />
      </Section>

      {/* 工具管理(默认折叠) */}
      <Section icon={<Zap size={15} color={colors.primaryForeground} />} title="工具管理">
        <Text variant="muted" style={{ fontSize: 11.5 }}>控制 AI 助手可使用的工具。点击工具右侧开关启用/禁用。</Text>
        {toolGroups.map((g) => (
          <View key={g.label} style={{ gap: 6 }}>
            <Text variant="muted" style={{ fontSize: 11.5, fontWeight: '600' }}>{g.label}</Text>
            {g.tools.map((tool) => {
              const disabled = disabledTools.includes(tool.name);
              return (
                <View key={tool.name} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10 }}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontSize: 12.5, fontWeight: '500' }}>{tool.displayName}</Text>
                    <Text variant="muted" style={{ fontSize: 11 }} numberOfLines={1}>{tool.description}</Text>
                  </View>
                  <Pressable
                    onPress={() => setDisabledTools((prev) => (disabled ? prev.filter((n) => n !== tool.name) : [...prev, tool.name]))}
                    style={{ width: 40, height: 22, borderRadius: 11, backgroundColor: disabled ? colors.muted : colors.primary, justifyContent: 'center', paddingHorizontal: 2 }}
                  >
                    <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: '#fff', alignSelf: disabled ? 'flex-start' : 'flex-end' }} />
                  </Pressable>
                </View>
              );
            })}
          </View>
        ))}
      </Section>

      <Text variant="muted" style={{ fontSize: 11.5, textAlign: 'center' }}>
        {autoSaving ? '保存中…' : '修改后自动保存，无需手动确认'}
      </Text>

      {/* 模型槽位选择 */}
      <OptionModal
        visible={slotPick != null}
        title={`选择${slotPick ? SLOT_LABELS[slotPick] : ''}`}
        options={[...noneOption, ...slotOptions]}
        value={slotPick ? (cfg[slotPick] ?? '__none__') : undefined}
        onClose={() => setSlotPick(null)}
        onSelect={(v) => { if (slotPick) setCfg((s) => ({ ...s, [slotPick]: v === '__none__' ? null : v })); }}
      />

      {/* DeepSeek 搜索配置选择 */}
      <OptionModal
        visible={myDeepseekPickOpen}
        title="DeepSeek 搜索配置"
        options={deepseekOptions}
        value={myDeepseekConfigId ? `p:${myDeepseekConfigId}` : '__follow_global__'}
        onClose={() => setMyDeepseekPickOpen(false)}
        onSelect={selectMyDeepseekConfig}
      />

      {/* 模型配置编辑弹窗 */}
      <Modal visible={formOpen} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => setFormOpen(false)}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'center', padding: 20 }} onPress={() => setFormOpen(false)}>
          <ScrollView keyboardShouldPersistTaps="handled">
            <Pressable style={[{ backgroundColor: colors.card, borderRadius: 16, padding: 18, gap: 12 }, glassCardStyle(palette)]} onPress={() => {}}>
              <Text style={{ fontSize: 16, fontWeight: '700' }}>{editing ? '编辑模型配置' : '新增模型配置'}</Text>
              <ErrorText msg={formError} />
              {testMsg && (
                <Text style={{ fontSize: 12, color: testMsg.ok ? colors.income : colors.expense }}>{testMsg.text}</Text>
              )}
              <View style={{ gap: 5 }}>
                <Text variant="muted" style={{ fontSize: 11.5 }}>供应商</Text>
                <Chips
                  options={providers.map((p) => ({ value: p.value, label: p.label }))}
                  value={form.provider}
                  onChange={(v) => setForm((f) => ({ ...f, provider: v, baseURL: defaultBaseURL(v) }))}
                />
              </View>
              <LabeledInput label="名称 (可选)" value={form.name} onChangeText={(v) => setForm((f) => ({ ...f, name: v }))} placeholder="例如:我的 DeepSeek" />
              <LabeledInput label={`API Key${editing ? '(留空表示不修改)' : ''}`} value={form.apiKey} onChangeText={(v) => setForm((f) => ({ ...f, apiKey: v }))} secure placeholder="输入 API Key" />
              <LabeledInput label="API 端点 URL" value={form.baseURL} onChangeText={(v) => setForm((f) => ({ ...f, baseURL: v }))} placeholder={defaultBaseURL(form.provider)} />
              <LabeledInput label="模型名称" value={form.models} onChangeText={(v) => setForm((f) => ({ ...f, models: v }))} placeholder={providers.find((p) => p.value === form.provider)?.defaultModels[0] ?? '输入模型名称'} />
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <View style={{ flex: 1 }}>
                  <LabeledInput label="温度 (可选)" value={form.temperature} onChangeText={(v) => setForm((f) => ({ ...f, temperature: v }))} keyboardType="decimal-pad" placeholder="0.7" />
                </View>
                <View style={{ flex: 1 }}>
                  <LabeledInput
                    label="最大输出 Token (可选)"
                    value={form.maxTokens}
                    onChangeText={(v) => {
                      // 输入时即校验:只允许数字并钳到 32000(与后端 context-compress.ts 的 MAX_OUTPUT_TOKENS 一致)。
                      // 填过大会把输入空间挤没,上游直接 400(上下文超限)。
                      const digits = v.replace(/\D/g, '');
                      const clamped = digits ? String(Math.min(Number(digits), 32000)) : '';
                      setForm((f) => ({ ...f, maxTokens: clamped }));
                    }}
                    keyboardType="numeric"
                    placeholder="4096"
                  />
                </View>
              </View>
              <LabeledInput label="上下文窗口 (可选)" value={form.contextWindow} onChangeText={(v) => setForm((f) => ({ ...f, contextWindow: v }))} keyboardType="numeric" placeholder="如 32768" />
              {/* 多模态开关 */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: '500' }}>多模态模型</Text>
                  <Text variant="muted" style={{ fontSize: 11 }}>开启后聊天图片直接发给该模型识别，不再调用 OCR 工具（仅作为主模型时生效）</Text>
                </View>
                <Pressable
                  onPress={() => setForm((f) => ({ ...f, multimodal: !f.multimodal }))}
                  style={{ width: 40, height: 22, borderRadius: 11, backgroundColor: form.multimodal ? colors.primary : colors.muted, justifyContent: 'center', paddingHorizontal: 2 }}
                >
                  <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: '#fff', alignSelf: form.multimodal ? 'flex-end' : 'flex-start' }} />
                </Pressable>
              </View>
              {/* 公开给他人使用开关 */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 10 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 12.5, fontWeight: '500' }}>公开给他人使用</Text>
                  <Text variant="muted" style={{ fontSize: 11 }}>开启后其他账号可在模型选择里直接选用这份配置（API Key 不回传、不能修改）</Text>
                </View>
                <Pressable
                  onPress={() => setForm((f) => ({ ...f, shared: !f.shared }))}
                  style={{ width: 40, height: 22, borderRadius: 11, backgroundColor: form.shared ? colors.primary : colors.muted, justifyContent: 'center', paddingHorizontal: 2 }}
                >
                  <View style={{ width: 18, height: 18, borderRadius: 9, backgroundColor: '#fff', alignSelf: form.shared ? 'flex-end' : 'flex-start' }} />
                </Pressable>
              </View>
              <View style={{ flexDirection: 'row', gap: 10 }}>
                <Btn title="取消" variant="secondary" onPress={() => setFormOpen(false)} />
                <Btn title="测试连接" variant="secondary" onPress={testForm} loading={testing} />
                <Btn title="保存" onPress={submitConfig} loading={formSaving} />
              </View>
            </Pressable>
          </ScrollView>
        </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* 删除二次确认已上提到页面层 ConfirmProvider */}
    </View>
  );
}
