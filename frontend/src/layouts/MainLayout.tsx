import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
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
} from 'lucide-react'
import { cn } from '@/lib/utils'

const allNavItems = [
  { path: '/', label: '首页', icon: LayoutDashboard },
  { path: '/stats', label: '统计分析', icon: BarChart3 },
  { path: '/records/calendar', label: '流水日历', icon: CalendarDays },
  { path: '/records', label: '流水管理', icon: ArrowLeftRight },
  { path: '/accounts', label: '账户管理', icon: Wallet },
  { path: '/budgets', label: '预算管理', icon: Target },
  { path: '/recurring', label: '固定收支', icon: Repeat },
  { path: '/books', label: '账本管理', icon: Book },
  { path: '/admin/users', label: '用户管理', icon: Users, adminOnly: true },
  { path: '/admin/ai-audit', label: 'AI审计', icon: ShieldCheck, adminOnly: true },
  { path: '/settings', label: '设置', icon: Settings },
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
                <item.icon />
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
  const { logout } = useAuthStore()
  const navigate = useNavigate()
  const location = useLocation()
  const { fetchBooks } = useBookStore()

  useEffect(() => {
    fetchBooks()
  }, [fetchBooks])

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
      <main className="flex-1 flex flex-col overflow-hidden">
        {/* 顶部栏 */}
        <header className="flex items-center justify-between px-4 md:px-8 py-3 md:py-4 border-b border-border h-16 min-h-16 bg-background">
          <div className="flex items-center gap-2 md:gap-4">
            <SidebarTrigger className="text-muted-foreground hover:text-foreground" />
            <span className="text-base md:text-lg font-semibold">{pageTitle}</span>
          </div>

          <div className="flex items-center gap-2 md:gap-3">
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
      </main>

      {/* 全局 AI 浮窗:挂在布局层,切页不重建,会话与流式状态都保留 */}
      <AssistantDock />

      {/* 移动端底部导航 */}
      <BottomNav />
    </SidebarProvider>
  )
}
