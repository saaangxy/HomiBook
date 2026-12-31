import { http } from './http';
import type {
  TrashEntityType,
  TrashListResult,
  TrashPurgeResult,
  TrashRef,
  TrashRestoreResult,
} from '@homibook/core';

// A6 回收站：列表 / 恢复（含连带恢复）/ 彻底删除 / 清空
export const trashApi = {
  list: (bookId: string, params?: { type?: TrashEntityType | 'ALL'; keyword?: string }) => {
    const query: Record<string, string> = { bookId };
    if (params?.type && params.type !== 'ALL') query.type = params.type;
    if (params?.keyword) query.keyword = params.keyword;
    return http.get<TrashListResult>('/api/trash', { query });
  },

  restore: (bookId: string, items: TrashRef[], cascade?: boolean) =>
    http.post<TrashRestoreResult>('/api/trash/restore', {
      bookId,
      items,
      ...(cascade ? { cascade: true } : {}),
    }),

  purge: (bookId: string, items: TrashRef[]) =>
    http.post<TrashPurgeResult>('/api/trash/purge', { bookId, items }),

  empty: (bookId: string) =>
    http.post<{ purgedCount: number; deletedAttachments: number }>('/api/trash/empty', { bookId }),
};
