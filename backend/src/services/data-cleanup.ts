/** 空会话清理的保留天数：无消息且超过该天数未更新的会话才会被删除 */
export const EMPTY_SESSION_RETENTION_DAYS = 7

export interface DataCleanupClient {
  shareCode: {
    deleteMany(args: any): Promise<{ count: number }>
  }
  chatSession: {
    deleteMany(args: any): Promise<{ count: number }>
  }
}

/** 清理已过期的分享码，返回删除条数 */
export async function cleanupExpiredShareCodes(
  client: DataCleanupClient,
  now: Date = new Date(),
): Promise<number> {
  const result = await client.shareCode.deleteMany({
    where: { expiresAt: { lt: now } },
  })
  return result?.count ?? 0
}

/** 清理无任何消息且超过保留天数的空会话，返回删除条数 */
export async function cleanupEmptyChatSessions(
  client: DataCleanupClient,
  now: Date = new Date(),
  retentionDays: number = EMPTY_SESSION_RETENTION_DAYS,
): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * 86400000)
  const result = await client.chatSession.deleteMany({
    where: {
      updatedAt: { lt: cutoff },
      messages: { none: {} },
    },
  })
  return result?.count ?? 0
}
