import { currentActorId } from '../lib/request-context.js'

export type SoftDeleteModel = 'record' | 'budget' | 'recurringTransaction'

/**
 * 构造软删除 updateMany 参数（A6 回收站）。
 * 统一走 updateMany 而非 delete：可在事务内与其它操作同批执行，且经过操作日志扩展识别为 DELETE。
 */
export function softDeleteUpdate(model: SoftDeleteModel, where: Record<string, unknown>) {
  return {
    where: { ...where, deletedAt: null },
    data: { deletedAt: new Date(), deletedBy: currentActorId() ?? null },
  } as { where: any; data: any }
}

export async function softDeleteMany(client: any, model: SoftDeleteModel, where: Record<string, unknown>) {
  return client[model].updateMany(softDeleteUpdate(model, where))
}
