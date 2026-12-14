import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronRight, Package, Pencil, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import {
  DEFAULT_AVATAR_PROFILE,
  avatarDisplayName,
  avatarProfileKey,
  renameAvatarPatch,
  selectAvatar,
  updateAiAvatarConfig,
  useAiAvatarConfig,
  type AiAvatarConfig,
} from '@/stores/ai-avatar'
import { usePetxPack, usePetxPacks, type PetxPack } from '@/stores/petx-packs'
import { builtinPreviewUrl, isBuiltinModelId, loadBuiltinModels } from '@/lib/live2d-builtin'
import { live2dApi, type Live2DModelInfo } from '@/api/live2d'
import { useAuthStore } from '@/stores/auth'
import { getPetSnapshot, usePetSnapshotFor, usePetSnapshotRevision } from '@/stores/pet-snapshot'
import { cn } from '@/lib/utils'
import { PetAvatar } from './PetAvatar'
import { AvatarStudioDialog } from './AvatarStudioDialog'
import { AvatarRenameDialog, type AvatarRenameTarget } from './AvatarRenameDialog'

/** 同时离屏渲染的缩略图数量：模型体积大，一次只渲染一个（共用同一份隔离渲染库） */
const THUMB_BATCH = 1
/** 缩略图渲染边长（截图会按人物裁剪切图，实际输出 128px） */
const THUMB_SIZE = 112

/** 精灵图首帧缩略图：容器裁剪 + 背景放大到 8 列 × 行数 */
function PackThumb({ pack, className }: { pack: PetxPack; className?: string }) {
  const rows = pack.spriteVersionNumber === 2 ? 11 : 9
  return (
    <div
      className={cn('h-full w-full bg-no-repeat', className)}
      style={{
        backgroundImage: `url(${pack.previewUrl ?? pack.url})`,
        backgroundSize: pack.previewUrl ? 'contain' : `800% ${rows * 100}%`,
        backgroundPosition: '0 0',
      }}
    />
  )
}

/** 某个模型按它自己保存的外观配置拼出的完整配置（离屏渲染缩略图用） */
function configForModel(base: AiAvatarConfig, model: Live2DModelInfo): AiAvatarConfig {
  const profile = base.profiles[avatarProfileKey('live2d', model.id)] ?? DEFAULT_AVATAR_PROFILE
  return {
    ...base,
    ...profile,
    kind: 'live2d',
    modelId: model.id,
    modelName: avatarDisplayName(model.id, model.name, base.avatarNames),
    version: model.version,
    entry: model.entry,
  }
}

/** 卡片缩略图：本地截图 → 后端存的预览图 → 内置 preview.png → 占位图标 */
function ModelThumb({ model }: { model: Live2DModelInfo }) {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const snapshot = usePetSnapshotFor(model.id, model.entry)
  const [failed, setFailed] = useState(false)
  const builtin = isBuiltinModelId(model.id) ? builtinPreviewUrl(model.entry) : null
  const server =
    !isBuiltinModelId(model.id) && userId && model.previewVersion
      ? live2dApi.previewUrl(userId, model.id, model.entry, model.previewVersion)
      : null
  const src = snapshot ?? (failed ? null : (server ?? builtin))
  if (!src) return <Package size={22} className="text-muted-foreground" />
  return (
    <img
      src={src}
      alt={model.name}
      draggable={false}
      onError={() => setFailed(true)}
      className="h-full w-full object-contain"
    />
  )
}

/** 模型卡片：进入视口时通知父组件排队渲染缩略图 */
function ModelCard({
  model,
  displayName,
  active,
  onSelect,
  onRename,
  onVisible,
}: {
  model: Live2DModelInfo
  displayName: string
  active: boolean
  onSelect: (model: Live2DModelInfo) => void
  onRename: (model: Live2DModelInfo) => void
  onVisible: (modelId: string) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const snapshot = usePetSnapshotFor(model.id, model.entry)
  // 后端已有预览图时直接用图片地址，不必再离屏渲染
  const needsThumb = !snapshot && !model.previewVersion && !isBuiltinModelId(model.id)

  useEffect(() => {
    const el = ref.current
    if (!el || !needsThumb) return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return
        onVisible(model.id)
        observer.disconnect()
      },
      { rootMargin: '160px' },
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [needsThumb, onVisible, model.id])

  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      onClick={() => onSelect(model)}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return
        e.preventDefault()
        onSelect(model)
      }}
      className={cn(
        'group relative cursor-pointer overflow-hidden rounded-lg border text-left transition-colors',
        active ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/60',
      )}
    >
      <div className="flex h-20 items-center justify-center bg-muted/30 p-1.5">
        <ModelThumb model={model} />
      </div>
      <div className="flex items-center gap-1 px-1.5 pb-1">
        <span className="truncate text-[11px] font-medium">{displayName}</span>
        {active && <Check size={11} className="shrink-0 text-primary" />}
      </div>
      <div className="px-1.5 pb-1 text-[10px] text-muted-foreground">
        {model.version === 'cubism2' ? 'Cubism 2.1' : 'Cubism 3/4'}
        {isBuiltinModelId(model.id) ? ' · 内置' : ''}
      </div>
      <button
        type="button"
        data-ui-raw=""
        onClick={(e) => {
          e.stopPropagation()
          onRename(model)
        }}
        aria-label="编辑模型名称"
        title="编辑模型名称"
        className="absolute right-1 top-1 rounded-md bg-background/80 p-1 text-muted-foreground opacity-0 transition-opacity hover:text-primary focus-visible:opacity-100 group-hover:opacity-100"
      >
        <Pencil size={11} />
      </button>
    </div>
  )
}

/**
 * 「AI 形象」总开关卡：总开关 + 类型切换 + 当前类型的形象卡片列表。
 * 选中某张卡片即切换形象，并自动套用该形象上次保存的外观/动作配置；
 * 详细调整与试播仍在形象工作室里。
 */
export function AiAvatarSettingsCard() {
  const avatar = useAiAvatarConfig()
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const pack = usePetxPack(avatar.kind === 'petx' ? avatar.packId : null)
  const { packs, reload: reloadPacks } = usePetxPacks()
  const [models, setModels] = useState<Live2DModelInfo[]>([])
  /** 形象工作室弹窗：保存后不关闭，需要手动关闭 */
  const [studioOpen, setStudioOpen] = useState(false)
  /** 正在改名的模型/形象 */
  const [renameTarget, setRenameTarget] = useState<AvatarRenameTarget | null>(null)
  /** 进入过视口、还没有截图的模型（排队离屏渲染缩略图） */
  const [thumbIds, setThumbIds] = useState<string[]>([])
  const snapshotRevision = usePetSnapshotRevision()
  const isPetx = avatar.kind === 'petx'
  const currentName = isPetx
    ? (pack ? avatarDisplayName(pack.id, pack.displayName, avatar.avatarNames) : avatar.packName)
    : avatar.modelName
  const configured = isPetx ? !!avatar.packId : !!(avatar.modelId && avatar.entry)

  const markVisible = useCallback((modelId: string) => {
    setThumbIds((prev) => (prev.includes(modelId) ? prev : [...prev, modelId]))
  }, [])

  /** 待渲染缩略图的模型：只处理可视区内的，且一次最多 THUMB_BATCH 个 */
  const thumbQueue = useMemo(() => {
    void snapshotRevision
    // 工作室弹窗打开时先把渲染资源让给预览，避免同时挂太多画布
    if (studioOpen) return []
    return thumbIds
      .map((id) => models.find((model) => model.id === id))
      .filter((model): model is Live2DModelInfo => !!model)
      .filter((model) => !isBuiltinModelId(model.id) && !model.previewVersion && !getPetSnapshot(userId, model.id, model.entry))
      .slice(0, THUMB_BATCH)
  }, [thumbIds, models, userId, snapshotRevision, studioOpen])

  const refreshModels = useCallback(async () => {
    try {
      const [builtin, uploaded] = await Promise.all([
        loadBuiltinModels(),
        live2dApi.list().then((res) => res.models).catch(() => [] as Live2DModelInfo[]),
      ])
      setModels([...builtin, ...uploaded])
    } catch {
      /* 列表失败时只展示精灵图分类 */
    }
  }, [])

  useEffect(() => {
    let alive = true
    Promise.all([
      loadBuiltinModels(),
      live2dApi.list().then((res) => res.models).catch(() => [] as Live2DModelInfo[]),
    ])
      .then(([builtin, uploaded]) => {
        if (alive) setModels([...builtin, ...uploaded])
      })
      .catch(() => {
        /* 列表失败时只展示精灵图分类 */
      })
    return () => {
      alive = false
    }
  }, [])

  /** 工作室关闭后重新拉取模型与形象包，展示刚上传/删除/改名的形象 */
  const handleStudioOpenChange = (open: boolean) => {
    setStudioOpen(open)
    if (!open) {
      void refreshModels()
      void reloadPacks()
    }
  }

  /** 选中形象：自动加载该形象上次保存的配置（没有则用默认值） */
  const choosePack = (item: PetxPack) => {
    updateAiAvatarConfig(
      selectAvatar(avatar, {
        kind: 'petx',
        packId: item.id,
        packName: avatarDisplayName(item.id, item.displayName, avatar.avatarNames),
        packEntry: item.entry,
        spriteVersionNumber: item.spriteVersionNumber,
      }),
    )
  }

  const chooseModel = (model: Live2DModelInfo) => {
    updateAiAvatarConfig(
      selectAvatar(avatar, {
        kind: 'live2d',
        modelId: model.id,
        modelName: avatarDisplayName(model.id, model.name, avatar.avatarNames),
        version: model.version,
        entry: model.entry,
      }),
    )
  }

  const openPackRename = (item: PetxPack) => {
    setRenameTarget({
      kind: 'petx',
      id: item.id,
      original: item.displayName,
      current: avatarDisplayName(item.id, item.displayName, avatar.avatarNames),
    })
  }

  const openModelRename = (model: Live2DModelInfo) => {
    setRenameTarget({
      kind: 'live2d',
      id: model.id,
      original: model.name,
      current: avatarDisplayName(model.id, model.name, avatar.avatarNames),
    })
  }

  const handleRenameSave = (value: string) => {
    if (!renameTarget) return
    updateAiAvatarConfig(
      renameAvatarPatch(avatar, renameTarget.kind, renameTarget.id, value, renameTarget.original),
    )
  }

  /** 切换类型：套用该类型下当前形象保存过的配置 */
  const switchKind = (kind: 'live2d' | 'petx') => {
    updateAiAvatarConfig(
      selectAvatar(
        avatar,
        kind === 'petx'
          ? {
              kind,
              packId: avatar.packId,
              packName: avatar.packName,
              packEntry: avatar.packEntry,
              spriteVersionNumber: avatar.spriteVersionNumber,
            }
          : {
              kind,
              modelId: avatar.modelId,
              modelName: avatar.modelName,
              version: avatar.version,
              entry: avatar.entry,
            },
      ),
    )
  }

  return (
    <div className="space-y-3">
      {/* 总开关：关闭后桌宠不渲染，类型切换也一并收起 */}
      <div className="flex items-center gap-3 rounded-lg border border-border bg-card px-3 py-2.5">
        <div className="flex-1">
          <p className="text-xs font-medium">启用 AI 形象</p>
          <p className="text-xs text-muted-foreground mt-0.5">
            开启后 AI 浮动按钮换成所选形象；关闭则只保留普通 Bot 图标
          </p>
        </div>
        <Switch
          checked={avatar.enabled}
          onCheckedChange={(checked) => updateAiAvatarConfig({ enabled: checked })}
        />
      </div>

      {avatar.enabled && (
        <>
          {/* 类型切换：Live2D 模型 / 精灵图（PetX） */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-xs font-medium">形象类型</p>
              <p className="truncate text-xs text-muted-foreground">
                {configured ? `当前：${currentName || '未命名'}` : '尚未选择形象，在下方挑一个'}
              </p>
            </div>
            <div className="inline-flex shrink-0 rounded-lg border border-border p-0.5">
              {([
                { value: 'live2d', label: 'Live2D' },
                { value: 'petx', label: '桌宠' },
              ] as const).map((item) => (
                <button
                  key={item.value}
                  type="button"
                  data-ui-raw=""
                  onClick={() => switchKind(item.value)}
                  className={cn(
                    'rounded-md px-2.5 py-1 text-xs transition-colors',
                    avatar.kind === item.value
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          {/* 形象卡片列表：切换类型时展示对应类别 */}
          <div className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium">{isPetx ? '桌宠形象' : 'Live2D 模型'}</p>
              <span className="text-[11px] text-muted-foreground">点卡片即可切换，配置随形象保存</span>
            </div>
            {isPetx ? (
              packs.length === 0 ? (
                <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
                  还没有可用的桌宠形象，可在形象工作室上传
                </p>
              ) : (
                <div className="grid max-h-64 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                  {packs.map((item) => {
                    const active = avatar.packId === item.id
                    return (
                      <div
                        key={item.id}
                        role="button"
                        tabIndex={0}
                        onClick={() => choosePack(item)}
                        onKeyDown={(e) => {
                          if (e.key !== 'Enter' && e.key !== ' ') return
                          e.preventDefault()
                          choosePack(item)
                        }}
                        className={cn(
                          'group relative cursor-pointer overflow-hidden rounded-lg border text-left transition-colors',
                          active ? 'border-primary bg-primary/5' : 'border-border hover:border-primary/60',
                        )}
                      >
                        <div className="flex h-20 items-center justify-center bg-muted/30 p-1.5">
                          <div className="h-16 w-14 overflow-hidden">
                            <PackThumb pack={item} />
                          </div>
                        </div>
                        <div className="flex items-center gap-1 px-1.5 pb-1">
                          <span className="truncate text-[11px] font-medium">
                            {avatarDisplayName(item.id, item.displayName, avatar.avatarNames)}
                          </span>
                          {active && <Check size={11} className="shrink-0 text-primary" />}
                        </div>
                        <div className="px-1.5 pb-1 text-[10px] text-muted-foreground">
                          V{item.spriteVersionNumber} · {item.source === 'builtin' ? '内置' : '已上传'}
                        </div>
                        <button
                          type="button"
                          data-ui-raw=""
                          onClick={(e) => {
                            e.stopPropagation()
                            openPackRename(item)
                          }}
                          aria-label="编辑形象名称"
                          title="编辑形象名称"
                          className="absolute right-1 top-1 rounded-md bg-background/80 p-1 text-muted-foreground opacity-0 transition-opacity hover:text-primary focus-visible:opacity-100 group-hover:opacity-100"
                        >
                          <Pencil size={11} />
                        </button>
                      </div>
                    )
                  })}
                </div>
              )
            ) : models.length === 0 ? (
              <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
                还没有可用的 Live2D 模型，可在形象工作室上传
              </p>
            ) : (
              <div className="grid max-h-64 grid-cols-3 gap-2 overflow-y-auto sm:grid-cols-4">
                {models.map((model) => (
                  <ModelCard
                    key={model.id}
                    model={model}
                    displayName={avatarDisplayName(model.id, model.name, avatar.avatarNames)}
                    active={avatar.modelId === model.id}
                    onSelect={chooseModel}
                    onRename={openModelRename}
                    onVisible={markVisible}
                  />
                ))}
              </div>
            )}
          </div>

          {/* 具体配置都在工作室 */}
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5">
            <div className="min-w-0">
              <p className="text-sm font-medium">形象工作室</p>
              <p className="text-xs text-muted-foreground">调整外观、活动、校准，并试播每一个动作</p>
            </div>
            <Button size="sm" variant="outline" className="shrink-0" onClick={() => setStudioOpen(true)}>
              <Sparkles size={13} className="mr-1" />
              打开
              <ChevronRight size={13} className="ml-0.5" />
            </Button>
          </div>
        </>
      )}

      {/* 形象工作室弹窗（打开时重新挂载，草稿从当前已保存配置开始） */}
      {studioOpen && <AvatarStudioDialog open onOpenChange={handleStudioOpenChange} />}

      {/* 编辑模型/形象名称 */}
      <AvatarRenameDialog
        target={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSave={handleRenameSave}
      />

      {/* 离屏渲染缩略图：按每个模型自己的外观配置渲染一次并截图缓存 */}
      {!isPetx &&
        thumbQueue.map((model) => (
          <div
            key={`thumb:${model.id}`}
            aria-hidden
            className="pointer-events-none fixed left-0 top-0 -z-10 overflow-hidden opacity-0"
            style={{ width: THUMB_SIZE, height: THUMB_SIZE }}
          >
            <PetAvatar
              config={configForModel(avatar, model)}
              size={THUMB_SIZE}
              active
              state="idle"
              snapshotAs={{ modelId: model.id, entry: model.entry }}
            />
          </div>
        ))}
    </div>
  )
}
