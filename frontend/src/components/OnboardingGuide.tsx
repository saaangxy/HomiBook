import { useEffect, useRef, useState, type ComponentType } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  ArchiveRestore,
  BookOpen,
  Bot,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Compass,
  ExternalLink,
  Settings2,
  UserPlus,
} from 'lucide-react'
import { cn } from '@/lib/utils'

export interface OnboardingStep {
  key: string
  title: string
  /** 当前步骤的说明文案 */
  description: string
  /** 展示用的设置入口路径 */
  path?: string
  /** 跳转设置页的分区 key（对应 SettingsPage 的 SECTION_TAB）；缺省表示无需跳转 */
  section?: string
}

/**
 * 配置引导步骤配置（集中维护）。
 * 引导组件只通过 /settings + section 深链跳转，不依赖设置页内部实现；
 * 后续设置项或 UI 大改时通常只需调整这里的步骤数组。
 */
export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    key: 'register',
    title: '注册',
    description: '管理员账户已创建完成。接下来跟随引导完成几项初始配置，之后就可以开始记账了。',
  },
  {
    key: 'general',
    title: '通用设置',
    description: '按需调整开放注册、默认货币、支出高亮阈值、登录有效期、节假日数据源、全局默认主题等系统选项。',
    path: '设置 → 通用设置',
    section: 'general',
  },
  {
    key: 'dictionary',
    title: '检查与修改字典',
    description: '检查并维护账户类型、开户行、收入/支出/转账分类等字典项，确保记账分类符合你的使用习惯。',
    path: '设置 → 系统管理 → 字典管理',
    section: 'dictionary',
  },
  {
    key: 'ai',
    title: 'AI 账号与配置',
    description: '添加模型供应商账号与 API Key，选择模型并开启 AI 助手，即可使用 AI 记账、导入与问答功能。',
    path: '设置 → AI 与账号 → AI 助手',
    section: 'ai-assistant',
  },
  {
    key: 'backup',
    title: '数据备份开启',
    description: '开启每天 / 每周 / 每月定期备份并保存设置，也可以立即创建一次备份，保障账本数据安全。',
    path: '设置 → 数据与备份 → 备份与还原',
    section: 'backup-system',
  },
  {
    key: 'done',
    title: '完成引导',
    description: '初始配置已全部完成，包括通用设置、业务字典、AI 与数据备份。点击「完成引导」结束配置引导，之后随时可以在设置中调整以上选项。',
  },
]

/** 步骤内容区的大图标（按步骤 key 映射，未命中回退指南针） */
const STEP_ICONS: Record<string, ComponentType<{ size?: number; className?: string }>> = {
  register: UserPlus,
  general: Settings2,
  dictionary: BookOpen,
  ai: Bot,
  backup: ArchiveRestore,
  done: CheckCircle2,
}

/** 完成动效展示时长（毫秒），结束后再关闭弹窗并落库 */
const COMPLETE_ANIMATION_MS = 1900

interface OnboardingGuideProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 点击「跳过引导」或「完成引导」 */
  onFinish: () => void
  /** 点击「前往配置」，section 为设置页分区 key */
  onNavigate: (section: string) => void
  /** 当前步骤变化时回调（供外部提供继续引导的 tips） */
  onStepChange?: (index: number) => void
}

export function OnboardingGuide({ open, onOpenChange, onFinish, onNavigate, onStepChange }: OnboardingGuideProps) {
  const [stepIndex, setStepIndex] = useState(0)
  /** 切换方向：决定步骤内容从右侧或左侧滑入 */
  const [direction, setDirection] = useState<'next' | 'prev'>('next')
  /** 完成引导的大√动效阶段 */
  const [completing, setCompleting] = useState(false)
  const completeTimerRef = useRef<number | null>(null)

  const total = ONBOARDING_STEPS.length
  const step = ONBOARDING_STEPS[stepIndex]
  const isLast = stepIndex === total - 1
  const StepIcon = STEP_ICONS[step.key] ?? Compass

  useEffect(() => () => {
    if (completeTimerRef.current) window.clearTimeout(completeTimerRef.current)
  }, [])

  const goToStep = (index: number) => {
    const clamped = Math.max(0, Math.min(index, total - 1))
    if (clamped === stepIndex) return
    setDirection(clamped > stepIndex ? 'next' : 'prev')
    setStepIndex(clamped)
    onStepChange?.(clamped)
  }

  const next = () => goToStep(stepIndex + 1)
  const prev = () => goToStep(stepIndex - 1)

  const handleNavigate = () => {
    if (!step.section) return
    if (!isLast) next()
    onOpenChange(false)
    onNavigate(step.section)
  }

  /** 点击「完成引导」：先播放完成动效，再执行真正的完成收尾 */
  const handleComplete = () => {
    if (completing) return
    setCompleting(true)
    completeTimerRef.current = window.setTimeout(() => {
      completeTimerRef.current = null
      setCompleting(false)
      onFinish()
    }, COMPLETE_ANIMATION_MS)
  }

  const handleDialogOpenChange = (nextOpen: boolean) => {
    // 完成动效播放期间不允许关闭，避免动画被打断
    if (!nextOpen && completing) return
    onOpenChange(nextOpen)
  }

  return (
    <Dialog open={open} onOpenChange={handleDialogOpenChange}>
      <DialogContent
        className={cn(
          'max-h-[92vh] w-[min(1280px,94vw)] max-w-none gap-6 overflow-x-hidden overflow-y-auto p-8 sm:p-10',
          'duration-300 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95',
          'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
          completing && '[&>button]:hidden',
        )}
      >
        {completing ? (
          /* 完成动效：大号 √ 描边绘出 + 圆环扩散 + 星光 */
          <div className="onboarding-complete flex min-h-[420px] flex-col items-center justify-center gap-6 py-6 text-center">
            {/* 保留无障碍标题（视觉隐藏） */}
            <DialogHeader className="sr-only">
              <DialogTitle>配置引导已完成</DialogTitle>
              <DialogDescription>配置引导完成动效</DialogDescription>
            </DialogHeader>
            <div className="onboarding-complete-icon relative flex h-32 w-32 items-center justify-center">
              <span className="onboarding-complete-ring absolute inset-0 rounded-full border-2 border-primary/30" />
              <span className="onboarding-complete-ring onboarding-complete-ring-delay absolute inset-0 rounded-full border-2 border-primary/20" />
              <span className="onboarding-sparkle -left-3 top-3 h-2.5 w-2.5" />
              <span className="onboarding-sparkle onboarding-sparkle-delay -right-2 top-6 h-2 w-2" />
              <span className="onboarding-sparkle onboarding-sparkle-delay-2 -left-1 bottom-5 h-2 w-2" />
              <span className="onboarding-sparkle onboarding-sparkle-delay-2 right-0 bottom-2 h-2.5 w-2.5" />
              <div className="onboarding-complete-badge relative flex h-24 w-24 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/30">
                <svg
                  viewBox="0 0 52 52"
                  className="h-14 w-14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="4.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path className="onboarding-complete-path" d="M14 27.5 L22.5 36 L38 18" />
                </svg>
              </div>
            </div>
            <div className="onboarding-complete-text">
              <h3 className="text-2xl font-bold sm:text-3xl">配置引导已完成</h3>
              <p className="mt-2 text-sm text-muted-foreground sm:text-base">
                所有初始配置已就绪，现在可以开始使用 HomiBook 记账了
              </p>
            </div>
          </div>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2.5 text-2xl sm:text-3xl">
                <Compass size={26} className="text-primary" />
                配置引导
              </DialogTitle>
              <DialogDescription className="text-sm sm:text-base">
                第 {stepIndex + 1} / {total} 步 · 跟随引导完成初始配置，也可以随时跳过
              </DialogDescription>
            </DialogHeader>

            {/* 步骤条 */}
            <div className="flex items-center gap-2 overflow-x-auto py-1">
              {ONBOARDING_STEPS.map((s, i) => {
                const done = i < stepIndex
                const active = i === stepIndex
                return (
                  <div key={s.key} className="flex shrink-0 items-center gap-2">
                    {i > 0 && (
                      <span
                        className={cn(
                          'h-px w-6 shrink-0 transition-colors duration-300',
                          i <= stepIndex ? 'bg-primary' : 'bg-border',
                        )}
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => goToStep(i)}
                      className={cn(
                        'flex items-center gap-2 whitespace-nowrap rounded-full border px-4 py-2 text-sm transition-all duration-300 sm:text-base',
                        active && 'scale-[1.03] border-primary bg-primary font-medium text-primary-foreground shadow-md shadow-primary/25',
                        done && 'border-primary/40 text-primary',
                        !active && !done && 'border-border text-muted-foreground hover:border-primary/40 hover:bg-accent',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold transition-colors duration-300',
                          active && 'bg-primary-foreground/20',
                          done && 'bg-primary/10',
                          !active && !done && 'bg-muted',
                        )}
                      >
                        {done ? <Check size={13} className="onboarding-step-check" /> : i + 1}
                      </span>
                      {s.title}
                    </button>
                  </div>
                )
              })}
            </div>

            {/* 当前步骤内容：按步骤 key 重挂载触发滑入滑出 + 淡入淡出 */}
            <div
              key={step.key}
              className={cn(
                'min-h-[240px] space-y-5 rounded-xl border border-border bg-muted/30 p-7 sm:min-h-[320px] sm:p-10',
                direction === 'next' ? 'onboarding-step-next' : 'onboarding-step-prev',
              )}
            >
              <div className="flex items-start gap-4 sm:gap-5">
                <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary sm:h-14 sm:w-14">
                  <StepIcon size={26} />
                </div>
                <div className="min-w-0">
                  <h3 className="text-xl font-semibold sm:text-2xl">{step.title}</h3>
                  <p className="mt-3 text-base leading-relaxed text-muted-foreground sm:text-lg">{step.description}</p>
                </div>
              </div>
              {step.path && (
                <div className="flex items-center gap-2.5 rounded-lg bg-background/70 px-4 py-3 text-sm text-muted-foreground sm:text-base">
                  <ExternalLink size={16} className="shrink-0" />
                  <span>配置入口：{step.path}</span>
                </div>
              )}
            </div>

            <DialogFooter className="sm:items-center sm:justify-between">
              {!isLast ? (
                <Button variant="ghost" size="lg" className="text-muted-foreground" onClick={onFinish}>
                  跳过引导
                </Button>
              ) : (
                <span />
              )}
              <div className="flex flex-wrap items-center justify-end gap-2.5">
                {stepIndex > 0 && (
                  <Button variant="outline" size="lg" onClick={prev}>
                    <ChevronLeft size={16} />
                    上一步
                  </Button>
                )}
                {!isLast && step.section && (
                  <Button variant="outline" size="lg" onClick={next}>
                    下一步
                    <ChevronRight size={16} />
                  </Button>
                )}
                {!isLast && (
                  <Button size="lg" onClick={step.section ? handleNavigate : next}>
                    {step.section ? '前往配置' : '开始配置'}
                    <ChevronRight size={16} />
                  </Button>
                )}
                {isLast && (
                  <Button size="lg" onClick={handleComplete}>
                    完成引导
                    <Check size={16} />
                  </Button>
                )}
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
