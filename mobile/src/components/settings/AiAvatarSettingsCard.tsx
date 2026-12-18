import { useCallback, useRef, useState } from 'react';
import { Image, Pressable, ScrollView, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { Check, ChevronRight, Package, Pencil, Sparkles } from 'lucide-react-native';
import { alpha, useTheme } from '@/theme';
import { Text } from '@/components/ui/Text';
import { Chips, LabeledInput } from './shared';
import { FormSheet } from '@/components/chrome/FormSheet';
import { showToast } from '@/components/chrome/Toast';
import { useAuth } from '@/stores/auth';
import {
  avatarDisplayName, builtinModelPreviewUrl, fetchBuiltinModels, fetchLive2DAvatarConfig,
  fetchLive2DModels, saveLive2DAvatarConfig,
  type Live2DAvatarConfig, type Live2DModelInfo,
} from '@/services/live2d';
import { fetchBuiltinPacks, fetchPetxPacks, toPack, type PetxPack } from '@/services/petx';
import { refreshLive2DAvatar } from '@/hooks/useLive2DAvatar';
import { PET_FRAME_RATIO } from '@/lib/pet-animations';
import { EMPTY_AVATAR_CONFIG, renameAvatarPatch, selectAvatar } from '@/lib/avatar-profiles';

/** 精灵图首帧缩略图：容器裁剪 + 图片放大到 8 列 × 行数 */
function SpriteThumb({ pack, size = 56 }: { pack: PetxPack; size?: number }) {
  const rows = pack.spriteVersionNumber === 2 ? 11 : 9;
  const h = size * PET_FRAME_RATIO;
  return (
    <View style={{ width: size, height: h, overflow: 'hidden', borderRadius: 8 }}>
      <Image
        source={{ uri: pack.url }}
        style={{ width: size * 8, height: h * rows }}
        resizeMode="stretch"
      />
    </View>
  );
}

/** Live2D 模型缩略图：内置模型有 preview.png，上传模型没有则用占位图标 */
function ModelThumb({ model }: { model: Live2DModelInfo }) {
  const { colors } = useTheme();
  const [failed, setFailed] = useState(false);
  const url = builtinModelPreviewUrl(model.id, model.entry);
  if (!url || failed) return <Package size={22} color={colors.mutedForeground} />;
  return (
    <Image
      source={{ uri: url }}
      style={{ width: 56, height: 64 }}
      resizeMode="contain"
      onError={() => setFailed(true)}
    />
  );
}

/**
 * 「AI 形象」总开关卡：总开关 + 类型切换 + 当前类型的形象卡片列表。
 * 选中卡片即切换形象，并自动套用该形象上次保存的外观/动作配置；详细调整仍在形象工作室。
 */
export function AiAvatarSettingsCard() {
  const { colors } = useTheme();
  const router = useRouter();
  const { user } = useAuth();
  const userId = user?.id ?? '';
  const [cfg, setCfg] = useState<Live2DAvatarConfig | null>(null);
  const [packs, setPacks] = useState<PetxPack[]>([]);
  const [models, setModels] = useState<Live2DModelInfo[]>([]);
  /** 正在改名的模型/形象 */
  const [renameTarget, setRenameTarget] = useState<{
    kind: 'live2d' | 'petx';
    id: string;
    original: string;
    current: string;
  } | null>(null);
  const [renameText, setRenameText] = useState('');
  /** 保存中：保存期间禁用所有切换操作，避免并发请求写出错误配置 */
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  // 从工作室返回时重新读取配置与形象清单，保持列表最新
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      void Promise.all([
        fetchLive2DAvatarConfig().catch(() => ({ config: null })),
        fetchBuiltinPacks(),
        fetchPetxPacks().then((res) => res.packs).catch(() => []),
        fetchBuiltinModels().catch(() => [] as Live2DModelInfo[]),
        fetchLive2DModels().then((res) => res.models).catch(() => [] as Live2DModelInfo[]),
      ]).then(([configRes, builtin, uploaded, builtinModels, uploadedModels]) => {
        if (!alive) return;
        setCfg(configRes.config ?? EMPTY_AVATAR_CONFIG);
        setPacks([...builtin, ...uploaded.map((row) => toPack(row, userId))]);
        setModels([...builtinModels, ...uploadedModels]);
      });
      return () => {
        alive = false;
      };
    }, [userId]),
  );

  /** 保存请求序号：连续快速操作时丢弃过期响应，避免旧配置覆盖新状态 */
  const saveSeqRef = useRef(0);
  const update = async (next: Live2DAvatarConfig): Promise<boolean> => {
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    const seq = ++saveSeqRef.current;
    const prev = cfg;
    setCfg(next);
    try {
      const res = await saveLive2DAvatarConfig(next);
      if (seq !== saveSeqRef.current) return false;
      setCfg(res.config);
      refreshLive2DAvatar();
      return true;
    } catch (e: any) {
      if (seq !== saveSeqRef.current) return false;
      // 保存失败时回退本地状态，避免界面显示与服务端不一致
      setCfg(prev);
      showToast(`保存失败: ${e?.message ?? '未知错误'}`);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  if (!cfg) {
    return <Text variant="muted" style={{ fontSize: 12.5 }}>加载中...</Text>;
  }

  const isPetx = cfg.kind === 'petx';
  const configured = isPetx ? !!cfg.packId : !!(cfg.modelId && cfg.entry);
  const currentName = isPetx
    ? avatarDisplayName(cfg.packId, cfg.packName, cfg.avatarNames)
    : avatarDisplayName(cfg.modelId, cfg.modelName, cfg.avatarNames);

  /** 选中形象：自动加载该形象上次保存的配置（没有则用默认值） */
  const choosePack = (pack: PetxPack) => {
    void update(
      selectAvatar(cfg, {
        kind: 'petx',
        packId: pack.id,
        packName: avatarDisplayName(pack.id, pack.displayName, cfg.avatarNames),
        packEntry: pack.entry,
        spriteVersionNumber: pack.spriteVersionNumber,
      }),
    );
  };

  const openRename = (kind: 'live2d' | 'petx', id: string, original: string) => {
    setRenameTarget({
      kind,
      id,
      original,
      current: avatarDisplayName(id, original, cfg.avatarNames),
    });
    setRenameText(avatarDisplayName(id, original, cfg.avatarNames));
  };

  const saveRename = () => {
    if (!renameTarget) return;
    const next = {
      ...cfg,
      ...renameAvatarPatch(cfg, renameTarget.kind, renameTarget.id, renameText, renameTarget.original),
    };
    setRenameTarget(null);
    void update(next).then((ok) => { if (ok) showToast('名称已保存'); });
  };

  const chooseModel = (model: Live2DModelInfo) => {
    void update(
      selectAvatar(cfg, {
        kind: 'live2d',
        modelId: model.id,
        modelName: avatarDisplayName(model.id, model.name, cfg.avatarNames),
        version: model.version,
        entry: model.entry,
      }),
    );
  };

  /** 切换类型：套用该类型下当前形象保存过的配置 */
  const switchKind = (kind: 'live2d' | 'petx') => {
    void update(
      selectAvatar(
        cfg,
        kind === 'petx'
          ? {
              kind,
              packId: cfg.packId,
              packName: cfg.packName,
              packEntry: cfg.packEntry,
              spriteVersionNumber: cfg.spriteVersionNumber,
            }
          : {
              kind,
              modelId: cfg.modelId,
              modelName: cfg.modelName,
              version: cfg.version,
              entry: cfg.entry,
            },
      ),
    );
  };

  const cardStyle = (active: boolean) => ({
    width: 96,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: active ? colors.primary : colors.border,
    backgroundColor: active ? alpha(colors.primary, 0.06) : 'transparent',
    padding: 6,
    gap: 4,
    opacity: saving ? 0.5 : 1,
  });

  return (
    <View style={{ gap: 10 }}>
      {/* 总开关 */}
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 13, fontWeight: '500' }}>启用 AI 形象</Text>
          <Text variant="muted" style={{ fontSize: 11.5 }}>
            开启后 AI 浮动按钮换成所选形象；关闭则只保留普通 Bot 图标
          </Text>
        </View>
        <Chips
          options={[{ value: 'true', label: '开启' }, { value: 'false', label: '关闭' }]}
          value={String(cfg.enabled)}
          onChange={(v) => void update({ ...cfg, enabled: v === 'true' })}
          disabled={saving}
        />
      </View>
      {saving ? <Text variant="muted" style={{ fontSize: 11, textAlign: 'right' }}>保存中…</Text> : null}

      {cfg.enabled && (
        <>
          {/* 类型切换 */}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13, fontWeight: '500' }}>形象类型</Text>
              <Text variant="muted" style={{ fontSize: 11.5 }} numberOfLines={1}>
                {configured ? `当前：${currentName || '未命名'}` : '尚未选择形象，在下方挑一个'}
              </Text>
            </View>
            <Chips
              options={[{ value: 'live2d', label: 'Live2D' }, { value: 'petx', label: '桌宠' }]}
              value={cfg.kind}
              onChange={(v) => switchKind(v as 'live2d' | 'petx')}
              disabled={saving}
            />
          </View>

          {/* 形象卡片列表：切换类型时展示对应类别 */}
          <View style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 13, fontWeight: '500' }}>{isPetx ? '桌宠形象' : 'Live2D 模型'}</Text>
              <Text variant="muted" style={{ fontSize: 10.5 }}>点卡片切换，配置随形象保存</Text>
            </View>
            {isPetx ? (
              packs.length === 0 ? (
                <Text variant="muted" style={{ fontSize: 11.5, paddingVertical: 10 }}>还没有可用的桌宠形象，可在形象工作室上传</Text>
              ) : (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {packs.map((pack) => {
                    const active = cfg.packId === pack.id;
                    return (
                      <Pressable key={pack.id} disabled={saving} onPress={() => choosePack(pack)} style={cardStyle(active)}>
                        <View style={{ height: 68, alignItems: 'center', justifyContent: 'center' }}>
                          <SpriteThumb pack={pack} />
                        </View>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                          <Text style={{ fontSize: 11, fontWeight: '500', flex: 1 }} numberOfLines={1}>
                            {avatarDisplayName(pack.id, pack.displayName, cfg.avatarNames)}
                          </Text>
                          {active && <Check size={10} color={colors.primary} />}
                        </View>
                        <Text variant="muted" style={{ fontSize: 9.5 }} numberOfLines={1}>
                          V{pack.spriteVersionNumber} · {pack.source === 'builtin' ? '内置' : '已上传'}
                        </Text>
                        <Pressable
                          hitSlop={8}
                          disabled={saving}
                          onPress={() => openRename('petx', pack.id, pack.displayName)}
                          style={{ position: 'absolute', right: 2, top: 2, padding: 4 }}
                        >
                          <Pencil size={10} color={colors.mutedForeground} />
                        </Pressable>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              )
            ) : models.length === 0 ? (
              <Text variant="muted" style={{ fontSize: 11.5, paddingVertical: 10 }}>还没有可用的 Live2D 模型，可在形象工作室上传</Text>
            ) : (
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                {models.map((model) => {
                  const active = cfg.modelId === model.id;
                  return (
                    <Pressable key={model.id} disabled={saving} onPress={() => chooseModel(model)} style={cardStyle(active)}>
                      <View style={{ height: 68, alignItems: 'center', justifyContent: 'center' }}>
                        <ModelThumb model={model} />
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                        <Text style={{ fontSize: 11, fontWeight: '500', flex: 1 }} numberOfLines={1}>
                          {avatarDisplayName(model.id, model.name, cfg.avatarNames)}
                        </Text>
                        {active && <Check size={10} color={colors.primary} />}
                      </View>
                      <Text variant="muted" style={{ fontSize: 9.5 }} numberOfLines={1}>
                        {model.version === 'cubism2' ? 'Cubism 2.1' : 'Cubism 3/4'}
                        {model.id.startsWith('builtin:') ? ' · 内置' : ''}
                      </Text>
                      <Pressable
                        hitSlop={8}
                        disabled={saving}
                        onPress={() => openRename('live2d', model.id, model.name)}
                        style={{ position: 'absolute', right: 2, top: 2, padding: 4 }}
                      >
                        <Pencil size={10} color={colors.mutedForeground} />
                      </Pressable>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>

          {/* 具体配置都在工作室 */}
          <Pressable
            disabled={saving}
            onPress={() => router.push('/avatar-studio')}
            style={{
              flexDirection: 'row', alignItems: 'center', gap: 10, padding: 12, borderRadius: 12,
              borderWidth: 1, borderColor: colors.border,
              backgroundColor: alpha(colors.primary, 0.04),
              opacity: saving ? 0.5 : 1,
            }}
          >
            <Sparkles size={15} color={colors.primary} />
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 13, fontWeight: '500' }}>形象工作室</Text>
              <Text variant="muted" style={{ fontSize: 11 }}>调整外观、活动、校准，并试播每一个动作</Text>
            </View>
            <ChevronRight size={15} color={colors.mutedForeground} />
          </Pressable>
        </>
      )}

      <FormSheet
        visible={!!renameTarget}
        title={`编辑${renameTarget?.kind === 'petx' ? '形象' : '模型'}名称`}
        onClose={() => setRenameTarget(null)}
        onSave={saveRename}
        saveLoading={saving}
      >
        <LabeledInput
          label="名称"
          value={renameText}
          onChangeText={setRenameText}
          placeholder={renameTarget?.original}
        />
        <Text variant="muted" style={{ fontSize: 11.5, marginTop: 6 }}>
          留空或改回原名「{renameTarget?.original ?? ''}」即可恢复默认
        </Text>
      </FormSheet>
    </View>
  );
}
