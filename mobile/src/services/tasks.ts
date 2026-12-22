import { http } from './http';

export interface TaskExecution {
  id: string;
  taskKey: string;
  trigger: 'SCHEDULE' | 'MANUAL';
  status: 'SUCCESS' | 'FAILED';
  summary: string | null;
  error: string | null;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  createdAt: string;
}

export interface TaskStatus {
  key: string;
  name: string;
  description: string | null;
  group: string;
  cron: string;
  running: boolean;
  nextRunAt: string | null;
  lastExecution: TaskExecution | null;
}

export async function fetchTasks(): Promise<TaskStatus[]> {
  const res = await http.get<{ tasks?: TaskStatus[] }>('/api/admin/tasks');
  return res?.tasks ?? [];
}

export async function runTask(key: string): Promise<TaskExecution | null> {
  return http.post<TaskExecution | null>(`/api/admin/tasks/${encodeURIComponent(key)}/run`, {});
}
