import { useState, useEffect } from 'react'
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
import { Live2DAvatarSettings } from '@/components/ai/Live2DAvatarSettings'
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

export function SettingsPage() {
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'ADMIN'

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

  // 折叠面板状态，about 默认展开
  const [accordionValue, setAccordionValue] = useState<string[]>(['about'])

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
        <AccordionItem value="ai-assistant" className="border rounded-xl px-5">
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

        {/* AI 形象（按账号隔离）：桌宠开关、模型上传与尺寸 */}
        <AccordionItem value="ai-avatar" className="border rounded-xl px-5">
          <AccordionTrigger className="text-base font-semibold hover:no-underline">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center">
                <Sparkles size={16} className="text-primary-foreground" />
              </div>
              AI 形象
            </div>
          </AccordionTrigger>
          <AccordionContent className="pb-5">
            <Live2DAvatarSettings />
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
