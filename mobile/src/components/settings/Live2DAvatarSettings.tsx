import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, useWindowDimensions, View } from 'react-native';
import { Package, Trash2, Upload } from 'lucide-react-native';
import { alpha, useTheme } from '@/theme';
import { Text } from '@/components/ui/Text';
import { Btn, Chips, ErrorText, Field, LabeledInput, Slider } from './shared';
import { useConfirm } from '@/components/chrome/ConfirmSheet';
import { showToast } from '@/components/chrome/Toast';
import { useAuth } from '@/stores/auth';
import { petSizeBounds, refreshLive2DAvatar } from '@/hooks/useLive2DAvatar';
import {
  AI_PET_INTERACTION_DEFAULTS, AI_PET_INTERACTION_MAX_COUNT, AI_PET_VOICE_TONES,
  avatarDisplayName, deleteLive2DCore, deleteLive2DModel, fetchBuiltinModels, fetchLive2DAvatarConfig,
  fetchLive2DCoreStatus, fetchLive2DModels, fetchLive2DUploadStatus, generateAvatarLines,
  saveLive2DAvatarConfig, uploadLive2DCore, uploadLive2DModel,
  type Live2DAvatarConfig, type Live2DCoreStatus, type Live2DModelInfo, type Live2DVersion,
} from '@/services/live2d';

/** 未保存过配置时的默认值（与 Web 端一致） */
const EMPTY_CONFIG: Live2DAvatarConfig = {
  kind: 'live2d',
  enabled: false,
  modelId: null,
  modelName: '',
  version: '',
  entry: '',
  size: 160,
  modelScale: 100,
  aspect: 100,
  offsetY: 0,
  offsetX: 0,
  interactionTexts: [],
  packId: null,
  packName: '',
  packEntry: '',
  spriteVersionNumber: 1,
  frameInterval: 140,
  lookDirection: true,
  activityMode: 'fixed',
  activityTravel: 'step',
  activitySpeed: 1,
  activityScope: 'bottom',
  activityScale: 1,
  tuckRatio: 66,
  tuckAngle: 24,
  activityFrequency: 1,
  activityMoveChance: 90,
  activityHopChance: 45,
  activityStepOffChance: 25,
  voiceVolume: 'medium',
  voiceTone: '',
  aiContextLines: false,
  calibLeft: 0,
  calibRight: 100,
  calibTop: 0,
  calibBottom: 100,
  calibFoot: 100,
  calibOffsetX: 0,
  calibOffsetY: 0,
  avatarNames: {},
  actionMap: {},
  profiles: {},
};

const CORE_ROWS: { kind: Live2DVersion; title: string; file: string }[] = [
  { kind: 'cubism4', title: 'Cubism 3 / 4 运行库', file: 'live2dcubismcore.min.js' },
  { kind: 'cubism2', title: 'Cubism 2.1 运行库', file: 'live2d.min.js' },
];

async function pickFile(type: string, multiple = false) {
  const DocumentPicker = await import('expo-document-picker');
  const res = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, type, multiple });
  if (res.canceled || !res.assets?.length) return null;
  return res.assets[0];
}

/**
 * AI 形象（Live2D）配置：与 Web 端同一套接口。
 * 包含账号级的形象开关/模型/尺寸/互动文本，以及服务端共享的运行库安装（管理员）。
 * 传入 value/onChange 时进入受控模式（形象工作室）：改动只写草稿，由父组件统一保存。
 */
export function Live2DAvatarSettings({
  value,
  onChange,
}: {
  value?: Live2DAvatarConfig;
  onChange?: (patch: Partial<Live2DAvatarConfig>) => void;
} = {}) {
  const { colors } = useTheme();
  const { user } = useAuth();
  const isAdmin = user?.role === 'ADMIN';
  const confirm = useConfirm();
  const controlled = !!onChange;

  const [loading, setLoading] = useState(true);
  const [autoSaving, setAutoSaving] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [cfg, setCfg] = useState<Live2DAvatarConfig>(EMPTY_CONFIG);
  const avatar = value ?? cfg;
  const [models, setModels] = useState<Live2DModelInfo[]>([]);
  const [uploadEnabled, setUploadEnabled] = useState(false);
  const [core, setCore] = useState<Live2DCoreStatus | null>(null);
  /** 互动文本用多行文本编辑（一行一条），保存时再拆成数组 */
  const [interactionText, setInteractionText] = useState(() => (value?.interactionTexts ?? []).join('\n'));
  /** AI 生成台词：补充提示词 / 生成中 / 错误 */
  const [linePrompt, setLinePrompt] = useState('');
  const [generatingLines, setGeneratingLines] = useState(false);
  const [lineError, setLineError] = useState('');
  const linesKeyRef = useRef('');
  const linesKey = `${avatar.kind}:${avatar.modelId ?? ''}:${avatar.packId ?? ''}`;
  useEffect(() => {
    if (linesKeyRef.current === linesKey) return;
    linesKeyRef.current = linesKey;
    setInteractionText((avatar.interactionTexts ?? []).join('\n'));
    setLinePrompt('');
    setLineError('');
  }, [linesKey, avatar.interactionTexts]);

  const handleGenerateLines = async () => {
    const name =
      avatarDisplayName(avatar.modelId, avatar.modelName, avatar.avatarNames) ||
      avatar.modelId ||
      '桌宠';
    setGeneratingLines(true);
    setLineError('');
    try {
      const res = await generateAvatarLines({
        name,
        kind: avatar.kind,
        tone: avatar.voiceTone || undefined,
        prompt: linePrompt.trim() || undefined,
        count: 6,
      });
      const lines = res.lines.map((line) => line.trim()).filter(Boolean).slice(0, AI_PET_INTERACTION_MAX_COUNT);
      if (lines.length === 0) return;
      setInteractionText(lines.join('\n'));
      applyChange({ interactionTexts: lines });
    } catch (e) {
      setLineError(e instanceof Error && e.message ? e.message : 'AI 生成台词失败');
    } finally {
      setGeneratingLines(false);
    }
  };
  /** 尺寸上限随屏幕宽度变化，与 useLive2DAvatar 里的显示限制保持一致 */
  const { width: viewportWidth } = useWindowDimensions();
  const sizeBounds = petSizeBounds(viewportWidth);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [configRes, builtin, uploaded, uploadStatus, coreRes] = await Promise.all([
        fetchLive2DAvatarConfig().catch(() => ({ config: null })),
        fetchBuiltinModels().catch(() => [] as Live2DModelInfo[]),
        fetchLive2DModels().then((r) => r.models).catch(() => [] as Live2DModelInfo[]),
        fetchLive2DUploadStatus().catch(() => ({ enabled: false })),
        fetchLive2DCoreStatus().then((r) => r.core).catch(() => null),
      ]);
      const config = configRes.config ?? EMPTY_CONFIG;
      // 受控模式下配置由父组件（草稿）提供，不能用服务端的旧配置覆盖
      if (!controlled) {
        setCfg(config);
        setInteractionText((config.interactionTexts ?? []).join('\n'));
      }
      setModels([...builtin, ...uploaded]);
      setUploadEnabled(uploadStatus.enabled);
      setCore(coreRes);
    } catch (e: any) {
      setError(e?.message ?? '加载 AI 形象配置失败');
    } finally {
      setLoading(false);
    }
  }, [controlled]);

  // 首次进入时拉取配置；load 内部会同步置 loading，这里按项目惯例豁免该规则
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  const selectedModel = models.find((m) => m.id === avatar.modelId) ?? null;

  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const persist = useCallback(async (next: Live2DAvatarConfig) => {
    setAutoSaving(true);
    setError('');
    try {
      const res = await saveLive2DAvatarConfig(next);
      setCfg(res.config);
      // 已在别处挂着的桌宠立即重新拉取配置（换模型/尺寸后不用重开聊天）
      refreshLive2DAvatar();
    } catch (e: any) {
      setError(e?.message ?? '保存失败');
    } finally {
      setAutoSaving(false);
    }
  }, []);

  /** 修改即生效：开关/选择类立即提交，数值与文本输入 600ms 防抖后提交；受控模式只写草稿 */
  const applyChange = (patch: Partial<Live2DAvatarConfig>, immediate = false) => {
    if (onChange) {
      onChange(patch);
      return;
    }
    const next = { ...cfg, ...patch };
    setCfg(next);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    if (immediate) {
      void persist(next);
      return;
    }
    saveTimerRef.current = setTimeout(() => { void persist(next); }, 600);
  };

  // 卸载时清掉未提交的防抖计时器
  useEffect(() => () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
  }, []);

  const selectModel = (model: Live2DModelInfo, entry?: string) => {
    applyChange(
      {
        enabled: true,
        modelId: model.id,
        modelName: avatarDisplayName(model.id, model.name, avatar.avatarNames),
        version: model.version,
        entry: entry ?? model.entry,
      },
      true,
    );
  };

  const handleUploadModel = async () => {
    // 部分文件选择器不识别 application/zip，统一放开类型，交给后端校验 .zip
    const file = await pickFile('*/*');
    if (!file) return;
    setBusy('model');
    try {
      const res = await uploadLive2DModel(file.uri);
      showToast(res.warnings?.length ? `已上传，${res.warnings[0]}` : '模型上传成功');
      await load();
    } catch (e: any) {
      showToast(`上传失败：${e?.message ?? '未知错误'}`);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteModel = (model: Live2DModelInfo) => {
    confirm({
      title: '删除模型',
      message: `确定删除「${model.name}」吗？正在使用的形象会失效。`,
      confirmLabel: '删除',
      onConfirm: async () => {
        try {
          await deleteLive2DModel(model.id);
          if (avatar.modelId === model.id) {
            if (onChange) {
              onChange({ enabled: false, modelId: null, modelName: '', version: '', entry: '' });
            } else {
              setCfg((c) => ({ ...c, enabled: false, modelId: null, modelName: '', version: '', entry: '' }));
            }
          }
          await load();
        } catch (e: any) {
          showToast(`删除失败：${e?.message ?? '未知错误'}`);
        }
      },
    });
  };

  const handleUploadCore = async (kind: Live2DVersion) => {
    const file = await pickFile('*/*');
    if (!file) return;
    setBusy(kind);
    try {
      await uploadLive2DCore(kind, file.uri);
      showToast('运行库已安装到服务器');
      await load();
    } catch (e: any) {
      showToast(`安装失败：${e?.message ?? '未知错误'}`);
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteCore = (kind: Live2DVersion, title: string) => {
    confirm({
      title: '移除运行库',
      message: `确定移除${title}吗？移除后全站桌宠将降级为静态形象。`,
      confirmLabel: '移除',
      onConfirm: async () => {
        try {
          await deleteLive2DCore(kind);
          await load();
        } catch (e: any) {
          showToast(`移除失败：${e?.message ?? '未知错误'}`);
        }
      },
    });
  };

  if (loading) {
    return <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 16 }}>加载中...</Text>;
  }

  return (
    <View style={{ gap: 14 }}>
      <ErrorText msg={error} />

      {/* 启用开关/形象类型/工作室入口都在「AI 形象」总开关卡里，这里只保留模型相关配置 */}

      {/* 模型列表 */}
      <View style={{ gap: 8 }}>
        <Field label="模型" desc="内置模型所有账号可用；上传模型仅当前账号可见" />
        {models.length === 0 ? (
          <Text variant="muted" style={{ fontSize: 12.5, textAlign: 'center', paddingVertical: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: colors.border, borderRadius: 12 }}>
            暂无可用模型
          </Text>
        ) : (
          models.map((model) => {
            const selected = avatar.modelId === model.id;
            return (
              <Pressable
                key={model.id}
                onPress={() => selectModel(model)}
                style={{
                  flexDirection: 'row', alignItems: 'center', gap: 10, borderRadius: 12,
                  borderWidth: 1, borderColor: selected ? colors.primary : colors.border,
                  backgroundColor: selected ? alpha(colors.primary, 0.06) : 'transparent', padding: 12,
                }}
              >
                <Package size={15} color={selected ? colors.primary : colors.mutedForeground} />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 13, fontWeight: selected ? '600' : '500' }} numberOfLines={1}>
                    {avatarDisplayName(model.id, model.name, avatar.avatarNames)}
                  </Text>
                  <Text variant="muted" style={{ fontSize: 11 }}>
                    {model.version === 'cubism2' ? 'Cubism 2.1' : 'Cubism 3/4'}
                    {model.id.startsWith('builtin:') ? ' · 内置' : ''}
                    {model.variants.length > 1 ? ` · ${model.variants.length} 套服装` : ''}
                  </Text>
                </View>
                {!model.id.startsWith('builtin:') && (
                  <Pressable hitSlop={8} onPress={() => handleDeleteModel(model)} style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
                    <Trash2 size={14} color={colors.expense} />
                  </Pressable>
                )}
              </Pressable>
            );
          })
        )}
        {selectedModel && selectedModel.variants.length > 1 && (
          <View style={{ gap: 6 }}>
            <Text variant="muted" style={{ fontSize: 11.5 }}>服装</Text>
            <Chips
              options={selectedModel.variants.map((v) => ({ value: v.entry, label: v.name }))}
              value={avatar.entry}
              onChange={(entry) => selectModel(selectedModel, entry)}
            />
          </View>
        )}
        {uploadEnabled && (
          <Btn
            title={busy === 'model' ? '上传中...' : '上传模型（zip）'}
            variant="secondary"
            onPress={handleUploadModel}
            loading={busy === 'model'}
          />
        )}
      </View>

      {/* 外观 */}
      <View style={{ gap: 10 }}>
        <Field label="外观" desc={`尺寸按屏幕宽度可调（${sizeBounds.min}~${sizeBounds.max}dp），占比/长宽比按百分比，上下左右位置 ±120%`} />
        <Slider
          label="尺寸"
          value={avatar.size}
          min={sizeBounds.min}
          max={sizeBounds.max}
          step={4}
          onChange={(v) => applyChange({ size: v })}
          format={(v) => `${v}dp`}
        />
        <Slider
          label="模型占比"
          value={avatar.modelScale}
          min={20}
          max={300}
          step={5}
          onChange={(v) => applyChange({ modelScale: v })}
          format={(v) => `${v}%`}
        />
        <Slider
          label="长宽比"
          value={avatar.aspect}
          min={25}
          max={300}
          step={5}
          onChange={(v) => applyChange({ aspect: v })}
          format={(v) => `${v}%`}
        />
        <Slider
          label="上下位置"
          value={avatar.offsetY}
          min={-120}
          max={120}
          step={2}
          onChange={(v) => applyChange({ offsetY: v })}
          format={(v) => `${v > 0 ? '+' : ''}${v}%`}
        />
        <Slider
          label="左右位置"
          value={avatar.offsetX}
          min={-120}
          max={120}
          step={2}
          onChange={(v) => applyChange({ offsetX: v })}
          format={(v) => `${v > 0 ? '+' : ''}${v}%`}
        />
        <Slider
          label="贴边隐藏比例"
          value={avatar.tuckRatio}
          min={0}
          max={100}
          step={1}
          onChange={(v) => applyChange({ tuckRatio: Math.round(v) })}
          format={(v) => `${Math.round(v)}%`}
        />
        <Slider
          label="贴边倾斜角度"
          value={avatar.tuckAngle}
          min={-90}
          max={90}
          step={1}
          onChange={(v) => applyChange({ tuckAngle: Math.round(v) })}
          format={(v) => `${Math.round(v)}°`}
        />
        <Text variant="muted" style={{ fontSize: 11.5 }}>角色台词语气</Text>
        <Chips
          options={[
            { value: '', label: '无' },
            ...AI_PET_VOICE_TONES.map((tone) => ({ value: tone, label: tone })),
          ]}
          value={avatar.voiceTone}
          onChange={(v) => applyChange({ voiceTone: v }, true)}
        />
        <Text variant="muted" style={{ fontSize: 11 }}>
          选中后会提供给 AI 生成台词，并动态注入助手对话
        </Text>
        <LabeledInput
          label="角色台词（一行一条）"
          value={interactionText}
          onChangeText={(v) => {
            setInteractionText(v);
            applyChange({
              interactionTexts: v
                .split('\n')
                .map((line) => line.trim())
                .slice(0, AI_PET_INTERACTION_MAX_COUNT)
                .map((line) => line.slice(0, 50)),
            });
          }}
          multiline
          placeholder={AI_PET_INTERACTION_DEFAULTS.join('\n')}
        />
        <Text variant="muted" style={{ fontSize: 11 }}>
          {avatar.interactionTexts.length}/{AI_PET_INTERACTION_MAX_COUNT} 条 · 右键长按互动、落位、回复完成与待机时随机展示
        </Text>
        <LabeledInput
          label="AI 提示词（可选）"
          value={linePrompt}
          onChangeText={setLinePrompt}
          placeholder="补充要求，例如：多提到记账和省钱，句子俏皮一点"
        />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <View style={{ flex: 1 }}>
            <Btn
              title={generatingLines ? 'AI 生成中…' : 'AI 生成台词'}
              variant="secondary"
              loading={generatingLines}
              onPress={() => void handleGenerateLines()}
            />
          </View>
          <View style={{ flex: 1 }}>
            <Btn
              title="恢复默认"
              variant="secondary"
              onPress={() => {
                const texts = [...AI_PET_INTERACTION_DEFAULTS];
                setInteractionText(texts.join('\n'));
                applyChange({ interactionTexts: texts });
              }}
            />
          </View>
        </View>
        {lineError ? <Text style={{ fontSize: 11.5, color: colors.expense }}>{lineError}</Text> : null}
      </View>

      {/* 运行库（服务端共享） */}
      <View style={{ gap: 8 }}>
        <Field label="Live2D 运行库" desc="安装到部署服务器，全站共享；项目不打包 Core" />
        {CORE_ROWS.map((row) => {
          const entry = core?.[row.kind];
          const installed = !!entry?.installed;
          return (
            <View key={row.kind} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12 }}>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 12.5, fontWeight: '500' }}>{row.title}</Text>
                <Text variant="muted" style={{ fontSize: 11 }}>
                  {installed ? '已安装' : `未安装 · 需要 ${row.file}`}
                </Text>
              </View>
              {busy === row.kind ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : isAdmin ? (
                <>
                  <Pressable
                    hitSlop={6}
                    onPress={() => handleUploadCore(row.kind)}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 5, borderRadius: 8, borderWidth: 1, borderColor: colors.border }}
                  >
                    <Upload size={12} color={colors.foreground} />
                    <Text style={{ fontSize: 11.5 }}>上传</Text>
                  </Pressable>
                  {installed && (
                    <Pressable hitSlop={6} onPress={() => handleDeleteCore(row.kind, row.title)} style={{ width: 26, height: 26, alignItems: 'center', justifyContent: 'center' }}>
                      <Trash2 size={13} color={colors.expense} />
                    </Pressable>
                  )}
                </>
              ) : (
                <Text variant="muted" style={{ fontSize: 11 }}>由管理员安装</Text>
              )}
            </View>
          );
        })}
      </View>

      <Text variant="muted" style={{ fontSize: 11.5, textAlign: 'center' }}>
        {controlled ? '改动只写入草稿，点「保存调整」后生效' : autoSaving ? '保存中…' : '修改后自动保存，无需手动确认'}
      </Text>
    </View>
  );
}
