import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { zSchema } from '../lib/schema-helpers.js'
import { prisma } from '../app.js'
import { authenticate, requireAdmin } from '../middleware/auth.js'
import { syncHolidays } from '../services/holiday-sync.js'

export async function holidayRoutes(app: FastifyInstance) {
  // 查询指定年份节假日
  app.get('/', {
    schema: {
      tags: ['节假日'],
      summary: '查询节假日列表',
      querystring: zSchema(z.object({ year: z.coerce.number().int().optional() })),
    },
    config: {
      swaggerResponse: {
        200: {
          type: 'array',
          description: '节假日列表',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '节假日ID' },
              date: { type: 'string', description: '日期' },
              name: { type: 'string', description: '节假日名称' },
              isWorkday: { type: 'boolean', description: '是否为工作日' },
              createdAt: { type: 'string', description: '创建时间' },
            },
          },
        },
      },
    },
  }, async (req) => {
    const { year } = req.query as { year?: string }
    const where: any = {}
    if (year) {
      where.date = {
        gte: new Date(`${year}-01-01`),
        lte: new Date(`${year}-12-31`),
      }
    }
    return prisma.holiday.findMany({ where, orderBy: { date: 'asc' } })
  })

  // 管理员：从外部 API 同步节假日
  app.post('/sync', {
    onRequest: [authenticate, requireAdmin],
    schema: {
      tags: ['节假日'],
      summary: '同步外部节假日数据',
    },
  }, async (_req, reply) => {
    try {
      return await syncHolidays()
    } catch (e: any) {
      return reply.status(500).send({ message: `同步失败：${e.message}` })
    }
  })
}
