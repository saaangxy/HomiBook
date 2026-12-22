import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { zSchema } from '../lib/schema-helpers.js'
import { getTaskCenter } from '../services/scheduler.js'

const keyParamsSchema = z.object({ key: z.string().min(1) })

const keyExecutionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

const executionsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  taskKey: z.string().optional(),
  status: z.enum(['SUCCESS', 'FAILED']).optional(),
})

const upcomingQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
})

export async function taskRoutes(app: FastifyInstance) {
  // 所有路由都需要认证 + 管理员权限
  app.addHook('onRequest', authenticate)
  app.addHook('onRequest', requireAdmin)

  // 任务列表与状态
  app.get('/', {
    schema: {
      tags: ['定时任务'],
      summary: '获取定时任务列表与执行状态',
    },
  }, async () => {
    const tasks = await getTaskCenter().listTasks()
    return { tasks }
  })

  // 全局执行历史（分页 + 过滤）
  app.get('/executions', {
    schema: {
      tags: ['定时任务'],
      summary: '获取定时任务全局执行历史（分页，可按任务/结果过滤）',
      querystring: zSchema(executionsQuerySchema),
    },
  }, async (req) => {
    const parsed = executionsQuerySchema.safeParse(req.query)
    if (!parsed.success) throw Object.assign(new Error('参数错误'), { statusCode: 400 })
    return getTaskCenter().listAllExecutions(parsed.data)
  })

  // 即将执行的任务（只包含实际会执行业务动作的时间）
  app.get('/upcoming', {
    schema: {
      tags: ['定时任务'],
      summary: '获取即将执行的定时任务列表',
      querystring: zSchema(upcomingQuerySchema),
    },
  }, async (req) => {
    const parsed = upcomingQuerySchema.safeParse(req.query)
    if (!parsed.success) throw Object.assign(new Error('参数错误'), { statusCode: 400 })
    const upcoming = await getTaskCenter().getUpcoming(parsed.data.limit)
    return { upcoming }
  })

  // 单任务执行历史
  app.get('/:key/executions', {
    schema: {
      tags: ['定时任务'],
      summary: '获取单个任务执行历史',
      params: zSchema(keyParamsSchema),
      querystring: zSchema(keyExecutionsQuerySchema),
    },
  }, async (req) => {
    const { key } = req.params as { key: string }
    const { limit } = req.query as { limit: number }
    const executions = await getTaskCenter().listExecutions(key, limit)
    return { executions }
  })

  // 手动执行一次
  app.post('/:key/run', {
    schema: {
      tags: ['定时任务'],
      summary: '手动执行定时任务',
      params: zSchema(keyParamsSchema),
    },
  }, async (req) => {
    const { key } = req.params as { key: string }
    return getTaskCenter().runTask(key, 'MANUAL')
  })
}
