import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Check, Download, ExternalLink, Image as ImageIcon, Maximize2, Minimize2, Pause, Pencil, Play, Repeat, RotateCcw, Save, Sparkles, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Card } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Live2DAvatarSettings } from '@/components/ai/Live2DAvatarSettings'
import { PetAvatar } from '@/components/ai/PetAvatar'
import { Textarea } from '@/components/ui/textarea'
import {
  PET_ANIMATIONS, PET_ANIMATION_LABEL,
  PET_BIND_EVENTS, PET_BIND_EVENT_LABEL, PET_BIND_DEFAULT_ANIMATION, PET_BIND_DEFAULT_MOTION,
  MOTION_BIND_MODE_LABEL, parseMotionBinding, pickBoundMotion, serializeMotionBinding,
  type MotionBindMode, type MotionBinding, type PetAction, type PetBindEvent, type PetState,
} from '@/lib/pet-animations'
import { loadModelMotions, type ModelMotion } from '@/lib/live2d-motions'
import { useAuthStore } from '@/stores/auth'
import {
  AI_PET_FRAME_INTERVAL_MAX, AI_PET_FRAME_INTERVAL_MIN, AI_PET_INTERACTION_DEFAULTS, AI_PET_INTERACTION_MAX_COUNT,
  AI_PET_SIZE_DEFAULT, AI_PET_SIZE_MAX, AI_PET_SIZE_MIN, AI_PET_VOICE_TONES,
  AI_PET_TUCK_RATIO_MIN, AI_PET_TUCK_RATIO_MAX, AI_PET_TUCK_ANGLE_MIN, AI_PET_TUCK_ANGLE_MAX,
  avatarDisplayName, avatarProfileKey, renameAvatarPatch, selectAvatar, snapshotAvatarProfile, syncActiveProfile, useAiAvatarConfig, updateAiAvatarConfig,
  type AiAvatarConfig,
} from '@/stores/ai-avatar'
import { isBuiltinPackId, invalidatePetxPacks, loadPetxPacks, usePetxPacks, type PetxPack } from '@/stores/petx-packs'
import { petxApi, type PetxMarketPet, type PetxMarketSourceId } from '@/api/petx'
import { live2dApi } from '@/api/live2d'
import { cn } from '@/lib/utils'
import { toast } from 'sonner'
import { AvatarRenameDialog, type AvatarRenameTarget } from './AvatarRenameDialog'

/** 试播动作 → Live2D 桌宠状态（Live2D 只有四种状态动作，其余就近映射） */
const ACTION_STATE: Record<PetAction, PetState> = {
  idle: 'idle',
  thinking: 'thinking',
  streaming: 'streaming',
  confirming: 'confirming',
  waving: 'confirming',
  jumping: 'streaming',
  waiting: 'idle',
  failed: 'idle',
}

/** Live2D 动作组预设（可自由覆盖，常见模型的动作组名都在这里） */
const MOTION_PRESETS = ['Idle', 'idle', 'TapBody', 'tap_body', 'TapHead', 'tap_head', 'FlickHead', 'flick_head', 'Talk', 'talk', 'Speak', 'speak']

type StudioTab = 'activity' | 'map' | 'appearance' | 'market'

const PETX_TABS: { key: StudioTab; label: string }[] = [
  { key: 'appearance', label: '外观' },
  { key: 'activity', label: '活动' },
  { key: 'map', label: '映射' },
  { key: 'market', label: '形象市场' },
]

const LIVE2D_TABS: { key: StudioTab; label: string }[] = [
  { key: 'appearance', label: '外观' },
  { key: 'map', label: '映射' },
]

/** 在线市场每页数量（4 列 × 6 行，和卡片网格对齐） */
const MARKET_PAGE_SIZE = 24

/** 在线市场来源（与后端 lib/petx-market.ts 一致） */
const MARKET_SOURCES: { id: PetxMarketSourceId; label: string; home: string }[] = [
  { id: 'openpets', label: 'OpenPets', home: 'https://openpets.dev' },
  { id: 'codex', label: 'Codex Pets', home: 'https://codexpets.net' },
  { id: 'codex-origin', label: 'Codex Pets（原站）', home: 'https://codex-pets.net' },
  { id: 'petdex', label: 'Petdex', home: 'https://petdex.dev' },
]

/** 预览区边长：与模型大小上限一致，尺寸再大也不会被裁 */
const PREVIEW_BOX = AI_PET_SIZE_MAX
/** 收起后的预览区边长 */
const PREVIEW_BOX_COLLAPSED = 300

/** Radix Select 不支持空字符串值：动作未选择用占位值表示 */
const NONE_MOTION = '__none__'
/** 语气选择「不指定」占位值（空字符串映射） */
const NONE_TONE = '__none_tone__'

function PackThumb({ pack, className }: { pack: PetxPack; className?: string }) {
  const rows = pack.spriteVersionNumber === 2 ? 11 : 9
  return (
    <div
      className={cn('h-full w-full bg-no-repeat', className)}
      style={{ backgroundImage: `url(${pack.url})`, backgroundSize: `800% ${rows * 100}%`, backgroundPosition: '0 0' }}
    />
  )
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

/** 校准数值：滑动条 + 右上角百分比（负数带符号） */
function calibSlider(
  label: string,
  value: number,
  min: number,
  max: number,
  onChange: (n: number) => void,
) {
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between">
        <Label className="text-xs text-muted-foreground">{label}</Label>
        <span className="text-[11px] tabular-nums text-muted-foreground">
          {value > 0 ? `+${value}%` : `${value}%`}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="w-full accent-[hsl(var(--primary))]"
      />
    </div>
  )
}

/**
 * 形象工作室（弹窗）：左侧实时预览 + 右侧按形象类型切换的配置页签。
 * 所有调整只改草稿，点「保存调整」才写回账号配置；保存后弹窗不关闭，需要手动关闭。
 */
export function AvatarStudioDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const saved = useAiAvatarConfig()
  const { packs, reload } = usePetxPacks()
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const [draft, setDraft] = useState<AiAvatarConfig>(saved)
  const [tab, setTab] = useState<StudioTab>('appearance')
  const [action, setAction] = useState<PetAction>('idle')
  /** 映射页试播：当前强制播放的动作（null = 跟随助手状态） */
  const [previewMotion, setPreviewMotion] = useState<string | null>(null)
  const [playing, setPlaying] = useState(true)
  /** 预览区放大 / 收起：默认收起（300px），放大为 600px */
  const [previewExpanded, setPreviewExpanded] = useState(false)
  /** 重播计数：精灵图靠换 key 重启动画 */
  const [playTick, setPlayTick] = useState(0)
  /** 保存计数：递增后强制重截预览图并回传后端 */
  const [saveTick, setSaveTick] = useState(0)
  /** 映射页当前编辑的助手动作 */
  const [focusEvent, setFocusEvent] = useState<PetBindEvent>('idle')
  /** 顺序播放试播的游标 */
  const playCursor = useRef<Record<string, { index: number }>>({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [importUrl, setImportUrl] = useState('')
  /** 精灵图市场卡片：拖入 zip 时高亮 */
  const [petDragOver, setPetDragOver] = useState(false)
  /** 在线市场：来源 / 搜索 / 列表 / 导入中 */
  const [marketSource, setMarketSource] = useState<PetxMarketSourceId>('openpets')
  const [marketQuery, setMarketQuery] = useState('')
  const [marketPets, setMarketPets] = useState<PetxMarketPet[]>([])
  const [marketTotal, setMarketTotal] = useState(0)
  const [marketPage, setMarketPage] = useState(1)
  const [marketLoading, setMarketLoading] = useState(false)
  const [marketError, setMarketError] = useState('')
  const [marketImporting, setMarketImporting] = useState('')
  const [saving, setSaving] = useState(false)
  /** 正在让 AI 生成角色台词 */
  const [generatingLines, setGeneratingLines] = useState(false)
  /** 正在改名的形象 */
  const [renameTarget, setRenameTarget] = useState<AvatarRenameTarget | null>(null)
  /** 待删除确认的形象包 */
  const [deleteTarget, setDeleteTarget] = useState<PetxPack | null>(null)
  /** AI 生成台词的补充提示词（可选） */
  const [linePrompt, setLinePrompt] = useState('')
  /** 当前 Live2D 模型 JSON 里真实存在的动作（映射页用） */
  const [modelMotions, setModelMotions] = useState<ModelMotion[]>([])
  const fileRef = useRef<HTMLInputElement>(null)

  const isPetx = draft.kind === 'petx'
  const tabs = isPetx ? PETX_TABS : LIVE2D_TABS

  /** 在线市场：按页拉列表（后端带缓存，切来源/搜索/翻页时才请求） */
  const loadMarket = async (source: PetxMarketSourceId, query: string, page = 1) => {
    setMarketLoading(true)
    setMarketError('')
    // 先清空上一个来源/上次搜索的列表，避免加载期间展示其他市场的内容
    setMarketPets([])
    setMarketTotal(0)
    setMarketPage(page)
    try {
      const res = await petxApi.market(source, query.trim(), page, MARKET_PAGE_SIZE)
      setMarketPets(res.pets)
      setMarketTotal(res.total)
      setMarketPage(res.page)
    } catch (e) {
      setMarketError(errorMessage(e, '市场加载失败'))
      toast.error(errorMessage(e, '市场加载失败'))
    } finally {
      setMarketLoading(false)
    }
  }

  // 打开形象市场页签时加载当前来源的列表（后端带缓存）
  useEffect(() => {
    if (!isPetx || tab !== 'market') return
    // 首次加载市场列表：先打请求，结果回来再写 state
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadMarket(marketSource, '')
  }, [isPetx, tab, marketSource])

  // 读取当前 Live2D 模型定义的动作组：换模型后映射页自动换成该角色的动作
  useEffect(() => {
    let alive = true
    if (isPetx || !draft.modelId || !draft.entry) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setModelMotions([])
      return
    }
    void loadModelMotions(draft.modelId, draft.entry, userId).then((list) => {
      if (alive) setModelMotions(list)
    })
    return () => {
      alive = false
    }
  }, [isPetx, draft.modelId, draft.entry, userId])

  // 换形象/切页签时清掉映射试播动作，避免预览停在旧动作上
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreviewMotion(null)
    setPlaying(true)
  }, [draft.kind, draft.packId, draft.modelId, draft.entry, tab])

  const currentPack = useMemo(
    () => (draft.packId ? packs.find((p) => p.id === draft.packId) ?? null : null),
    [packs, draft.packId],
  )

  /** 改草稿：切换到另一个 Live2D 模型时自动套用该模型已保存的外观/动作配置 */
  const patch = useCallback((value: Partial<AiAvatarConfig>) => {
    setDraft((prev) => {
      if (
        typeof value.modelId === 'string' && value.modelId && value.modelId !== prev.modelId
      ) {
        return selectAvatar(prev, {
          kind: 'live2d',
          modelId: value.modelId,
          modelName: value.modelName,
          version: value.version,
          entry: value.entry,
        })
      }
      return { ...prev, ...value }
    })
  }, [])

  /** 当前账号正在使用的形象 key（不是工作室正在编辑的那个） */
  const savedKey = avatarProfileKey(saved.kind, saved.kind === 'petx' ? saved.packId : saved.modelId)
  /** 工作室正在编辑的形象 key */
  const draftKey = avatarProfileKey(draft.kind, draft.kind === 'petx' ? draft.packId : draft.modelId)
  const editingActive = !!draftKey && draftKey === savedKey

  /** 校准光圈：只影响工作室预览 */
  const [showGuides, setShowGuides] = useState(true)
  /** 角色台词编辑框的原始文本（保存时按行拆成数组，避免打字被打断） */
  const [linesText, setLinesText] = useState('')
  /** 台词框只在切换形象时从配置重新载入，打字过程中不覆盖 */
  const linesKeyRef = useRef('')
  useEffect(() => {
    if (linesKeyRef.current === draftKey) return
    linesKeyRef.current = draftKey
    setLinesText(draft.interactionTexts.join('\n'))
  }, [draftKey, draft.interactionTexts])

  const dirty = useMemo(() => {
    if (!draftKey) return true
    // 编辑的就是当前形象：整份比较；编辑其他形象：比较该形象的快照与账号下的自定义名称
    if (editingActive) return JSON.stringify(saved) !== JSON.stringify(draft)
    return (
      JSON.stringify(saved.avatarNames) !== JSON.stringify(draft.avatarNames) ||
      JSON.stringify(saved.profiles[draftKey] ?? null) !== JSON.stringify(snapshotAvatarProfile(draft))
    )
  }, [saved, draft, draftKey, editingActive])

  // 编辑当前形象且没有改动时跟随账号配置（外部换了形象后自动加载目标模型）
  useEffect(() => {
    if (dirty || !editingActive) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDraft(saved)
  }, [saved, dirty, editingActive])

  const handleSave = () => {
    setSaving(true)
    try {
      // 保存前把当前设置写回当前形象的快照，下次切回来能恢复
      const next = syncActiveProfile(draft)
      setDraft(next)
      if (editingActive) {
        // 编辑的就是当前形象：整份写回，参数立刻生效
        updateAiAvatarConfig(next)
      } else {
        // 编辑的是其他形象：只保存它的快照与自定义名称，不改变当前选中的形象（切换去 AI 形象里操作）
        updateAiAvatarConfig({ profiles: next.profiles, avatarNames: next.avatarNames })
      }
      // 保存后重截一张预览图，列表里的卡片/下拉跟着更新
      setSaveTick((tick) => tick + 1)
    } finally {
      setSaving(false)
    }
  }

  const handleRevert = () => {
    setDraft(saved)
    setLinesText(saved.interactionTexts.join('\n'))
    setError('')
  }

  /** 让 AI 根据当前角色形象 + 语气生成角色台词 */
  const handleGenerateLines = async () => {
    const name = isPetx
      ? draft.packId
        ? avatarDisplayName(draft.packId, currentPack?.displayName || draft.packName, draft.avatarNames) || '桌宠'
        : draft.packName || '桌宠'
      : avatarDisplayName(draft.modelId, draft.modelName, draft.avatarNames) || draft.modelId || '桌宠'
    setGeneratingLines(true)
    setError('')
    try {
      const res = await live2dApi.generateAvatarLines({
        name,
        description: isPetx ? currentPack?.description ?? '' : '',
        kind: draft.kind,
        tone: draft.voiceTone || undefined,
        prompt: linePrompt.trim() || undefined,
        count: 6,
      })
      const lines = res.lines.slice(0, AI_PET_INTERACTION_MAX_COUNT)
      if (lines.length === 0) return
      setLinesText(lines.join('\n'))
      patch({ interactionTexts: lines })
    } catch (e) {
      setError(errorMessage(e, 'AI 生成台词失败'))
    } finally {
      setGeneratingLines(false)
    }
  }

  const applyPack = (pack: PetxPack) => {
    setDraft((prev) =>
      selectAvatar(prev, {
        kind: 'petx',
        packId: pack.id,
        packName: avatarDisplayName(pack.id, pack.displayName, prev.avatarNames),
        packEntry: pack.entry,
        spriteVersionNumber: pack.spriteVersionNumber,
      }),
    )
    setAction('idle')
  }

  const openPackRename = (pack: PetxPack) => {
    setRenameTarget({
      kind: 'petx',
      id: pack.id,
      original: pack.displayName,
      current: avatarDisplayName(pack.id, pack.displayName, draft.avatarNames),
    })
  }

  const handleRenameSave = (value: string) => {
    if (!renameTarget) return
    const target = renameTarget
    setDraft((prev) => ({
      ...prev,
      ...renameAvatarPatch(prev, target.kind, target.id, value, target.original),
    }))
  }

  /** 切换形象类型：套用该类型下当前形象的快照 */
  const switchKind = (kind: 'live2d' | 'petx') => {
    setDraft((prev) =>
      selectAvatar(
        prev,
        kind === 'petx'
          ? {
              kind,
              packId: prev.packId,
              packName: prev.packName,
              packEntry: prev.packEntry,
              spriteVersionNumber: prev.spriteVersionNumber,
            }
          : {
              kind,
              modelId: prev.modelId,
              modelName: prev.modelName,
              version: prev.version,
              entry: prev.entry,
            },
      ),
    )
    setTab('appearance')
    setAction('idle')
  }

  const handleUpload = async (file: File) => {
    setBusy('upload')
    setError('')
    try {
      const res = await petxApi.upload(file)
      invalidatePetxPacks()
      const list = await loadPetxPacks(true)
      await reload()
      const created = list.find((p) => p.id === res.pack.id)
      if (created) applyPack(created)
    } catch (e) {
      setError(errorMessage(e, '上传失败'))
    } finally {
      setBusy('')
    }
  }

  const handleImport = async () => {
    if (!importUrl.trim()) return
    setBusy('import')
    setError('')
    try {
      await petxApi.importUrl(importUrl.trim())
      setImportUrl('')
      invalidatePetxPacks()
      await reload()
    } catch (e) {
      toast.error(errorMessage(e, '导入失败'))
    } finally {
      setBusy('')
    }
  }

  /** 从市场导入：后端下载并归一化，成功后直接套用 */
  const handleMarketImport = async (pet: PetxMarketPet) => {
    const key = `${pet.source}:${pet.id}`
    setMarketImporting(key)
    setError('')
    try {
      const res = await petxApi.importMarket(pet.source, pet.id)
      invalidatePetxPacks()
      const list = await loadPetxPacks(true)
      await reload()
      const created = list.find((p) => p.id === res.pack.id)
      if (created) applyPack(created)
    } catch (e) {
      toast.error(errorMessage(e, '导入失败'))
    } finally {
      setMarketImporting('')
    }
  }

  const handleExportPack = async (pack: PetxPack) => {
    setBusy(`export:${pack.id}`)
    setError('')
    try {
      // 未自定义改名时传空，由后端回退为形象包原始名称
      await petxApi.exportPack(pack.id, draft.avatarNames[pack.id]?.trim())
    } catch (e) {
      setError(errorMessage(e, '导出失败'))
    } finally {
      setBusy('')
    }
  }

  const confirmDeletePack = async () => {
    const pack = deleteTarget
    if (!pack) return
    setBusy(`delete:${pack.id}`)
    try {
      await petxApi.remove(pack.id)
      invalidatePetxPacks()
      await reload()
      if (draft.packId === pack.id) patch({ packId: null, packName: '', packEntry: '' })
    } catch (e) {
      setError(errorMessage(e, '删除失败'))
    } finally {
      setBusy('')
    }
  }

  /** 当前角色可用的动作：Live2D 用模型里的动作，精灵图用动作行 */
  const motionOptions = useMemo<ModelMotion[]>(() => {
    if (isPetx) {
      const fromPack = currentPack?.animations ? Object.keys(currentPack.animations) : []
      const names = fromPack.length ? fromPack : [...PET_ANIMATIONS]
      return names.map((name) => ({
        id: name,
        label: PET_ANIMATION_LABEL[name as keyof typeof PET_ANIMATION_LABEL] ?? name,
      }))
    }
    // 匿名动作组按文件名逐个列出；完全不支持的动作组用常见名兜底
    return modelMotions.length
      ? modelMotions
      : MOTION_PRESETS.map((name) => ({ id: name, label: name }))
  }, [isPetx, currentPack, modelMotions])

  /** 绑定值 → 展示名（绑定里存的是 id） */
  const motionLabel = (id: string): string =>
    motionOptions.find((m) => m.id === id)?.label ?? (isPetx ? (PET_ANIMATION_LABEL[id as keyof typeof PET_ANIMATION_LABEL] ?? id) : id)

  /** 读绑定：没配置过时按默认动作展示（默认动作不在当前模型里时取列表第一个） */
  const bindingOf = (event: PetBindEvent): MotionBinding => {
    const parsed = parseMotionBinding(draft.actionMap?.[event])
    if (parsed) return parsed
    if (isPetx) {
      const fallback = PET_BIND_DEFAULT_ANIMATION[event]
      return { mode: 'single', motions: [fallback] }
    }
    const ids = motionOptions.map((m) => m.id)
    const preferred = PET_BIND_DEFAULT_MOTION[event].find((name) => ids.includes(name))
    const fallback = preferred ?? ids[0] ?? ''
    return { mode: 'single', motions: fallback ? [fallback] : [] }
  }
  const writeBinding = (event: PetBindEvent, binding: MotionBinding) => {
    patch({ actionMap: { ...draft.actionMap, [event]: serializeMotionBinding(binding) } })
  }
  const resetBinding = (event: PetBindEvent) => {
    const next = { ...draft.actionMap }
    delete next[event]
    patch({ actionMap: next })
  }
  /** 切换播放方式；从「无」改成其他方式时补一个默认动作 */
  const setBindMode = (event: PetBindEvent, mode: MotionBindMode) => {
    if (mode === 'none') {
      writeBinding(event, { mode, motions: [] })
      return
    }
    const current = bindingOf(event)
    const motions = current.motions.filter(Boolean)
    writeBinding(event, {
      mode,
      motions: motions.length ? motions : motionOptions.slice(0, 1).map((m) => m.id),
    })
  }
  /** 顺序/随机模式：增删要播放的动作 */
  const toggleBindMotion = (event: PetBindEvent, name: string) => {
    const current = bindingOf(event)
    const has = current.motions.includes(name)
    writeBinding(event, {
      mode: current.mode,
      motions: has ? current.motions.filter((m) => m !== name) : [...current.motions, name],
    })
  }

  /** 右侧动作面板点选：指定/无模式直接替换，顺序/随机/循环模式多选 */
  const addMotionToEvent = (event: PetBindEvent, name: string) => {
    const current = bindingOf(event)
    if (
      current.mode === 'sequence' || current.mode === 'random' || current.mode === 'loop'
    ) {
      toggleBindMotion(event, name)
      return
    }
    writeBinding(event, { mode: 'single', motions: [name] })
  }

  /** 助手动作 → 试播用的状态（新增事件借用最接近的试播动作） */
  const eventAction = (event: PetBindEvent): PetAction => {
    if (event === 'interact') return 'waving'
    if (event === 'done') return 'waving'
    if (event === 'error') return 'failed'
    if (event === 'tool') return 'thinking'
    if (event === 'greet') return 'waving'
    if (event === 'interrupted') return 'waiting'
    if (event === 'drag') return 'jumping'
    return event
  }

  /** 播放队列的定时器：顺序/循环播放时逐个推进动作 */
  const playTimer = useRef<number | null>(null)
  const stopPlayback = useCallback(() => {
    if (playTimer.current) {
      window.clearTimeout(playTimer.current)
      playTimer.current = null
    }
  }, [])
  useEffect(() => () => stopPlayback(), [stopPlayback])

  /** 单个动作的时长（毫秒）：等上一个动画播完再切下一个 */
  const motionDuration = useCallback(
    (motionId: string | null): number => {
      if (!motionId) return 1200
      if (isPetx) {
        const frames = currentPack?.animations?.[motionId]?.frames ?? 8
        return Math.max(600, frames * (draft.frameInterval || 140) + 120)
      }
      const duration = modelMotions.find((m) => m.id === motionId)?.duration
      return Math.max(900, (duration ?? 1700) + 220)
    },
    [isPetx, currentPack, draft.frameInterval, modelMotions],
  )

  /** 播放当前选中行的映射：单个播一次，顺序逐个播，循环一直轮播 */
  const startPlayback = (event: PetBindEvent) => {
    stopPlayback()
    const binding = bindingOf(event)
    setFocusEvent(event)
    setAction(eventAction(event))
    setPlaying(true)
    if (binding.mode === 'none' || binding.motions.length === 0) {
      setPreviewMotion(null)
      return
    }
    // 每次点播放都从第一个动作开始
    playCursor.current[event] = { index: 0 }
    // 顺序播放推进游标、随机播放重抽（逻辑在纯函数里，避免渲染期随机）
    const step = (): string | null => {
      const cursor = playCursor.current[event] ?? { index: 0 }
      const motion = pickBoundMotion(binding, cursor)
      playCursor.current[event] = cursor
      setPreviewMotion(motion)
      setPlayTick((v) => v + 1)
      return motion
    }
    const first = step()
    if (binding.mode === 'single' || binding.mode === 'random') return

    // 顺序：逐个播完就停；循环：一直播下去
    const total = binding.motions.length
    let remaining = binding.mode === 'sequence' ? total - 1 : Number.POSITIVE_INFINITY
    const scheduleNext = (motion: string | null) => {
      if (remaining <= 0) return
      playTimer.current = window.setTimeout(() => {
        playTimer.current = null
        const next = step()
        remaining -= 1
        scheduleNext(next)
      }, motionDuration(motion))
    }
    scheduleNext(first)
  }

  const pausePlayback = () => {
    stopPlayback()
    setPlaying(false)
  }

  /** 重播：先停一帧再播，精灵图/模型都会从头开始 */
  const replayPreview = (event: PetBindEvent) => {
    setPlaying(false)
    window.setTimeout(() => startPlayback(event), 30)
  }

  /** 预览区当前边长：放大 600px / 收起 300px */
  const previewBox = previewExpanded ? PREVIEW_BOX : PREVIEW_BOX_COLLAPSED
  /** 预览里的渲染边长：不超过预览区域 */
  const previewSize = Math.min(
    Math.max(draft.size || AI_PET_SIZE_DEFAULT, AI_PET_SIZE_MIN),
    Math.min(AI_PET_SIZE_MAX, previewBox),
  )

  const renderTab = () => {
    if (tab === 'appearance' && !isPetx) {
      return (
        <Card className="p-4">
          <div className="mb-2 text-sm font-medium">Live2D 形象</div>
          {/* 受控模式：改动只进草稿，点保存才生效 */}
          <Live2DAvatarSettings value={draft} onChange={patch} />
        </Card>
      )
    }

    if (tab === 'activity' && isPetx) {
      return (
        <Card className="space-y-4 p-4">
          <div>
            <div className="text-sm font-medium">活动</div>
            <p className="mt-1 text-xs text-muted-foreground">控制桌宠是否自己在页面上走动、走多快、走多远</p>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">活动方式</Label>
            <Select
              value={draft.activityMode}
              onValueChange={(v) => patch({ activityMode: v as AiAvatarConfig['activityMode'] })}
            >
              <SelectTrigger data-ui-raw="" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="z-[70]">
                <SelectItem value="fixed">固定在角落</SelectItem>
                <SelectItem value="free">自主活动</SelectItem>
                <SelectItem value="mouse">跟随鼠标</SelectItem>
                <SelectItem value="action">向最后操作位置移动</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">
              自主活动会在卡片之间走动、跳跃，走到边缘会掉到下一层；跟随鼠标会在鼠标停下后朝鼠标位置移动；向最后操作位置移动会在每次点击/触摸后走向该位置
            </p>
          </div>

          {(draft.activityMode === 'mouse' || draft.activityMode === 'action') && (
            <div className="space-y-1.5">
              <Label className="text-xs text-muted-foreground">移动方式</Label>
              <Select
                value={draft.activityTravel}
                onValueChange={(v) => patch({ activityTravel: v as AiAvatarConfig['activityTravel'] })}
              >
                <SelectTrigger data-ui-raw="" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="z-[70]">
                  <SelectItem value="step">逐个跳跃</SelectItem>
                  <SelectItem value="teleport">传送</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                逐个跳跃会沿页面卡片逐层跳动到目标位置；传送会直接出现在目标所在平台
              </p>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-muted-foreground">移动速度</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{draft.activitySpeed.toFixed(2)}×</span>
            </div>
            <input
              type="range" min={0.2} max={3} step={0.05} value={draft.activitySpeed}
              onChange={(e) => patch({ activitySpeed: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-muted-foreground">行动频率</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{draft.activityFrequency.toFixed(2)}×</span>
            </div>
            <input
              type="range" min={0.25} max={3} step={0.05} value={draft.activityFrequency}
              onChange={(e) => patch({ activityFrequency: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
            <p className="text-[11px] text-muted-foreground">越大越活跃：停下来发呆、站在原地的时间越短</p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-muted-foreground">开始行动概率</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{Math.round(draft.activityMoveChance)}%</span>
            </div>
            <input
              type="range" min={0} max={100} step={5} value={draft.activityMoveChance}
              onChange={(e) => patch({ activityMoveChance: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
            <p className="text-[11px] text-muted-foreground">每次发呆结束后，决定走动/跳跃/走出边缘的概率，越低越爱原地不动</p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-muted-foreground">跳跃概率</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{Math.round(draft.activityHopChance)}%</span>
            </div>
            <input
              type="range" min={0} max={100} step={5} value={draft.activityHopChance}
              onChange={(e) => patch({ activityHopChance: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
            <p className="text-[11px] text-muted-foreground">行动时选择跳到附近其他卡片/组件的概率（含同层横向跳跃与向上跳）</p>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label className="text-xs text-muted-foreground">走出边缘概率</Label>
              <span className="text-xs tabular-nums text-muted-foreground">{Math.round(draft.activityStepOffChance)}%</span>
            </div>
            <input
              type="range" min={0} max={100} step={5} value={draft.activityStepOffChance}
              onChange={(e) => patch({ activityStepOffChance: Number(e.target.value) })}
              className="w-full accent-[hsl(var(--primary))]"
            />
            <p className="text-[11px] text-muted-foreground">站在卡片等平台上时，走到边缘并迈出去掉到下一层的概率</p>
          </div>

          <div className="space-y-1.5">
            <Label className="text-xs text-muted-foreground">活动范围</Label>
            <Select
              value={draft.activityScope}
              onValueChange={(v) => patch({ activityScope: v as AiAvatarConfig['activityScope'] })}
            >
              <SelectTrigger data-ui-raw="" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="z-[70]">
                <SelectItem value="bottom">页面底部</SelectItem>
                <SelectItem value="screen">整屏</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-[11px] text-muted-foreground">
              「页面底部」只在底边左右走；「整屏」会站在卡片、流水行、按钮、图表等页面元素上活动，可跳跃、走出边缘掉下去
            </p>
          </div>

          <div className="space-y-2 border-t border-border pt-3">
            <div>
              <div className="text-xs font-medium">角色台词</div>
              <p className="mt-1 text-[11px] text-muted-foreground">
                右键互动时随机挑一句；一行一条，留空则沿用通用台词。话量决定主动开口的频率（落卡、回复完成、待机时自言自语）。
              </p>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">话量</Label>
                <Select
                  value={draft.voiceVolume}
                  onValueChange={(v) => patch({ voiceVolume: v as AiAvatarConfig['voiceVolume'] })}
                >
                  <SelectTrigger data-ui-raw="" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-[70]">
                    <SelectItem value="off">静默（不主动说话）</SelectItem>
                    <SelectItem value="low">偶尔开口</SelectItem>
                    <SelectItem value="medium">正常</SelectItem>
                    <SelectItem value="high">话痨</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">语气</Label>
                <Select
                  value={draft.voiceTone || NONE_TONE}
                  onValueChange={(v) => patch({ voiceTone: v === NONE_TONE ? '' : v })}
                >
                  <SelectTrigger data-ui-raw="" className="h-9 w-full rounded-lg border border-border bg-background px-2 text-sm">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="z-[70]">
                    <SelectItem value={NONE_TONE}>默认</SelectItem>
                    {AI_PET_VOICE_TONES.map((tone) => (
                      <SelectItem key={tone} value={tone}>{tone}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <label className="flex items-start justify-between gap-3 rounded-lg border border-border px-3 py-2 text-xs">
              <span className="text-muted-foreground">
                AI 语境台词
                <span className="mt-0.5 block text-[11px] text-muted-foreground">
                  站在卡片/按钮等元素上时，按具体元素内容调 AI 生成贴合句；关闭后只用本地兜底台词
                </span>
              </span>
              <input
                type="checkbox"
                className="mt-0.5 shrink-0"
                checked={draft.aiContextLines === true}
                onChange={(e) => patch({ aiContextLines: e.target.checked })}
              />
            </label>

            <Textarea
              value={linesText}
              onChange={(e) => {
                setLinesText(e.target.value)
                patch({
                  interactionTexts: e.target.value
                    .split('\n')
                    .map((line) => line.trim())
                    .filter(Boolean),
                })
              }}
              placeholder={AI_PET_INTERACTION_DEFAULTS.join('\n')}
              className="min-h-24 text-xs"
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
                size="sm"
                variant="outline"
                className="shrink-0"
                disabled={generatingLines}
                title="根据当前形象与语气，让 AI 生成 6 句角色台词（需要先在设置中配置 AI 模型）"
                onClick={() => void handleGenerateLines()}
              >
                <Sparkles size={13} className={cn('mr-1', generatingLines && 'animate-pulse')} />
                {generatingLines ? 'AI 生成中…' : 'AI 生成台词'}
              </Button>
              <Button
                size="sm"
                variant="outline"
                className="shrink-0"
                onClick={() => {
                  const texts = [...AI_PET_INTERACTION_DEFAULTS]
                  setLinesText(texts.join('\n'))
                  patch({ interactionTexts: texts })
                }}
              >
                <RotateCcw size={13} className="mr-1" />
                恢复默认
              </Button>
            </div>
            <span className="block text-[11px] text-muted-foreground">
              {draft.interactionTexts.length}/{AI_PET_INTERACTION_MAX_COUNT} 条 · 只控制角色短句，不影响自主活动与系统通知
            </span>
            {error && <p className="text-[11px] text-destructive">{error}</p>}
          </div>
        </Card>
      )
    }

    if (tab === 'map') {
      const focusBinding = bindingOf(focusEvent)
      return (
        <Card className="space-y-3 p-4">
          <div>
            <div className="flex items-center justify-between gap-2">
              <div className="text-sm font-medium">映射与试播</div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  data-ui-raw=""
                  onClick={() => startPlayback(focusEvent)}
                  className={cn(
                    'flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors',
                    playing ? 'border-primary text-primary' : 'border-border text-muted-foreground hover:text-foreground',
                  )}
                  title="播放当前选中动作绑定的动作"
                >
                  <Play size={12} />播放
                </button>
                <button
                  type="button"
                  data-ui-raw=""
                  onClick={pausePlayback}
                  className={cn(
                    'flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors',
                    !playing ? 'border-primary text-primary' : 'border-border text-muted-foreground hover:text-foreground',
                  )}
                  title="暂停预览"
                >
                  <Pause size={12} />暂停
                </button>
                <button
                  type="button"
                  data-ui-raw=""
                  onClick={() => replayPreview(focusEvent)}
                  className="flex h-7 items-center gap-1 rounded-md border border-border px-2 text-xs text-muted-foreground transition-colors hover:text-foreground"
                  title="重播当前映射"
                >
                  <Repeat size={12} />重播
                </button>
              </div>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              左侧是助手的动作，右侧是{isPetx ? '形象包自带的动作行' : '当前模型自带的动作组'}；
              右上角「播放」按当前选中行的绑定播放（顺序/循环会逐个播放），点右侧动作加入/移出该行。
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {isPetx
                ? `动作来自当前形象包${currentPack?.animations ? `（${motionOptions.length} 个）` : '（默认 9 行）'}`
                : modelMotions.length
                  ? `动作来自当前模型 JSON（${modelMotions.length} 个）`
                  : '未读取到模型动作列表，暂用常见动作组名'}
            </p>
          </div>

          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_220px]">
            {/* 左：助手动作（每个都可试播） */}
            <div className="space-y-2">
              {PET_BIND_EVENTS.map((event) => {
                const binding = bindingOf(event)
                const focused = focusEvent === event
                return (
                  <div
                    key={event}
                    onClick={() => setFocusEvent(event)}
                    className={cn(
                      'cursor-pointer space-y-1.5 rounded-lg border px-3 py-2 transition-colors',
                      focused ? 'border-primary bg-primary/5' : 'border-border',
                    )}
                  >
                    <div className="flex items-center gap-2">
                      <span className="w-20 shrink-0 text-xs">{PET_BIND_EVENT_LABEL[event]}</span>
                      <Select
                        value={binding.mode}
                        onValueChange={(v) => {
                          setFocusEvent(event)
                          setBindMode(event, v as MotionBindMode)
                        }}
                      >
                        <SelectTrigger
                          data-ui-raw=""
                          onClick={(e) => e.stopPropagation()}
                          className="h-8 w-24 shrink-0 rounded-md border border-border bg-background px-2 text-xs"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="z-[70]">
                          {(Object.keys(MOTION_BIND_MODE_LABEL) as MotionBindMode[]).map((mode) => (
                            <SelectItem key={mode} value={mode}>{MOTION_BIND_MODE_LABEL[mode]}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <span className="min-w-0 flex-1 truncate text-[11px] text-muted-foreground">
                        {binding.mode === 'none'
                          ? '不播放动作'
                          : binding.motions.length === 0
                            ? '未选择动作'
                            : binding.motions.map(motionLabel).join(' → ')}
                      </span>
                      <button
                        type="button"
                        data-ui-raw=""
                        onClick={(e) => {
                          e.stopPropagation()
                          resetBinding(event)
                        }}
                        className="shrink-0 rounded-md p-1 text-muted-foreground transition-colors hover:text-foreground"
                        title="恢复默认"
                      >
                        <RotateCcw size={12} />
                      </button>
                    </div>
                    {binding.mode === 'single' && (
                      <Select
                        value={binding.motions[0] ?? NONE_MOTION}
                        onValueChange={(v) => {
                          if (v === NONE_MOTION) writeBinding(event, { mode: 'single', motions: [] })
                          else writeBinding(event, { mode: 'single', motions: [v] })
                        }}
                      >
                        <SelectTrigger
                          data-ui-raw=""
                          onClick={(e) => e.stopPropagation()}
                          className="h-8 w-full rounded-md border border-border bg-background px-2 text-xs"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="z-[70]">
                          <SelectItem value={NONE_MOTION}>未选择…</SelectItem>
                          {Array.from(new Set([...motionOptions.map((m) => m.id), ...binding.motions])).map((id) => (
                            <SelectItem key={id} value={id}>{motionLabel(id)}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                )
              })}
            </div>

            {/* 右：当前角色拥有的动作（点选即绑定到左侧选中行） */}
            <div className="space-y-2 rounded-lg border border-border p-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium">角色动作</span>
                <span className="text-[10px] text-muted-foreground">共 {motionOptions.length} 个</span>
              </div>
              <p className="text-[11px] text-muted-foreground">
                正在编辑「{PET_BIND_EVENT_LABEL[focusEvent]}」，已选 {focusBinding.motions.length} 个
              </p>
              <div className="flex max-h-64 flex-wrap gap-1.5 overflow-y-auto">
                {motionOptions.map((motion) => {
                  const active = focusBinding.motions.includes(motion.id)
                  return (
                    <button
                      key={motion.id}
                      type="button"
                      data-ui-raw=""
                      onClick={() => addMotionToEvent(focusEvent, motion.id)}
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                        active
                          ? 'border-primary bg-primary/10 text-primary'
                          : 'border-border text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {motion.label}
                    </button>
                  )
                })}
                {motionOptions.length === 0 && (
                  <span className="text-[11px] text-muted-foreground">该形象没有可用的动作</span>
                )}
              </div>
              <p className="text-[10px] leading-relaxed text-muted-foreground">
                指定动作 / 无：点一下即可替换；顺序 / 随机 / 循环：点选可多选
              </p>
            </div>
          </div>
        </Card>
      )
    }

    return null
  }

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex h-[min(92vh,960px)] w-[min(1240px,96vw)] max-w-none flex-col gap-0 overflow-hidden p-0">
        {/* 头部：标题 + 形象类型切换（右上角自带关闭按钮） */}
        <div className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-3 pr-12">
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-base font-semibold">形象工作室</DialogTitle>
            <DialogDescription className="mt-0.5 text-xs text-muted-foreground">
              左侧实时预览，右侧按形象类型调整；点保存后才应用，切换形象请到 AI 形象
            </DialogDescription>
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
                  'rounded-md px-3 py-1 text-xs transition-colors',
                  draft.kind === item.value ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        {/* 内容区：弹窗内滚动 */}
        <div className="flex-1 overflow-y-auto p-4">
          <div
            className="grid gap-4 md:grid-cols-[minmax(0,var(--preview-col))_minmax(0,1fr)]"
            style={{ ['--preview-col' as string]: `${previewBox + 46}px` }}
          >
        {/* 预览 */}
        <Card className="flex h-fit flex-col p-4 md:sticky md:top-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
              <Sparkles size={14} className="shrink-0 text-primary" />
              实时预览
            </div>
            <div className="flex min-w-0 items-center gap-2">
              <span className="max-w-[120px] truncate text-xs text-muted-foreground">
                {isPetx
                  ? (draft.packId
                      ? avatarDisplayName(draft.packId, currentPack?.displayName ?? draft.packName, draft.avatarNames)
                      : ''
                    ) || '未选择形象'
                  : avatarDisplayName(draft.modelId, draft.modelName, draft.avatarNames) || '未选择模型'}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 shrink-0 px-2 text-xs"
                onClick={() => setPreviewExpanded((v) => !v)}
                title={previewExpanded ? `收起为 ${PREVIEW_BOX_COLLAPSED}px` : `放大为 ${PREVIEW_BOX}px`}
              >
                {previewExpanded ? (
                  <>
                    <Minimize2 size={12} className="mr-1" />
                    收起
                  </>
                ) : (
                  <>
                    <Maximize2 size={12} className="mr-1" />
                    放大
                  </>
                )}
              </Button>
            </div>
          </div>
          <div
            className="relative mt-3 flex items-center justify-center rounded-xl bg-muted/30 transition-[height] duration-200"
            style={{ height: previewBox + 24 }}
          >
            {/* 渲染区域辅助虚线：居中，大小与下面的滑杆一致 */}
            <div
              className="pointer-events-none absolute rounded-lg border border-dashed border-primary/50"
              style={{ width: previewSize, height: previewSize }}
            />
            <div
              className="relative flex items-center justify-center"
              style={{ width: previewSize, height: previewSize }}
            >
              {isPetx ? (
                currentPack ? (
                  <PetAvatar
                    key={`petx:${currentPack.id}:${previewMotion ?? ''}:${playTick}`}
                    config={draft}
                    size={Math.round(Math.min(previewBox, previewSize * (draft.activityScale || 1)))}
                    active={playing}
                    state={ACTION_STATE[action]}
                    animation={previewMotion ?? undefined}
                    showGuides={showGuides}
                  />
                ) : (
                  <div className="text-xs text-muted-foreground">在「外观」里选择一个桌宠形象</div>
                )
              ) : draft.modelId && draft.entry ? (
                <PetAvatar
                  key={`live2d:${draft.modelId}:${draft.entry}`}
                  config={draft}
                  size={previewSize}
                  active
                  paused={!playing}
                  state={ACTION_STATE[action]}
                  motionOverride={previewMotion}
                  motionNonce={playTick}
                  /* 预览即截图：模型换上来就存一张，保存后按新配置重截并回传后端 */
                  snapshotAs={{ modelId: draft.modelId, entry: draft.entry }}
                  captureTick={saveTick}
                />
              ) : (
                <div className="text-xs text-muted-foreground">在「外观」里选择一个 Live2D 模型</div>
              )}
            </div>
          </div>
          {/* 渲染区域大小在「外观」里与缩放/位置一起调整；运动相关只对精灵图有意义 */}
          <p className="mt-1 text-center text-[11px] text-muted-foreground">
            {[
              isPetx
                ? draft.activityMode === 'free'
                  ? '自主活动中，会在页面上散步'
                  : draft.activityMode === 'mouse'
                    ? '会跟着鼠标位置移动'
                    : draft.activityMode === 'action'
                      ? '会走向最后操作的位置'
                      : '固定在角落'
                : '',
              draft.size > previewBox ? `预览按 ${previewBox}px 等比展示` : '',
              !playing ? '预览已暂停' : '',
            ].filter(Boolean).join(' · ')}
          </p>
        </Card>

        {/* 右侧：页签 + 内容 */}
        <div className="flex flex-col gap-3">
          <div className="flex gap-1 border-b border-border">
            {tabs.map((item) => (
              <button
                key={item.key}
                type="button"
                data-ui-raw=""
                onClick={() => setTab(item.key)}
                className={cn(
                  '-mb-px border-b-2 px-3 py-2 text-sm transition-colors',
                  tab === item.key
                    ? 'border-primary text-foreground'
                    : 'border-transparent text-muted-foreground hover:text-foreground',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          {renderTab()}

          {/* 形象市场（独立页签：已安装形象 + 上传/导入 + 在线市场） */}
          {isPetx && tab === 'market' && (
            <div
              className="relative"
              onDragEnter={(e) => {
                e.preventDefault()
                setPetDragOver(true)
              }}
              onDragOver={(e) => {
                e.preventDefault()
                setPetDragOver(true)
              }}
              onDragLeave={(e) => {
                if (e.currentTarget.contains(e.relatedTarget as Node | null)) return
                setPetDragOver(false)
              }}
              onDrop={(e) => {
                e.preventDefault()
                setPetDragOver(false)
                const file = Array.from(e.dataTransfer.files).find((item) => /\.zip$/i.test(item.name))
                if (!file) {
                  toast.error('请拖入 zip 格式的形象包')
                  return
                }
                void handleUpload(file)
              }}
            >
            <Card className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-medium">形象市场</div>
                  <p className="text-xs text-muted-foreground">
                    内置形象随应用发布；可拖入 zip，或点击右侧按钮上传
                  </p>
                </div>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".zip"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0]
                    if (file) void handleUpload(file)
                    e.target.value = ''
                  }}
                />
                <Button size="sm" variant="outline" disabled={busy === 'upload'} onClick={() => fileRef.current?.click()}>
                  <ImageIcon size={13} />
                  上传 zip
                </Button>
              </div>

              {error && <p className="mt-2 text-xs text-destructive">{error}</p>}

              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {packs.map((pack) => {
                  const active = pack.id === draft.packId
                  return (
                    <div
                      key={pack.id}
                      className={cn('group relative overflow-hidden rounded-xl border transition-colors', active ? 'border-primary' : 'border-border hover:border-primary/60')}
                    >
                      <button type="button" data-ui-raw="" onClick={() => applyPack(pack)} className="block w-full text-left">
                        <div className="flex h-24 items-center justify-center bg-muted/40 p-2">
                          <div className="h-20 w-16 overflow-hidden">
                            <PackThumb pack={pack} />
                          </div>
                        </div>
                        <div className="space-y-0.5 p-2">
                          <div className="flex items-center gap-1">
                            <span className="truncate text-xs font-medium">
                              {avatarDisplayName(pack.id, pack.displayName, draft.avatarNames)}
                            </span>
                            {active && <Check size={12} className="shrink-0 text-primary" />}
                          </div>
                          <div className="text-[10px] text-muted-foreground">
                            {pack.source === 'builtin' ? '内置' : '已上传'} · V{pack.spriteVersionNumber}
                          </div>
                        </div>
                      </button>
                      <div className="absolute right-1 top-1 flex items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                        {!isBuiltinPackId(pack.id) && (
                          <button
                            type="button"
                            data-ui-raw=""
                            disabled={busy === `export:${pack.id}`}
                            onClick={() => void handleExportPack(pack)}
                            aria-label="导出形象包"
                            title="导出 zip"
                            className="rounded-md bg-background/80 p-1 text-muted-foreground transition-colors hover:text-primary disabled:opacity-50"
                          >
                            <Download size={12} />
                          </button>
                        )}
                        {!isBuiltinPackId(pack.id) && (
                          <button
                            type="button"
                            data-ui-raw=""
                            onClick={() => setDeleteTarget(pack)}
                            aria-label="删除形象"
                            title="删除形象"
                            className="rounded-md bg-background/80 p-1 text-muted-foreground transition-colors hover:text-destructive"
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                        <button
                          type="button"
                          data-ui-raw=""
                          onClick={() => openPackRename(pack)}
                          aria-label="编辑形象名称"
                          title="编辑形象名称"
                          className="rounded-md bg-background/80 p-1 text-muted-foreground transition-colors hover:text-primary"
                        >
                          <Pencil size={12} />
                        </button>
                      </div>
                    </div>
                  )
                })}
                {packs.length === 0 && (
                  <div className="col-span-full rounded-xl border border-dashed border-border p-6 text-center text-xs text-muted-foreground">
                    暂无可用形象
                  </div>
                )}
              </div>

              <div className="mt-3 space-y-1.5">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                  <Input
                    placeholder="zip 直链，或 OpenPets / Codex Pets / Petdex 页面链接与 npx 安装命令"
                    value={importUrl}
                    onChange={(e) => setImportUrl(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && importUrl.trim() && busy !== 'import') void handleImport()
                    }}
                  />
                  <Button size="sm" variant="outline" disabled={!importUrl.trim() || busy === 'import'} onClick={handleImport}>
                    <Download size={13} />
                    导入
                  </Button>
                </div>
                <p className="text-[11px] text-muted-foreground">
                  支持 zip 下载直链（无需 .zip 后缀）、OpenPets / Codex Pets / Petdex 形象页面链接，或 npx install-pet / codex-pets / petdex 安装命令
                </p>
              </div>

              {/* 在线市场：OpenPets / Codex Pets / Petdex，导入后统一成 8×9 / 8×11 包 */}
              <div className="mt-4 space-y-2 border-t border-border pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-medium">在线市场</div>
                  <div className="inline-flex flex-wrap rounded-lg border border-border p-0.5">
                    {MARKET_SOURCES.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        data-ui-raw=""
                        onClick={() => setMarketSource(item.id)}
                        className={cn(
                          'rounded-md px-2 py-0.5 text-[11px] transition-colors',
                          marketSource === item.id
                            ? 'bg-primary text-primary-foreground'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
                {(() => {
                  const source = MARKET_SOURCES.find((item) => item.id === marketSource) ?? MARKET_SOURCES[0]
                  return (
                    <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span>市场主页：</span>
                      <a
                        href={source.home}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-primary hover:underline"
                        title={`打开 ${source.label} 市场主页`}
                      >
                        {source.home}
                        <ExternalLink size={11} />
                      </a>
                    </div>
                  )
                })()}
                <div className="flex items-center gap-2">
                  <Input
                    value={marketQuery}
                    onChange={(e) => setMarketQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void loadMarket(marketSource, marketQuery)
                    }}
                    placeholder="搜索形象名称"
                    className="h-8 text-xs"
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 shrink-0 text-xs"
                    disabled={marketLoading}
                    onClick={() => void loadMarket(marketSource, marketQuery)}
                  >
                    {marketLoading ? '加载中…' : '搜索'}
                  </Button>
                </div>
                {!marketLoading && marketPets.length === 0 && !marketError && (
                  <p className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-[11px] text-muted-foreground">
                    这个来源暂无可用形象，换个来源或关键词试试
                  </p>
                )}
                <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                  {marketPets.map((pet) => {
                    const key = `${pet.source}:${pet.id}`
                    return (
                      <div
                        key={key}
                        className="overflow-hidden rounded-lg border border-border transition-colors hover:border-primary/60"
                      >
                        <div className="flex h-20 items-center justify-center bg-muted/30 p-1">
                          {!pet.thumbnail ? (
                            <span className="text-[10px] text-muted-foreground">无预览</span>
                          ) : pet.spriteVersionNumber ? (
                            // Codex / Petdex 只给整张图集，按 8 列网格裁出第一帧
                            <div
                              className="h-full w-16 bg-no-repeat"
                              style={{
                                backgroundImage: `url(${pet.thumbnail})`,
                                backgroundSize: `800% ${(pet.spriteVersionNumber === 2 ? 11 : 9) * 100}%`,
                                backgroundPosition: '0 0',
                              }}
                            />
                          ) : (
                            <img
                              src={pet.thumbnail}
                              alt={pet.displayName}
                              loading="lazy"
                              decoding="async"
                              onError={(e) => {
                                // 个别来源没有缩略图，加载失败就只留白，不显示破图
                                e.currentTarget.style.visibility = 'hidden'
                              }}
                              className="max-h-full max-w-full object-contain"
                            />
                          )}
                        </div>
                        <div className="space-y-1 p-1.5">
                          <div
                            className="truncate text-[11px] font-medium"
                            title={pet.description ? `${pet.displayName} · ${pet.description}` : pet.displayName}
                          >
                            {pet.displayName}
                          </div>
                          {pet.author && (
                            <div className="truncate text-[10px] text-muted-foreground" title={`作者：${pet.author}`}>
                              {pet.author}
                            </div>
                          )}
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-6 w-full text-[11px]"
                            disabled={!!marketImporting}
                            onClick={() => void handleMarketImport(pet)}
                          >
                            {marketImporting === key ? '导入中…' : '导入'}
                          </Button>
                        </div>
                      </div>
                    )
                  })}
                </div>
                {/* 分页：来源/搜索变化时回到第 1 页 */}
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span>共 {marketTotal} 个形象</span>
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-[11px]"
                      disabled={marketLoading || marketPage <= 1}
                      onClick={() => void loadMarket(marketSource, marketQuery, marketPage - 1)}
                    >
                      上一页
                    </Button>
                    <span className="px-1 tabular-nums">
                      {marketPage} / {Math.max(1, Math.ceil(marketTotal / MARKET_PAGE_SIZE))}
                    </span>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-6 px-2 text-[11px]"
                      disabled={
                        marketLoading ||
                        marketPage >= Math.max(1, Math.ceil(marketTotal / MARKET_PAGE_SIZE))
                      }
                      onClick={() => void loadMarket(marketSource, marketQuery, marketPage + 1)}
                    >
                      下一页
                    </Button>
                  </div>
                </div>
              </div>
            </Card>
            {petDragOver && (
              <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center rounded-xl border-2 border-dashed border-primary bg-primary/10">
                <span className="text-xs font-medium text-primary">松开鼠标即可上传形象包</span>
              </div>
            )}
            </div>
          )}

          {/* 精灵图外观（含校准）：大小 / 帧间隔 / 视线 / 裁切与站位 */}
          {isPetx && tab === 'appearance' && (
            <Card className="space-y-4 p-4">
              <div>
                <div className="text-sm font-medium">外观</div>
                <p className="mt-1 text-xs text-muted-foreground">模型大小、播放节奏与裁切站位都在这里调整</p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-medium">模型大小</Label>
                    <span className="text-xs tabular-nums text-muted-foreground">{draft.size}px</span>
                  </div>
                  <input
                    type="range"
                    min={AI_PET_SIZE_MIN}
                    max={AI_PET_SIZE_MAX}
                    step={4}
                    value={draft.size}
                    onChange={(e) => patch({ size: Number(e.target.value) })}
                    className="w-full accent-[hsl(var(--primary))]"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-medium">帧间隔</Label>
                    <span className="text-xs tabular-nums text-muted-foreground">{draft.frameInterval}ms</span>
                  </div>
                  <input
                    type="range"
                    min={AI_PET_FRAME_INTERVAL_MIN}
                    max={AI_PET_FRAME_INTERVAL_MAX}
                    step={10}
                    value={draft.frameInterval}
                    onChange={(e) => patch({ frameInterval: Number(e.target.value) })}
                    className="w-full accent-[hsl(var(--primary))]"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-medium">角色大小</Label>
                    <span className="text-xs tabular-nums text-muted-foreground">{draft.activityScale.toFixed(2)}×</span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2}
                    step={0.05}
                    value={draft.activityScale}
                    onChange={(e) => patch({ activityScale: Number(e.target.value) })}
                    className="w-full accent-[hsl(var(--primary))]"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-medium">贴边隐藏比例</Label>
                    <span className="text-xs tabular-nums text-muted-foreground">{draft.tuckRatio}%</span>
                  </div>
                  <input
                    type="range"
                    min={AI_PET_TUCK_RATIO_MIN}
                    max={AI_PET_TUCK_RATIO_MAX}
                    step={1}
                    value={draft.tuckRatio}
                    onChange={(e) => patch({ tuckRatio: Number(e.target.value) })}
                    className="w-full accent-[hsl(var(--primary))]"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-medium">贴边倾斜角度</Label>
                    <span className="text-xs tabular-nums text-muted-foreground">{draft.tuckAngle}°</span>
                  </div>
                  <input
                    type="range"
                    min={AI_PET_TUCK_ANGLE_MIN}
                    max={AI_PET_TUCK_ANGLE_MAX}
                    step={1}
                    value={draft.tuckAngle}
                    onChange={(e) => patch({ tuckAngle: Number(e.target.value) })}
                    className="w-full accent-[hsl(var(--primary))]"
                  />
                </div>
              </div>

              <label className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground">视线跟随（V2 桌宠）</span>
                <input type="checkbox" checked={draft.lookDirection} onChange={(e) => patch({ lookDirection: e.target.checked })} />
              </label>

              <div className="space-y-3 border-t border-border pt-3">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium">校准</div>
                    <p className="mt-1 text-[11px] text-muted-foreground">
                      裁掉桌宠形象四周的空白与修正站位；单位是帧内的百分比（0~100），保存后同样生效
                    </p>
                  </div>
                  <label className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                    校准光圈
                    <input
                      type="checkbox"
                      checked={showGuides}
                      onChange={(e) => setShowGuides(e.target.checked)}
                    />
                  </label>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {calibSlider('左边界', draft.calibLeft, 0, 100, (n) => patch({ calibLeft: n }))}
                  {calibSlider('右边界', draft.calibRight, 0, 100, (n) => patch({ calibRight: n }))}
                  {calibSlider('上边界', draft.calibTop, 0, 100, (n) => patch({ calibTop: n }))}
                  {calibSlider('下边界', draft.calibBottom, 0, 100, (n) => patch({ calibBottom: n }))}
                  {calibSlider('脚底基线', draft.calibFoot, 0, 100, (n) => patch({ calibFoot: n }))}
                  {calibSlider('水平偏移', draft.calibOffsetX, -100, 100, (n) => patch({ calibOffsetX: n }))}
                  {calibSlider('垂直偏移', draft.calibOffsetY, -100, 100, (n) => patch({ calibOffsetY: n }))}
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => patch({ calibLeft: 0, calibRight: 100, calibTop: 0, calibBottom: 100, calibFoot: 100, calibOffsetX: 0, calibOffsetY: 0 })}
                >
                  <RotateCcw size={13} className="mr-1" />
                  恢复默认
                </Button>
              </div>

              <p className="text-[11px] text-muted-foreground">
                占比 / 长宽比 / 位置是 Live2D 形象的参数；桌宠形象用上面的校准调整
              </p>
            </Card>
          )}
        </div>
          </div>
        </div>

        {/* 底部保存栏：保存后弹窗不关闭 */}
        <div className="flex shrink-0 items-center gap-3 border-t border-border px-4 py-2.5">
          <p className="flex-1 text-xs text-muted-foreground">
            {dirty
              ? '预览中的调整尚未保存'
              : editingActive
                ? '配置已保存'
                : '已保存该形象配置；当前形象未改变，可在 AI 形象中切换'}
          </p>
          <Button variant="ghost" size="sm" onClick={handleRevert} disabled={!dirty || saving}>
            <RotateCcw size={13} className="mr-1" />
            撤销
          </Button>
          <Button size="sm" onClick={handleSave} disabled={!dirty || saving}>
            <Save size={13} className="mr-1" />
            保存调整
          </Button>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    <AvatarRenameDialog
      target={renameTarget}
      onClose={() => setRenameTarget(null)}
      onSave={handleRenameSave}
    />
    <AlertDialog
      open={!!deleteTarget}
      onOpenChange={(open) => {
        if (!open && !busy.startsWith('delete:')) setDeleteTarget(null)
      }}
    >
      <AlertDialogContent className="z-[80]">
        <AlertDialogHeader>
          <AlertDialogTitle>删除形象</AlertDialogTitle>
          <AlertDialogDescription>
            确定删除「
            {deleteTarget ? avatarDisplayName(deleteTarget.id, deleteTarget.displayName, draft.avatarNames) : ''}
            」吗？正在使用的形象会失效，该操作不可恢复。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>取消</AlertDialogCancel>
          <AlertDialogAction
            className="bg-[#ef4444] hover:bg-[#dc2626]"
            onClick={() => void confirmDeletePack()}
          >
            删除
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  )
}
