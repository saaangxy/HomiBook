import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, FolderOpen, Package, Pencil, RotateCcw, Sparkles, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { toast } from 'sonner'
import { live2dApi, type Live2DModelInfo } from '@/api/live2d'
import { cn } from '@/lib/utils'
import { dataTransferToZips, fileListToZip } from '@/lib/live2d-folder-zip'
import { builtinPreviewUrl, isBuiltinModelId, loadBuiltinModels } from '@/lib/live2d-builtin'
import {
  ensureLive2DCore,
  removeLive2DCore,
  saveLive2DCore,
  useLive2DCoreStatus,
  type Live2DCoreKind,
} from '@/lib/live2d-core'
import {
  avatarDisplayName,
  renameAvatarPatch,
  updateAiAvatarConfig,
  useAiAvatarConfig,
  type AiAvatarConfig,
  AI_PET_MODEL_SCALE_MIN,
  AI_PET_MODEL_SCALE_MAX,
  AI_PET_SIZE_MIN,
  AI_PET_SIZE_MAX,
  AI_PET_ASPECT_MIN,
  AI_PET_ASPECT_MAX,
  AI_PET_OFFSET_MIN,
  AI_PET_OFFSET_MAX,
  AI_PET_OFFSET_X_MIN,
  AI_PET_OFFSET_X_MAX,
  AI_PET_TUCK_RATIO_MIN,
  AI_PET_TUCK_RATIO_MAX,
  AI_PET_TUCK_ANGLE_MIN,
  AI_PET_TUCK_ANGLE_MAX,
  AI_PET_INTERACTION_DEFAULTS,
  AI_PET_INTERACTION_MAX_COUNT,
  AI_PET_INTERACTION_MAX_LENGTH,
  AI_PET_VOICE_TONES,
} from '@/stores/ai-avatar'

/** 语气选择「不指定」占位值（空字符串映射） */
const NONE_TONE = '__none_tone__'
import { usePetEditorStore } from '@/stores/pet-editor'
import { useAuthStore } from '@/stores/auth'
import { getPetSnapshot } from '@/stores/pet-snapshot'
import { AvatarRenameDialog, type AvatarRenameTarget } from './AvatarRenameDialog'

function formatSize(bytes: number) {
  if (!bytes) return '未知大小'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 模型静态缩略图：内置模型用随包发布的 preview.png，
 * 上传模型用桌宠渲染时截下的图，都没有时显示占位图标。
 */
function ModelThumb({ src, name }: { src: string | null; name: string }) {
  const [failed, setFailed] = useState(false)
  if (!src || failed) {
    return (
      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40">
        <Package size={16} className="text-muted-foreground" />
      </div>
    )
  }
  return (
    <div className="h-10 w-10 shrink-0 overflow-hidden rounded-md border border-border bg-muted/40">
      <img
        src={src}
        alt={name}
        loading="lazy"
        className="h-full w-full object-contain"
        onError={() => setFailed(true)}
      />
    </div>
  )
}

/** 模型不可用时的清空内容 */
const EMPTY_MODEL: Partial<AiAvatarConfig> = {
  enabled: false,
  modelId: null,
  modelName: '',
  version: '',
  entry: '',
}

/**
 * AI 桌宠形象设置：
 * - 内置模型随应用发布，所有账号都可以直接选择
 * - 用户模型上传由后端运行时开关控制，开启后仍按账号隔离
 * - Cubism Core 不由项目打包，由部署管理员上传到自己的服务器（或放到 public/live2d/）
 */
export function Live2DAvatarSettings({
  value,
  onChange,
}: {
  /** 受控模式（形象工作室用）：改动只进草稿，点保存才写回账号配置 */
  value?: AiAvatarConfig
  onChange?: (patch: Partial<AiAvatarConfig>) => void
} = {}) {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  /** 运行库安装在服务器上，只有管理员可以替换 */
  const isAdmin = useAuthStore((s) => s.user?.role === 'ADMIN')
  const storedAvatar = useAiAvatarConfig()
  const avatar = value ?? storedAvatar
  const flashArea = usePetEditorStore((s) => s.flash)
  const coreStatus = useLive2DCoreStatus()
  /** 调整外观参数时顺便让页面上的桌宠显示整体区域边框 */
  const updatePet = (patch: Partial<AiAvatarConfig>) => {
    if (onChange) {
      onChange(patch)
      return
    }
    updateAiAvatarConfig(patch)
    flashArea()
  }

  /** 模型被删除/不可用时清空选择：工作室（受控模式）只改草稿，不动已保存的助手形象 */
  const resetSelection = useCallback(() => {
    if (onChange) {
      onChange(EMPTY_MODEL)
      return
    }
    updateAiAvatarConfig(EMPTY_MODEL)
    flashArea()
  }, [onChange, flashArea])

  const zipInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const core4InputRef = useRef<HTMLInputElement>(null)
  const core2InputRef = useRef<HTMLInputElement>(null)

  const [builtinModels, setBuiltinModels] = useState<Live2DModelInfo[]>([])
  const [uploadedModels, setUploadedModels] = useState<Live2DModelInfo[]>([])
  const [uploadEnabled, setUploadEnabled] = useState(false)
  const [loading, setLoading] = useState(true)
  const [uploading, setUploading] = useState(false)
  const [uploadProgress, setUploadProgress] = useState<{ done: number; total: number } | null>(null)
  const uploadingRef = useRef(false)
  /** 拖拽悬停：高亮上传区域 */
  const [dragOver, setDragOver] = useState(false)
  const [deleting, setDeleting] = useState(false)
  /** 待删除模型：单个删除与批量删除共用同一个确认弹窗 */
  const [deleteTargets, setDeleteTargets] = useState<Live2DModelInfo[] | null>(null)
  /** 正在改名的模型 */
  const [renameTarget, setRenameTarget] = useState<AvatarRenameTarget | null>(null)
  /** 模型下拉：展开状态与搜索关键词 */
  const [pickerOpen, setPickerOpen] = useState(false)
  const [modelQuery, setModelQuery] = useState('')
  const pickerRef = useRef<HTMLDivElement>(null)
  const [coreBusy, setCoreBusy] = useState<Live2DCoreKind | null>(null)
  const [error, setError] = useState('')
  /** 角色台词：AI 生成与编辑状态 */
  const [generatingLines, setGeneratingLines] = useState(false)
  const [linePrompt, setLinePrompt] = useState('')
  const [lineError, setLineError] = useState('')
  const [linesText, setLinesText] = useState(() => avatar.interactionTexts.join('\n'))
  const linesKey = `${userId ?? 'guest'}:${avatar.kind}:${avatar.modelId ?? ''}:${avatar.packId ?? ''}`
  const linesKeyRef = useRef('')
  useEffect(() => {
    if (linesKeyRef.current === linesKey) return
    linesKeyRef.current = linesKey
    // 切换账号/形象时同步台词编辑框；AI 生成或手动输入不会触发这里
    setLinesText(avatar.interactionTexts.join('\n'))
    setLinePrompt('')
    setLineError('')
  }, [linesKey, avatar.interactionTexts])

  const handleInteractTextChange = (value: string) => {
    setLinesText(value)
    const lines = value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, AI_PET_INTERACTION_MAX_COUNT)
      .map((line) => line.slice(0, AI_PET_INTERACTION_MAX_LENGTH))
    updatePet({ interactionTexts: lines })
  }

  /** 让 AI 根据当前角色名称与语气生成互动台词（Live2D 与桌宠共用同一接口） */
  const handleGenerateLines = async () => {
    const name =
      avatarDisplayName(avatar.modelId, avatar.modelName, avatar.avatarNames) ||
      avatar.modelId ||
      '桌宠'
    setGeneratingLines(true)
    setLineError('')
    try {
      const res = await live2dApi.generateAvatarLines({
        name,
        kind: avatar.kind,
        tone: avatar.voiceTone || undefined,
        prompt: linePrompt.trim() || undefined,
        count: 6,
      })
      const lines = res.lines.slice(0, AI_PET_INTERACTION_MAX_COUNT)
      if (lines.length === 0) return
      setLinesText(lines.join('\n'))
      updatePet({ interactionTexts: lines })
    } catch (err) {
      setLineError(err instanceof Error && err.message ? err.message : 'AI 生成台词失败')
    } finally {
      setGeneratingLines(false)
    }
  }

  const handleResetLines = () => {
    const texts = [...AI_PET_INTERACTION_DEFAULTS]
    setLinesText(texts.join('\n'))
    updatePet({ interactionTexts: texts })
  }

  const refresh = useCallback(async () => {
    try {
      const builtin = await loadBuiltinModels()
      // 上传开关由后端运行时返回
      const canUpload = await live2dApi
        .uploadStatus()
        .then((res) => res.enabled)
        .catch(() => false)
      setUploadEnabled(canUpload)
      let uploaded: Live2DModelInfo[] = []
      if (canUpload) {
        const res = await live2dApi.list()
        uploaded = res.models
      }
      setBuiltinModels(builtin)
      setUploadedModels(uploaded)
      setError('')
      // 配置指向的模型不在当前可用列表里（被删除，或公开版关闭了上传）→ 自动关闭
      const available = [...builtin, ...uploaded]
      if (avatar.modelId && !available.some((m) => m.id === avatar.modelId)) {
        resetSelection()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '模型列表加载失败')
    } finally {
      setLoading(false)
    }
  }, [avatar.modelId, resetSelection])

  useEffect(() => {
    // 初始加载：挂载 / 切换账号时拉取内置模型与（可选）账号模型
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId])

  useEffect(() => {
    if (!userId) return
    // 设置页主动加载已保存的 Core，让状态显示准确（缺失时静默失败）
    void ensureLive2DCore('cubism2')
    void ensureLive2DCore('cubism4')
  }, [userId])

  useEffect(() => {
    if (!pickerOpen) return
    // 点击下拉外部 / 按 Esc 收起
    const onPointerDown = (e: PointerEvent) => {
      if (pickerRef.current?.contains(e.target as Node)) return
      setPickerOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [pickerOpen])

  const allModels = [...builtinModels, ...uploadedModels]
  const currentModel = allModels.find((m) => m.id === avatar.modelId) ?? null
  /** 当前模型正在穿的服装（没有多套服装时就是默认那套） */
  const currentEntry = currentModel
    ? currentModel.variants.find((v) => v.entry === avatar.entry)?.entry ?? currentModel.entry
    : ''
  const query = modelQuery.trim().toLowerCase()
  const matchQuery = (model: Live2DModelInfo) =>
    !query ||
    avatarDisplayName(model.id, model.name, avatar.avatarNames).toLowerCase().includes(query) ||
    model.name.toLowerCase().includes(query) ||
    model.entry.toLowerCase().includes(query)
  const filteredBuiltin = builtinModels.filter(matchQuery)
  const filteredUploaded = uploadedModels.filter(matchQuery)

  /** 模型项展示的静态图：本地截图 → 后端已存的预览图 → 内置 preview.png */
  const thumbOf = (model: Live2DModelInfo, entry: string): string | null => {
    const snapshot = getPetSnapshot(userId, model.id, entry)
    if (snapshot) return snapshot
    if (isBuiltinModelId(model.id)) return builtinPreviewUrl(entry)
    return userId && model.previewVersion
      ? live2dApi.previewUrl(userId, model.id, entry, model.previewVersion)
      : null
  }

  const handleSelect = (model: Live2DModelInfo) => {
    updatePet({
      modelId: model.id,
      modelName: avatarDisplayName(model.id, model.name, avatar.avatarNames),
      version: model.version,
      entry: model.entry,
      enabled: true,
    })
  }

  /** 逐个上传多个模型；最后一个成功项自动设为当前模型 */
  const uploadBatch = async (files: File[]) => {
    if (files.length === 0 || uploadingRef.current) return
    uploadingRef.current = true
    setUploading(true)
    setError('')
    setUploadProgress({ done: 0, total: files.length })
    let success = 0
    const warnings: string[] = []
    const failures: string[] = []
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        setUploadProgress({ done: i, total: files.length })
        if (!/\.zip$/i.test(file.name)) {
          failures.push(`${file.name}：不是 zip`)
          continue
        }
        try {
          const res = await live2dApi.upload(file)
          success++
          if (res.warnings?.length) warnings.push(...res.warnings)
          updatePet({
            enabled: true,
            modelId: res.model.id,
            modelName: avatarDisplayName(res.model.id, res.model.name, avatar.avatarNames),
            version: res.model.version,
            entry: res.model.entry,
          })
        } catch (err) {
          failures.push(`${file.name}：${err instanceof Error ? err.message : '上传失败'}`)
        }
      }
      await refresh()
      if (success > 0) {
        toast.success(files.length > 1 ? `成功上传 ${success}/${files.length} 个模型` : '模型上传成功')
      }
      if (warnings.length > 0) toast.warning(warnings.slice(0, 3).join('；'))
      if (failures.length > 0) toast.error(failures.slice(0, 2).join('；'))
    } finally {
      uploadingRef.current = false
      setUploading(false)
      setUploadProgress(null)
      if (zipInputRef.current) zipInputRef.current.value = ''
      if (folderInputRef.current) folderInputRef.current.value = ''
    }
  }

  const handleUpload = (files: FileList | null | undefined) => {
    if (!files || files.length === 0) return
    void uploadBatch(Array.from(files))
  }

  /** 文件夹选择：前端打成一个 zip 再上传 */
  const handleFolderInput = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || uploadingRef.current) return
    setUploading(true)
    setError('')
    try {
      const zipped = await fileListToZip(fileList)
      if (!zipped) {
        toast.error('文件夹里没有可上传的文件')
        return
      }
      setUploading(false)
      await uploadBatch([zipped])
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '读取文件夹失败')
    } finally {
      setUploading(false)
      if (folderInputRef.current) folderInputRef.current.value = ''
    }
  }

  /** 在模型列表里直接切服装（同一模型的不同 model*.json） */
  const handleSelectVariant = (model: Live2DModelInfo, entry: string) => {
    const variant = model.variants.find((v) => v.entry === entry)
    updatePet({
      enabled: true,
      modelId: model.id,
      modelName: avatarDisplayName(model.id, model.name, avatar.avatarNames),
      version: model.version,
      entry: variant?.entry ?? model.entry,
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
    updatePet(
      renameAvatarPatch(avatar, renameTarget.kind, renameTarget.id, value, renameTarget.original),
    )
  }

  const handleCoreFile = async (kind: Live2DCoreKind, fileList: FileList | null) => {
    const file = fileList?.[0]
    if (!file) return
    setCoreBusy(kind)
    try {
      const { needsReload } = await saveLive2DCore(kind, file)
      toast.success(needsReload ? '运行库已保存到服务器，刷新页面后生效' : '运行库已安装到服务器')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '运行库安装失败')
    } finally {
      setCoreBusy(null)
      if (core4InputRef.current) core4InputRef.current.value = ''
      if (core2InputRef.current) core2InputRef.current.value = ''
    }
  }

  const handleCoreRemove = async (kind: Live2DCoreKind) => {
    setCoreBusy(kind)
    try {
      const { needsReload } = await removeLive2DCore(kind)
      toast.success(needsReload ? '已从服务器移除，刷新页面后生效' : '已从服务器移除')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '移除失败')
    } finally {
      setCoreBusy(null)
    }
  }

  /** 单个删除：确认后调用删除接口 */
  const confirmDelete = async () => {
    const targets = deleteTargets
    if (!targets || targets.length === 0 || deleting) return
    setDeleting(true)
    let success = 0
    const failures: string[] = []
    try {
      for (const model of targets) {
        try {
          await live2dApi.remove(model.id)
          success++
        } catch (err) {
          failures.push(`${model.name}：${err instanceof Error ? err.message : '删除失败'}`)
        }
      }
      if (targets.some((m) => m.id === avatar.modelId)) resetSelection()
      setDeleteTargets(null)
      await refresh()
      if (success > 0) toast.success('模型已删除')
      if (failures.length > 0) toast.error(failures.slice(0, 2).join('；'))
    } finally {
      setDeleting(false)
    }
  }

  /** 下拉里的单个模型项：静态图 + 名称 + 改名/删除（换装在顶部当前模型那一行） */
  const renderModelItem = (model: Live2DModelInfo, owned: boolean) => {
    const selected = avatar.modelId === model.id
    const displayName = avatarDisplayName(model.id, model.name, avatar.avatarNames)
    const currentEntry = selected
      ? model.variants.find((v) => v.entry === avatar.entry)?.entry ?? model.entry
      : model.entry
    return (
      <div
        key={model.id}
        className={cn(
          'flex items-center gap-1.5 rounded-md px-1.5 py-1.5',
          selected ? 'bg-primary/5' : 'hover:bg-muted/60',
        )}
      >
        <button
          type="button"
          data-ui-raw=""
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
          onClick={() => {
            handleSelect(model)
            setPickerOpen(false)
          }}
        >
          <ModelThumb
            key={`${model.id}:${currentEntry}`}
            src={thumbOf(model, currentEntry)}
            name={displayName}
          />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1">
              <span
                className={cn(
                  'truncate text-xs font-medium',
                  selected && 'text-primary',
                )}
              >
                {displayName}
              </span>
              {selected && <Check size={12} className="shrink-0 text-primary" />}
            </span>
            <span className="block truncate text-[11px] text-muted-foreground">
              {model.version === 'cubism2' ? 'Cubism 2.1' : 'Cubism 3/4'}
              {!owned ? ' · 内置' : ''}
              {owned ? ` · ${formatSize(model.size)}` : ''}
              {model.variants.length > 1 ? ` · ${model.variants.length} 套服装` : ''}
            </span>
          </span>
        </button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-6 w-6 shrink-0 text-muted-foreground hover:text-primary"
          disabled={deleting}
          onClick={() => openModelRename(model)}
          title="编辑模型名称"
        >
          <Pencil size={12} />
        </Button>
        {owned && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-6 w-6 shrink-0 text-muted-foreground hover:text-destructive"
            disabled={deleting}
            onClick={() => setDeleteTargets([model])}
            title="删除模型"
          >
            <Trash2 size={12} />
          </Button>
        )}
      </div>
    )
  }

  const uploadText = uploading
    ? uploadProgress
      ? `上传中 ${Math.min(uploadProgress.done + 1, uploadProgress.total)}/${uploadProgress.total}`
      : '上传中…'
    : '上传 zip'

  return (
    <div className="space-y-4">
      {/* 启用开关已上移到「AI 形象」总开关（设置页 / 形象工作室顶部），这里只保留模型相关配置 */}

      {/* 模型：左上角可搜索下拉，选中即切换（内置 + 我的模型） */}
      <div className="space-y-2 p-3 bg-card border border-border rounded-lg">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs font-medium">模型</Label>
          <span className="text-[11px] text-muted-foreground">
            {loading ? '加载中…' : `共 ${allModels.length} 个可选`}
          </span>
        </div>

        <div ref={pickerRef} className="relative">
          <div className="flex w-full items-center gap-2 rounded-lg border border-border bg-background px-2.5 py-2 transition-colors hover:border-primary/40">
            <button
              type="button"
              data-ui-raw=""
              className="flex min-w-0 flex-1 items-center gap-2 text-left"
              aria-expanded={pickerOpen}
              onClick={() => setPickerOpen((open) => !open)}
            >
              {currentModel ? (
                <ModelThumb
                  key={`${currentModel.id}:${avatar.entry}`}
                  src={thumbOf(currentModel, avatar.entry)}
                  name={currentModel.name}
                />
              ) : (
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md border border-border bg-muted/40">
                  <Package size={16} className="text-muted-foreground" />
                </div>
              )}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">
                  {currentModel
                    ? avatarDisplayName(currentModel.id, currentModel.name, avatar.avatarNames)
                    : '未选择模型'}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {currentModel
                    ? `${currentModel.version === 'cubism2' ? 'Cubism 2.1' : 'Cubism 3/4'} · ${
                        isBuiltinModelId(currentModel.id) ? '内置' : formatSize(currentModel.size)
                      }`
                    : loading
                      ? '正在加载模型…'
                      : '点击从列表里选择'}
                </span>
              </span>
            </button>
            {/* 服装切换：直接在当前模型这一行换装，不用展开列表 */}
            {currentModel && currentModel.variants.length > 1 && (
              <Select
                value={currentEntry}
                onValueChange={(entry) => handleSelectVariant(currentModel, entry)}
              >
                <SelectTrigger
                  className="h-7 w-[108px] shrink-0 px-2 text-[11px]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <SelectValue placeholder="服装" />
                </SelectTrigger>
                <SelectContent>
                  {currentModel.variants.map((variant) => (
                    <SelectItem key={variant.entry} value={variant.entry} className="text-xs">
                      {variant.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <button
              type="button"
              data-ui-raw=""
              aria-label={pickerOpen ? '收起模型列表' : '展开模型列表'}
              className="shrink-0"
              onClick={() => setPickerOpen((open) => !open)}
            >
              <ChevronDown
                className={cn(
                  'h-4 w-4 text-muted-foreground transition-transform',
                  pickerOpen && 'rotate-180',
                )}
              />
            </button>
          </div>

          {pickerOpen && (
            <div className="absolute left-0 top-full z-50 mt-1 w-full overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg">
              <div className="border-b border-border p-2">
                <Input
                  autoFocus
                  value={modelQuery}
                  onChange={(e) => setModelQuery(e.target.value)}
                  placeholder="搜索模型名称"
                  className="h-8 text-xs"
                />
              </div>
              <div className="max-h-[300px] overflow-y-auto p-1">
                {loading ? (
                  <div className="flex items-center justify-center py-6">
                    <Spinner />
                  </div>
                ) : (
                  <>
                    {filteredBuiltin.length > 0 && (
                      <>
                        <p className="px-1.5 pb-1 pt-1 text-[11px] text-muted-foreground">
                          内置模型
                        </p>
                        {filteredBuiltin.map((model) => renderModelItem(model, false))}
                      </>
                    )}
                    {uploadEnabled && filteredUploaded.length > 0 && (
                      <>
                        <p className="px-1.5 pb-1 pt-2 text-[11px] text-muted-foreground">
                          我的模型
                        </p>
                        {filteredUploaded.map((model) => renderModelItem(model, true))}
                      </>
                    )}
                    {filteredBuiltin.length === 0 &&
                      (!uploadEnabled || filteredUploaded.length === 0) && (
                        <p className="px-2 py-6 text-center text-[11px] leading-relaxed text-muted-foreground">
                          {query
                            ? '没有匹配的模型'
                            : builtinModels.length === 0
                              ? '还没有内置模型。把模型文件夹放到 public/live2d/models/ 下，并在 models.json 中登记即可。'
                              : '还没有上传模型，可直接拖入 zip 或文件夹上传'}
                        </p>
                      )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 上传：拖入 zip / 文件夹即可，按钮也放在这里 */}
        {uploadEnabled && (
          <div
            className={cn(
              'flex items-center gap-2 rounded-lg border border-dashed px-2.5 py-1.5 transition-colors',
              dragOver ? 'border-primary bg-primary/10' : 'border-border',
            )}
            onDragEnter={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragOver={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={(e) => {
              // 只有真正离开整个区域才取消高亮（子元素间移动也会触发 leave）
              if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
              setDragOver(false)
            }}
            onDrop={(e) => {
              e.preventDefault()
              setDragOver(false)
              void (async () => {
                try {
                  const zips = await dataTransferToZips(e.dataTransfer)
                  if (zips.length === 0) {
                    toast.error('请拖入 zip 或包含模型的文件夹')
                    return
                  }
                  await uploadBatch(zips)
                } catch {
                  toast.error('读取拖入内容失败')
                }
              })()
            }}
          >
            <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
              {uploading
                ? uploadProgress
                  ? `正在上传 ${Math.min(uploadProgress.done + 1, uploadProgress.total)}/${uploadProgress.total}…`
                  : '正在上传…'
                : dragOver
                  ? '松开鼠标即可批量上传'
                  : '可拖入 zip 或文件夹，或点击右侧按钮上传'}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 text-xs"
              disabled={uploading}
              onClick={() => folderInputRef.current?.click()}
            >
              <FolderOpen size={12} className="mr-1" />
              上传文件夹
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 shrink-0 text-xs"
              disabled={uploading}
              onClick={() => zipInputRef.current?.click()}
            >
              {uploading ? <Spinner size="sm" className="mr-1" /> : <Upload size={12} className="mr-1" />}
              {uploadText}
            </Button>
            <input
              ref={zipInputRef}
              type="file"
              multiple
              accept=".zip,application/zip"
              className="hidden"
              onChange={(e) => handleUpload(e.target.files)}
            />
            <input
              ref={folderInputRef}
              type="file"
              multiple
              className="hidden"
              onChange={(e) => void handleFolderInput(e.target.files)}
              {...({ webkitdirectory: '' } as Record<string, string>)}
            />
          </div>
        )}

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          切换模型后，预览会自动套用该模型保存的尺寸与动作设置
        </p>
      </div>

      {/* 运行库：项目不打包 Core，由部署管理员上传到服务器，全站共享 */}
      <div className="space-y-2 p-3 bg-card border border-border rounded-lg">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs font-medium">Live2D 运行库</Label>
          <span className="text-[11px] text-muted-foreground">安装到部署服务器，全站共享</span>
        </div>

        {(
          [
            {
              kind: 'cubism4' as const,
              title: 'Cubism 3 / 4 Core',
              file: 'live2dcubismcore.min.js',
              ready: coreStatus.cubism4,
              version: coreStatus.cubism4Version,
              ref: core4InputRef,
            },
            {
              kind: 'cubism2' as const,
              title: 'Cubism 2.1 Core',
              file: 'live2d.min.js',
              ready: coreStatus.cubism2,
              version: coreStatus.cubism2Version,
              ref: core2InputRef,
            },
          ] as const
        ).map((item) => (
          <div
            key={item.kind}
            className="flex items-center gap-2 rounded-lg border border-border px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs font-medium">{item.title}</p>
              <p className="truncate text-[11px] text-muted-foreground">
                {item.ready
                  ? `已安装${item.version ? ` · ${item.version}` : ''}`
                  : `未安装 · 需要 ${item.file}`}
              </p>
            </div>
            <input
              ref={item.ref}
              type="file"
              accept=".js,text/javascript,application/javascript"
              className="hidden"
              onChange={(e) => void handleCoreFile(item.kind, e.target.files)}
            />
            {isAdmin ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 shrink-0 text-xs"
                  disabled={coreBusy !== null}
                  onClick={() => item.ref.current?.click()}
                >
                  {coreBusy === item.kind ? <Spinner size="sm" className="mr-1" /> : <Upload size={12} className="mr-1" />}
                  上传
                </Button>
                {item.ready && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 shrink-0 text-xs text-muted-foreground hover:text-destructive"
                    disabled={coreBusy !== null}
                    onClick={() => void handleCoreRemove(item.kind)}
                  >
                    移除
                  </Button>
                )}
              </>
            ) : (
              <span className="shrink-0 text-[11px] text-muted-foreground">由管理员安装</span>
            )}
          </div>
        ))}

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          Core 是 Live2D 的专有运行库，本项目不打包。管理员上传后保存在
          （uploads 目录），全站共享。可从
          <a
            href="https://www.live2d.com/download/cubism-sdk/download-web/"
            target="_blank"
            rel="noreferrer"
            className="mx-0.5 underline"
          >
            Live2D 官方 SDK
          </a>
          获取并自行同意其协议；
          Cubism 2.1 官方已停止分发，需要自备兼容的 live2d.min.js。部分 Cubism 5.x Core
          会让老模型全透明，遇到时建议改用 4.2。
        </p>
      </div>

      {/* 外观参数合并成一张紧凑卡片（整体尺寸在工作室的外观卡里统一调整） */}
      <div className="space-y-3 p-3 bg-card border border-border rounded-lg">
        <div className="grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium">模型大小</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{avatar.size}px</span>
            </div>
            <input
              type="range"
              min={AI_PET_SIZE_MIN}
              max={AI_PET_SIZE_MAX}
              step={4}
              value={avatar.size}
              onChange={(e) => updatePet({ size: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium">模型缩放</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{avatar.modelScale}%</span>
            </div>
            <input
              type="range"
              min={AI_PET_MODEL_SCALE_MIN}
              max={AI_PET_MODEL_SCALE_MAX}
              step={5}
              value={avatar.modelScale}
              onChange={(e) => updatePet({ modelScale: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium">模型长宽比</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{avatar.aspect}%</span>
            </div>
            <input
              type="range"
              min={AI_PET_ASPECT_MIN}
              max={AI_PET_ASPECT_MAX}
              step={5}
              value={avatar.aspect}
              onChange={(e) => updatePet({ aspect: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium">上下位置</Label>
              <span className="text-xs tabular-nums text-muted-foreground">
                {avatar.offsetY > 0 ? `+${avatar.offsetY}` : avatar.offsetY}%
              </span>
            </div>
            <input
              type="range"
              min={AI_PET_OFFSET_MIN}
              max={AI_PET_OFFSET_MAX}
              step={2}
              value={avatar.offsetY}
              onChange={(e) => updatePet({ offsetY: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium">左右位置</Label>
              <span className="text-xs tabular-nums text-muted-foreground">
                {avatar.offsetX > 0 ? `+${avatar.offsetX}` : avatar.offsetX}%
              </span>
            </div>
            <input
              type="range"
              min={AI_PET_OFFSET_X_MIN}
              max={AI_PET_OFFSET_X_MAX}
              step={2}
              value={avatar.offsetX}
              onChange={(e) => updatePet({ offsetX: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium">贴边隐藏比例</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{avatar.tuckRatio}%</span>
            </div>
            <input
              type="range"
              min={AI_PET_TUCK_RATIO_MIN}
              max={AI_PET_TUCK_RATIO_MAX}
              step={1}
              value={avatar.tuckRatio}
              onChange={(e) => updatePet({ tuckRatio: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
          </div>
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs font-medium">贴边倾斜角度</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{avatar.tuckAngle}°</span>
            </div>
            <input
              type="range"
              min={AI_PET_TUCK_ANGLE_MIN}
              max={AI_PET_TUCK_ANGLE_MAX}
              step={1}
              value={avatar.tuckAngle}
              onChange={(e) => updatePet({ tuckAngle: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
          </div>
        </div>

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          缩放与长宽比只影响角色本身；上下左右用于校正模型在区域内的位置；固定在角落并贴到屏幕边缘时按「贴边隐藏比例 / 角度」收起
        </p>
      </div>

      <div className="space-y-2 p-3 bg-card border border-border rounded-lg">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs font-medium">角色台词</Label>
          <span className="text-xs text-muted-foreground">一行一条 · 右键互动时随机展示</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Label className="text-xs text-muted-foreground">语气</Label>
          <Select
            value={avatar.voiceTone || NONE_TONE}
            onValueChange={(v) => updatePet({ voiceTone: v === NONE_TONE ? '' : v })}
          >
            <SelectTrigger data-ui-raw="" className="h-8 w-32 rounded-lg border border-border bg-background px-2 text-xs">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="z-[70]">
              <SelectItem value={NONE_TONE}>无</SelectItem>
              {AI_PET_VOICE_TONES.map((tone) => (
                <SelectItem key={tone} value={tone}>{tone}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="text-[11px] text-muted-foreground">选中后会提供给 AI 生成台词，并动态注入助手对话</span>
        </div>
        <Textarea
          value={linesText}
          rows={3}
          placeholder={AI_PET_INTERACTION_DEFAULTS.join('\n')}
          onChange={(e) => handleInteractTextChange(e.target.value)}
          className="text-xs"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={linePrompt}
            onChange={(e) => setLinePrompt(e.target.value)}
            maxLength={300}
            placeholder="AI 提示词（可选）：补充要求，例如：多提到记账和省钱，句子俏皮一点"
            className="h-8 min-w-[160px] flex-1 text-xs"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 shrink-0 text-xs"
            disabled={generatingLines}
            title="根据当前形象名称与语气，让 AI 生成 6 句角色台词（需要先在设置中配置 AI 模型）"
            onClick={() => void handleGenerateLines()}
          >
            <Sparkles size={13} className={cn('mr-1', generatingLines && 'animate-pulse')} />
            {generatingLines ? 'AI 生成中…' : 'AI 生成台词'}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 shrink-0 text-xs"
            onClick={handleResetLines}
          >
            <RotateCcw size={13} className="mr-1" />
            恢复默认
          </Button>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            右键桌宠时随机展示一条，并播放互动动作；留空则使用默认文本
          </p>
          <span className="text-[11px] text-muted-foreground">
            {avatar.interactionTexts.length}/{AI_PET_INTERACTION_MAX_COUNT} 条
          </span>
        </div>
        {lineError && <p className="text-[11px] text-destructive">{lineError}</p>}
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      <p className="text-xs leading-relaxed text-muted-foreground">
        内置模型来自 Live2D 官方示例或其他已授权素材，使用前请确认对应许可；用户上传的模型需自行确保素材版权。
        Cubism Core 为 Live2D 专有运行时，本项目不打包，由使用者自行提供并遵守 Live2D 协议。
      </p>

      <AvatarRenameDialog
        target={renameTarget}
        onClose={() => setRenameTarget(null)}
        onSave={handleRenameSave}
      />

      <Dialog
        open={!!deleteTargets}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTargets(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>删除模型</DialogTitle>
            <DialogDescription>
              确定删除模型「{deleteTargets?.[0]?.name ?? ''}」吗？该操作不可恢复。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={deleting} onClick={() => setDeleteTargets(null)}>
              取消
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void confirmDelete()}>
              {deleting ? '删除中…' : '删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
