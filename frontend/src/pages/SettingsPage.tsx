import { useState, useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { GeneralSettings } from '@/components/settings/GeneralSettings'
import { DictionaryManagement } from '@/components/settings/DictionaryManagement'
import { OrphanAttachmentsSettings } from '@/components/settings/OrphanAttachmentsSettings'
import { CategoryMappingSettings } from '@/components/settings/CategoryMappingSettings'
import { AccountMappingSettings } from '@/components/settings/AccountMappingSettings'
import { ApiKeyManagement } from '@/components/settings/ApiKeyManagement'
import { MCPSettings } from '@/components/settings/MCPSettings'
import { useAuthStore } from '@/stores/auth'
import { AIAssistantSettings } from '@/components/ai/AISettings'
import { AIMemorySettings } from '@/components/ai/AIMemorySettings'
import { AiAvatarSettingsCard } from '@/components/ai/AiAvatarSettingsCard'
import { DataMigrationPanel } from '@/components/backup/DataMigrationPanel'
import { BackupSystemPanel } from '@/components/backup/BackupSystemPanel'
import { Bot, Brain, Info, ExternalLink, Database, ArchiveRestore, RefreshCw, Loader2, Sparkles } from 'lucide-react'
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

/** 设置页的浏览状态：折叠面板与滚动位置（会话内有效） */
interface SettingsViewState {
  accordion: string[]
  scrollTop: number
}

const VIEW_STATE_KEY = 'homibook-settings-view'

function readViewState(): SettingsViewState | null {
  try {
    const raw = sessionStorage.getItem(VIEW_STATE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<SettingsViewState>
    return {
      accordion: Array.isArray(parsed.accordion)
        ? parsed.accordion.filter((value): value is string => typeof value === 'string')
        : ['about'],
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
  /** 从聊天窗口等入口带分区跳转：展开对应折叠面板并滚动过去 */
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

  /** 进入页面时读到的浏览状态：保存副作用会覆盖 storage，先缓存住 */
  const initialView = useRef(readViewState())
  const initialSection = useRef(targetSection)

  // 折叠面板状态：恢复上次的展开项（about 兜底），去形象工作室再返回不会丢
  const [accordionValue, setAccordionValue] = useState<string[]>(() => {
    const stored = readViewState()
    const base = stored && stored.accordion.length > 0 ? stored.accordion : ['about']
    return targetSection && !base.includes(targetSection) ? [...base, targetSection] : base
  })

  // 记住折叠状态与滚动位置：滚动时节流写入，卸载（离开设置页）时再补一次
  useEffect(() => {
    const container = mainScroller()
    let frame = 0
    const save = () => {
      frame = 0
      writeViewState({ accordion: accordionValue, scrollTop: container?.scrollTop ?? 0 })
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
  }, [accordionValue])

  // 指定分区跳转：展开分区并将容器滚动到该分区（覆盖 sessionStorage 的旧位置）
  useEffect(() => {
    if (!targetSection) return
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAccordionValue((prev) => (prev.includes(targetSection) ? prev : [...prev, targetSection]))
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
      <h1 className="text-xl font-bold mb-6">设置</h1>

      <Accordion type="multiple" value={accordionValue} onValueChange={setAccordionValue} className="space-y-4">
        {isAdmin && <GeneralSettings />}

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

        {isAdmin && (<>
        {/* 字典管理 */}
        <DictionaryManagement />

        {/* 附件管理 */}
        <OrphanAttachmentsSettings />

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
        <AccordionItem value="backup-system" className="border rounded-xl px-5">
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

        {/* 导入分类映射 */}
        <CategoryMappingSettings />

        {/* 导入账户映射 */}
        <AccountMappingSettings />
        </>)}

        {/* API Key 管理 */}
        <ApiKeyManagement />

        {/* MCP 服务 */}
        <MCPSettings />

        {/* 关于 */}
        <AccordionItem value="about" className="border rounded-xl px-5">
          <AccordionTrigger className="hover:no-underline">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
                <Info size={16} className="text-primary-foreground" />
              </div>
              <span>关于</span>
            </div>
          </AccordionTrigger>
          <AccordionContent>
            <div className="py-4 space-y-2 text-sm">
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
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  )
}
