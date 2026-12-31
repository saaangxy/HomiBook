import { fileURLToPath } from 'node:url'
import { dirname, isAbsolute, join } from 'node:path'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaMariaDb } from '@prisma/adapter-mariadb'
import { PrismaPg } from '@prisma/adapter-pg'
import type { PrismaClient as SqlitePrismaClient } from '../generated/sqlite/client.js'
import { currentActorId } from './request-context.js'
import { createAuditQuery } from './audit-extension.js'

// backend 根目录（源码 src/lib/prisma.ts 与编译产物 dist/lib/prisma.js 均向上两级即 backend/）
const backendDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

/**
 * SQLite 相对路径以 backend 根为基准解析，避免受进程 cwd 影响
 * （better-sqlite3 默认按 cwd 解析 `file:./...`，从项目根启动会连错库）。
 */
function resolveSqliteUrl(url: string): string {
  if (url.startsWith('file:')) {
    const body = url.slice('file:'.length)
    return isAbsolute(body) ? url : `file:${join(backendDir, body)}`
  }
  return isAbsolute(url) ? url : join(backendDir, url)
}

const provider = (process.env.DATABASE_PROVIDER || 'sqlite').toLowerCase()
const url = process.env.DATABASE_URL || 'file:./prisma/dev.db'

/**
 * Prisma 7 的 client 与 schema 的 datasource provider 绑定（driver adapter 必须匹配），
 * 因此按 DATABASE_PROVIDER 选择对应 provider 生成的 client（见 prisma/generate-all.mjs）。
 * 顶层 await：模块求值完成后再被各路由使用。
 */
let client: SqlitePrismaClient
switch (provider) {
  case 'mysql': {
    const { PrismaClient: MySQLPrismaClient } = await import('../generated/mysql/client.js')
    client = new MySQLPrismaClient({ adapter: new PrismaMariaDb(url) }) as unknown as SqlitePrismaClient
    break
  }
  case 'postgresql': {
    const { PrismaClient: PgPrismaClient } = await import('../generated/postgresql/client.js')
    client = new PgPrismaClient({ adapter: new PrismaPg(url) }) as unknown as SqlitePrismaClient
    break
  }
  default: {
    const { PrismaClient: SqliteClient } = await import('../generated/sqlite/client.js')
    client = new SqliteClient({
      adapter: new PrismaBetterSqlite3({ url: resolveSqliteUrl(url) }, { timestampFormat: 'unixepoch-ms' }),
    })
  }
}

/**
 * 原始 PrismaClient，不应用软删除过滤。
 *
 * ⚠️ 严禁与 prisma 在同一事务中混用——两者各自管理独立事务，不会共享。
 *   错误示例：rawPrisma.$transaction([prisma.account.delete(...)])  // prisma 不在该事务内
 *   正确做法：事务内全部用 rawPrisma 或全部用 prisma。
 *
 * ⚠️ rawPrisma.user.delete() 是物理删除，不会被转为软删除。
 *
 * 允许的使用场景：
 * 1. 账本硬删除时的级联物理删除（routes/book.ts）——需连同账户/流水一起物理删除
 * 2. 数据迁移/诊断脚本——需查询含软删除记录的全部数据
 *
 * 其他场景请使用 prisma。新增 rawPrisma 引用前请评估是否能用 prisma 替代。
 */
export const rawPrisma = client

type SoftDeleteModel = 'user' | 'account' | 'record' | 'budget' | 'recurringTransaction'

/** 为指定模型构造软删除查询扩展 */
function softDeleteQuery(model: SoftDeleteModel) {
  // user 表没有 deletedBy 字段；其余软删除模型记录删除人（从请求上下文取）
  const deletedByData = () => (model === 'user' ? {} : { deletedBy: currentActorId() ?? null })
  return {
    // findUnique 使用后置过滤（不支持在 where 中追加非唯一字段）
    async findUnique({ args, query }: any) {
      const result = await query(args)
      return result && result.deletedAt ? null : result
    },
    async findUniqueOrThrow({ args, query }: any) {
      const result = await query(args)
      if (!result || result.deletedAt) {
        const err = new Error(`No ${model} found`)
        ;(err as any).code = 'P2025'
        throw err
      }
      return result
    },
    // 其余查询在 where 中注入 deletedAt: null
    async findFirst({ args, query }: any) {
      return query({ ...args, where: { ...args.where, deletedAt: null } })
    },
    async findFirstOrThrow({ args, query }: any) {
      return query({ ...args, where: { ...args.where, deletedAt: null } })
    },
    async findMany({ args, query }: any) {
      return query({ ...args, where: { ...args.where, deletedAt: null } })
    },
    async count({ args, query }: any) {
      return query({ ...args, where: { ...args.where, deletedAt: null } })
    },
    async aggregate({ args, query }: any) {
      return query({ ...args, where: { ...args.where, deletedAt: null } })
    },
    async groupBy({ args, query }: any) {
      return query({ ...args, where: { ...args.where, deletedAt: null } })
    },
    // delete/deleteMany 转为 update 设置 deletedAt（记录删除人）
    // 走 prisma[model].update/updateMany 而非 rawPrisma：经过同层审计扩展，deletedAt 跃迁会被记为 DELETE 日志
    async delete({ args }: any): Promise<any> {
      return (prisma as any)[model].update({
        ...args,
        where: { ...args.where, deletedAt: null },
        data: { deletedAt: new Date(), ...deletedByData() },
      })
    },
    async deleteMany({ args }: any): Promise<any> {
      return (prisma as any)[model].updateMany({
        ...args,
        where: { ...args.where, deletedAt: null },
        data: { deletedAt: new Date(), ...deletedByData() },
      })
    },
  }
}

/**
 * 软删除扩展客户端（默认使用）
 *
 * - findUnique/findFirst/findMany/count/aggregate/groupBy：自动过滤 deletedAt
 * - delete/deleteMany：自动转为 update 设置 deletedAt / deletedBy（软删除，进回收站）
 * - update/updateMany/upsert：未覆盖，需手动在 where 中加 deletedAt: null
 * - include/select 关联数据：不过滤软删除（如 account.owner 可能是软删除用户），需在业务层检查
 *
 * 同时为 record / account / budget / recurringTransaction 挂 A7 操作日志扩展（createAuditQuery）：
 * 字段级 diff 写入 OperationLog，删除/恢复由 deletedAt 状态跃迁识别。
 * 回收站列表 / 恢复 / 彻底删除 / 备份导出请使用 rawPrisma。
 *
 * 全项目默认 import { prisma }。rawPrisma 仅在上方注释列出的场景使用。
 */
export const prisma = client.$extends({
  query: {
    user: softDeleteQuery('user'),
    account: { ...softDeleteQuery('account'), ...createAuditQuery('account', client) },
    record: { ...softDeleteQuery('record'), ...createAuditQuery('record', client) },
    budget: { ...softDeleteQuery('budget'), ...createAuditQuery('budget', client) },
    recurringTransaction: { ...softDeleteQuery('recurringTransaction'), ...createAuditQuery('recurringTransaction', client) },
  },
})
