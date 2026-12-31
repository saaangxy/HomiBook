import { useState, useEffect, useCallback } from 'react'
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from '@/components/ui/table'
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { Badge } from '@/components/ui/badge'
import { Spinner } from '@/components/ui/spinner'
import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Trash2, Key, Shield, ShieldOff, Eye, EyeOff } from 'lucide-react'
import { adminApi, type AdminUser } from '../api/admin'
import { useAuthStore } from '../stores/auth'
import { useIsMobile } from '@/hooks/use-mobile'
import { errorMessage } from '@homibook/core'
import { toast } from 'sonner'

export function UsersPage() {
  const currentUser = useAuthStore((s) => s.user)
  const isMobile = useIsMobile()
  const [users, setUsers] = useState<AdminUser[]>([])
  const [loading, setLoading] = useState(true)

  const [createOpen, setCreateOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)

  const [formEmail, setFormEmail] = useState('')
  const [formPassword, setFormPassword] = useState('')
  const [formUsername, setFormUsername] = useState('')
  const [formNickname, setFormNickname] = useState('')
  const [formRole, setFormRole] = useState('USER')
  const [submitting, setSubmitting] = useState(false)
  const [targetUserId, setTargetUserId] = useState<string | null>(null)
  const [targetUser, setTargetUser] = useState<AdminUser | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})

  const fetchUsers = useCallback(async () => {
    try {
      const data = await adminApi.listUsers()
      setUsers(data)
    } catch (err: any) {
      toast.error(errorMessage(err, '加载失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { fetchUsers() }, [fetchUsers])

  const resetForm = () => {
    setFormEmail('')
    setFormPassword('')
    setFormUsername('')
    setFormNickname('')
    setFormRole('USER')
    setSubmitting(false)
    setShowPassword(false)
    setFieldErrors({})
  }

  const clearFieldError = (field: string) => {
    setFieldErrors((prev) => {
      if (!prev[field]) return prev
      const next = { ...prev }
      delete next[field]
      return next
    })
  }

  const handleCreate = async () => {
    const errors: Record<string, string> = {}
    if (!formUsername) errors.username = '请填写账号'
    if (!formEmail) errors.email = '请填写邮箱'
    if (!formPassword) errors.password = '请填写密码'
    else if (formPassword.length < 6) errors.password = '密码至少6位'
    if (Object.keys(errors).length > 0) { setFieldErrors(errors); return }
    setFieldErrors({})
    setSubmitting(true)
    try {
      await adminApi.createUser({ username: formUsername, email: formEmail, password: formPassword, nickname: formNickname || undefined, role: formRole })
      setCreateOpen(false)
      resetForm()
      await fetchUsers()
    } catch (err: any) { toast.error(errorMessage(err, '创建失败')) }
    finally { setSubmitting(false) }
  }

  const handleToggleRole = async (user: AdminUser) => {
    const newRole = user.role === 'ADMIN' ? 'USER' : 'ADMIN'
    try {
      await adminApi.updateUser(user.id, { role: newRole })
      await fetchUsers()
    } catch (err: any) { toast.error(errorMessage(err, '操作失败')) }
  }

  const handleToggleStatus = async (user: AdminUser) => {
    const newStatus = user.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE'
    try {
      await adminApi.updateUser(user.id, { status: newStatus })
      await fetchUsers()
    } catch (err: any) { toast.error(errorMessage(err, '操作失败')) }
  }

  const handleChangePassword = async () => {
    if (!targetUserId) return
    if (formPassword.length < 6) { setFieldErrors({ password: '密码至少6位' }); return }
    setFieldErrors({})
    setSubmitting(true)
    try {
      await adminApi.changePassword(targetUserId, formPassword)
      setPasswordOpen(false)
      resetForm()
    } catch (err: any) { toast.error(errorMessage(err, '修改失败')) }
    finally { setSubmitting(false) }
  }

  const handleDelete = async () => {
    if (!targetUser) return
    setSubmitting(true)
    try {
      await adminApi.deleteUser(targetUser.id)
      setDeleteOpen(false)
      setTargetUser(null)
      await fetchUsers()
    } catch (err: any) { toast.error(errorMessage(err, '删除失败')) }
    finally { setSubmitting(false) }
  }

  if (loading) return <Spinner className="py-12" />

  return (
    <div>
      {/* Header */}
      <div className="flex items-center justify-end mb-6">
        <Button
          className="bg-primary hover:bg-primary/90 text-primary-foreground rounded-[10px]"
          onClick={() => { resetForm(); setCreateOpen(true) }}
        >
          + 创建用户
        </Button>
      </div>

      {isMobile ? (
        <div className="space-y-2">
          {users.map((user) => (
            <div key={user.id} className="p-3 rounded-xl border border-border hover:bg-accent/60">
              <div className="flex items-center gap-2 mb-1.5">
                <Avatar className="w-8 h-8 rounded-full bg-primary text-primary-foreground shrink-0">
                  <AvatarFallback className="text-[10px] font-bold">
                    {(user.nickname?.[0] || user.username?.[0] || 'U').toUpperCase()}
                  </AvatarFallback>
                </Avatar>
                <span className="font-medium text-sm truncate min-w-0 flex-1">{user.nickname || '未命名'}</span>
                <Badge variant={user.role === 'ADMIN' ? 'default' : 'secondary'} className="inline-flex items-center gap-1 text-[10px] shrink-0 whitespace-nowrap">
                  {user.role === 'ADMIN' ? <Shield size={10} /> : <ShieldOff size={10} />}
                  {user.role === 'ADMIN' ? '管理员' : '普通用户'}
                </Badge>
                <Badge variant={user.status === 'ACTIVE' ? 'secondary' : 'destructive'} className={user.status === 'ACTIVE' ? 'bg-[#22c55e]/15 text-[#22c55e] text-[10px] shrink-0 whitespace-nowrap' : 'text-[10px] shrink-0 whitespace-nowrap'}>
                  {user.status === 'ACTIVE' ? '正常' : '已禁用'}
                </Badge>
              </div>
              <div className="text-xs text-muted-foreground mb-1 truncate">{user.email}</div>
              <div className="text-xs text-muted-foreground/70 mb-2">
                账号: {user.username} · {new Date(user.createdAt).toLocaleDateString('zh-CN')}
              </div>
              {user.id !== currentUser?.id && (
                <div className="flex items-center justify-end gap-2">
                  <Button size="sm" variant="outline" className="text-xs h-7" onClick={() => handleToggleRole(user)} title={user.role === 'ADMIN' ? '降为普通用户' : '提升为管理员'}>
                    {user.role === 'ADMIN' ? <ShieldOff size={13} /> : <Shield size={13} />} 权限
                  </Button>
                  <Button size="sm" variant="outline" className="text-xs h-7" onClick={() => handleToggleStatus(user)} title={user.status === 'ACTIVE' ? '禁用' : '启用'}>
                    {user.status === 'ACTIVE' ? '禁用' : '启用'}
                  </Button>
                  <Button size="sm" variant="outline" className="text-xs h-7" onClick={() => { setFormPassword(''); setShowPassword(false); setFieldErrors({}); setTargetUserId(user.id); setPasswordOpen(true) }}>
                    <Key size={13} /> 密码
                  </Button>
                  <Button size="sm" variant="outline" className="text-xs h-7 text-[#ef4444] border-[#ef4444]/30 hover:bg-[#ef4444]/15" onClick={() => { setTargetUser(user); setDeleteOpen(true) }}>
                    <Trash2 size={13} /> 删除
                  </Button>
                </div>
              )}
            </div>
          ))}
          {users.length === 0 && (
            <div className="text-center text-muted-foreground py-8">暂无用户</div>
          )}
        </div>
      ) : (
      <div className="bg-card border border-border rounded-2xl overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow className="border-b border-border bg-background hover:bg-background">
              <TableHead className="text-left px-5 py-3.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">用户</TableHead>
              <TableHead className="text-left px-5 py-3.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">账号</TableHead>
              <TableHead className="text-left px-5 py-3.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">角色</TableHead>
              <TableHead className="text-left px-5 py-3.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">状态</TableHead>
              <TableHead className="text-left px-5 py-3.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">创建时间</TableHead>
              <TableHead className="text-right px-5 py-3.5 text-xs font-semibold text-muted-foreground uppercase tracking-wider">操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.length === 0 ? (
              <TableRow>
                <TableCell colSpan={6} className="text-center py-12 text-sm text-muted-foreground">暂无用户</TableCell>
              </TableRow>
            ) : (
              users.map((user) => (
                <TableRow key={user.id} className="border-b border-border">
                  <TableCell className="px-5 py-3.5 text-sm">
                    <div className="font-semibold">{user.nickname || '未命名'}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">{user.email}</div>
                  </TableCell>
                  <TableCell className="px-5 py-3.5 text-sm font-mono text-muted-foreground">{user.username}</TableCell>
                  <TableCell className="px-5 py-3.5 text-sm">
                    <Badge variant={user.role === 'ADMIN' ? 'default' : 'secondary'} className="inline-flex items-center gap-1 text-xs">
                      {user.role === 'ADMIN' ? <Shield size={12} /> : <ShieldOff size={12} />}
                      {user.role === 'ADMIN' ? '管理员' : '普通用户'}
                    </Badge>
                  </TableCell>
                  <TableCell className="px-5 py-3.5 text-sm">
                    <Badge
                      variant={user.status === 'ACTIVE' ? 'secondary' : 'destructive'}
                      className={user.status === 'ACTIVE' ? 'bg-[#22c55e]/15 text-[#22c55e] hover:bg-[#22c55e]/20' : 'text-xs'}
                    >
                      {user.status === 'ACTIVE' ? '正常' : '已禁用'}
                    </Badge>
                  </TableCell>
                  <TableCell className="px-5 py-3.5 text-[13px] text-muted-foreground">
                    {new Date(user.createdAt).toLocaleDateString('zh-CN')}
                  </TableCell>
                  <TableCell className="px-5 py-3.5 text-sm">
                    {user.id !== currentUser?.id && (
                      <div className="flex justify-end gap-2">
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              aria-label="权限管理"
                              variant="outline"
                              size="icon"
                              onClick={() => handleToggleRole(user)}
                              className="h-8 w-8 border-border text-muted-foreground hover:bg-accent hover:text-foreground rounded-lg"
                            >
                              {user.role === 'ADMIN' ? <ShieldOff size={14} /> : <Shield size={14} />}
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>{user.role === 'ADMIN' ? '降为普通用户' : '提升为管理员'}</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              aria-label="启用禁用"
                              variant="outline"
                              size="icon"
                              onClick={() => handleToggleStatus(user)}
                              className="h-8 w-8 border-border text-muted-foreground hover:bg-accent hover:text-foreground rounded-lg"
                            >
                              {user.status === 'ACTIVE' ? '禁用' : '启用'}
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>{user.status === 'ACTIVE' ? '禁用' : '启用'}</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              aria-label="修改密码"
                              variant="outline"
                              size="icon"
                              onClick={() => { setFormPassword(''); setShowPassword(false); setFieldErrors({}); setTargetUserId(user.id); setPasswordOpen(true) }}
                              className="h-8 w-8 border-border text-muted-foreground hover:bg-accent hover:text-foreground rounded-lg"
                            >
                              <Key size={14} />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>修改密码</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              aria-label="删除用户"
                              variant="outline"
                              size="icon"
                              onClick={() => { setTargetUser(user); setDeleteOpen(true) }}
                              className="h-8 w-8 border-[#ef4444]/30 text-[#ef4444] hover:bg-[#ef4444]/15 rounded-lg"
                            >
                              <Trash2 size={14} />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>删除用户</TooltipContent>
                        </Tooltip>
                      </div>
                    )}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
      )}


      {/* 创建用户弹窗 */}
      <Dialog open={createOpen} onOpenChange={(open) => { setCreateOpen(open); if (!open) setFieldErrors({}) }}>
        <DialogTrigger />
        <DialogContent>
          <DialogHeader>
            <DialogTitle>创建用户</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div>
              <Input aria-label="账号" type="text" placeholder="账号" value={formUsername} onChange={(e) => { setFormUsername(e.target.value); clearFieldError('username') }} className={`bg-background border-border h-11 rounded-[10px]${fieldErrors.username ? ' border-destructive' : ''}`} />
              {fieldErrors.username && <p className="mt-1 text-xs text-destructive">{fieldErrors.username}</p>}
            </div>
            <div>
              <Input aria-label="邮箱" type="email" placeholder="邮箱地址" value={formEmail} onChange={(e) => { setFormEmail(e.target.value); clearFieldError('email') }} className={`bg-background border-border h-11 rounded-[10px]${fieldErrors.email ? ' border-destructive' : ''}`} />
              {fieldErrors.email && <p className="mt-1 text-xs text-destructive">{fieldErrors.email}</p>}
            </div>
            <div>
              <div className="relative">
                <Input
                  aria-label="密码"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="密码（至少6位）"
                  value={formPassword}
                  onChange={(e) => { setFormPassword(e.target.value); clearFieldError('password') }}
                  className={`bg-background border-border h-11 rounded-[10px] pr-10${fieldErrors.password ? ' border-destructive' : ''}`}
                />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2 bg-transparent border-none cursor-pointer text-muted-foreground"
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              {fieldErrors.password && <p className="mt-1 text-xs text-destructive">{fieldErrors.password}</p>}
            </div>
            <Input aria-label="昵称" placeholder="昵称（可选）" value={formNickname} onChange={(e) => setFormNickname(e.target.value)} className="bg-background border-border h-11 rounded-[10px]" />
            <Select value={formRole} onValueChange={setFormRole}>
              <SelectTrigger className="bg-background border-border h-11 rounded-[10px]">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="bg-card border-border">
                <SelectItem value="USER">普通用户</SelectItem>
                <SelectItem value="ADMIN">管理员</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={handleCreate} disabled={submitting}>
              {submitting ? '创建中...' : '创建'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 修改密码弹窗 */}
      <Dialog open={passwordOpen} onOpenChange={(open) => { setPasswordOpen(open); if (!open) setFieldErrors({}) }}>
        <DialogTrigger />
        <DialogContent>
          <DialogHeader>
            <DialogTitle>修改密码</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <div>
              <div className="relative">
                <Input
                  aria-label="新密码"
                  type={showPassword ? 'text' : 'password'}
                  placeholder="新密码（至少6位）"
                  value={formPassword}
                  onChange={(e) => { setFormPassword(e.target.value); clearFieldError('password') }}
                  className={`bg-background border-border h-11 rounded-[10px] pr-10${fieldErrors.password ? ' border-destructive' : ''}`}
                />
                <button
                  type="button"
                  className="absolute right-3 top-1/2 -translate-y-1/2 bg-transparent border-none cursor-pointer text-muted-foreground"
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                </button>
              </div>
              {fieldErrors.password && <p className="mt-1 text-xs text-destructive">{fieldErrors.password}</p>}
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPasswordOpen(false)}>取消</Button>
            <Button className="bg-primary hover:bg-primary/90 text-primary-foreground" onClick={handleChangePassword} disabled={submitting}>
              {submitting ? '修改中...' : '确认修改'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认弹窗 */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogTrigger />
        <DialogContent>
          <DialogHeader>
            <DialogTitle>确认删除</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground leading-relaxed">
              确定要删除用户 <strong className="text-foreground">{targetUser?.nickname || targetUser?.email}</strong> 吗？此操作不可撤销。
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)}>取消</Button>
            <Button className="bg-[#ef4444] hover:bg-[#dc2626] text-white" onClick={handleDelete} disabled={submitting}>
              {submitting ? '删除中...' : '确认删除'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
