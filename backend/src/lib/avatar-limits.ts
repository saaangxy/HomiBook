import fs from 'fs'
import path from 'path'
import { listUserPacks } from './petx-packs.js'

/** 默认每个账号最多保留/上传的形象数量（Live2D 模型与桌宠形象包共用） */
const DEFAULT_MAX_AVATAR_PROFILES = 100

function readAvatarLimit(): number {
  const parsed = Number(process.env.MAX_AVATAR_PROFILES)
  if (Number.isFinite(parsed) && parsed >= 1) return Math.floor(parsed)
  return DEFAULT_MAX_AVATAR_PROFILES
}

/** 每个账号最多可拥有的 AI 形象数量；可通过环境变量 MAX_AVATAR_PROFILES 配置 */
export const MAX_AVATAR_PROFILES = readAvatarLimit()

/** 已上传的 Live2D 模型数量（只看当前账号目录下有效的模型文件夹） */
export function countUploadedModels(userId: string): number {
  const root = path.join(process.cwd(), 'uploads', 'live2d', userId)
  if (!fs.existsSync(root)) return 0
  try {
    return fs
      .readdirSync(root, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          !entry.name.startsWith('.') &&
          fs.existsSync(path.join(root, entry.name, 'meta.json')),
      ).length
  } catch {
    return 0
  }
}

/** 账号已上传的全部形象数量：Live2D 模型 + 桌宠形象包 */
export function countUploadedAvatars(userId: string): number {
  return countUploadedModels(userId) + listUserPacks(userId).length
}

export function avatarLimitMessage(): string {
  return `形象数量已达上限（${MAX_AVATAR_PROFILES} 个），请先删除不用的形象后再试`
}

/** 达到账号形象上限时抛出 400 错误，用于上传/导入入口的前置校验 */
export function assertAvatarLimit(userId: string): void {
  if (countUploadedAvatars(userId) >= MAX_AVATAR_PROFILES) {
    throw Object.assign(new Error(avatarLimitMessage()), { statusCode: 400 })
  }
}
