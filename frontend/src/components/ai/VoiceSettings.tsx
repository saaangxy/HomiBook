import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { errorMessage } from '@homibook/core'
import {
  Cloud,
  Server,
  HardDrive,
  Plus,
  Pencil,
  Trash2,
  Eye,
  EyeOff,
  Check,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Spinner } from '@/components/ui/spinner'
import { HoldConfirmButton } from '@/components/ui/hold-confirm-button'
import { useVoiceEnabled } from '@/hooks/use-voice-enabled'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useAuthStore } from '@/stores/auth'
import {
  VOICE_MODE_LABELS,
  readVoicePrefs,
  saveCloudConfigId,
  saveVoiceEnabled,
  saveVoiceMode,
  voiceApi,
  type VoiceAsrConfig,
  type VoiceMode,
  type VoiceModelStatus,
  type TinyAsrPackStatus,
  type TinyAsrStatus,
} from '@/api/voice'

/** 两种离线识别引擎的特性说明 */
const ENGINE_FEATURES = {
  tinyasr: '支持流式 · 占用资源少 · 效果较差',
  sensevoice: '不支持流式 · 占用资源多 · 效果较好',
} as const

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 MB'
  const mb = bytes / (1024 * 1024)
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}

function serverPhaseText(st: VoiceModelStatus | null): string {
  if (!st) return '未下载'
  if (st.installed) return st.loaded ? '已加载' : '已下载'
  if (st.downloading) return '下载中'
  if (st.phase === 'verifying') return '校验中'
  if (st.phase === 'paused') return '已停止'
  if (st.phase === 'error') return '下载失败'
  return '未下载'
}

const MODE_OPTIONS: Array<{ value: VoiceMode; desc: string }> = [
  {
    value: 'cloud',
    desc: '后端代理转发云识别接口，可配置多个并公开共享',
  },
  {
    value: 'server',
    desc: '服务器离线识别，模型下载一次全站共享',
  },
]

/**
 * 语音记账设置（Web）：识别方式（云供应商 / 服务器 ASR）、云 ASR 配置（可公开）、服务器离线模型（下载/停止/加载·卸载内存/删除文件）。
 * 模型与配置就绪后，AI 助手输入框的麦克风即可录音转写。App 本地 ASR 为移动端专属。
 */
export function VoiceSettings() {
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'ADMIN'
  const voiceEnabled = useVoiceEnabled()

  const [mode, setMode] = useState<VoiceMode>(() => readVoicePrefs().mode)
  const [cloudConfigId, setCloudConfigId] = useState<string | null>(() => readVoicePrefs().cloudConfigId)
  const [configs, setConfigs] = useState<VoiceAsrConfig[]>([])
  const [configsLoading, setConfigsLoading] = useState(true)

  const [serverStatus, setServerStatus] = useState<VoiceModelStatus | null>(null)
  const [serverBusy, setServerBusy] = useState(false)
  const serverErrorRef = useRef('')

  // ---------- 服务器 TinyASR 模型 ----------
  const [tinyStatus, setTinyStatus] = useState<TinyAsrStatus | null>(null)
  const [tinyBusy, setTinyBusy] = useState(false)
  const tinyErrorRef = useRef('')
  const tinyNativeWarnedRef = useRef(false)
  const [tinyDeletePack, setTinyDeletePack] = useState<TinyAsrPackStatus | null>(null)

  // ---------- 云配置弹窗 ----------
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<VoiceAsrConfig | null>(null)
  const [form, setForm] = useState({ name: '', baseURL: '', model: '', apiKey: '', shared: false })
  const [formSaving, setFormSaving] = useState(false)
  const [showKey, setShowKey] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  // ---------- 确认弹窗 ----------
  const [deleteTarget, setDeleteTarget] = useState<VoiceAsrConfig | null>(null)
  const [uninstallOpen, setUninstallOpen] = useState(false)

  const loadConfigs = useCallback(async () => {
    setConfigsLoading(true)
    try {
      const list = await voiceApi.listAsrConfigs()
      setConfigs(list)
      setCloudConfigId((prev) => {
        if (prev && list.some((c) => c.id === prev)) return prev
        const first = list.find((c) => c.baseURL && c.model) ?? list[0] ?? null
        const nextId = first ? first.id : null
        if (nextId) saveCloudConfigId(nextId)
        return nextId
      })
    } catch (e) {
      toast.error(`加载云语音识别配置失败：${e instanceof Error ? e.message : '未知错误'}`)
    } finally {
      setConfigsLoading(false)
    }
  }, [])

  const loadServerStatus = useCallback(async () => {
    try {
      const st = await voiceApi.fetchServerModelStatus()
      setServerStatus(st)
      if (st.error && st.error !== serverErrorRef.current) toast.error(st.error)
      serverErrorRef.current = st.error || ''
    } catch (e) {
      toast.error(errorMessage(e, '读取服务器模型状态失败'))
    }
  }, [])

  const loadTinyStatus = useCallback(async () => {
    try {
      const st = await voiceApi.fetchTinyAsrStatus()
      setTinyStatus(st)
      if (st.error && st.error !== tinyErrorRef.current) toast.error(st.error)
      tinyErrorRef.current = st.error || ''
    } catch (e) {
      toast.error(errorMessage(e, '读取 TinyASR 状态失败'))
    }
  }, [])

  useEffect(() => {
    // 延后一拍触发拉取，避免在 effect 体内同步 setState（react-hooks/set-state-in-effect）
    const timer = setTimeout(() => {
      void loadConfigs()
      void loadServerStatus()
      void loadTinyStatus()
    }, 0)
    return () => clearTimeout(timer)
  }, [loadConfigs, loadServerStatus, loadTinyStatus])

  useEffect(() => {
    if (mode !== 'server' || !tinyStatus || tinyStatus.nativeAvailable) return
    if (tinyNativeWarnedRef.current) return
    tinyNativeWarnedRef.current = true
    toast.error('服务器未部署 TinyASR 原生扩展，无法加载语言包（请使用包含 Rust 原生扩展的部署版本）')
  }, [mode, tinyStatus])

  // 服务器模型下载中：每秒轮询进度
  useEffect(() => {
    if (!serverStatus?.downloading) return
    const timer = setInterval(() => { void loadServerStatus() }, 1000)
    return () => clearInterval(timer)
  }, [serverStatus?.downloading, loadServerStatus])

  // TinyASR 语言包下载中：每秒轮询进度（同时刷新 SenseVoice 激活状态）
  useEffect(() => {
    if (!tinyStatus?.downloading) return
    const timer = setInterval(() => {
      void loadTinyStatus()
      void loadServerStatus()
    }, 1000)
    return () => clearInterval(timer)
  }, [tinyStatus?.downloading, loadTinyStatus, loadServerStatus])

  const toggleEnabled = (checked: boolean) => {
    saveVoiceEnabled(checked)
    toast.success(checked ? '已启用语音记账' : '已关闭语音记账')
  }

  const selectMode = (m: VoiceMode) => {
    setMode(m)
    saveVoiceMode(m)
  }

  const selectCloudConfig = (c: VoiceAsrConfig) => {
    setCloudConfigId(c.id)
    saveCloudConfigId(c.id)
  }

  // ==================== 云配置 CRUD ====================
  const openAdd = () => {
    setEditing(null)
    setForm({ name: '', baseURL: '', model: '', apiKey: '', shared: false })
    setShowKey(false)
    setFieldErrors({})
    setDialogOpen(true)
  }

  const openEdit = (c: VoiceAsrConfig) => {
    setEditing(c)
    setForm({ name: c.name, baseURL: c.baseURL, model: c.model, apiKey: '', shared: c.shared })
    setShowKey(false)
    setFieldErrors({})
    setDialogOpen(true)
  }

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  const submitConfig = async () => {
    if (formSaving) return
    const baseURL = form.baseURL.trim()
    const model = form.model.trim()
    const errors: Record<string, string> = {}
    if (!baseURL || !/^https?:\/\//i.test(baseURL)) errors.baseURL = '请填写 http/https 开头的接口地址'
    if (!model) errors.model = '请填写模型名称'
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors)
      return
    }
    setFieldErrors({})
    setFormSaving(true)
    try {
      if (editing) {
        const updated = await voiceApi.updateAsrConfig(editing.id, {
          name: form.name.trim() || undefined,
          baseURL,
          model,
          ...(form.apiKey.trim() ? { apiKey: form.apiKey.trim() } : {}),
          shared: form.shared,
        })
        setConfigs((prev) => prev.map((c) => (c.id === updated.id ? updated : c)))
        toast.success('配置已更新')
      } else {
        const created = await voiceApi.createAsrConfig({
          name: form.name.trim() || undefined,
          baseURL,
          model,
          apiKey: form.apiKey.trim() || undefined,
          shared: form.shared,
        })
        setConfigs((prev) => [...prev, created])
        if (!cloudConfigId) {
          setCloudConfigId(created.id)
          saveCloudConfigId(created.id)
        }
        toast.success('配置已创建')
      }
      setDialogOpen(false)
      setEditing(null)
    } catch (e) {
      toast.error(errorMessage(e, '保存失败'))
    } finally {
      setFormSaving(false)
    }
  }

  const confirmDeleteConfig = async () => {
    const target = deleteTarget
    if (!target) return
    setDeleteTarget(null)
    try {
      await voiceApi.deleteAsrConfig(target.id)
      setConfigs((prev) => prev.filter((x) => x.id !== target.id))
      if (cloudConfigId === target.id) {
        const fallback = configs.find((x) => x.id !== target.id && x.baseURL && x.model)
          ?? configs.find((x) => x.id !== target.id)
          ?? null
        setCloudConfigId(fallback ? fallback.id : null)
        saveCloudConfigId(fallback ? fallback.id : null)
      }
      toast.success('配置已删除')
    } catch (e) {
      toast.error(`删除失败：${e instanceof Error ? e.message : '未知错误'}`)
    }
  }

  // ==================== 服务器模型操作 ====================
  const runServerAction = async (fn: () => Promise<VoiceModelStatus>, okMsg?: string) => {
    if (serverBusy) return
    setServerBusy(true)
    try {
      const st = await fn()
      setServerStatus(st)
      if (st.error && st.error !== serverErrorRef.current) toast.error(st.error)
      serverErrorRef.current = st.error || ''
      if (okMsg) toast.success(okMsg)
    } catch (e) {
      toast.error(errorMessage(e, '操作失败'))
    } finally {
      setServerBusy(false)
    }
  }

  const confirmUninstallServer = async () => {
    setUninstallOpen(false)
    await runServerAction(() => voiceApi.uninstallServerModel(), '服务器模型文件已删除')
  }

  // ==================== 服务器 TinyASR 模型操作 ====================
  const runTinyAction = async (fn: () => Promise<TinyAsrStatus>, okMsg?: string) => {
    if (tinyBusy) return
    setTinyBusy(true)
    try {
      const st = await fn()
      setTinyStatus(st)
      if (st.error && st.error !== tinyErrorRef.current) toast.error(st.error)
      tinyErrorRef.current = st.error || ''
      // 引擎切换会联动 SenseVoice 的激活状态
      void loadServerStatus()
      if (okMsg) toast.success(okMsg)
    } catch (e) {
      toast.error(errorMessage(e, '操作失败'))
    } finally {
      setTinyBusy(false)
    }
  }

  const confirmDeleteTinyPack = async () => {
    const target = tinyDeletePack
    if (!target) return
    setTinyDeletePack(null)
    await runTinyAction(() => voiceApi.deleteTinyAsrPack(target.id), `已删除语言包「${target.name}」`)
  }

  const changeTinyDefaultLang = async (lang: string) => {
    if (!lang || tinyBusy) return
    setTinyBusy(true)
    try {
      await voiceApi.saveTinyAsrDefaultLang(lang)
      toast.success('默认语言已保存')
      await loadTinyStatus()
    } catch (e) {
      toast.error(errorMessage(e, '保存失败'))
    } finally {
      setTinyBusy(false)
    }
  }

  const cloudReady = !!configs.find((c) => c.id === cloudConfigId && c.baseURL && c.model)
  const serverReady = !!serverStatus?.installed

  const modeStatus: Record<VoiceMode, { ready: boolean; pending: boolean; text: string }> = {
    cloud: { ready: cloudReady, pending: false, text: cloudReady ? '已配置' : '未配置' },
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
  }

  const modeIcon: Record<VoiceMode, typeof Cloud> = { cloud: Cloud, server: Server }

  return (
    <div className="space-y-4">
      {/* 启用开关 */}
      <div className="border rounded-lg p-4">
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold">启用语音记账</div>
            <div className="text-xs text-muted-foreground mt-0.5">
              关闭后 AI 输入框隐藏麦克风，长按输入框也不再触发语音输入
            </div>
          </div>
          <Switch checked={voiceEnabled} onCheckedChange={toggleEnabled} />
        </div>
      </div>

      {/* 识别方式 */}
      <div className="border rounded-lg p-4 space-y-3">
        <div>
          <div className="text-sm font-semibold">识别方式</div>
          <div className="text-xs text-muted-foreground mt-0.5">
            就绪后可在 AI 输入框点麦克风说话
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.value
            const st = modeStatus[opt.value]
            const Icon = modeIcon[opt.value]
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => selectMode(opt.value)}
                className={`flex items-start gap-2.5 rounded-lg border p-3 text-left transition-colors ${active ? 'border-primary bg-primary/5' : 'hover:bg-accent/50'}`}
              >
                <div className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${active ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground'}`}>
                  <Icon size={16} />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`text-sm font-medium ${active ? 'text-primary' : ''}`}>{VOICE_MODE_LABELS[opt.value]}</span>
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${st.ready ? 'bg-primary/15 text-primary' : st.pending ? 'bg-amber-500/15 text-amber-600' : 'bg-muted text-muted-foreground'}`}>
                      {st.text}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground leading-snug">{opt.desc}</div>
                </div>
              </button>
            )
          })}
        </div>
        <p className="text-xs text-muted-foreground">
          本地 ASR 仅移动端 App 支持。
        </p>
      </div>

      {/* 云供应商配置 */}
      {mode === 'cloud' && (
        <div className="border rounded-lg p-4 space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">云语音识别配置</div>
              <div className="text-xs text-muted-foreground mt-0.5">
                API Key 只存服务端；公开后其他账号可选用
              </div>
            </div>
            <Button variant="outline" size="sm" onClick={openAdd}>
              <Plus size={14} className="mr-1" />
              新增
            </Button>
          </div>

          {configsLoading && configs.length === 0 ? (
            <div className="flex justify-center py-6"><Spinner /></div>
          ) : configs.length === 0 ? (
            <div className="text-center py-6 text-sm text-muted-foreground border border-dashed rounded-lg">
              暂无配置，点击「新增」添加
            </div>
          ) : (
            <div className="space-y-2">
              {configs.map((c) => {
                const active = cloudConfigId === c.id
                return (
                  <div
                    key={c.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => selectCloudConfig(c)}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectCloudConfig(c) } }}
                    className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 transition-colors ${active ? 'border-primary bg-primary/5' : 'hover:bg-accent/40'}`}
                  >
                    <div className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 ${active ? 'border-primary text-primary' : 'border-muted-foreground/40'}`}>
                      {active && <Check size={11} strokeWidth={3} />}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                        <span className="truncate">{c.name || c.model}</span>
                        {c.shared && (
                          <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold bg-primary text-primary-foreground">公开</span>
                        )}
                        {!c.isOwner && (
                          <span className="shrink-0 rounded px-1.5 py-0.5 text-[10px] bg-muted text-muted-foreground">
                            {c.ownerName ? `来自 ${c.ownerName} · 只读` : '只读'}
                          </span>
                        )}
                      </div>
                      <div className="truncate text-xs text-muted-foreground">
                        {c.model}
                        {c.baseURL ? ` · ${c.baseURL}` : ''}
                        {c.hasApiKey ? ' · Key 已配置' : ' · 无需 Key'}
                      </div>
                    </div>
                    {c.isOwner && (
                      <>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 shrink-0"
                          title="编辑"
                          onClick={(e) => { e.stopPropagation(); openEdit(c) }}
                        >
                          <Pencil size={14} />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 shrink-0 text-destructive hover:text-destructive"
                          title="删除"
                          onClick={(e) => { e.stopPropagation(); setDeleteTarget(c) }}
                        >
                          <Trash2 size={14} />
                        </Button>
                      </>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* 服务器 ASR 模型 */}
      {mode === 'server' && (
        <div className="border rounded-lg p-4 space-y-3">
          <div className="flex items-start gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
              <HardDrive size={16} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold">SenseVoice 服务器离线模型</span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${serverReady ? 'bg-primary/15 text-primary' : serverStatus?.downloading ? 'bg-amber-500/15 text-amber-600' : 'bg-muted text-muted-foreground'}`}>
                  {serverStatus?.activeEngine === 'sensevoice' && serverStatus?.loaded ? '已加载' : serverPhaseText(serverStatus)}
                </span>
                {serverStatus?.activeEngine === 'sensevoice' && (
                  <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-primary/10 text-primary">当前激活</span>
                )}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">
                {ENGINE_FEATURES.sensevoice}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">
                {serverStatus?.displayName ?? 'SenseVoiceSmall INT8'} · 约 {formatBytes(serverStatus?.totalBytes ?? 0)}（下载一次全站共享）
              </div>
            </div>
          </div>

          <p className="text-xs text-muted-foreground leading-relaxed">
            服务器离线识别，下载一次全站共享；卸载只释放内存、不删文件。
          </p>

          {serverStatus && (serverStatus.downloading || serverStatus.phase === 'verifying' || (!serverStatus.installed && serverStatus.downloadedBytes > 0)) && (
            <div className="space-y-1.5">
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${Math.round(Math.max(0, Math.min(1, serverStatus.progress || 0)) * 100)}%` }}
                />
              </div>
              <div className="text-xs text-muted-foreground">
                {serverStatus.phase === 'verifying'
                  ? '正在校验文件完整性…'
                  : serverStatus.downloading
                    ? `下载中 ${formatBytes(serverStatus.downloadedBytes)} / ${formatBytes(serverStatus.totalBytes)}`
                    : `已停止 ${formatBytes(serverStatus.downloadedBytes)} / ${formatBytes(serverStatus.totalBytes)}（可继续下载）`}
                {serverStatus.currentFile ? ` · ${serverStatus.currentFile}` : ''}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {!isAdmin && (
              <span className="text-xs text-muted-foreground">服务器模型的下载 / 加载 / 卸载 / 删除仅管理员可操作</span>
            )}
            {isAdmin && !serverStatus?.installed && !serverStatus?.downloading && (
              <Button
                size="sm"
                disabled={serverBusy}
                onClick={() => { void runServerAction(() => voiceApi.startServerModelDownload(), serverStatus?.downloadedBytes ? '已继续下载' : undefined) }}
              >
                {serverBusy ? <Spinner /> : serverStatus?.downloadedBytes ? '继续下载' : '下载模型'}
              </Button>
            )}
            {isAdmin && serverStatus?.downloading && (
              <Button
                size="sm"
                variant="outline"
                disabled={serverBusy}
                onClick={() => { void runServerAction(() => voiceApi.stopServerModelDownload(), '已停止下载（分片保留可续传）') }}
              >
                停止下载
              </Button>
            )}
            {isAdmin && serverStatus?.installed && serverStatus?.loaded && (
              <Button
                size="sm"
                variant="outline"
                disabled={serverBusy}
                onClick={() => { void runServerAction(() => voiceApi.unloadServerModel(), '已卸载（模型文件保留，可随时重新加载）') }}
              >
                卸载
              </Button>
            )}
            {isAdmin && serverStatus?.installed && !serverStatus?.loaded && (
              <Button
                size="sm"
                disabled={serverBusy}
                onClick={() => { void runServerAction(() => voiceApi.loadServerModel(), '模型已加载') }}
              >
                {serverBusy ? <Spinner /> : '加载'}
              </Button>
            )}
            {(serverStatus?.installed || (serverStatus?.downloadedBytes ?? 0) > 0) && !serverStatus?.downloading && isAdmin && (
              <Button
                size="sm"
                variant="destructive"
                disabled={serverBusy}
                onClick={() => setUninstallOpen(true)}
              >
                删除模型文件
              </Button>
            )}
            {isAdmin && serverStatus?.phase === 'error' && (
              <Button
                size="sm"
                variant="outline"
                disabled={serverBusy}
                onClick={() => { void runServerAction(() => voiceApi.startServerModelDownload()) }}
              >
                重试下载
              </Button>
            )}
          </div>
        </div>
      )}

      {/* 服务器 TinyASR 模型（按语言包下载，单活加载） */}
      {mode === 'server' && (
        <div className="border rounded-lg p-4 space-y-3">
          <div className="flex items-start gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/12 text-primary">
              <HardDrive size={16} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-sm font-semibold">TinyASR 服务器离线模型</span>
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${tinyStatus?.loaded ? 'bg-primary/15 text-primary' : tinyStatus?.downloading ? 'bg-amber-500/15 text-amber-600' : 'bg-muted text-muted-foreground'}`}>
                  {tinyStatus?.loaded
                    ? `已加载 ${tinyStatus.loadedPackId ?? ''}`
                    : tinyStatus?.downloading
                      ? '下载中'
                      : (tinyStatus?.installedPacks.length ?? 0) > 0
                        ? `已下载 ${tinyStatus?.installedPacks.length} 个语言包`
                        : '未下载'}
                </span>
                {tinyStatus?.activeEngine === 'tinyasr' && (
                  <span className="rounded px-1.5 py-0.5 text-[10px] font-semibold bg-primary/10 text-primary">当前激活</span>
                )}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">
                {ENGINE_FEATURES.tinyasr}
              </div>
              <div className="text-xs text-muted-foreground mt-0.5">
                按语言包下载（单包约 30~38MB），长按输入框实时流式识别
              </div>
            </div>
          </div>

          {tinyStatus && (tinyStatus.downloading || tinyStatus.phase === 'verifying') && (
            <div className="space-y-1.5">
              <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className="h-full rounded-full bg-primary transition-all"
                  style={{ width: `${Math.round(Math.max(0, Math.min(1, tinyStatus.progress || 0)) * 100)}%` }}
                />
              </div>
              <div className="text-xs text-muted-foreground">
                {tinyStatus.phase === 'verifying'
                  ? '正在校验并解压模型文件…'
                  : `下载中 ${formatBytes(tinyStatus.downloadedBytes)} / ${formatBytes(tinyStatus.totalBytes)}`}
                {tinyStatus.currentFile ? ` · ${tinyStatus.currentFile}` : ''}
              </div>
            </div>
          )}

          {/* 默认语言（tinylid 自动检测失败/低置信度时回退） */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium">默认语言</span>
            {tinyStatus && tinyStatus.defaultLanguageOptions.length > 0 ? (
              <select
                className="h-8 rounded-md border bg-background px-2 text-xs"
                value={tinyStatus.defaultLang}
                disabled={!isAdmin || tinyBusy}
                onChange={(e) => { void changeTinyDefaultLang(e.target.value) }}
              >
                {tinyStatus.defaultLanguageOptions.map((opt) => (
                  <option key={opt.code} value={opt.code}>{opt.name}（{opt.code}）</option>
                ))}
              </select>
            ) : (
              <span className="text-xs text-muted-foreground">下载任意语言包后可选</span>
            )}
            <span className="text-xs text-muted-foreground">自动语种识别失败时回退使用；选项仅包含已下载语言包的语言</span>
          </div>

          {tinyStatus && tinyStatus.packs.length > 0 && (
            <div className="max-h-72 space-y-1.5 overflow-auto pr-1">
              {tinyStatus.packs.map((pack) => {
                const isDownloading = !!tinyStatus.downloading && tinyStatus.currentPackId === pack.id
                const isLoaded = tinyStatus.loadedPackId === pack.id
                return (
                  <div key={pack.id} className={`flex items-center gap-2 rounded-md border px-2.5 py-2 ${isLoaded ? 'border-primary bg-primary/5' : ''}`}>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-medium">{pack.name}</span>
                        <span className="text-[10px] text-muted-foreground">{pack.languages.join(' / ')}</span>
                        {isLoaded && <span className="rounded bg-primary/15 px-1 py-0.5 text-[10px] font-semibold text-primary">已加载</span>}
                        {pack.downloaded && !isLoaded && <span className="rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">已下载</span>}
                      </div>
                      <div className="text-[10px] text-muted-foreground">
                        {formatBytes(pack.bytes)}
                        {isDownloading && tinyStatus.totalBytes > 0
                          ? ` · 下载中 ${Math.round((tinyStatus.progress || 0) * 100)}%`
                          : !pack.downloaded && pack.partialBytes > 0
                            ? ` · 已下载 ${formatBytes(pack.partialBytes)}（可续传）`
                            : ''}
                      </div>
                    </div>
                    {isAdmin && (
                      <div className="flex shrink-0 items-center gap-1">
                        {!pack.downloaded && !isDownloading && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={tinyBusy}
                            onClick={() => { void runTinyAction(() => voiceApi.startTinyAsrDownload(pack.id)) }}
                          >
                            {pack.partialBytes > 0 ? '继续' : '下载'}
                          </Button>
                        )}
                        {isDownloading && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={tinyBusy}
                            onClick={() => { void runTinyAction(() => voiceApi.stopTinyAsrDownload(), '已停止下载（分片保留可续传）') }}
                          >
                            停止
                          </Button>
                        )}
                        {pack.downloaded && !isLoaded && (
                          <Button
                            size="sm"
                            className="h-7 px-2 text-xs"
                            disabled={tinyBusy || !tinyStatus.nativeAvailable}
                            onClick={() => { void runTinyAction(() => voiceApi.loadTinyAsrPack(pack.id), `已加载语言包「${pack.name}」`) }}
                          >
                            加载
                          </Button>
                        )}
                        {isLoaded && (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-7 px-2 text-xs"
                            disabled={tinyBusy}
                            onClick={() => { void runTinyAction(() => voiceApi.unloadTinyAsr(), '已卸载（模型文件保留）') }}
                          >
                            卸载
                          </Button>
                        )}
                        {pack.downloaded && (
                          <Button
                            size="sm"
                            variant="destructive"
                            className="h-7 px-2 text-xs"
                            disabled={tinyBusy}
                            onClick={() => setTinyDeletePack(pack)}
                          >
                            删除
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* ==================== 弹窗：新增/编辑云配置 ==================== */}
      <Dialog open={dialogOpen} onOpenChange={(open) => { setDialogOpen(open); if (!open) { setEditing(null); setFieldErrors({}) } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? '编辑云语音识别配置' : '新增云语音识别配置'}</DialogTitle>
            <DialogDescription>配置 OpenAI 兼容的 /audio/transcriptions 接口，由服务端代理转发</DialogDescription>
          </DialogHeader>
          <div className="flex max-h-[60vh] flex-col gap-3 overflow-auto">
            <div className="space-y-1.5">
              <Label className="text-xs">名称（可选）</Label>
              <Input
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="例如：SiliconFlow SenseVoice"
                className="text-xs"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">接口地址 Base URL</Label>
              <Input
                value={form.baseURL}
                onChange={(e) => { setForm((f) => ({ ...f, baseURL: e.target.value })); clearFieldError('baseURL') }}
                placeholder="https://api.siliconflow.cn/v1"
                className={`text-xs${fieldErrors.baseURL ? ' border-destructive' : ''}`}
              />
              {fieldErrors.baseURL && <p className="mt-1 text-xs text-destructive">{fieldErrors.baseURL}</p>}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">语音识别模型</Label>
              <Input
                value={form.model}
                onChange={(e) => { setForm((f) => ({ ...f, model: e.target.value })); clearFieldError('model') }}
                placeholder="FunAudioLLM/SenseVoiceSmall 或 whisper-1"
                className={`text-xs${fieldErrors.model ? ' border-destructive' : ''}`}
              />
              {fieldErrors.model && <p className="mt-1 text-xs text-destructive">{fieldErrors.model}</p>}
            </div>
            <div className="space-y-1.5">
              <Label className="text-xs">API Key{editing ? '（留空表示不修改）' : ''}</Label>
              <div className="relative">
                <Input
                  type={showKey ? 'text' : 'password'}
                  value={form.apiKey}
                  onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
                  placeholder={editing ? '留空表示不修改' : '输入 API Key'}
                  className="pr-8 text-xs"
                />
                <Button
                  variant="ghost"
                  size="icon"
                  className="absolute right-0 top-0 h-full w-8"
                  onClick={() => setShowKey(!showKey)}
                >
                  {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
                </Button>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-lg border p-2">
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium">公开给他人使用</div>
                <div className="text-xs text-muted-foreground">
                  其他账号可直接选用（看不到 API Key）
                </div>
              </div>
              <Switch
                checked={form.shared}
                onCheckedChange={(checked) => setForm((f) => ({ ...f, shared: checked }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setDialogOpen(false); setEditing(null) }}>取消</Button>
            <Button onClick={() => { void submitConfig() }} disabled={formSaving}>
              {formSaving ? <Spinner /> : '保存'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除云配置确认 */}
      <AlertDialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除云语音识别配置</AlertDialogTitle>
            <AlertDialogDescription>
              确定要删除「{deleteTarget?.name || deleteTarget?.model}」吗？使用该配置的其他账号将需要重新选择。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <HoldConfirmButton onConfirm={() => { void confirmDeleteConfig() }}>删除</HoldConfirmButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 删除 TinyASR 语言包确认 */}
      <AlertDialog open={!!tinyDeletePack} onOpenChange={(open) => { if (!open) setTinyDeletePack(null) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除 TinyASR 语言包</AlertDialogTitle>
            <AlertDialogDescription>
              将删除语言包「{tinyDeletePack?.name}」（{formatBytes(tinyDeletePack?.bytes ?? 0)}）及其压缩包；如正在加载会先卸载。删除后需重新下载才能使用该语言。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <HoldConfirmButton onConfirm={() => { void confirmDeleteTinyPack() }}>删除</HoldConfirmButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 删除服务器模型文件确认 */}
      <AlertDialog open={uninstallOpen} onOpenChange={setUninstallOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>删除服务器语音模型文件</AlertDialogTitle>
            <AlertDialogDescription>
              将停止下载并删除服务器上的离线模型文件（约 230MB），所有使用「服务器 ASR」的用户都需要重新下载后才能识别。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <HoldConfirmButton onConfirm={() => { void confirmUninstallServer() }}>删除</HoldConfirmButton>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
