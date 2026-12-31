import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { randomUUID } from 'crypto'
import { TRASH_ENTITY_TYPES, type TrashEntityType } from '@homibook/core'
import { authenticate, assertIsMember } from '../middleware/auth.js'
import { zSchema } from '../lib/schema-helpers.js'
import { patchRequestContext } from '../lib/request-context.js'
import {
  listTrash,
  restoreTrash,
  purgeTrash,
  emptyTrash,
  getTrashRetentionDays,
  TrashConflictError,
  type TrashRef,
} from '../services/trash.js'

const trashItemSchema = z.object({
  entityType: z.enum(TRASH_ENTITY_TYPES),
  id: z.string().min(1),
})

const bookIdSchema = z.object({ bookId: z.string().min(1) })

function handleError(reply: any, e: any) {
  return reply.status(e?.statusCode || 500).send({ message: e?.message || '操作失败' })
}

/** 批量操作统一打批次标识，让操作日志按批次归组 */
function withBatchIfMultiple(items: TrashRef[]) {
  if (items.length > 1) patchRequestContext({ batchId: randomUUID() })
}

export async function trashRoutes(app: FastifyInstance) {
  app.addHook('onRequest', authenticate)

  // 回收站列表（按账本隔离，四类对象合并）
  app.get('/', {
    schema: {
      description: '获取回收站列表（流水/账户/预算/固定收支）',
      tags: ['回收站'],
      querystring: zSchema(z.object({
        bookId: z.string().min(1),
        type: z.enum([...TRASH_ENTITY_TYPES, 'ALL']).optional(),
        keyword: z.string().optional(),
      })),
    },
  }, async (req, reply) => {
    const { bookId, type, keyword } = req.query as { bookId: string; type?: TrashEntityType | 'ALL'; keyword?: string }
    const userId = (req as any).user.id as string
    try {
      await assertIsMember(bookId, userId)
    } catch (e) {
      return handleError(reply, e)
    }
    const result = await listTrash(bookId, { type, keyword })
    return result
  })

  // 恢复（引用对象在回收站时返回 409 + 冲突清单，确认后带 cascade 连带恢复）
  app.post('/restore', {
    schema: {
      description: '从回收站恢复条目；关联账户在回收站时需 cascade=true 连带恢复',
      tags: ['回收站'],
      body: zSchema(z.object({
        bookId: z.string().min(1),
        items: z.array(trashItemSchema).min(1),
        cascade: z.boolean().optional(),
      })),
    },
  }, async (req, reply) => {
    const { bookId, items, cascade } = req.body as { bookId: string; items: TrashRef[]; cascade?: boolean }
    const userId = (req as any).user.id as string
    try {
      await assertIsMember(bookId, userId)
      withBatchIfMultiple(items)
      const result = await restoreTrash(bookId, items, { cascade })
      return result
    } catch (e: any) {
      if (e instanceof TrashConflictError) {
        return reply.status(409).send({
          message: e.message,
          requiresCascade: true,
          conflicts: e.conflicts,
        })
      }
      return handleError(reply, e)
    }
  })

  // 彻底删除（物理删除，不可恢复）
  app.post('/purge', {
    schema: {
      description: '彻底删除回收站条目（物理删除，不可恢复）',
      tags: ['回收站'],
      body: zSchema(z.object({
        bookId: z.string().min(1),
        items: z.array(trashItemSchema).min(1),
      })),
    },
  }, async (req, reply) => {
    const { bookId, items } = req.body as { bookId: string; items: TrashRef[] }
    const userId = (req as any).user.id as string
    try {
      await assertIsMember(bookId, userId)
      withBatchIfMultiple(items)
      const result = await purgeTrash(bookId, items)
      return result
    } catch (e) {
      return handleError(reply, e)
    }
  })

  // 清空回收站
  app.post('/empty', {
    schema: {
      description: '清空当前账本的回收站（物理删除全部条目）',
      tags: ['回收站'],
      body: zSchema(bookIdSchema),
    },
  }, async (req, reply) => {
    const { bookId } = req.body as { bookId: string }
    const userId = (req as any).user.id as string
    try {
      await assertIsMember(bookId, userId)
      patchRequestContext({ batchId: randomUUID() })
      const result = await emptyTrash(bookId)
      return result
    } catch (e) {
      return handleError(reply, e)
    }
  })

  // 回收站配置（保留天数）
  app.get('/config', {
    schema: {
      description: '获取回收站保留天数配置',
      tags: ['回收站'],
    },
  }, async () => {
    return { retentionDays: await getTrashRetentionDays() }
  })
}
