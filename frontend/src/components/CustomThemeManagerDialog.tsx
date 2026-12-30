import { useEffect, useRef, useState } from 'react'
import { zipSync } from 'fflate'
import dayjs from 'dayjs'
import { toast } from 'sonner'
import {
  BookOpen, Copy, Download, FileArchive, FolderUp, Globe, Loader2, Smartphone, Trash2, Upload, User,
} from 'lucide-react'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { useThemeContext } from '@/components/ThemeProvider'
import { themesApi } from '@/api/themes'
import { useAuthStore } from '@/stores/auth'

const MAX_PACKAGE_BYTES = 16 * 1024 * 1024

/** 把文件夹内容打成 zip（后端统一按 zip 解析校验） */
async function zipFolder(files: File[]): Promise<File> {
  const entries: Record<string, Uint8Array> = {}
  let total = 0
  for (const file of files) {
    const rel = (file.webkitRelativePath || file.name).replace(/\\/g, '/')
    if (rel.endsWith('.DS_Store') || rel.includes('__MACOSX/')) continue
    const buf = new Uint8Array(await file.arrayBuffer())
    total += buf.length
    entries[rel] = buf
  }
  if (Object.keys(entries).length === 0) throw new Error('所选文件夹为空')
  if (total > MAX_PACKAGE_BYTES) throw new Error('主题包总大小超过 16MB 上限')
  const zipped = zipSync(entries, { level: 6 })
  return new File([zipped], 'theme.zip', { type: 'application/zip' })
}

export function CustomThemeManagerDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { customThemeItems, refreshThemes } = useThemeContext()
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'ADMIN'

  const zipInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const [uploading, setUploading] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [publishGlobal, setPublishGlobal] = useState(false)
  const [guideLoading, setGuideLoading] = useState(false)

  useEffect(() => {
    const el = folderInputRef.current
    if (!el) return
    el.setAttribute('webkitdirectory', '')
    el.setAttribute('directory', '')
  }, [])

  const upload = async (file: File) => {
    setError('')
    setNotice('')
    setUploading(true)
    try {
      const scope: 'personal' | 'global' = publishGlobal && isAdmin ? 'global' : 'personal'
      const res = await themesApi.uploadZip(file, scope)
      const name = res.theme.web?.name ?? res.theme.mobile?.name ?? res.theme.id
      setNotice(`主题「${name}」已上传${scope === 'global' ? '（全局）' : ''}`)
      await refreshThemes()
    } catch (err) {
      setError(err instanceof Error ? err.message : '上传失败')
    } finally {
      setUploading(false)
    }
  }

  const handleZipChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (file) void upload(file)
  }

  const handleFolderChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const list = e.target.files
    const files = list ? Array.from(list) : []
    e.target.value = ''
    if (files.length === 0) return
    try {
      setError('')
      const zip = await zipFolder(files)
      await upload(zip)
    } catch (err) {
      setError(err instanceof Error ? err.message : '文件夹打包失败')
    }
  }

  const handleDelete = async (id: string, name: string) => {
    if (!window.confirm(`确定删除主题「${name}」？正在使用它的用户会自动回退到跟随系统/内置主题。`)) return
    setError('')
    setNotice('')
    setDeletingId(id)
    try {
      await themesApi.deleteTheme(id)
      setNotice(`主题「${name}」已删除`)
      await refreshThemes()
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除失败')
    } finally {
      setDeletingId(null)
    }
  }

  const loadGuide = async (): Promise<string> => {
    setGuideLoading(true)
    try {
      const res = await themesApi.getGuide()
      return res.markdown
    } finally {
      setGuideLoading(false)
    }
  }

  const handleCopyGuide = async () => {
    try {
      const markdown = await loadGuide()
      await navigator.clipboard.writeText(markdown)
      toast.success('已复制 AI 主题编写指南')
    } catch (err) {
      setError(err instanceof Error ? err.message : '复制失败')
    }
  }

  const handleDownloadGuide = async () => {
    try {
      const markdown = await loadGuide()
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'homibook-theme-guide.md'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      setError(err instanceof Error ? err.message : '下载失败')
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl max-h-[90vh] flex flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 border-b border-border px-6 py-4 pr-10">
          <DialogTitle className="flex items-center gap-2">
            <FileArchive size={18} className="text-primary" />
            管理自定义主题
          </DialogTitle>
          <DialogDescription>
            主题包包含 Web 定义（theme.json + 可选 theme.css/assets）与移动端定义（mobile.json），两份主体文件相互独立、共用主题 id
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {/* 上传 */}
          <section className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" disabled={uploading} onClick={() => zipInputRef.current?.click()}>
                {uploading ? <Loader2 size={14} className="mr-1 animate-spin" /> : <Upload size={14} className="mr-1" />}
                上传 zip 主题包
              </Button>
              <Button size="sm" variant="outline" disabled={uploading} onClick={() => folderInputRef.current?.click()}>
                <FolderUp size={14} className="mr-1" />
                上传主题文件夹
              </Button>
              {isAdmin && (
                <label className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={publishGlobal}
                    onChange={(e) => setPublishGlobal(e.target.checked)}
                  />
                  发布为全局主题
                </label>
              )}
              <input
                ref={zipInputRef}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={handleZipChange}
              />
              <input
                ref={folderInputRef}
                type="file"
                multiple
                className="hidden"
                onChange={handleFolderChange}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              压缩包或文件夹根目录需包含 theme.json 和/或 mobile.json；同一所有者重复上传相同 id 会覆盖更新对应端的定义（总大小 ≤ 16MB）。
            </p>
            {error && <p className="text-xs text-destructive">{error}</p>}
            {notice && <p className="text-xs text-primary">{notice}</p>}
          </section>

          {/* 已上传列表 */}
          <section className="space-y-2">
            <h4 className="text-sm font-semibold">已上传主题（{customThemeItems.length}）</h4>
            {customThemeItems.length === 0 ? (
              <p className="text-xs text-muted-foreground">暂无自定义主题</p>
            ) : (
              <div className="space-y-2">
                {customThemeItems.map((item) => {
                  const name = item.web?.name ?? item.mobile?.name ?? item.id
                  const description = item.web?.description ?? item.mobile?.description ?? ''
                  return (
                    <div
                      key={item.id}
                      className="flex items-start gap-3 rounded-xl border border-border p-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-medium">{name}</span>
                          <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                            {item.id}
                          </span>
                          <span className="inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {item.scope === 'global' ? <Globe size={10} /> : <User size={10} />}
                            {item.scope === 'global' ? '全局' : '个人'}
                          </span>
                          {item.web && (
                            <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              Web · {item.web.mode === 'dark' ? '深色' : '浅色'}
                            </span>
                          )}
                          {item.mobile && (
                            <span className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                              <Smartphone size={10} />
                              移动端 · {item.mobile.mode === 'dark' ? '深色' : '浅色'}
                            </span>
                          )}
                        </div>
                        {description && (
                          <p className="mt-1 text-xs text-muted-foreground">{description}</p>
                        )}
                        <p className="mt-1 text-[10px] text-muted-foreground">
                          更新于 {dayjs(item.updatedAt).format('YYYY-MM-DD HH:mm')}
                        </p>
                      </div>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-7 shrink-0 text-xs text-destructive hover:text-destructive"
                        disabled={deletingId === item.id}
                        onClick={() => void handleDelete(item.id, name)}
                      >
                        {deletingId === item.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                        删除
                      </Button>
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {/* AI 编写指南 */}
          <section className="space-y-2 rounded-xl border border-border bg-muted/30 p-3">
            <div className="flex items-center gap-2">
              <BookOpen size={14} className="text-primary" />
              <h4 className="text-sm font-semibold">AI 主题编写指南</h4>
            </div>
            <p className="text-xs text-muted-foreground">
              复制或下载给 AI（LLM）作为 skill 文档：包含 Web 与移动端两套主题格式、变量表、CSS 安全规则与 MCP 上传流程。已接入 MCP 的 AI 也可直接调用 <code className="font-mono">get_theme_guide</code> 获取同一份指南。
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" disabled={guideLoading} onClick={() => void handleCopyGuide()}>
                {guideLoading ? <Loader2 size={12} className="mr-1 animate-spin" /> : <Copy size={12} className="mr-1" />}
                复制给 AI
              </Button>
              <Button size="sm" variant="outline" disabled={guideLoading} onClick={() => void handleDownloadGuide()}>
                <Download size={12} className="mr-1" />
                下载 SKILL.md
              </Button>
            </div>
          </section>
        </div>

        <DialogFooter className="shrink-0 border-t border-border px-6 py-3">
          <Button size="sm" onClick={() => onOpenChange(false)}>完成</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
