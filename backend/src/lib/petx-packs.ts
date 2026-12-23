import path from 'path'
import fs from 'fs'
import { isSafeSegment } from './uploadZip.js'
import { dateTimeKey } from './date-time.js'

/**
 * PetX 形象包（Codex pet 精灵图）的存储约定。
 *
 * 目录结构：
 *   uploads/petx/{userId}/{packId}/pet.json     包声明（随上传带入）
 *   uploads/petx/{userId}/{packId}/spritesheet.webp
 *   uploads/petx/{userId}/{packId}/meta.json    服务端归一化后的元数据（列表/校验用）
 *
 * 内置包随前端发布（frontend/public/pets），后端只做 id 形状校验，不查磁盘。
 */

export const PETX_ROOT = path.join(process.cwd(), 'uploads', 'petx')

/** 精灵图动作行：与 @petx 的默认动作表一致 */
export const PETX_ACTIONS = [
  'idle', 'runningRight', 'runningLeft', 'waving', 'jumping', 'failed', 'waiting', 'running', 'review',
] as const
export type PetxAction = (typeof PETX_ACTIONS)[number]

export const BUILTIN_PACK_PREFIX = 'builtin:'

export interface PetxAnimSpec {
  row: number
  frames: number
}

export interface PetxPackMeta {
  id: string
  displayName: string
  description: string
  /** 1 = 8 列 × 9 行；2 = 8 列 × 11 行（第 9-10 行为 16 向视线） */
  spriteVersionNumber: 1 | 2
  /** 精灵图在包目录内的相对路径 */
  spritesheet: string
  /** 覆盖默认动作表（换行/换帧数）；缺省用 @petx 默认值 */
  animations?: Record<string, PetxAnimSpec>
  author?: string
  tags?: string[]
  /** 包体积（字节） */
  size: number
  createdAt: string
}

export function isBuiltinPackId(value: string | null | undefined): boolean {
  return !!value && value.startsWith(BUILTIN_PACK_PREFIX)
}

export function petxUserRoot(userId: string): string {
  if (!isSafeSegment(userId)) throw Object.assign(new Error('非法用户标识'), { statusCode: 400 })
  return path.join(PETX_ROOT, userId)
}

export function packDir(userId: string, packId: string): string {
  if (!isSafeSegment(packId)) throw Object.assign(new Error('非法的形象包标识'), { statusCode: 400 })
  return path.join(petxUserRoot(userId), packId)
}

/** 只接受包目录内的普通相对路径 */
export function sanitizePackFile(value: unknown): string {
  if (typeof value !== 'string') return ''
  const rel = value.replace(/\\/g, '/').replace(/^\.?\//, '')
  if (!rel || rel.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(rel)) return ''
  return rel
}

/** 动作表：行号 0-10、帧数 1-12，未知动作名忽略 */
export function sanitizeAnimations(value: unknown): Record<string, PetxAnimSpec> | undefined {
  if (!value || typeof value !== 'object') return undefined
  const out: Record<string, PetxAnimSpec> = {}
  for (const action of PETX_ACTIONS) {
    const raw = (value as Record<string, unknown>)[action]
    if (!raw || typeof raw !== 'object') continue
    const spec = raw as { row?: unknown; frames?: unknown }
    const row = Number(spec.row)
    const frames = Number(spec.frames)
    if (!Number.isInteger(row) || row < 0 || row > 10) continue
    if (!Number.isInteger(frames) || frames < 1 || frames > 12) continue
    out[action] = { row, frames }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function readPackMeta(userId: string, packId: string): PetxPackMeta | null {
  if (!isSafeSegment(packId)) return null
  try {
    const raw = fs.readFileSync(path.join(packDir(userId, packId), 'meta.json'), 'utf8')
    const meta = JSON.parse(raw) as Partial<PetxPackMeta>
    if (!meta.id || !meta.spritesheet) return null
    return {
      id: meta.id,
      displayName: meta.displayName || meta.id,
      description: meta.description || '',
      spriteVersionNumber: meta.spriteVersionNumber === 2 ? 2 : 1,
      spritesheet: sanitizePackFile(meta.spritesheet),
      animations: sanitizeAnimations(meta.animations),
      author: typeof meta.author === 'string' ? meta.author.slice(0, 40) : '',
      tags: Array.isArray(meta.tags)
        ? meta.tags.filter((t): t is string => typeof t === 'string').slice(0, 8)
        : undefined,
      size: Number(meta.size) || 0,
      createdAt: meta.createdAt || dateTimeKey(new Date(0)),
    }
  } catch {
    return null
  }
}

export function listUserPacks(userId: string): PetxPackMeta[] {
  const root = petxUserRoot(userId)
  if (!fs.existsSync(root)) return []
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => readPackMeta(userId, d.name))
    .filter((m): m is PetxPackMeta => !!m)
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
}

/** 静态资源地址（无 Authorization 头，依赖不可猜测的 userId + packId） */
export function packAssetUrl(userId: string, packId: string, rel: string): string {
  const safeRel = rel.split('/').map(encodeURIComponent).join('/')
  return `/api/petx/assets/${encodeURIComponent(userId)}/${encodeURIComponent(packId)}/${safeRel}`
}
