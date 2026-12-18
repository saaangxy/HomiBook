import { http } from './http';
import type { AdminUser } from '@/types';
import type { AdminUser as CoreAdminUser } from '@homibook/core';

// 用户管理数据访问层 —— 真实后端 API

function toAdminUser(u: CoreAdminUser): AdminUser {
  return {
    id: u.id,
    email: u.email,
    username: u.username ?? '',
    nickname: u.nickname ?? '',
    role: u.role,
    status: u.status,
    createdAt: u.createdAt,
  };
}

export async function fetchUsers(): Promise<AdminUser[]> {
  // 后端返回 { users: [...] }(对齐 frontend/src/api/admin.ts)
  const res = await http.get<{ users?: CoreAdminUser[] }>('/api/admin/users');
  return (res?.users ?? []).map(toAdminUser);
}

export async function createUser(data: {
  username: string;
  email: string;
  password: string;
  nickname?: string;
  role?: 'ADMIN' | 'USER';
}): Promise<AdminUser> {
  const res = await http.post<CoreAdminUser>('/api/admin/users', data);
  return toAdminUser(res);
}

export async function updateUser(
  id: string,
  data: { nickname?: string; role?: 'ADMIN' | 'USER'; status?: 'ACTIVE' | 'DISABLED' },
): Promise<AdminUser> {
  const res = await http.patch<CoreAdminUser>(`/api/admin/users/${id}`, data);
  return toAdminUser(res);
}

export async function changeUserPassword(id: string, password: string): Promise<void> {
  await http.patch<{ success: boolean }>(`/api/admin/users/${id}/password`, { password });
}

export async function deleteUser(id: string): Promise<void> {
  await http.delete<{ success: boolean }>(`/api/admin/users/${id}`);
}
