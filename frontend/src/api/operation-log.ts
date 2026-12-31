import { api } from './http'
import type { OperationLogItem, OperationLogListResult, OperationUndoResult } from '@homibook/core'

export interface OperationLogQuery {
  bookId: string
  entityType?: string
  action?: string
  source?: string
  actorId?: string
  dateFrom?: string
  dateTo?: string
  keyword?: string
  page?: number
  pageSize?: number
}

export const operationLogApi = {
  list: (q: OperationLogQuery) => {
    const qs = new URLSearchParams({ bookId: q.bookId })
    for (const [k, v] of Object.entries(q)) {
      if (k === 'bookId' || v === undefined || v === null || v === '') continue
      qs.set(k, String(v))
    }
    return api.get<OperationLogListResult>(`/api/operation-logs?${qs.toString()}`)
  },

  batch: (bookId: string, batchId: string) =>
    api.get<{ items: OperationLogItem[] }>(
      `/api/operation-logs/batch/${encodeURIComponent(batchId)}?bookId=${encodeURIComponent(bookId)}`,
    ),

  undo: (bookId: string, batchId: string) =>
    api.post<OperationUndoResult>('/api/operation-logs/undo', { bookId, batchId }),
}
