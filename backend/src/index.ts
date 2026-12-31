// 必须最先导入：加载 backend/.env，确保 lib/prisma.ts 在模块加载时能看到 DATABASE_PROVIDER
import './load-env.js'
import { buildApp } from './app.js'
import { authRoutes } from './routes/auth.js'
import { adminRoutes } from './routes/admin.js'
import { bookRoutes } from './routes/book.js'
import { accountRoutes } from './routes/account.js'
import { recordRoutes } from './routes/record.js'
import { settingsRoutes } from './routes/settings.js'
import { holidayRoutes } from './routes/holiday.js'
import { budgetRoutes } from './routes/budget.js'
import { recurringRoutes } from './routes/recurring.js'
import { taskRoutes } from './routes/tasks.js'
import { apiKeyRoutes } from './routes/apikey.js'
import { importExportRoutes } from './routes/import-export.js'
import { smsRoutes } from './routes/sms.js'
import { backupRoutes } from './routes/backup.js'
import { chatRoutes } from './routes/chat.js'
import { aiConfigRoutes } from './routes/ai-config.js'
import { live2dRoutes } from './routes/live2d.js'
import { petxRoutes } from './routes/petx.js'
import { mcpRoutes } from './routes/mcp.js'
import { themeRoutes } from './routes/themes.js'
import { voiceRoutes } from './routes/voice.js'
import { trashRoutes } from './routes/trash.js'
import { operationLogRoutes } from './routes/operation-log.js'
import { restoreServerRecognizerState } from './services/voice/sensevoice.js'
import { restoreTinyAsrState } from './services/voice/tinyasr.js'
import { attachVoiceStream } from './routes/voice-stream.js'
import { seedDefaults } from './seed.js'
import { startScheduler } from './services/scheduler.js'
import { APP_VERSION } from './version.js'
import { checkLatestRelease } from './services/github-release.js'

/** 启动时打印数据库信息（隐藏连接串中的凭据） */
function printDatabaseInfo() {
  const provider = (process.env.DATABASE_PROVIDER || 'sqlite').toLowerCase()
  const url = process.env.DATABASE_URL || ''
  // 隐藏 URL 中的用户名密码（如 mysql://user:pass@host → mysql://***@host）
  const sanitized = url.replace(/(\/\/)[^@/]+(?=@)/, '$1***')
  console.log(`[homibook] 数据库类型: ${provider}`)
  if (sanitized) console.log(`[homibook] 数据库连接: ${sanitized}`)
}

async function main() {
  const app = await buildApp()

  printDatabaseInfo()

  // 初始化默认数据
  await seedDefaults()

  // 恢复服务器语音模型上次的加载/卸载状态（按 active.json 单活恢复：SenseVoice 或 TinyASR 语言包）
  await restoreServerRecognizerState()
  await restoreTinyAsrState()

  // 注册路由
  app.register(authRoutes, { prefix: '/api/auth' })
  app.register(adminRoutes, { prefix: '/api/admin' })
  app.register(bookRoutes, { prefix: '/api/books' })
  app.register(accountRoutes, { prefix: '/api/accounts' })
  app.register(recordRoutes, { prefix: '/api/records' })
  app.register(settingsRoutes, { prefix: '/api/settings' })
  app.register(holidayRoutes, { prefix: '/api/holidays' })
  app.register(budgetRoutes, { prefix: '/api/budgets' })
  app.register(recurringRoutes, { prefix: '/api/recurring' })
  app.register(taskRoutes, { prefix: '/api/admin/tasks' })
  app.register(apiKeyRoutes, { prefix: '/api/apikeys' })
  app.register(importExportRoutes, { prefix: '/api/records' })
  app.register(smsRoutes, { prefix: '/api/sms' })
  app.register(backupRoutes, { prefix: '/api/settings/backup' })
  app.register(chatRoutes, { prefix: '/api/chat' })
  // AI 配置类接口（供应商配置 / 助手偏好 / 记忆 / 供应商探测）与对话共用 /api/chat 前缀
  app.register(aiConfigRoutes, { prefix: '/api/chat' })
  // AI 桌宠模型：各账号隔离的上传 / 列表 / 删除与静态资源
  app.register(live2dRoutes, { prefix: '/api/live2d' })
  // PetX 形象包（精灵图宠物）：上传 / 链接导入 / 市场列表 / 静态资源
  app.register(petxRoutes, { prefix: '/api/petx' })
  // MCP 服务（Streamable HTTP），供外部 AI 客户端接入
  app.register(mcpRoutes, { prefix: '/api/mcp' })
  // 自定义主题：列表/上传/删除/资源/编写指南
  app.register(themeRoutes, { prefix: '/api/themes' })
  // 语音记账：云 ASR 配置、服务器/本地离线模型管理、语音转写（cloud/server）
  app.register(voiceRoutes, { prefix: '/api/voice' })
  // A6 回收站：软删除条目的列表 / 恢复（含连带恢复确认）/ 彻底删除 / 清空
  app.register(trashRoutes, { prefix: '/api/trash' })
  // A7 操作日志：字段级变更日志列表（批次归组、筛选）与批次明细
  app.register(operationLogRoutes, { prefix: '/api/operation-logs' })
  // 服务端 TinyASR 流式识别 WebSocket（/api/voice/stream，挂在同一 HTTP server 的 upgrade 上）
  attachVoiceStream(app)

  // 启动固定收支调度器
  startScheduler()

  // 健康检查
  app.get('/health', async () => ({ status: 'ok' }))

  // 版本信息
  app.get('/api/version', async () => ({ version: APP_VERSION }))

  // 最新版本:比对 GitHub Release 判断是否有更新(两端「关于」的检查更新按钮共用)。
  // 网络不通/无 Release 不返回错误码,而是把原因放在 error 字段,交给界面提示
  app.get('/api/version/latest', async () => checkLatestRelease())

  // 启动（端口可通过环境变量 PORT 配置，默认 3002）
  const PORT = Number(process.env.PORT) || 3002
  try {
    await app.listen({ port: PORT, host: '0.0.0.0' })
    console.log(`Server running at http://localhost:${PORT}`)
  } catch (err) {
    app.log.error(err)
    process.exit(1)
  }
}

main()