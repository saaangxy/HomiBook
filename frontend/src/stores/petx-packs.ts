import { useEffect, useState } from 'react'
import { useAuthStore } from './auth'
import { petxApi, type PetxPackRow } from '@/api/petx'

/**
 * PetX 形象包清单：内置包（随前端发布在 public/pets）+ 当前账号上传/导入的包。
 * 内置包不走接口（清单是静态 JSON），与 Live2D 内置模型同一套思路。
 */

export const BUILTIN_PACK_PREFIX = 'builtin:'
/** 内置形象资源版本号：更换内置形象图片后递增，规避浏览器/客户端图片缓存 */
export const BUILTIN_PET_ASSET_VERSION = '2'
const MANIFEST_URL = `/pets/pets.json?v=${BUILTIN_PET_ASSET_VERSION}`

export interface PetxPack {
  /** builtin:xxx 或上传包的 uuid */
  id: string
  displayName: string
  description: string
  spriteVersionNumber: 1 | 2
  /** 精灵图在包目录内的相对路径（随配置存到服务端） */
  entry: string
  /** 精灵图完整地址 */
  url: string
  /** 缩略图地址（有则优先展示） */
  previewUrl?: string
  animations?: Record<string, { row: number; frames: number }>
  author?: string
  tags?: string[]
  source: 'builtin' | 'uploaded'
}

interface BuiltinPetItem {
  id?: unknown
  displayName?: unknown
  description?: unknown
  spritesheet?: unknown
  preview?: unknown
  spriteVersionNumber?: unknown
  author?: unknown
  tags?: unknown
}

function sanitizeId(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value) ? value : ''
}

/** 内置包内相对路径只允许安全字符 */
function sanitizeRel(value: unknown): string {
  if (typeof value !== 'string') return ''
  const rel = value.replace(/\\/g, '/').replace(/^\.?\//, '')
  if (!rel || rel.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(rel)) return ''
  return rel
}

export function isBuiltinPackId(id: string | null | undefined): boolean {
  return !!id && id.startsWith(BUILTIN_PACK_PREFIX)
}

async function fetchBuiltinPacks(): Promise<PetxPack[]> {
  try {
    const res = await fetch(MANIFEST_URL, { cache: 'no-cache' })
    if (!res.ok) return []
    const raw = (await res.json()) as unknown
    if (!Array.isArray(raw)) return []
    const out: PetxPack[] = []
    for (const item of raw as BuiltinPetItem[]) {
      const slug = sanitizeId(item?.id)
      const spritesheet = sanitizeRel(item?.spritesheet)
      if (!slug || !spritesheet) continue
      const preview = sanitizeRel(item?.preview)
      out.push({
        id: `${BUILTIN_PACK_PREFIX}${slug}`,
        displayName: typeof item.displayName === 'string' && item.displayName ? item.displayName.slice(0, 60) : slug,
        description: typeof item.description === 'string' ? item.description.slice(0, 200) : '',
        spriteVersionNumber: Number(item.spriteVersionNumber) === 2 ? 2 : 1,
        entry: spritesheet,
        url: `/pets/${spritesheet}?v=${BUILTIN_PET_ASSET_VERSION}`,
        previewUrl: preview ? `/pets/${preview}?v=${BUILTIN_PET_ASSET_VERSION}` : undefined,
        author: typeof item.author === 'string' ? item.author.slice(0, 40) : '',
        tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string').slice(0, 8) : undefined,
        source: 'builtin',
      })
    }
    return out
  } catch {
    return []
  }
}

function toPack(row: PetxPackRow, userId: string): PetxPack {
  return {
    id: row.id,
    displayName: row.displayName,
    description: row.description,
    spriteVersionNumber: row.spriteVersionNumber,
    entry: row.spritesheet,
    url: petxApi.assetUrl(userId, row.id, row.spritesheet),
    animations: row.animations,
    author: row.author,
    tags: row.tags,
    source: 'uploaded',
  }
}

interface PacksCache {
  userId: string
  packs: PetxPack[]
}

/** 缓存必须按账号隔离：切换账号后不能把上一个账号的上传包展示给下一个账号 */
let cache: PacksCache | null = null
let inflight: { userId: string; promise: Promise<PetxPack[]> } | null = null
let generation = 0

/** 换包/上传/删除后让缓存失效 */
export function invalidatePetxPacks() {
  cache = null
  generation += 1
}

function currentAuthUserId(): string {
  return useAuthStore.getState().user?.id ?? ''
}

/** 拉取全部形象包（内置 + 当前账号） */
export function loadPetxPacks(force = false): Promise<PetxPack[]> {
  const userId = currentAuthUserId()
  if (!force && cache && cache.userId === userId) return Promise.resolve(cache.packs)
  if (!force && inflight && inflight.userId === userId) return inflight.promise
  const gen = force ? ++generation : generation
  const promise = (async () => {
    const builtin = await fetchBuiltinPacks()
    let uploaded: PetxPack[] = []
    if (userId) {
      try {
        const res = await petxApi.list()
        uploaded = res.packs.map((row) => toPack(row, userId))
      } catch {
        /* 接口不可用时仍可使用内置包 */
      }
    }
    const packs = [...builtin, ...uploaded]
    // 账号已切换或期间发生过强制失效时，不把旧结果写入缓存
    if (gen === generation && currentAuthUserId() === userId) {
      cache = { userId, packs }
    }
    return packs
  })().finally(() => {
    if (inflight?.promise === promise) inflight = null
  })
  inflight = { userId, promise }
  return promise
}

/** 按 id 取单个包（未加载时先返回 null，加载完成后自动刷新） */
export function usePetxPack(packId: string | null): PetxPack | null {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const uid = userId ?? ''
  const [result, setResult] = useState<{ userId: string; packs: PetxPack[] }>(() => ({
    userId: uid,
    packs: cache && cache.userId === uid ? cache.packs : [],
  }))

  useEffect(() => {
    if (!packId) return
    let alive = true
    void loadPetxPacks().then((list) => {
      if (alive) setResult({ userId: uid, packs: list })
    })
    return () => {
      alive = false
    }
  }, [packId, uid])

  if (!packId) return null
  const packs = result.userId === uid ? result.packs : []
  return packs.find((p) => p.id === packId) ?? null
}

/** 形象工作室用：完整列表 + 刷新 */
export function usePetxPacks(): { packs: PetxPack[]; reload: () => Promise<void> } {
  const userId = useAuthStore((s) => s.user?.id ?? null)
  const uid = userId ?? ''
  const [result, setResult] = useState<{ userId: string; packs: PetxPack[] }>(() => ({
    userId: uid,
    packs: cache && cache.userId === uid ? cache.packs : [],
  }))

  useEffect(() => {
    let alive = true
    void loadPetxPacks().then((list) => {
      if (alive) setResult({ userId: uid, packs: list })
    })
    return () => {
      alive = false
    }
  }, [uid])

  return {
    packs: result.userId === uid ? result.packs : [],
    reload: async () => {
      invalidatePetxPacks()
      const list = await loadPetxPacks(true)
      setResult({ userId: uid, packs: list })
    },
  }
}
