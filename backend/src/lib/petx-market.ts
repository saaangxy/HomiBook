import path from 'path'
import os from 'os'
import fs from 'fs'
import crypto from 'crypto'
import { ZipArchive } from 'archiver'

/**
 * 精灵图形象市场适配层。
 *
 * 三个源的数据形态各不相同：
 *   · OpenPets  : catalog.v3 分页 JSON（含缩略图与 zip），zip 内就是 pet.json + 精灵图
 *   · Codex Pets: 只有 sitemap 页 + spritesheet.webp（名称靠页面标题），zip 走下载接口
 *   · Petdex    : 官方搜索接口 /api/pets/search（真实名称/作者/中文描述 + 精灵图地址）
 *
 * 这里统一成「8×9 / 8×11 网格精灵图 + pet.json」，再交给 petx 的安装流程落盘，
 * 前端只需要拿列表和点导入。
 */

export type MarketSourceId = 'openpets' | 'codex' | 'codex-origin' | 'petdex'

export interface MarketSource {
  id: MarketSourceId
  label: string
  /** 站点主页，前端可以放「前往市场」链接 */
  home: string
}

export const MARKET_SOURCES: MarketSource[] = [
  { id: 'openpets', label: 'OpenPets', home: 'https://openpets.dev' },
  { id: 'codex', label: 'Codex Pets', home: 'https://codexpets.net' },
  { id: 'codex-origin', label: 'Codex Pets（原站）', home: 'https://codex-pets.net' },
  { id: 'petdex', label: 'Petdex', home: 'https://petdex.dev' },
]

export interface MarketPet {
  source: MarketSourceId
  id: string
  displayName: string
  description: string
  /** 作者署名，上游没给就留空 */
  author: string
  /** 列表里的预览图（直接给前端 <img>） */
  thumbnail: string
  /** 精灵图版本：源站只给整张图集时，前端按版本裁出第一帧当缩略图 */
  spriteVersionNumber?: 1 | 2
  /** 原站详情页 */
  pageUrl: string
}

const FETCH_TIMEOUT_MS = 15000
/** 精灵图动辄 2-3MB，上游 CDN 可能很慢，下载给更长的超时 */
const DOWNLOAD_TIMEOUT_MS = 120000
const CACHE_TTL_MS = 10 * 60 * 1000
/** 一次最多能拿到的条目（分页前的安全上限），前端按页取 */
const MAX_LIST = 2000

interface CacheEntry {
  at: number
  value: unknown
}
const cache = new Map<string, CacheEntry>()

function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return Promise.resolve(hit.value as T)
  return load().then((value) => {
    cache.set(key, { at: Date.now(), value })
    return value
  })
}

/** 网络层异常转成人话：超时多半是上游被网络屏蔽，别把英文异常直接甩给用户 */
function networkError(err: unknown): Error {
  const message = err instanceof Error ? err.message : ''
  if (/abort|timeout|timed out/i.test(message)) {
    return Object.assign(new Error('上游站点连接超时（可能被网络屏蔽），换个市场来源试试'), { statusCode: 400 })
  }
  return Object.assign(new Error('上游站点连接失败，请稍后重试'), { statusCode: 400 })
}

async function fetchText(url: string): Promise<string> {
  let res: Response
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'follow',
      headers: { 'user-agent': 'HomiBook/1.0 (+https://github.com/saaangxy/HomiBook)' },
    })
  } catch (err) {
    throw networkError(err)
  }
  if (!res.ok) throw Object.assign(new Error(`请求失败（HTTP ${res.status}）`), { statusCode: 400 })
  return res.text()
}

async function fetchJson<T>(url: string): Promise<T> {
  return JSON.parse(await fetchText(url)) as T
}

async function fetchBuffer(url: string, maxBytes: number): Promise<Buffer> {
  let res: Response
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      redirect: 'follow',
      headers: { 'user-agent': 'HomiBook/1.0 (+https://github.com/saaangxy/HomiBook)' },
    })
  } catch (err) {
    throw networkError(err)
  }
  if (!res.ok) throw Object.assign(new Error(`下载失败（HTTP ${res.status}）`), { statusCode: 400 })
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    const buf = Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) throw Object.assign(new Error('资源超过体积上限'), { statusCode: 400 })
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

/** 只允许普通 slug，防止拼出越界 URL */
function safeSlug(id: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) {
    throw Object.assign(new Error('非法的形象标识'), { statusCode: 400 })
  }
  return id
}

/**
 * 缩略图：Codex / Petdex 只有整张 2-3MB 的精灵图，
 * 借它们自己站点的 Next 图片优化接口缩到 384px，列表一次 24 张也不会拖垮网络。
 */
function nextImage(site: string, src: string): string {
  return `${site}/_next/image?url=${encodeURIComponent(src)}&w=384&q=75`
}

/** 从精灵图字节里读宽高，用来判断 8×9 / 8×11 */
function readImageSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length > 24 && buffer.toString('ascii', 1, 4) === 'PNG') {
    return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
  }
  if (
    buffer.length > 30 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    const chunk = buffer.toString('ascii', 12, 16)
    if (chunk === 'VP8X') {
      return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) }
    }
    if (chunk === 'VP8 ') {
      return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff }
    }
    if (chunk === 'VP8L') {
      const bits = buffer.readUInt32LE(21)
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
  }
  return null
}

/* eslint-disable @typescript-eslint/no-explicit-any */
interface OpenPetsCatalogIndex {
  pages?: unknown
}
interface OpenPetsEntry {
  id?: unknown
  displayName?: unknown
  description?: unknown
  author?: unknown
  thumbnail?: unknown
  zip?: unknown
  category?: unknown
  subcategory?: unknown
  featured?: unknown
  spriteVersionNumber?: unknown
}

/** OpenPets v3 的搜索索引：id → searchText（含 slug/名称/描述/分类），用它做服务端匹配 */
async function openPetsSearchIndex(): Promise<Map<string, string>> {
  return cached('openpets:search', async () => {
    const index = await fetchJson<{ search?: unknown }>('https://openpets.dev/pets/catalog.v3.json')
    const searchUrl = typeof index.search === 'string' ? index.search : ''
    const map = new Map<string, string>()
    if (!searchUrl) return map
    const list = await fetchJson<{ pages?: unknown }>(searchUrl)
    const pages = Array.isArray(list.pages)
      ? list.pages.filter((url): url is string => typeof url === 'string')
      : []
    const loaded = await Promise.all(
      pages.map((url) =>
        fetchJson<{ pets?: { id?: unknown; searchText?: unknown }[] }>(url).catch(() => ({ pets: [] })),
      ),
    )
    for (const page of loaded) {
      for (const pet of page.pets ?? []) {
        if (typeof pet.id === 'string' && typeof pet.searchText === 'string') {
          map.set(pet.id, pet.searchText.toLowerCase())
        }
      }
    }
    return map
  })
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** OpenPets：分页 catalog，全量拉一次后缓存 */
async function openPetsCatalog(): Promise<OpenPetsEntry[]> {
  return cached('openpets:catalog', async () => {
    const index = await fetchJson<OpenPetsCatalogIndex>('https://openpets.dev/pets/catalog.v3.json')
    const pages = Array.isArray(index.pages) ? index.pages.filter((u): u is string => typeof u === 'string') : []
    const loadedPages = await Promise.all(
      pages.map((url) => fetchJson<{ pets?: OpenPetsEntry[] }>(url).catch(() => ({ pets: [] }))),
    )
    return loadedPages.flatMap((page) => page.pets ?? [])
  })
}

async function openPetsList(query: string): Promise<MarketPet[]> {
  const [catalog, searchIndex] = await Promise.all([openPetsCatalog(), openPetsSearchIndex()])
  const keyword = query.trim().toLowerCase()
  return catalog
    .map((entry) => {
      const id = typeof entry.id === 'string' ? entry.id : ''
      const description = typeof entry.description === 'string' ? entry.description : ''
      const category = typeof entry.category === 'string' ? entry.category : ''
      const subcategory = typeof entry.subcategory === 'string' ? entry.subcategory : ''
      return {
        source: 'openpets' as const,
        id,
        displayName: typeof entry.displayName === 'string' ? entry.displayName : '',
        description: [
          description,
          subcategory || category,
          entry.featured === true ? '精选' : '',
        ]
          .filter(Boolean)
          .join(' · '),
        author: typeof entry.author === 'string' ? entry.author.slice(0, 60) : '',
        thumbnail: typeof entry.thumbnail === 'string' ? entry.thumbnail : '',
        pageUrl: id ? `https://openpets.dev/pets/${encodeURIComponent(id)}` : MARKET_SOURCES[0].home,
      }
    })
    .filter((pet) => !!pet.id && !!pet.displayName)
    .filter((pet) => {
      if (!keyword) return true
      const searchText = searchIndex.get(pet.id)
      return (
        (searchText ? searchText.includes(keyword) : false) ||
        pet.displayName.toLowerCase().includes(keyword) ||
        pet.description.toLowerCase().includes(keyword) ||
        pet.id.toLowerCase().includes(keyword)
      )
    })
    .slice(0, MAX_LIST)
}

/** Codex Pets：codexpets.net 才有全量（/pets + /gallery，837 个），缩略图走它的 R2 */
async function codexEntries(): Promise<{ slug: string; gallery: boolean }[]> {
  return cached('codex:slugs', async () => {
    const xml = await fetchText('https://codexpets.net/sitemap.xml')
    const entries: { slug: string; gallery: boolean }[] = []
    const seen = new Set<string>()
    for (const match of xml.matchAll(/<loc>https:\/\/codexpets\.net\/(pets|gallery)\/([A-Za-z0-9._-]+)<\/loc>/g)) {
      const slug = match[2]!
      if (seen.has(slug)) continue
      seen.add(slug)
      entries.push({ slug, gallery: match[1] === 'gallery' })
    }
    return entries
  })
}

/** slug → 可读名称（guilmon → Guilmon） */
function prettyName(slug: string): string {
  return slug
    .replace(/[-_]+/g, ' ')
    .replace(/\b[a-z]/g, (char) => char.toUpperCase())
    .slice(0, 60)
}

const CODEX_R2 = 'https://pub-4976a79db284484f8d370de741d18cf9.r2.dev/codex-pets'

/**
 * codexpets.net 没有名称接口，页面的 <title> 才是真实名称（含中文）。
 * 这里按 sitemap 后台抓一遍标题做索引，落盘缓存 24h；
 * 索引没建好时先按 slug 匹配，建好后中文名也能搜到。
 */
const CODEX_INDEX_FILE = path.join(process.cwd(), 'uploads', 'petx', '.market', 'codex-index.json')
const CODEX_INDEX_TTL_MS = 24 * 60 * 60 * 1000
const CODEX_INDEX_CONCURRENCY = 8

let codexIndex: Map<string, string> | null = null
let codexIndexBuilding = false

function readCodexIndexFile(): Map<string, string> | null {
  try {
    const raw = JSON.parse(fs.readFileSync(CODEX_INDEX_FILE, 'utf8')) as {
      at?: number
      names?: Record<string, string>
    }
    if (!raw.at || Date.now() - raw.at > CODEX_INDEX_TTL_MS || !raw.names) return null
    return new Map(Object.entries(raw.names))
  } catch {
    return null
  }
}

function parseCodexTitle(html: string): string {
  const title = /<title>([^<]+)<\/title>/i.exec(html)?.[1] ?? ''
  return title.split(' Codex Pet')[0]?.trim() ?? ''
}

async function crawlCodexIndex(): Promise<void> {
  try {
    const entries = await codexEntries()
    const names = new Map<string, string>()
    let cursor = 0
    const worker = async () => {
      while (cursor < entries.length) {
        const entry = entries[cursor++]!
        try {
          const html = await fetchText(
            `https://codexpets.net/${entry.gallery ? 'gallery' : 'pets'}/${encodeURIComponent(entry.slug)}`,
          )
          const name = parseCodexTitle(html)
          if (name) names.set(entry.slug, name)
        } catch {
          /* 单个页面失败不影响索引 */
        }
      }
    }
    await Promise.all(Array.from({ length: CODEX_INDEX_CONCURRENCY }, worker))
    codexIndex = names
    try {
      fs.mkdirSync(path.dirname(CODEX_INDEX_FILE), { recursive: true })
      fs.writeFileSync(
        CODEX_INDEX_FILE,
        JSON.stringify({ at: Date.now(), names: Object.fromEntries(names) }),
      )
    } catch {
      /* 落盘失败时只保留内存索引 */
    }
  } finally {
    codexIndexBuilding = false
  }
}

/** 取 codex 名称索引；没有就后台开始抓，本次先返回已缓存的部分 */
function ensureCodexIndex(): Map<string, string> {
  if (codexIndex) return codexIndex
  const fromDisk = readCodexIndexFile()
  if (fromDisk) {
    codexIndex = fromDisk
    return fromDisk
  }
  if (!codexIndexBuilding) {
    codexIndexBuilding = true
    void crawlCodexIndex()
  }
  return new Map()
}

function codexThumb(slug: string, gallery: boolean): string {
  return gallery
    ? `${CODEX_R2}/imported/codex-pet-share/${encodeURIComponent(slug)}/spritesheet.webp`
    : `${CODEX_R2}/pets/${encodeURIComponent(slug)}/spritesheet.png`
}

async function codexList(query: string): Promise<MarketPet[]> {
  const entries = await codexEntries()
  // 名称索引在后台建（首次会慢一点），建好前先按 slug 名称展示
  const names = ensureCodexIndex()
  const keyword = query.trim().toLowerCase()
  return entries
    .map((entry) => ({
      source: 'codex' as const,
      id: entry.slug,
      displayName: names.get(entry.slug) || prettyName(entry.slug),
      description: entry.gallery ? 'Codex Pets 社区画廊形象' : 'Codex Pets 形象包',
      author: '',
      thumbnail: nextImage('https://codexpets.net', codexThumb(entry.slug, entry.gallery)),
      // 镜像站给的都是整张 8×9 图集，标成 V1 让前端裁第一帧
      spriteVersionNumber: 1 as const,
      pageUrl: `https://codexpets.net/${entry.gallery ? 'gallery' : 'pets'}/${encodeURIComponent(entry.slug)}`,
    }))
    .filter(
      (pet) =>
        !keyword ||
        pet.displayName.toLowerCase().includes(keyword) ||
        pet.id.toLowerCase().includes(keyword),
    )
    .slice(0, MAX_LIST)
}

/**
 * Codex Pets 原站（codex-pets.net）：参考插件的 codex-pets 市场就是它。
 * /api/pets 直接给 displayName / ownerName / license / 预览图，不必爬 sitemap。
 * 该域名在部分网络下解析被污染，失败时前端会提示换个来源。
 */
const CODEX_ORIGIN = 'https://codex-pets.net'
const CODEX_ORIGIN_PAGE_MAX = 50

interface CodexOriginPet {
  id?: unknown
  displayName?: unknown
  description?: unknown
  ownerName?: unknown
  ownerHandle?: unknown
  license?: unknown
  posterUrl?: unknown
  previewUrl?: unknown
}

/** 预览图只接受原站 /assets/pets/ 下的 HTTPS 地址 */
function codexOriginThumb(record: CodexOriginPet): string {
  for (const raw of [record.posterUrl, record.previewUrl]) {
    const value = text(raw, 500)
    if (!value) continue
    try {
      const url = new URL(value, `${CODEX_ORIGIN}/`)
      if (
        url.protocol === 'https:' &&
        url.hostname === 'codex-pets.net' &&
        url.pathname.startsWith('/assets/pets/')
      ) {
        return url.toString()
      }
    } catch {
      /* 非法链接直接忽略 */
    }
  }
  return ''
}

/** 原站自带 page/pageSize/q 分页，按页取 */
async function codexOriginPage(
  keyword: string,
  page: number,
  size: number,
): Promise<{ pets: MarketPet[]; total: number }> {
  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(Math.min(CODEX_ORIGIN_PAGE_MAX, Math.max(1, size))),
  })
  const q = keyword.trim()
  if (q) params.set('q', q)
  const data = await cached(`codex-origin:${params.toString()}`, () =>
    fetchJson<{ pets?: unknown; total?: unknown }>(`${CODEX_ORIGIN}/api/pets?${params.toString()}`),
  )
  const records = Array.isArray(data.pets) ? (data.pets as CodexOriginPet[]) : []
  const pets: MarketPet[] = []
  for (const record of records) {
    const id = text(record.id, 128)
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) continue
    pets.push({
      source: 'codex-origin',
      id,
      displayName: text(record.displayName, 60) || id,
      description: text(record.description, 200),
      author: text(record.ownerName, 60) || text(record.ownerHandle, 60),
      thumbnail: codexOriginThumb(record),
      pageUrl: `${CODEX_ORIGIN}/#/pets/${encodeURIComponent(id)}`,
    })
  }
  return { pets, total: typeof data.total === 'number' ? data.total : page * size }
}

/**
 * Petdex：官方搜索接口，直接返回真实名称、作者、中文描述和精灵图地址。
 * 之前抓页面只能拿到 /pets/{slug}，名称只能按 slug 猜，中文（初音 等）完全搜不到。
 */
const PETDEX_SEARCH = 'https://petdex.dev/api/pets/search'
/** 接口单页上限 50，和我们的分页上限一致 */
const PETDEX_PAGE_MAX = 50

interface PetdexRecord {
  slug?: unknown
  displayName?: unknown
  description?: unknown
  submittedBy?: unknown
  spritesheetPath?: unknown
  spriteVersionNumber?: unknown
}

/** 列表项 + 下载要用的精灵图地址（petJson 仅清单里能给） */
type PetdexEntry = MarketPet & { sheet: string; version: 1 | 2; petJson?: string }

/** 列表中见过的形象：导入时直接拿精灵图地址，不必再查一次 */
const petdexSeen = new Map<string, PetdexEntry>()

function text(value: unknown, max = 200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

/** 单条记录 → 统一的列表项；缺 slug 或精灵图直接跳过 */
function toPetdexPet(record: PetdexRecord): PetdexEntry | null {
  const id = text(record.slug, 64)
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) return null
  const sheet = text(record.spritesheetPath, 500)
  if (!sheet) return null
  const submitted = record.submittedBy as { name?: unknown } | null | undefined
  return {
    source: 'petdex',
    id,
    displayName: text(record.displayName, 60) || id,
    description: text(record.description, 200),
    author: text(submitted?.name, 60),
    thumbnail: nextImage('https://petdex.dev', sheet),
    pageUrl: `https://petdex.dev/pets/${encodeURIComponent(id)}`,
    spriteVersionNumber: record.spriteVersionNumber === 2 ? 2 : 1,
    sheet,
    version: record.spriteVersionNumber === 2 ? 2 : 1,
  }
}
/** 调一次搜索接口：cursor 是 offset，返回本页记录与总量 */
async function petdexQuery(
  keyword: string,
  cursor: number,
  limit: number,
): Promise<{ records: PetdexRecord[]; total: number }> {
  const params = new URLSearchParams({
    cursor: String(Math.max(0, cursor)),
    limit: String(Math.min(PETDEX_PAGE_MAX, Math.max(1, limit))),
    sort: 'alpha',
    includeMeta: '1',
  })
  const q = keyword.trim()
  if (q) params.set('q', q)
  return cached(`petdex:${q}:${params.toString()}`, async () => {
    const data = await fetchJson<{ pets?: unknown; total?: unknown }>(`${PETDEX_SEARCH}?${params.toString()}`)
    const records = Array.isArray(data.pets) ? (data.pets as PetdexRecord[]) : []
    const total = typeof data.total === 'number' ? data.total : cursor + records.length
    return { records, total }
  })
}

/** 市场列表：远端分页，页码 → cursor */
async function petdexPage(keyword: string, page: number, size: number): Promise<{ pets: MarketPet[]; total: number }> {
  const limit = Math.min(PETDEX_PAGE_MAX, size)
  const { records, total } = await petdexQuery(keyword, (page - 1) * limit, limit)
  const pets: MarketPet[] = []
  for (const record of records) {
    const pet = toPetdexPet(record)
    if (!pet) continue
    petdexSeen.set(pet.id, pet)
    pets.push({
      source: pet.source,
      id: pet.id,
      displayName: pet.displayName,
      description: pet.description,
      author: pet.author,
      thumbnail: pet.thumbnail,
      pageUrl: pet.pageUrl,
      spriteVersionNumber: pet.version,
    })
  }
  return { pets, total }
}

/**
 * Petdex 素材清单：slug → 精灵图/版本/名称/作者。
 * 搜索接口搜不到 slug（标题里没这个词）时用它定位，导入不必依赖用户刚浏览过。
 */
const PETDEX_MANIFEST = 'https://petdex.dev/api/manifest/v2'

async function petdexManifest(): Promise<Map<string, PetdexEntry>> {
  return cached('petdex:manifest', async () => {
    const data = await fetchJson<{ assetBase?: unknown; pets?: unknown }>(PETDEX_MANIFEST)
    const base = typeof data.assetBase === 'string' ? data.assetBase.replace(/\/+$/, '') : ''
    const url = (value: unknown) => {
      const path = text(value, 300)
      return path ? (base ? `${base}/${path}` : path) : ''
    }
    const map = new Map<string, PetdexEntry>()
    if (!Array.isArray(data.pets)) return map
    for (const row of data.pets) {
      if (!Array.isArray(row)) continue
      const [slug, displayName, , author, sheet, petJson, , version] = row as unknown[]
      const id = text(slug, 64)
      const image = url(sheet)
      if (!id || !image) continue
      map.set(id, {
        source: 'petdex',
        id,
        displayName: text(displayName, 60) || id,
        description: '',
        author: text(author, 60),
        thumbnail: image,
        pageUrl: `https://petdex.dev/pets/${encodeURIComponent(id)}`,
        sheet: image,
        version: version === 2 ? 2 : 1,
        petJson: url(petJson) || undefined,
      })
    }
    return map
  })
}

/** 导入前找回单条记录：优先用列表缓存，其次查清单（含已下架的搜索索引），最后按 slug 搜一次 */
async function petdexLookup(slug: string): Promise<PetdexEntry | null> {
  const hit = petdexSeen.get(slug) ?? (await petdexManifest()).get(slug)
  if (hit) {
    petdexSeen.set(slug, hit)
    return hit
  }
  const { records } = await petdexQuery(slug, 0, PETDEX_PAGE_MAX)
  const found = records.map(toPetdexPet).find((pet): pet is PetdexEntry => pet?.id === slug) ?? null
  if (found) petdexSeen.set(found.id, found)
  return found
}

export function isMarketSourceId(value: unknown): value is MarketSourceId {
  return value === 'openpets' || value === 'codex' || value === 'codex-origin' || value === 'petdex'
}

export async function listMarketPets(
  source: MarketSourceId,
  query: string,
  page = 1,
  pageSize = 24,
): Promise<{ pets: MarketPet[]; total: number; page: number; pageSize: number }> {
  const size = Math.min(60, Math.max(1, Math.floor(pageSize) || 24))
  const wanted = Math.max(1, Math.floor(page) || 1)
  // Petdex / Codex 原站自带分页，直接按页取，不必先拉全量
  if (source === 'petdex') {
    const { pets, total } = await petdexPage(query, wanted, size)
    return { pets, total, page: wanted, pageSize: size }
  }
  if (source === 'codex-origin') {
    const { pets, total } = await codexOriginPage(query, wanted, size)
    return { pets, total, page: wanted, pageSize: size }
  }
  const all = source === 'openpets' ? await openPetsList(query) : await codexList(query)
  const pages = Math.max(1, Math.ceil(all.length / size))
  const current = Math.min(pages, wanted)
  return {
    pets: all.slice((current - 1) * size, current * size),
    total: all.length,
    page: current,
    pageSize: size,
  }
}

/** 把 pet.json + 精灵图打成临时 zip，复用 petx 现成的校验/安装流程 */
function zipToTemp(pet: unknown, sheetName: string, sheet: Buffer): Promise<string> {
  const file = path.join(os.tmpdir(), `homibook-petx-${crypto.randomUUID()}.zip`)
  return new Promise((resolve, reject) => {
    const output = fs.createWriteStream(file)
    const archive = new ZipArchive({ zlib: { level: 6 } })
    output.on('close', () => resolve(file))
    output.on('error', reject)
    archive.on('error', reject)
    archive.pipe(output)
    archive.append(JSON.stringify(pet, null, 2), { name: 'pet.json' })
    archive.append(sheet, { name: sheetName })
    void archive.finalize()
  })
}

/** 上游直接给 zip 时落成临时文件 */
function writeTempZip(buffer: Buffer): string {
  const file = path.join(os.tmpdir(), `homibook-petx-${crypto.randomUUID()}.zip`)
  fs.writeFileSync(file, buffer)
  return file
}

/**
 * 下载远程形象包到临时 zip。
 * 调用方负责在用完后删除文件（见返回的 cleanup）。
 */
export async function downloadMarketPack(
  source: MarketSourceId,
  rawId: string,
): Promise<{ zipPath: string; cleanup: () => void }> {
  const id = safeSlug(rawId)
  const cleanup = (file: string) => () => {
    try {
      if (fs.existsSync(file)) fs.rmSync(file, { force: true })
    } catch {
      /* 临时文件清理失败不影响主流程 */
    }
  }

  if (source === 'openpets') {
    const catalog = await openPetsCatalog()
    // 页面/命令里的 slug 可能带或不带 -openpets 后缀，两种都匹配
    const entry =
      catalog.find((item) => item.id === id) ??
      catalog.find((item) => item.id === `${id}-openpets`) ??
      (id.endsWith('-openpets')
        ? catalog.find((item) => item.id === id.slice(0, -'-openpets'.length))
        : undefined)
    if (!entry || typeof entry.zip !== 'string') {
      throw Object.assign(new Error('该形象不在市场列表里'), { statusCode: 400 })
    }
    const buffer = await fetchBuffer(entry.zip, 12 * 1024 * 1024)
    const file = writeTempZip(buffer)
    return { zipPath: file, cleanup: cleanup(file) }
  }

  if (source === 'codex-origin') {
    // 原站下载接口直接返回 zip（参考插件的 codex-pets fetch 同样只走这一条）
    const buffer = await fetchBuffer(
      `${CODEX_ORIGIN}/api/pets/${encodeURIComponent(id)}/download`,
      12 * 1024 * 1024,
    )
    if (buffer.length < 4 || buffer.toString('ascii', 0, 2) !== 'PK') {
      throw Object.assign(new Error('这个形象暂时无法下载'), { statusCode: 400 })
    }
    const file = writeTempZip(buffer)
    return { zipPath: file, cleanup: cleanup(file) }
  }

  if (source === 'codex') {
    // codexpets.net 提供直接下载 zip（/pets 与 /gallery 两套路由，试到哪个用哪个）
    const urls = [
      `https://codexpets.net/api/pets/${encodeURIComponent(id)}/download`,
      `https://codexpets.net/api/gallery-pets/${encodeURIComponent(id)}/download`,
    ]
    let zip: Buffer | null = null
    let lastError: unknown = null
    for (const url of urls) {
      try {
        const buffer = await fetchBuffer(url, 12 * 1024 * 1024)
        if (buffer.length > 4 && buffer.toString('ascii', 0, 2) === 'PK') {
          zip = buffer
          break
        }
        lastError = new Error('下载到的不是 zip 压缩包')
      } catch (err) {
        lastError = err
      }
    }
    if (!zip) {
      throw Object.assign(
        new Error(lastError instanceof Error ? lastError.message : '这个形象暂时无法下载'),
        { statusCode: 400 },
      )
    }
    const file = writeTempZip(zip)
    return { zipPath: file, cleanup: cleanup(file) }
  }

  // Petdex：搜索接口给了精灵图地址，按真实尺寸补一份 pet.json（上游 zip 里常缺 spriteVersionNumber）
  const pet = await petdexLookup(id)
  if (!pet) throw Object.assign(new Error('这个形象已下架或名称对不上'), { statusCode: 400 })
  const sheet = await fetchBuffer(pet.sheet, 12 * 1024 * 1024)
  const size = readImageSize(sheet)
  if (!size) throw Object.assign(new Error('下载到的桌宠图片无法识别'), { statusCode: 400 })
  // 清单里还有官方 pet.json（描述/动作覆盖），拿不到就只用列表信息
  let upstream: Record<string, unknown> = {}
  if (pet.petJson) {
    try {
      upstream = await fetchJson<Record<string, unknown>>(pet.petJson)
    } catch {
      upstream = {}
    }
  }
  const ext = /\.png$/i.test(pet.sheet) ? 'png' : 'webp'
  const sheetName = `spritesheet.${ext}`
  const zipPath = await zipToTemp(
    {
      ...upstream,
      id: pet.id,
      displayName: pet.displayName || text(upstream.displayName, 60) || pet.id,
      description: pet.description || text(upstream.description, 200),
      author: pet.author || text(upstream.author, 60),
      spritesheetPath: sheetName,
      spriteVersionNumber: size.height >= 2200 ? 2 : 1,
      sourceUrl: pet.pageUrl,
    },
    sheetName,
    sheet,
  )
  return { zipPath, cleanup: cleanup(zipPath) }
}
