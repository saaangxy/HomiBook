import { useEffect, useState } from 'react'
import cronstrue from 'cronstrue/i18n'
import { errorMessage } from '@homibook/core'
import { Input } from '@/components/ui/input'
import { recurringApi } from '@/api/recurring'
import { Loader2 } from 'lucide-react'
import type { RecurringHolidayPolicy } from '@homibook/core'

interface Props {
  cron: string
  holidayPolicy: RecurringHolidayPolicy
  onChange: (cron: string) => void
}

const FIELD_LABELS = ['分钟', '小时', '日', '月', '星期'] as const
const FIELD_PLACEHOLDERS = ['0', '9', '*', '*', '1-5'] as const

function formatPreviewTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return d.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

/** 通用 5 段 Cron 编辑器：完整表达式 + 分字段编辑 + 规则说明 + 最近 10 次执行时间 */
export function CronExpressionEditor({ cron, holidayPolicy, onChange }: Props) {
  const normalized = cron.trim().replace(/\s+/g, ' ')
  const parts = normalized.split(' ')
  const validShape = parts.length === 5 && parts.every((p) => p.length > 0)
  const fields = validShape ? parts : ['*', '*', '*', '*', '*']

  let description: string | null = null
  if (validShape) {
    try {
      description = cronstrue.toString(normalized, { locale: 'zh_CN' })
    } catch {
      description = null
    }
  }

  const [times, setTimes] = useState<string[]>([])
  const [loading, setLoading] = useState(false)
  const [previewError, setPreviewError] = useState('')

  useEffect(() => {
    if (!validShape) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      setLoading(true)
      setPreviewError('')
      recurringApi.previewSchedule({ cron: normalized, holidayPolicy })
        .then((res) => {
          if (!cancelled) setTimes(res.times ?? [])
        })
        .catch((e) => {
          if (!cancelled) {
            setTimes([])
            setPreviewError(errorMessage(e))
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 300)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [normalized, holidayPolicy, validShape])

  const updateField = (index: number, value: string) => {
    const next = [...fields]
    next[index] = value
    onChange(next.join(' '))
  }

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <label className="text-xs font-medium text-foreground">完整 Cron 表达式</label>
        <Input
          aria-label="Cron 表达式"
          placeholder="*/5 * * * *"
          value={cron}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 bg-background border-border font-mono"
        />
        <p className="text-[11px] text-muted-foreground">
          5 段格式：分 时 日 月 周；支持 <code className="font-mono">*</code> 任意、
          <code className="font-mono"> 5,10</code> 列表、<code className="font-mono">1-5</code> 范围、
          <code className="font-mono">*/5</code> 步进；周字段 0=周日 … 6=周六
        </p>
      </div>

      <div className="space-y-1.5">
        <label className="text-xs font-medium text-foreground">按字段编辑</label>
        <div className="grid grid-cols-5 gap-2">
          {FIELD_LABELS.map((label, i) => (
            <div key={label} className="space-y-1">
              <span className="block text-[11px] text-muted-foreground text-center">{label}</span>
              <Input
                aria-label={`Cron ${label}字段`}
                value={fields[i] ?? '*'}
                placeholder={FIELD_PLACEHOLDERS[i]}
                onChange={(e) => updateField(i, e.target.value)}
                className="h-8 bg-background border-border px-2 text-center font-mono text-xs"
              />
            </div>
          ))}
        </div>
      </div>

      {!validShape ? (
        <p className="text-xs text-destructive">Cron 表达式格式无效，需要 5 段（分 时 日 月 周）</p>
      ) : description ? (
        <p className="text-xs text-muted-foreground">规则：{description}</p>
      ) : (
        <p className="text-xs text-destructive">Cron 表达式无效</p>
      )}

      <div className="space-y-1.5 rounded-lg border border-border bg-muted/30 p-2.5">
        <div className="flex items-center gap-2 text-xs font-medium">
          最近 10 次执行时间
          {loading && <Loader2 size={12} className="animate-spin text-muted-foreground" />}
        </div>
        {previewError ? (
          <p className="text-xs text-destructive">{previewError}</p>
        ) : !validShape ? (
          <p className="text-xs text-muted-foreground">输入合法的 Cron 表达式后展示</p>
        ) : times.length === 0 ? (
          <p className="text-xs text-muted-foreground">{loading ? '计算中...' : '暂无执行时间'}</p>
        ) : (
          <div className="grid grid-cols-2 gap-x-4 gap-y-1">
            {times.map((iso, idx) => (
              <div key={`${iso}-${idx}`} className="flex items-center gap-2 text-xs">
                <span className="w-4 text-muted-foreground tabular-nums">{idx + 1}.</span>
                <span className="tabular-nums">{formatPreviewTime(iso)}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}

export default CronExpressionEditor
