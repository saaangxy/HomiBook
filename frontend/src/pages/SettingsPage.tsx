import { useState, useEffect, useRef, type ReactNode } from 'react'
import { useLocation } from 'react-router-dom'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { GeneralSettings } from '@/components/settings/GeneralSettings'
import { DictionaryManagement } from '@/components/settings/DictionaryManagement'
import { OrphanAttachmentsSettings } from '@/components/settings/OrphanAttachmentsSettings'
import { CategoryMappingSettings } from '@/components/settings/CategoryMappingSettings'
import { AccountMappingSettings } from '@/components/settings/AccountMappingSettings'
import { ApiKeyManagement } from '@/components/settings/ApiKeyManagement'
import { MCPSettings } from '@/components/settings/MCPSettings'
import { useAuthStore } from '@/stores/auth'
import { AIAssistantSettings } from '@/components/ai/AISettings'
import { VoiceSettings } from '@/components/ai/VoiceSettings'
import { AIMemorySettings } from '@/components/ai/AIMemorySettings'
import { AiAvatarSettingsCard } from '@/components/ai/AiAvatarSettingsCard'
import { DataMigrationPanel } from '@/components/backup/DataMigrationPanel'
import { BackupSystemPanel } from '@/components/backup/BackupSystemPanel'
import { TaskCenterSettings } from '@/components/settings/TaskCenterSettings'
import { ThemeSettingsPanel } from '@/components/ThemeSettingsPanel'
import {
  Bot,
  Brain,
  Info,
  ExternalLink,
  Database,
  ArchiveRestore,
  RefreshCw,
  Loader2,
  Sparkles,
  Clock,
  Settings,
  Layers,
  Palette,
  Mic,
} from 'lucide-react'
import { Button } from '@/components/ui/button'

/** 与 backend/src/services/github-release.ts 的 LatestReleaseInfo 对应 */
interface LatestRelease {
  current: string
  latest: string | null
  hasUpdate: boolean
  releaseUrl: string | null
  publishedAt: string | null
  releaseName: string | null
  error: string | null
}

type SettingsTabKey = 'ai' | 'theme' | 'general' | 'system' | 'data' | 'tasks' | 'about'

const SETTINGS_TABS: Array<{ key: SettingsTabKey; label: string; adminOnly: boolean }> = [
  { key: 'general', label: '通用设置', adminOnly: true },
  { key: 'system', label: '系统管理', adminOnly: true },
  { key: 'ai', label: 'AI 与账号', adminOnly: false },
  { key: 'data', label: '数据与备份', adminOnly: true },
  { key: 'tasks', label: '定时任务', adminOnly: true },
  { key: 'theme', label: '主题外观', adminOnly: false },
  { key: 'about', label: '关于', adminOnly: false },
]

const TAB_ICONS: Record<SettingsTabKey, ReactNode> = {
  ai: <Bot size={14} />,
  theme: <Palette size={14} />,
  general: <Settings size={14} />,
  system: <Layers size={14} />,
  data: <ArchiveRestore size={14} />,
  tasks: <Clock size={14} />,
  about: <Info size={14} />,
}

/** 手风琴项 → 所属 Tab（用于旧存储兼容与深链跳转） */
const SECTION_TAB: Record<string, SettingsTabKey> = {
  'ai-assistant': 'ai',
  'ai-avatar': 'ai',
  'ai-memory': 'ai',
  voice: 'ai',
  apikeys: 'ai',
  mcp: 'ai',
  general: 'general',
  dictionary: 'system',
  attachments: 'system',
  'import-mappings': 'system',
  'import-account-mappings': 'system',
  'data-migration': 'data',
  'backup-system': 'data',
  'task-center': 'tasks',
  about: 'about',
}

/** 设置页的浏览状态：当前 Tab、各 Tab 展开的手风琴项、滚动位置（会话内有效） */
interface SettingsViewState {
  tab: string
  accordions: Record<string, string[]>
  scrollTop: number
}

const VIEW_STATE_KEY = 'homibook-settings-view'

function readViewState(): SettingsViewState | null {
  try {
    const raw = sessionStorage.getItem(VIEW_STATE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SettingsViewState> & { accordion?: unknown }
    const tab = typeof parsed.tab === 'string' ? parsed.tab : ''

    const accordions: Record<string, string[]> = {}
    if (parsed.accordions && typeof parsed.accordions === 'object') {
      for (const [key, value] of Object.entries(parsed.accordions)) {
        if (Array.isArray(value)) {
          accordions[key] = value.filter((v): v is string => typeof v === 'string')
        }
      }
    } else if (Array.isArray(parsed.accordion)) {
      // 兼容旧版单页手风琴的存储结构：把展开项按所属 Tab 归组
      for (const section of parsed.accordion.filter((v): v is string => typeof v === 'string')) {
        const tabKey = SECTION_TAB[section]
        if (!tabKey) continue
        accordions[tabKey] = [...(accordions[tabKey] ?? []), section]
      }
    }

    return {
      tab,
      accordions,
      scrollTop: typeof parsed.scrollTop === 'number' ? parsed.scrollTop : 0,
    }
  } catch {
    return null
  }
}

function writeViewState(state: SettingsViewState) {
  try {
    sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify(state))
  } catch {
    /* 隐私模式下忽略 */
  }
}

/** 内容滚动容器在 MainLayout 里（页面本身不滚） */
function mainScroller(): HTMLElement | null {
  return document.getElementById('main-scroll')
}

export function SettingsPage() {
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'ADMIN'
  const location = useLocation()
  /** 从聊天窗口等入口带分区跳转：切到对应 Tab、展开展开项并滚动过去 */
  const targetSection = (location.state as { section?: string } | null)?.section ?? null

  // 关于
  const [appVersion, setAppVersion] = useState('')
  useEffect(() => {
    fetch('/api/version').then(r => r.json()).then(d => setAppVersion(d.version)).catch(() => {})
  }, [])

  // 检查更新:由服务端比对 GitHub Release(见 backend/src/services/github-release.ts)。
  // 失败不抛错,原因以 error 字段返回,这里只做提示
  const [release, setRelease] = useState<LatestRelease | null>(null)
  const [checking, setChecking] = useState(false)
  const [checkError, setCheckError] = useState('')

  const checkUpdate = async () => {
    setChecking(true)
    setCheckError('')
    try {
      const res = await fetch('/api/version/latest')
      const data = await res.json() as LatestRelease
      if (data.error) setCheckError(data.error)
      else setRelease(data)
    } catch {
      setCheckError('检查更新失败')
    } finally {
      setChecking(false)
    }
  }

  const visibleTabs = SETTINGS_TABS.filter((t) => isAdmin || !t.adminOnly)

  /** 进入页面时读到的浏览状态：保存副作用会覆盖 storage，先缓存住 */
  const initialView = useRef(readViewState())
  const initialSection = useRef(targetSection)

  const [activeTab, setActiveTab] = useState<SettingsTabKey>(() => {
    const targetTab = targetSection ? SECTION_TAB[targetSection] : undefined
    if (targetTab && visibleTabs.some((t) => t.key === targetTab)) return targetTab
    const storedTab = readViewState()?.tab
    const matched = visibleTabs.find((t) => t.key === storedTab)
    return matched?.key ?? visibleTabs[0]?.key ?? 'ai'
  })

  // 各 Tab 内手风琴的展开项（切换 Tab 不丢失）
  const [accordions, setAccordions] = useState<Record<string, string[]>>(
    () => readViewState()?.accordions ?? {},
  )

  const setTabAccordion = (tab: SettingsTabKey, value: string[]) => {
    setAccordions((prev) => ({ ...prev, [tab]: value }))
  }

  // 记住当前 Tab、折叠状态与滚动位置：滚动时节流写入，卸载（离开设置页）时再补一次
  useEffect(() => {
    const container = mainScroller()
    let frame = 0
    const save = () => {
      frame = 0
      writeViewState({ tab: activeTab, accordions, scrollTop: container?.scrollTop ?? 0 })
    }
    const schedule = () => {
      if (frame) return
      frame = window.requestAnimationFrame(save)
    }
    save()
    container?.addEventListener('scroll', schedule, { passive: true })
    return () => {
      if (frame) window.cancelAnimationFrame(frame)
      container?.removeEventListener('scroll', schedule)
      save()
    }
  }, [activeTab, accordions])

  // 指定分区跳转：切换到所属 Tab、展开分区并滚动到该分区（覆盖 sessionStorage 的旧位置）
  useEffect(() => {
    if (!targetSection) return
    const targetTab = SECTION_TAB[targetSection]
    if (!targetTab) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setActiveTab(targetTab)
    setAccordions((prev) => {
      const expanded = prev[targetTab] ?? []
      return expanded.includes(targetSection)
        ? prev
        : { ...prev, [targetTab]: [...expanded, targetSection] }
    })
    const scrollToTarget = () => {
      const el = document.getElementById(`settings-section-${targetSection}`)
      const container = mainScroller()
      if (!el || !container) return
      const top = el.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop - 12
      container.scrollTop = Math.max(0, top)
    }
    const timers = [0, 80, 260, 480].map((ms) => window.setTimeout(scrollToTarget, ms))
    return () => timers.forEach((timer) => window.clearTimeout(timer))
  }, [targetSection, location.key])

  // 回到设置页时恢复滚动位置：折叠内容渲染完再滚，避免高度不足滚不到位
  useEffect(() => {
    const stored = initialView.current
    const container = mainScroller()
    if (initialSection.current || !stored?.scrollTop || !container) return
    let cancelled = false
    const apply = () => {
      if (!cancelled) container.scrollTop = stored.scrollTop
    }
    const stop = () => {
      cancelled = true
    }
    apply()
    const timers = [window.setTimeout(apply, 60), window.setTimeout(apply, 400)]
    // 用户自己开始滚动后就不再强行拉回
    container.addEventListener('wheel', stop, { passive: true })
    container.addEventListener('touchstart', stop, { passive: true })
    return () => {
      timers.forEach((timer) => window.clearTimeout(timer))
      container.removeEventListener('wheel', stop)
      container.removeEventListener('touchstart', stop)
    }
  }, [])

  return (
    <div>
      <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as SettingsTabKey)} className="w-full">
        <TabsList className="flex h-auto w-full flex-wrap items-center justify-start gap-1 rounded-xl bg-muted p-1">
          {visibleTabs.map((tab) => (
            <TabsTrigger key={tab.key} value={tab.key} className="gap-1.5">
              {TAB_ICONS[tab.key]}
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>

        {/* AI 与账号（所有用户） */}
        <TabsContent value="ai" className="mt-4">
          <Accordion
            type="multiple"
            value={accordions.ai ?? []}
            onValueChange={(value) => setTabAccordion('ai', value)}
            className="space-y-4"
          >
            {/* AI 记忆 */}
            <AccordionItem value="ai-memory" className="border rounded-xl px-5">
              <AccordionTrigger className="text-base font-semibold hover:no-underline">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
                    <Brain size={16} className="text-primary-foreground" />
                  </div>
                  AI 记忆
                </div>
              </AccordionTrigger>
              <AccordionContent className="pb-5 space-y-6">
                <AIMemorySettings />
              </AccordionContent>
            </AccordionItem>

            {/* AI 助手(所有用户可见:每人独立配置自己的模型/Key 与启用开关;服务端级设置项仅管理员可见) */}
            <AccordionItem value="ai-assistant" id="settings-section-ai-assistant" className="border rounded-xl px-5">
              <AccordionTrigger className="text-base font-semibold hover:no-underline">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
                    <Bot size={16} className="text-primary-foreground" />
                  </div>
                  AI 助手
                </div>
              </AccordionTrigger>
              <AccordionContent className="pb-5 space-y-6">
                <AIAssistantSettings />
              </AccordionContent>
            </AccordionItem>

            {/* 语音记账：识别方式（云供应商 / 服务器 ASR）、云 ASR 配置、服务器离线模型 */}
            <AccordionItem value="voice" id="settings-section-voice" className="border rounded-xl px-5">
              <AccordionTrigger className="text-base font-semibold hover:no-underline">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
                    <Mic size={16} className="text-primary-foreground" />
                  </div>
                  语音记账
                </div>
              </AccordionTrigger>
              <AccordionContent className="pb-5 space-y-6">
                <VoiceSettings />
              </AccordionContent>
            </AccordionItem>

            {/* AI 形象（按账号隔离）：总开关 + 类型切换，其余配置在形象工作室 */}
            <AccordionItem value="ai-avatar" id="settings-section-ai-avatar" className="border rounded-xl px-5">
              <AccordionTrigger className="text-base font-semibold hover:no-underline">
                <div className="flex items-center gap-2.5">
                  <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
                    <Sparkles size={16} className="text-primary-foreground" />
                  </div>
                  AI 形象
                </div>
              </AccordionTrigger>
              <AccordionContent className="pb-5">
                {/* AI 形象：只保留总开关与类型切换，模型市场/参数/动作试播统一收进形象工作室 */}
                <AiAvatarSettingsCard />
              </AccordionContent>
            </AccordionItem>

            {/* API Key 管理 */}
            <ApiKeyManagement />

            {/* MCP 服务 */}
            <MCPSettings />
          </Accordion>
        </TabsContent>

        {/* 通用设置（仅管理员） */}
        {isAdmin && (
          <TabsContent value="general" className="mt-4">
            <GeneralSettings />
          </TabsContent>
        )}

        {/* 系统管理（仅管理员） */}
        {isAdmin && (
          <TabsContent value="system" className="mt-4">
            <Accordion
              type="multiple"
              value={accordions.system ?? []}
              onValueChange={(value) => setTabAccordion('system', value)}
              className="space-y-4"
            >
              {/* 字典管理 */}
              <DictionaryManagement />

              {/* 附件管理 */}
              <OrphanAttachmentsSettings />

              {/* 导入分类映射 */}
              <CategoryMappingSettings />

              {/* 导入账户映射 */}
              <AccountMappingSettings />
            </Accordion>
          </TabsContent>
        )}

        {/* 数据与备份（仅管理员） */}
        {isAdmin && (
          <TabsContent value="data" className="mt-4">
            <Accordion
              type="multiple"
              value={accordions.data ?? []}
              onValueChange={(value) => setTabAccordion('data', value)}
              className="space-y-4"
            >
              {/* 数据迁移 */}
              <AccordionItem value="data-migration" className="border rounded-xl px-5">
                <AccordionTrigger className="text-base font-semibold hover:no-underline">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
                      <Database size={16} className="text-primary-foreground" />
                    </div>
                    数据迁移
                  </div>
                </AccordionTrigger>
                <AccordionContent className="pt-2 pb-5">
                  <DataMigrationPanel />
                </AccordionContent>
              </AccordionItem>

              {/* 备份与还原（服务端快照） */}
              <AccordionItem value="backup-system" id="settings-section-backup-system" className="border rounded-xl px-5">
                <AccordionTrigger className="text-base font-semibold hover:no-underline">
                  <div className="flex items-center gap-2.5">
                    <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
                      <ArchiveRestore size={16} className="text-primary-foreground" />
                    </div>
                    备份与还原
                  </div>
                </AccordionTrigger>
                <AccordionContent className="pt-2 pb-5">
                  <BackupSystemPanel />
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          </TabsContent>
        )}

        {/* 定时任务（仅管理员） */}
        {isAdmin && (
          <TabsContent value="tasks" className="mt-4">
            <TaskCenterSettings />
          </TabsContent>
        )}

        {/* 主题外观（所有用户） */}
        <TabsContent value="theme" className="mt-4">
          <div className="rounded-xl border border-border bg-card p-5">
            <ThemeSettingsPanel />
          </div>
        </TabsContent>

        {/* 关于（所有用户） */}
        <TabsContent value="about" className="mt-4">
          <div className="rounded-xl border border-border p-5">
            <div className="space-y-2 text-sm">
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">应用</span>
                    <span className="font-medium">HomiBook</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">版本</span>
                    <span className="font-medium">v{appVersion || '—'}</span>
                  </div>

                  {/* 检查更新:最新版本提示紧跟在版本下方 */}
                  <div className="flex items-center justify-between gap-3 pt-1">
                    <Button size="sm" variant="outline" onClick={checkUpdate} disabled={checking}>
                      {checking ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                      {checking ? '检查中…' : '检查更新'}
                    </Button>
                    <span className="text-xs">
                      {checkError
                        ? <span className="text-destructive">{checkError}</span>
                        : release && (release.hasUpdate ? (
                          <a
                            href={release.releaseUrl ?? 'https://github.com/saaangxy/HomiBook/releases'}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-primary hover:underline"
                          >
                            发现新版本 v{release.latest}
                          </a>
                        ) : (
                          <span className="text-muted-foreground">已是最新版本</span>
                        ))}
                    </span>
                  </div>

                  <div className="flex justify-between">
                    <span className="text-muted-foreground">开发者</span>
                    <span className="font-medium">saaangxy</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-muted-foreground">GitHub 仓库</span>
                    <a
                      href="https://github.com/saaangxy/HomiBook"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="font-medium text-primary hover:underline inline-flex items-center gap-1"
                    >
                      saaangxy/HomiBook
                      <ExternalLink size={12} />
                    </a>
                  </div>
                </div>
          </div>
        </TabsContent>
      </Tabs>
    </div>
  )
}
