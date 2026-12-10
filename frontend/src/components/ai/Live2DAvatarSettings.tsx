import { useCallback, useEffect, useRef, useState } from 'react'
import { FolderOpen, Package, Trash2, Upload } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Textarea } from '@/components/ui/textarea'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Spinner } from '@/components/ui/spinner'
import { toast } from 'sonner'
import { live2dApi, type Live2DModelInfo } from '@/api/live2d'
import { cn } from '@/lib/utils'
import { dataTransferToZips, fileListToZip } from '@/lib/live2d-folder-zip'
import { loadBuiltinModels } from '@/lib/live2d-builtin'
import {
  ensureLive2DCore,
  removeLive2DCore,
  saveLive2DCore,
  useLive2DCoreStatus,
  type Live2DCoreKind,
} from '@/lib/live2d-core'
import {
  updateAiAvatarConfig,
  useAiAvatarConfig,
  AI_PET_SIZE_MIN,
  AI_PET_SIZE_MAX,
  AI_PET_MODEL_SCALE_MIN,
  AI_PET_MODEL_SCALE_MAX,
  AI_PET_ASPECT_MIN,
  AI_PET_ASPECT_MAX,
  AI_PET_OFFSET_MIN,
  AI_PET_OFFSET_MAX,
  AI_PET_OFFSET_X_MIN,
  AI_PET_OFFSET_X_MAX,
  AI_PET_INTERACTION_DEFAULTS,
  AI_PET_INTERACTION_MAX_COUNT,
  AI_PET_INTERACTION_MAX_LENGTH,
} from '@/stores/ai-avatar'
import { usePetEditorStore } from '@/stores/pet-editor'
import { useAuthStore } from '@/stores/auth'

function formatSize(bytes: number) {
  if (!bytes) return '未知大小'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

function resetConfig() {
  updateAiAvatarConfig({ enabled: false, modelId: null, modelName: '', version: '', entry: '' })
}

/**
 * AI 桌宠形象设置：
 * - 内置模型随应用发布，所有账号都可以直接选择
 * - 用户模型上传由后端运行时开关控制，开启后仍按账号隔离
 * - Cubism Core 不由项目打包，由部署管理员上传到自己的服务器（或放到 public/live2d/）
 */
export function Live2DAvatarSettings() {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  /** 运行库安装在服务器上，只有管理员可以替换 */
  const isAdmin = useAuthStore((s) => s.user?.role === 'ADMIN')
  const avatar = useAiAvatarConfig()
  const flashArea = usePetEditorStore((s) => s.flash)
  const coreStatus = useLive2DCoreStatus()
  /** 调整外观参数时顺便让页面上的桌宠显示整体区域边框 */
  const updatePet = (patch: Parameters<typeof updateAiAvatarConfig>[0]) => {
    updateAiAvatarConfig(patch)
    flashArea()
  }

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
  const [dragOver, setDragOver] = useState(false)
  const [deleting, setDeleting] = useState(false)
  /** 待删除模型：单个删除与批量删除共用同一个确认弹窗 */
  const [deleteTargets, setDeleteTargets] = useState<Live2DModelInfo[] | null>(null)
  /** 批量删除勾选的模型 id */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [coreBusy, setCoreBusy] = useState<Live2DCoreKind | null>(null)
  const [error, setError] = useState('')

  const handleInteractTextChange = (value: string) => {
    const lines = value
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, AI_PET_INTERACTION_MAX_COUNT)
      .map((line) => line.slice(0, AI_PET_INTERACTION_MAX_LENGTH))
    updateAiAvatarConfig({ interactionTexts: lines })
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
      // 已被删除的模型不再保留在勾选集合里
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev
        const next = new Set([...prev].filter((id) => uploaded.some((m) => m.id === id)))
        return next.size === prev.size ? prev : next
      })
      setError('')
      // 配置指向的模型不在当前可用列表里（被删除，或公开版关闭了上传）→ 自动关闭
      const available = [...builtin, ...uploaded]
      if (avatar.modelId && !available.some((m) => m.id === avatar.modelId)) {
        resetConfig()
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '模型列表加载失败')
    } finally {
      setLoading(false)
    }
  }, [avatar.modelId])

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

  const availableModels = [...builtinModels, ...uploadedModels]

  const handleToggle = (checked: boolean) => {
    if (!checked) {
      updateAiAvatarConfig({ enabled: false })
      return
    }
    const current = availableModels.find((m) => m.id === avatar.modelId) ?? availableModels[0]
    if (!current) {
      toast.error('请先选择一个内置模型，或上传模型')
      return
    }
    updateAiAvatarConfig({
      enabled: true,
      modelId: current.id,
      modelName: current.name,
      version: current.version,
      // 重新开启时保留当前服装，避免跳回 default
      entry: current.id === avatar.modelId && avatar.entry ? avatar.entry : current.entry,
    })
  }

  const handleSelect = (model: Live2DModelInfo) => {
    updateAiAvatarConfig({
      modelId: model.id,
      modelName: model.name,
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
          updateAiAvatarConfig({
            enabled: true,
            modelId: res.model.id,
            modelName: res.model.name,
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
    updateAiAvatarConfig({
      enabled: true,
      modelId: model.id,
      modelName: model.name,
      version: model.version,
      entry: variant?.entry ?? model.entry,
    })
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

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const allSelected = uploadedModels.length > 0 && uploadedModels.every((m) => selectedIds.has(m.id))

  const toggleSelectAll = () => {
    setSelectedIds(allSelected ? new Set() : new Set(uploadedModels.map((m) => m.id)))
  }

  /** 单个 / 批量删除共用：逐个调用删除接口，最后汇总结果 */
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
      if (targets.some((m) => m.id === avatar.modelId)) resetConfig()
      setDeleteTargets(null)
      setSelectedIds(new Set())
      await refresh()
      if (success > 0) {
        toast.success(targets.length > 1 ? `已删除 ${success}/${targets.length} 个模型` : '模型已删除')
      }
      if (failures.length > 0) toast.error(failures.slice(0, 2).join('；'))
    } finally {
      setDeleting(false)
    }
  }

  const uploadText = uploading
    ? uploadProgress
      ? `上传中 ${Math.min(uploadProgress.done + 1, uploadProgress.total)}/${uploadProgress.total}`
      : '上传中…'
    : '上传 zip'

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-3 px-3 py-2.5 bg-card border border-border rounded-lg">
        <div className="flex-1">
          <Label className="text-xs font-medium">启用 Live2D 形象</Label>
          <p className="text-xs text-muted-foreground mt-0.5">
            开启后 AI 浮动按钮换成所选模型；缺少运行库时会降级为 Bot 图标
          </p>
        </div>
        <Switch checked={avatar.enabled} onCheckedChange={handleToggle} disabled={loading} />
      </div>

      {/* 内置模型：随应用发布，不需要上传，也不受账号隔离 */}
      <div className="space-y-2 p-3 bg-card border border-border rounded-lg">
        <div className="flex items-center justify-between gap-2">
          <Label className="text-xs font-medium">内置模型</Label>
          <span className="text-[11px] text-muted-foreground">所有账号可选</span>
        </div>
        {loading ? (
          <div className="flex items-center justify-center py-4">
            <Spinner />
          </div>
        ) : builtinModels.length === 0 ? (
          <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-[11px] leading-relaxed text-muted-foreground">
            还没有内置模型。把模型文件夹放到 public/live2d/models/ 下，并在 models.json
            中登记即可。
          </p>
        ) : (
          <div className="space-y-2">
            {builtinModels.map((model) => {
              const selected = avatar.modelId === model.id
              const currentEntry = selected
                ? model.variants.find((v) => v.entry === avatar.entry)?.entry ?? model.entry
                : model.entry
              return (
                <div
                  key={model.id}
                  className={cn(
                    'flex items-center gap-2 rounded-lg border px-3 py-2',
                    selected ? 'border-primary/50 bg-primary/5' : 'border-border',
                  )}
                >
                  <Package size={14} className="shrink-0 text-muted-foreground" />
                  <button
                    type="button"
                    className="min-w-0 flex-1 text-left"
                    onClick={() => handleSelect(model)}
                  >
                    <span className="block truncate text-sm">{model.name}</span>
                    <span className="text-xs text-muted-foreground">
                      {model.version === 'cubism2' ? 'Cubism 2.1' : 'Cubism 3/4'}
                      {model.variants.length > 1 ? ` · ${model.variants.length} 套服装` : ''}
                    </span>
                  </button>
                  {model.variants.length > 1 && (
                    <Select
                      value={currentEntry}
                      onValueChange={(entry) => handleSelectVariant(model, entry)}
                    >
                      <SelectTrigger className="h-7 w-[120px] shrink-0 text-xs">
                        <SelectValue placeholder="选择服装" />
                      </SelectTrigger>
                      <SelectContent>
                        {model.variants.map((variant) => (
                          <SelectItem key={variant.entry} value={variant.entry} className="text-xs">
                            {variant.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                </div>
              )
            })}
          </div>
        )}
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
                  {coreBusy === item.kind ? <Spinner className="mr-1 h-3 w-3" /> : <Upload size={12} className="mr-1" />}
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

      {/* 外观参数合并成一张紧凑卡片 */}
      <div className="space-y-3 p-3 bg-card border border-border rounded-lg">
        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label className="text-xs font-medium">整体区域大小</Label>
            <span className="text-xs tabular-nums text-muted-foreground">{avatar.size}px</span>
          </div>
          <input
            type="range"
            min={AI_PET_SIZE_MIN}
            max={AI_PET_SIZE_MAX}
            step={8}
            value={avatar.size}
            onChange={(e) => updatePet({ size: Number(e.target.value) })}
            className="w-full accent-[hsl(var(--primary))]"
          />
        </div>

        <div className="grid grid-cols-1 gap-x-5 gap-y-3 sm:grid-cols-2">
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
        </div>

        <p className="text-[11px] leading-relaxed text-muted-foreground">
          缩放与长宽比只影响角色本身；上下左右用于校正模型在区域内的位置
        </p>
      </div>

      <div className="space-y-2 p-3 bg-card border border-border rounded-lg">
        <div className="flex items-center justify-between">
          <Label className="text-xs font-medium">右键互动文本</Label>
          <span className="text-xs text-muted-foreground">一行一条</span>
        </div>
        <Textarea
          // 非受控 + 按账号重建：输入时不回写 state，避免光标跳动
          key={userId ?? 'guest'}
          defaultValue={avatar.interactionTexts.join('\n')}
          rows={3}
          placeholder={AI_PET_INTERACTION_DEFAULTS.join('\n')}
          onChange={(e) => handleInteractTextChange(e.target.value)}
          className="text-xs"
        />
        <p className="text-xs text-muted-foreground">
          右键桌宠时随机展示一条，并播放互动动作；留空则使用默认文本
        </p>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {uploadEnabled && (
        <div
          className={cn(
            'space-y-2 rounded-lg p-3 transition-colors',
            dragOver && 'bg-primary/5 ring-2 ring-primary/40',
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
          <div className="flex items-center justify-between gap-2">
            <Label className="min-w-0 truncate text-xs">我的模型（仅当前账号可见）</Label>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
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
                className="h-7 text-xs"
                disabled={uploading}
                onClick={() => zipInputRef.current?.click()}
              >
                {uploading ? <Spinner className="mr-1 h-3 w-3" /> : <Upload size={12} className="mr-1" />}
                {uploadText}
              </Button>
            </div>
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

          <div
            className={cn(
              'rounded-lg border border-dashed px-3 py-2 text-center text-xs',
              dragOver
                ? 'border-primary bg-primary/10 text-primary'
                : 'border-border text-muted-foreground',
            )}
          >
            {uploading
              ? uploadProgress
                ? `正在上传 ${Math.min(uploadProgress.done + 1, uploadProgress.total)}/${uploadProgress.total}…`
                : '正在上传…'
              : dragOver
                ? '松开鼠标即可批量上传'
                : '可一次拖入多个 zip 或文件夹'}
          </div>

          {uploadedModels.length > 0 && !loading && (
            <div className="flex items-center justify-between gap-2 px-0.5">
              <label className="flex cursor-pointer select-none items-center gap-1.5 text-xs text-muted-foreground">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-[hsl(var(--primary))]"
                  checked={allSelected}
                  disabled={deleting}
                  onChange={toggleSelectAll}
                />
                全选
              </label>
              <div className="flex items-center gap-2">
                {selectedIds.size > 0 && (
                  <span className="text-xs text-muted-foreground">已选 {selectedIds.size} 个</span>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs text-destructive hover:text-destructive"
                  disabled={selectedIds.size === 0 || uploading || deleting}
                  onClick={() => setDeleteTargets(uploadedModels.filter((m) => selectedIds.has(m.id)))}
                >
                  <Trash2 size={12} className="mr-1" />
                  删除所选
                </Button>
              </div>
            </div>
          )}

          {uploadedModels.length === 0 ? (
            <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
              还没有上传模型。上传或拖入包含 .model3.json / .model.json 的 zip 或文件夹即可启用
            </p>
          ) : (
            <div className="space-y-2">
              {uploadedModels.map((model) => {
                const selected = avatar.modelId === model.id
                return (
                  <div
                    key={model.id}
                    className={cn(
                      'flex items-center gap-3 rounded-lg border px-3 py-2',
                      selected ? 'border-primary/50 bg-primary/5' : 'border-border',
                    )}
                  >
                    <input
                      type="checkbox"
                      className="h-3.5 w-3.5 shrink-0 accent-[hsl(var(--primary))]"
                      checked={selectedIds.has(model.id)}
                      disabled={deleting}
                      onChange={() => toggleSelect(model.id)}
                      aria-label={`选择 ${model.name}`}
                    />
                    <button
                      type="button"
                      className="min-w-0 flex-1 text-left"
                      onClick={() => handleSelect(model)}
                    >
                      <span className="block truncate text-sm">{model.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {formatSize(model.size)} · {model.version === 'cubism2' ? 'Cubism 2.1' : 'Cubism 3/4'}
                        {model.variants.length > 1 ? ` · ${model.variants.length} 套服装` : ''}
                      </span>
                    </button>
                    {model.variants.length > 1 && (() => {
                      const currentEntry = selected
                        ? model.variants.find((v) => v.entry === avatar.entry)?.entry ?? model.entry
                        : model.entry
                      return (
                        <Select
                          value={currentEntry}
                          onValueChange={(entry) => handleSelectVariant(model, entry)}
                        >
                          <SelectTrigger className="h-7 w-[120px] shrink-0 text-xs">
                            <SelectValue placeholder="选择服装" />
                          </SelectTrigger>
                          <SelectContent>
                            {model.variants.map((variant) => (
                              <SelectItem key={variant.entry} value={variant.entry} className="text-xs">
                                {variant.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )
                    })()}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      disabled={deleting}
                      onClick={() => setDeleteTargets([model])}
                      title="删除模型"
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      <p className="text-xs leading-relaxed text-muted-foreground">
        内置模型来自 Live2D 官方示例或其他已授权素材，使用前请确认对应许可；用户上传的模型需自行确保素材版权。
        Cubism Core 为 Live2D 专有运行时，本项目不打包，由使用者自行提供并遵守 Live2D 协议。
      </p>

      <Dialog
        open={!!deleteTargets}
        onOpenChange={(open) => {
          if (!open && !deleting) setDeleteTargets(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{deleteTargets && deleteTargets.length > 1 ? '批量删除模型' : '删除模型'}</DialogTitle>
            <DialogDescription>
              {deleteTargets && deleteTargets.length > 1
                ? `确定删除选中的 ${deleteTargets.length} 个模型吗？该操作不可恢复。`
                : `确定删除模型「${deleteTargets?.[0]?.name ?? ''}」吗？该操作不可恢复。`}
            </DialogDescription>
          </DialogHeader>
          {deleteTargets && deleteTargets.length > 1 && (
            <p className="max-h-24 overflow-y-auto break-all text-xs text-muted-foreground">
              {deleteTargets.map((m) => m.name).join('、')}
            </p>
          )}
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
