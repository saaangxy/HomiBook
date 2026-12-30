import type { FastifyInstance, FastifyReply } from 'fastify'
import fs from 'node:fs'
import { prisma } from '../app.js'
import { authenticate, optionalAuthenticate } from '../middleware/auth.js'
import { LIMITS } from '../services/themes/constants.js'
import { THEME_GUIDE_MARKDOWN } from '../services/themes/guide.js'
import {
  deleteTheme,
  getThemeCss,
  listThemes,
  resolveAsset,
  uploadThemeZip,
} from '../services/themes/service.js'

/**
 * 自定义主题路由：
 * - 列表/资源公开可读（全局主题需支持未登录登录页渲染；个人主题需登录且仅本人可见）
 * - 上传/删除需登录；全局主题仅管理员可发布/删除
 */

async function isAdminUser(userId: string): Promise<boolean> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } })
  return user?.role === 'ADMIN'
}

function sendError(reply: FastifyReply, err: unknown) {
  const statusCode = (err as { statusCode?: number })?.statusCode || 500
  const message = err instanceof Error ? err.message : '主题处理失败'
  return reply.status(statusCode).send({ message })
}

export async function themeRoutes(app: FastifyInstance) {
  // 主题列表：全局主题 + 当前登录用户的个人主题（未登录只返回全局主题）
  app.get('/', { preHandler: [optionalAuthenticate] }, async (req) => {
    const viewer = (req as any).user as { id?: string } | undefined
    return { themes: await listThemes(viewer?.id) }
  })

  // 给 LLM 的主题编写指南（应用内文档 / MCP get_theme_guide 同源）
  app.get('/guide', async () => ({ markdown: THEME_GUIDE_MARKDOWN }))

  // 主题自定义 CSS：全局主题公开，个人主题仅所有者可读
  app.get('/:id/css', { preHandler: [optionalAuthenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const viewer = (req as any).user as { id?: string } | undefined
    try {
      const css = await getThemeCss(id, viewer?.id)
      if (css === null) return reply.status(404).send({ message: '该主题没有自定义 CSS' })
      return { css }
    } catch (err) {
      return sendError(reply, err)
    }
  })

  // 主题资源静态文件（CSS url() 无法携带 Authorization 头，资源公开只读）
  app.get('/:id/assets/*', async (req, reply) => {
    const { id } = req.params as { id: string }
    const rel = (req.params as Record<string, string>)['*'] || ''
    const asset = resolveAsset(id, rel)
    if (!asset) return reply.status(404).send({ message: '资源不存在' })
    reply.header('Content-Type', asset.mime)
    reply.header('X-Content-Type-Options', 'nosniff')
    reply.header('Cache-Control', 'public, max-age=3600')
    return reply.send(fs.createReadStream(asset.filePath))
  })

  // 上传主题包（zip；前端文件夹选择会先在浏览器打包成 zip）
  app.post('/upload', { onRequest: [authenticate] }, async (req, reply) => {
    const user = (req as any).user as { id: string }
    let scope = 'personal'
    let zipBuffer: Buffer | null = null

    try {
      const parts = req.parts()
      for await (const part of parts) {
        if (part.type === 'field') {
          if (part.fieldname === 'scope') {
            scope = String(part.value || 'personal')
          }
          continue
        }
        if (part.fieldname !== 'file') {
          part.file.resume()
          continue
        }
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of part.file) {
          size += chunk.length
          if (size <= LIMITS.packageBytes) chunks.push(chunk as Buffer)
        }
        if (size > LIMITS.packageBytes) {
          throw Object.assign(
            new Error(`压缩包超过 ${Math.round(LIMITS.packageBytes / 1024 / 1024)}MB 上限`),
            { statusCode: 400 },
          )
        }
        zipBuffer = Buffer.concat(chunks)
      }
    } catch (err) {
      return sendError(reply, err)
    }

    if (!zipBuffer) return reply.status(400).send({ message: '缺少主题压缩包文件' })
    if (scope !== 'personal' && scope !== 'global') {
      return reply.status(400).send({ message: 'scope 必须是 personal 或 global' })
    }

    try {
      const isAdmin = scope === 'global' ? await isAdminUser(user.id) : false
      const theme = await uploadThemeZip({ userId: user.id, isAdmin, scope, zipBuffer })
      return { theme }
    } catch (err) {
      return sendError(reply, err)
    }
  })

  // 删除主题：全局仅管理员，个人仅所有者
  app.delete('/:id', { onRequest: [authenticate] }, async (req, reply) => {
    const { id } = req.params as { id: string }
    const user = (req as any).user as { id: string }
    try {
      const isAdmin = await isAdminUser(user.id)
      await deleteTheme(id, user.id, isAdmin)
      return { success: true }
    } catch (err) {
      return sendError(reply, err)
    }
  })
}
