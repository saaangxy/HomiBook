import { describe, expect, it } from 'vitest'
import {
  EMPTY_SESSION_RETENTION_DAYS,
  cleanupEmptyChatSessions,
  cleanupExpiredShareCodes,
  type DataCleanupClient,
} from '../src/services/data-cleanup.js'

function createFakeClient(shareCount = 0, sessionCount = 0) {
  const calls: { share: any[]; session: any[] } = { share: [], session: [] }
  const client: DataCleanupClient = {
    shareCode: {
      deleteMany: async (args) => { calls.share.push(args); return { count: shareCount } },
    },
    chatSession: {
      deleteMany: async (args) => { calls.session.push(args); return { count: sessionCount } },
    },
  }
  return { client, calls }
}

describe('过期数据清理', () => {
  it('清理已过期分享码：按 expiresAt < now 删除', async () => {
    const now = new Date('2026-12-22T00:00:00')
    const { client, calls } = createFakeClient(3, 0)
    const count = await cleanupExpiredShareCodes(client, now)
    expect(count).toBe(3)
    expect(calls.share[0]).toEqual({ where: { expiresAt: { lt: now } } })
  })

  it('清理空会话：无消息且超过 7 天未更新', async () => {
    const now = new Date('2026-12-22T00:00:00')
    const { client, calls } = createFakeClient(0, 2)
    const count = await cleanupEmptyChatSessions(client, now)
    expect(count).toBe(2)
    const cutoff = new Date(now.getTime() - EMPTY_SESSION_RETENTION_DAYS * 86400000)
    expect(calls.session[0]).toEqual({
      where: {
        updatedAt: { lt: cutoff },
        messages: { none: {} },
      },
    })
  })

  it('空会话保留天数可覆盖', async () => {
    const now = new Date('2026-12-22T00:00:00')
    const { client, calls } = createFakeClient(0, 1)
    await cleanupEmptyChatSessions(client, now, 30)
    const cutoff = new Date(now.getTime() - 30 * 86400000)
    expect(calls.session[0].where.updatedAt.lt).toEqual(cutoff)
  })
})
