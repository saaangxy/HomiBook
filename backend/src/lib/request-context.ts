import { AsyncLocalStorage } from 'node:async_hooks'

export type RequestSource = 'WEB' | 'APP' | 'AI' | 'IMPORT' | 'AUTO' | 'SMS'

export interface RequestContext {
  /** 操作人（用户 id） */
  actorId?: string
  /** 操作人名称快照（邮箱/昵称） */
  actorName?: string
  /** 操作来源：Web / App / AI / 导入 / 自动记账 / 短信记账 */
  source?: RequestSource
  /** 批量操作批次标识（导入、合并、批量编辑/删除/恢复等） */
  batchId?: string
}

const storage = new AsyncLocalStorage<RequestContext>()

export function getRequestContext(): RequestContext | undefined {
  return storage.getStore()
}

/** 在指定上下文中执行（回调内部的所有 Prisma 写操作都会带上该上下文） */
export function runWithContext<T>(ctx: RequestContext, fn: () => T): T {
  return storage.run({ ...ctx }, fn)
}

/** 修改当前请求上下文（无上下文时静默忽略） */
export function patchRequestContext(patch: Partial<RequestContext>): void {
  const store = storage.getStore()
  if (store) Object.assign(store, patch)
}

export function currentActorId(): string | undefined {
  return storage.getStore()?.actorId
}

export function currentSource(): RequestSource {
  return storage.getStore()?.source ?? 'WEB'
}

export function currentBatchId(): string | undefined {
  return storage.getStore()?.batchId
}

/**
 * 在当前请求上下文内临时覆盖来源/批次执行（用于 AI 工具、导入确认、自动记账、短信记账等）。
 * 会继承当前 actorId，并恢复原批次。
 */
export function runWithSource<T>(source: RequestSource, fn: () => T, batchId?: string): T {
  const base = storage.getStore() ?? {}
  return storage.run({ ...base, source, batchId: batchId ?? base.batchId }, fn)
}
