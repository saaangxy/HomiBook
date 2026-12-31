import { api } from './http'
import type {
  TrashEntityType,
  TrashListResult,
  TrashPurgeResult,
  TrashRef,
  TrashRestoreResult,
} from '@homibook/core'

export const trashApi = {
  list: (bookId: string, params?: { type?: TrashEntityType | 'ALL'; keyword?: string }) => {
    const qs = new URLSearchParams({ bookId })
    if (params?.type && params.type !== 'ALL') qs.set('type', params.type)
    if (params?.keyword) qs.set('keyword', params.keyword)
    return api.get<TrashListResult>(`/api/trash?${qs.toString()}`)
  },

  restore: (bookId: string, items: TrashRef[], cascade?: boolean) =>
    api.post<TrashRestoreResult>('/api/trash/restore', { bookId, items, ...(cascade ? { cascade: true } : {}) }),

  purge: (bookId: string, items: TrashRef[]) =>
    api.post<TrashPurgeResult>('/api/trash/purge', { bookId, items }),

  empty: (bookId: string) =>
    api.post<{ purgedCount: number; deletedAttachments: number }>('/api/trash/empty', { bookId }),

  getConfig: () => api.get<{ retentionDays: number }>('/api/trash/config'),
}
