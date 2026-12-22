import { api } from './http'

export interface TaskExecution {
  id: string
  taskKey: string
  trigger: 'SCHEDULE' | 'MANUAL'
  status: 'SUCCESS' | 'FAILED'
  summary: string | null
  error: string | null
  startedAt: string
  finishedAt: string
  durationMs: number
  createdAt: string
}

export interface TaskStatus {
  key: string
  name: string
  description: string | null
  group: string
  cron: string
  running: boolean
  nextRunAt: string | null
  lastExecution: TaskExecution | null
}

export interface TaskExecutionPage {
  items: TaskExecution[]
  total: number
  page: number
  pageSize: number
}

export interface TaskUpcomingRun {
  at: string
  taskKey: string
  taskName: string
  label: string | null
}

export interface TaskExecutionQuery {
  page?: number
  pageSize?: number
  taskKey?: string
  status?: 'SUCCESS' | 'FAILED'
}

export const tasksApi = {
  list: () => api.get<{ tasks: TaskStatus[] }>('/api/admin/tasks'),

  executions: (query: TaskExecutionQuery = {}) => {
    const params = new URLSearchParams()
    params.set('page', String(query.page ?? 1))
    params.set('pageSize', String(query.pageSize ?? 20))
    if (query.taskKey) params.set('taskKey', query.taskKey)
    if (query.status) params.set('status', query.status)
    return api.get<TaskExecutionPage>(`/api/admin/tasks/executions?${params.toString()}`)
  },

  upcoming: (limit = 20) =>
    api.get<{ upcoming: TaskUpcomingRun[] }>(`/api/admin/tasks/upcoming?limit=${limit}`),

  run: (key: string) =>
    api.post<TaskExecution | null>(`/api/admin/tasks/${encodeURIComponent(key)}/run`, {}),
}
