import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Outlet, useNavigate, useLocation } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar'
import { useAuthStore } from '../stores/auth'
import { useBookStore } from '../stores/book'
import { resetAccountCaches } from '../stores/reset-account'
import { BookSwitcher } from '../components/BookSwitcher'
import { UserMenu } from '../components/UserMenuSheet'
import { BottomNav } from '../components/BottomNav'
import { AssistantDock } from '../components/ai/AssistantDock'
import { useAiAssistantEnabled } from '../stores/ai-enabled'
import { OnboardingGuide, ONBOARDING_STEPS } from '../components/OnboardingGuide'
import { authApi } from '../api/auth'
import { toast } from 'sonner'
import { errorMessage } from '@homibook/core'
import {
  Book,
  LayoutDashboard,
  BarChart3,
  Settings,
  LogOut,
  Users,
  Wallet,
  ArrowLeftRight,
  CalendarDays,
  Target,
  Repeat,
  ShieldCheck,
  Trash2,
  History,
  Compass,
  ChevronRight,
  X,
} from 'lucide-react'
import { cn } from '@/lib/utils'
import { ThemeIcon } from '@/components/ThemeIcon'

const allNavItems = [
  { path: '/', label: '首页', icon: LayoutDashboard, iconName: 'home' },
  { path: '/stats', label: '统计分析', icon: BarChart3, iconName: 'stats' },
  { path: '/records/calendar', label: '流水日历', icon: CalendarDays, iconName: 'calendar' },
  { path: '/records', label: '流水管理', icon: ArrowLeftRight, iconName: 'records' },
  { path: '/accounts', label: '账户管理', icon: Wallet, iconName: 'accounts' },
  { path: '/budgets', label: '预算管理', icon: Target, iconName: 'budget' },
  { path: '/recurring', label: '固定收支', icon: Repeat, iconName: 'recurring' },
  { path: '/books', label: '账本管理', icon: Book, iconName: 'books' },
  { path: '/trash', label: '回收站', icon: Trash2, iconName: 'trash' },
  { path: '/operation-logs', label: '操作日志', icon: History, iconName: 'logs' },
  { path: '/admin/users', label: '用户管理', icon: Users, adminOnly: true, iconName: 'users' },
  { path: '/admin/ai-audit', label: 'AI审计', icon: ShieldCheck, adminOnly: true, iconName: 'audit' },
  { path: '/settings', label: '设置', icon: Settings, iconName: 'settings' },
]

function NavItems() {
  const navigate = useNavigate()
  const location = useLocation()
  const { user } = useAuthStore()
  const { isMobile, setOpenMobile } = useSidebar()
  const isAdmin = user?.role === 'ADMIN'
  const navItems = allNavItems.filter((item) => !item.adminOnly || isAdmin)
  const navRef = useRef<HTMLDivElement>(null)
  const indicatorRef = useRef<HTMLSpanElement>(null)

  /** 把选中指示器定位到当前菜单项，位置变化由 CSS 过渡形成滑动效果 */
  const syncIndicator = useCallback(() => {
    const nav = navRef.current
    const indicator = indicatorRef.current
    if (!nav || !indicator) return
    const active = nav.querySelector<HTMLElement>('[data-sidebar="menu-button"][data-active="true"]')
    if (!active) {
      indicator.dataset.ready = 'false'
      return
    }
    const navRect = nav.getBoundingClientRect()
    const rect = active.getBoundingClientRect()
    indicator.style.width = `${rect.width}px`
    indicator.style.height = `${rect.height}px`
    indicator.style.transform = `translate(${rect.left - navRect.left}px, ${rect.top - navRect.top}px)`
    indicator.style.setProperty('--nav-radius', getComputedStyle(active).borderRadius)
    if (indicator.dataset.ready !== 'true') {
      // 首次定位完成后再显示，避免指示器从容器左上角滑入
      requestAnimationFrame(() => {
        indicator.dataset.ready = 'true'
      })
    }
  }, [])

  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) return
    syncIndicator()
    const raf = requestAnimationFrame(syncIndicator)
    const resizeObserver = new ResizeObserver(() => syncIndicator())
    resizeObserver.observe(nav)
    nav.querySelectorAll('[data-sidebar="menu-button"]').forEach((button) => resizeObserver.observe(button))
    const mutationObserver = new MutationObserver(() => requestAnimationFrame(syncIndicator))
    mutationObserver.observe(nav, {
      attributes: true,
      attributeFilter: ['data-active'],
      subtree: true,
      childList: true,
    })
    window.addEventListener('resize', syncIndicator)
    document.fonts?.ready.then(syncIndicator).catch(() => {})
    return () => {
      cancelAnimationFrame(raf)
      resizeObserver.disconnect()
      mutationObserver.disconnect()
      window.removeEventListener('resize', syncIndicator)
    }
  }, [syncIndicator, location.pathname, isAdmin])

  /** 窄屏下侧栏是覆盖层:点完导航立刻收起,否则会一直挡着页面内容 */
  const handleNavigate = (path: string) => {
    navigate(path)
    if (isMobile) setOpenMobile(false)
  }

  return (
    <div ref={navRef} className="sidebar-nav relative">
      <span ref={indicatorRef} className="sidebar-nav-indicator" aria-hidden="true" />
      <SidebarMenu>
        {navItems.map((item) => {
          const active = location.pathname === item.path
          return (
            <SidebarMenuItem key={item.path}>
              <SidebarMenuButton
                onClick={() => handleNavigate(item.path)}
                isActive={active}
                size="lg"
                tooltip={item.label}
                className={cn(
                  active && 'text-primary hover:text-primary',
                  '[&>svg]:size-5',
                  'group-data-[collapsible=icon]:justify-center',
                )}
              >
                <ThemeIcon name={item.iconName} fallback={item.icon} size={20} />
                <span className="group-data-[collapsible=icon]:hidden">{item.label}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          )
        })}
      </SidebarMenu>
    </div>
  )
}

function SidebarUserFooter() {
  const { user } = useAuthStore()
  const { state } = useSidebar()

  return (
    <UserMenu>
      <div className="flex items-center gap-3 p-3 group-data-[collapsible=icon]:p-1 cursor-pointer hover:bg-accent rounded-[10px] transition-colors">
        <Avatar className="w-9 h-9 group-data-[collapsible=icon]:w-7 group-data-[collapsible=icon]:h-7 rounded-[10px] bg-primary shrink-0">
          <AvatarFallback className="text-primary-foreground text-sm font-bold bg-primary">
            {(user?.nickname?.[0] || user?.username?.[0] || user?.email?.[0] || 'U').toUpperCase()}
          </AvatarFallback>
        </Avatar>
        {state === 'expanded' && (
          <div className="overflow-hidden whitespace-nowrap">
            <div className="text-sm font-semibold text-sidebar-foreground">
              {user?.nickname || user?.username || '用户'}
            </div>
            <div className="text-xs text-sidebar-foreground/50 mt-0.5 overflow-hidden text-ellipsis">
              {user?.email || ''}
            </div>
          </div>
        )}
      </div>
    </UserMenu>
  )
}

export function MainLayout() {
  const { user, logout, updateUser } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()
  const { fetchBooks } = useBookStore()
  const aiAssistantEnabled = useAiAssistantEnabled()
  const isAdmin = user?.role === 'ADMIN'
  /** 管理员首次登录且未完成/跳过引导时展示配置引导 */
  const onboardingPending = isAdmin && user?.onboardingCompleted !== true
  const [guideOpen, setGuideOpen] = useState(onboardingPending)
  /** 引导当前步骤下标（同步自引导组件，用于收起后的提醒 tips） */
  const [guideStep, setGuideStep] = useState(0)
  /** 用户临时关闭提醒 tips（本次会话内不再提示，顶部入口按钮仍保留） */
  const [tipsDismissed, setTipsDismissed] = useState(false)
  const showGuideTips = onboardingPending && !guideOpen && !tipsDismissed
  const currentGuideStep = ONBOARDING_STEPS[guideStep] ?? ONBOARDING_STEPS[0]

  const openGuide = () => {
    setTipsDismissed(false)
    setGuideOpen(true)
  }

  useEffect(() => {
    fetchBooks().catch((e) => toast.error(errorMessage(e, '加载账本列表失败')))
  }, [fetchBooks])

  const finishOnboarding = async () => {
    setGuideOpen(false)
    if (!user) return
    // 先本地标记，避免引导再次弹出；服务端失败下次登录仍会展示
    updateUser({ ...user, onboardingCompleted: true })
    try {
      const updated = await authApi.completeOnboarding()
      updateUser({ ...user, ...updated })
    } catch {
      toast.error('保存引导状态失败，下次登录会再次展示')
    }
  }

  const handleLogout = () => {
    // 清掉与账号绑定的缓存(账本列表是 persist 的、聊天是内存的)，否则会串到下一个账号
    resetAccountCaches()
    logout()
    navigate('/login')
  }

  const currentPage = allNavItems.find((item) => item.path === location.pathname)
  const pageTitle = currentPage?.label || '首页'

  return (
    // 外壳必须**有确定高度**:默认的 min-h-svh 是"至少一屏、可被内容撑高",
    // 于是 main / 内容区 / 页面里的 flex-1、h-full 全部退化成按内容撑高 ——
    // 首页 AI 聊天区就会被很长的会话列表顶成好几屏高。改为 h-svh + overflow-hidden:
    // 高度链从外壳到聊天区都是确定的,超出的部分由内容区(overflow-auto)自己滚动。
    <SidebarProvider defaultOpen={true} className="h-svh overflow-hidden">
      <Sidebar collapsible="icon">
        {/* Logo */}
        <SidebarHeader className="px-5 pt-5 pb-7 group-data-[collapsible=icon]:px-2 group-data-[collapsible=icon]:pt-4 group-data-[collapsible=icon]:pb-4">
          <div className="flex items-center gap-3 group-data-[collapsible=icon]:justify-center">
            <img
              src="/logo.png"
              alt="Homibook"
              className="w-10 h-10 min-w-10 group-data-[collapsible=icon]:w-7 group-data-[collapsible=icon]:h-7 group-data-[collapsible=icon]:min-w-7 rounded-xl object-cover shadow-sm"
            />
            <span className="text-xl font-extrabold text-primary tracking-tight whitespace-nowrap group-data-[collapsible=icon]:hidden">
              Homibook
            </span>
          </div>
        </SidebarHeader>

        {/* 导航 */}
        <SidebarContent className="px-3 group-data-[collapsible=icon]:px-1.5">
          <NavItems />
        </SidebarContent>

        <SidebarSeparator />

        {/* 用户信息 */}
        <SidebarFooter className="group-data-[collapsible=icon]:p-1">
          <SidebarUserFooter />
        </SidebarFooter>
      </Sidebar>

      {/* 主区域 */}
      <main className="relative flex-1 flex flex-col overflow-hidden">
        {/* 顶部栏 */}
        <header className="flex items-center justify-between px-4 md:px-8 py-3 md:py-4 border-b border-border h-16 min-h-16 bg-background">
          <div className="flex items-center gap-2 md:gap-4">
            <SidebarTrigger className="text-muted-foreground hover:text-foreground" />
            <span className="text-base md:text-lg font-semibold">{pageTitle}</span>
          </div>

          <div className="flex items-center gap-2 md:gap-3">
            {onboardingPending && (
              <Button
                variant="outline"
                onClick={openGuide}
                className="onboarding-hint-btn rounded-[10px] border-primary bg-primary px-3 py-2 text-[13px] font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 hover:text-primary-foreground"
                title="配置引导"
              >
                <Compass size={16} />
                <span className="hidden sm:inline">配置引导</span>
              </Button>
            )}
            <BookSwitcher />
            <Button
              variant="outline"
              onClick={handleLogout}
              className="rounded-[10px] border-border text-muted-foreground text-[13px] hover:text-primary hover:bg-accent p-2"
            >
              <LogOut size={16} />
              <span className="hidden sm:inline">退出登录</span>
            </Button>
          </div>
        </header>

        {/* 内容区域:移动端底部导航是 fixed(64px),只靠 pb 只在「滚到底」时留白,
            可视区域内仍会被它盖住(聊天窗口的输入/上传按钮就吃过这个亏)。
            这里用 mb 让内容区**真正让出** nav 的高度,滚动到底也不会有遮挡。 */}
        <div id="main-scroll" className="flex-1 overflow-auto p-3 md:p-8 pb-4 md:pb-8 mb-16 md:mb-0">
          <Outlet />
        </div>

        {/* 配置引导收起后的继续提醒 tips */}
        {showGuideTips && (
          <div className="onboarding-tips-in absolute bottom-20 left-3 z-40 w-[min(320px,calc(100vw-24px))] md:bottom-6 md:left-6">
            <div className="rounded-2xl border border-primary/30 bg-card p-4 shadow-xl">
              <div className="flex items-start gap-3">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <Compass size={18} />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold">配置引导尚未完成</span>
                    <button
                      type="button"
                      onClick={() => setTipsDismissed(true)}
                      title="暂时收起"
                      aria-label="暂时收起"
                      className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                    第 {guideStep + 1} / {ONBOARDING_STEPS.length} 步 · 当前：{currentGuideStep.title}
                  </p>
                </div>
              </div>
              <div className="mt-3 flex items-center gap-2">
                <Button size="sm" className="flex-1" onClick={openGuide}>
                  下一步
                  <ChevronRight size={14} />
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-muted-foreground"
                  onClick={() => setTipsDismissed(true)}
                >
                  稍后再说
                </Button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* 全局 AI 浮窗:挂在布局层,切页不重建,会话与流式状态都保留；总开关关闭时不渲染 */}
      {aiAssistantEnabled && <AssistantDock />}

      {/* 配置引导弹窗（管理员首次登录） */}
      <OnboardingGuide
        open={guideOpen}
        onOpenChange={setGuideOpen}
        onFinish={finishOnboarding}
        onNavigate={(section) => navigate('/settings', { state: { section } })}
        onStepChange={setGuideStep}
      />

      {/* 移动端底部导航 */}
      <BottomNav />
    </SidebarProvider>
  )
}
