import type { TideTone } from '@/components/ui/tide-progress'

/** 预算使用进度的语义色，阈值与原 UsageBar 保持一致 */
export function budgetTone(percent: number): TideTone {
  if (percent > 100) return 'danger'
  if (percent > 80) return 'primary'
  if (percent > 60) return 'warn'
  return 'ok'
}
