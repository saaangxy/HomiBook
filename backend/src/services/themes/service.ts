import path from 'node:path'
import fs from 'node:fs'
import unzipper from 'unzipper'
import { prisma } from '../../app.js'
import { ensureDir, isZipDecodeError, normalizeZipPath, safeJoin } from '../../lib/uploadZip.js'
import { ASSET_MIME_TYPES, LIMITS, THEME_ID_RE } from './constants.js'
import { sanitizeThemeCss } from './css.js'
import {
  decodeBase64Asset,
  fail,
  normalizeAssetPath,
  parseMobileManifest,
  parseWebManifest,
  validateAssets,
  type MobileThemeDef,
  type WebThemeDef,
} from './validate.js'

/** 主题资源目录：uploads/themes/<id>/assets/...（只存 Web 定义引用的资源） */
const ROOT = path.join(process.cwd(), 'uploads', 'themes')

export interface ThemeItem {
  id: string
  ownerId: string | null
  scope: 'global' | 'personal'
  web?: WebThemeDef
  mobile?: MobileThemeDef
  createdAt: string
  updatedAt: string
}

interface NormalizedPackage {
  id: string
  web?: { def: WebThemeDef; css: string | null }
  mobile?: MobileThemeDef
  /** 资源文件（Web CSS 与移动端整页背景图共用 assets/ 目录） */
  assets?: Map<string, Buffer>
}

function parseJsonFile(buffer: Buffer, label: string): unknown {
  try {
    return JSON.parse(buffer.toString('utf8').replace(/^\uFEFF/, ''))
  } catch {
    fail(`${label} 不是合法的 JSON 文件`)
  }
}

function isNoiseEntry(rel: string): boolean {
  return !rel || rel.startsWith('__MACOSX/') || rel.endsWith('/.DS_Store') || rel === '.DS_Store' || rel.endsWith('/Thumbs.db')
}

/** 去掉压缩包外层唯一包裹目录（如 zip 时带了一层文件夹） */
function stripRootPrefix(files: Map<string, Buffer>): Map<string, Buffer> {
  const keys = [...files.keys()]
  if (keys.some((k) => k === 'theme.json' || k === 'mobile.json')) return files
  const firstSegs = new Set(keys.map((k) => k.split('/')[0]))
  if (firstSegs.size !== 1) return files
  const dir = [...firstSegs][0]
  if (!keys.every((k) => k.startsWith(`${dir}/`))) return files
  const out = new Map<string, Buffer>()
  for (const [k, v] of files) out.set(k.slice(dir.length + 1), v)
  return out
}

/** 把主题包文件集合（来自 zip 或结构化输入）规范化为两端独立定义 */
function normalizePackageFiles(rawFiles: Map<string, Buffer>): NormalizedPackage {
  const files = new Map<string, Buffer>()
  for (const [rel, buf] of rawFiles) {
    const normalized = normalizeZipPath(rel)
    if (isNoiseEntry(normalized)) continue
    if (normalized.includes('..') || normalized.startsWith('/')) fail(`主题包包含非法路径：${rel}`)
    files.set(normalized, buf)
  }
  const cleaned = stripRootPrefix(files)

  let total = 0
  for (const buf of cleaned.values()) total += buf.length
  if (total > LIMITS.packageBytes) {
    fail(`主题包总大小超过 ${Math.round(LIMITS.packageBytes / 1024 / 1024)}MB 上限`)
  }

  const webEntry = cleaned.get('theme.json')
  const mobileEntry = cleaned.get('mobile.json')
  const cssEntry = cleaned.get('theme.css')
  if (!webEntry && !mobileEntry) fail('主题包缺少 theme.json 或 mobile.json（至少提供一份）')

  const assetFiles = new Map<string, Buffer>()
  for (const [rel, buf] of cleaned) {
    if (rel === 'theme.json' || rel === 'mobile.json' || rel === 'theme.css') continue
    if (rel.startsWith('assets/')) {
      assetFiles.set(rel.slice('assets/'.length), buf)
    }
    // 其余文件（README.md、preview.png 等）忽略
  }

  let web: NormalizedPackage['web']
  let mobile: MobileThemeDef | undefined
  let webId: string | undefined
  let mobileId: string | undefined
  const assetNames = validateAssets(assetFiles)

  if (webEntry) {
    const parsed = parseWebManifest(parseJsonFile(webEntry, 'theme.json'))
    webId = parsed.id
    let css: string | null = null
    if (cssEntry) css = sanitizeThemeCss(cssEntry.toString('utf8'), parsed.id)
    web = {
      def: { ...parsed.def, hasCss: css !== null, assets: assetNames },
      css,
    }
  }

  if (mobileEntry) {
    const parsed = parseMobileManifest(parseJsonFile(mobileEntry, 'mobile.json'))
    mobileId = parsed.id
    mobile = parsed.def
  }

  if (web && mobile && webId !== mobileId) {
    fail(`theme.json 与 mobile.json 的 id 必须一致（当前：${webId} / ${mobileId}）`)
  }
  if (cssEntry && !webEntry) fail('包含 theme.css 时必须同时提供 theme.json')
  // 校验所有引用的素材都存在（背景图、卡片图、自定义字体、主题插槽插画/分类图标）
  const assetRefs: string[] = []
  const collectSlots = (slots: {
    homeHero?: string; emptyState?: string; headerBanner?: string
    categoryIcons?: Record<string, string>; iconSet?: Record<string, string>
    cardIllustrations?: Record<string, string>
    decorations?: Array<{ image: string }>
  } | undefined) => {
    if (!slots) return
    if (slots.homeHero) assetRefs.push(slots.homeHero)
    if (slots.emptyState) assetRefs.push(slots.emptyState)
    if (slots.headerBanner) assetRefs.push(slots.headerBanner)
    if (slots.categoryIcons) assetRefs.push(...Object.values(slots.categoryIcons))
    if (slots.iconSet) assetRefs.push(...Object.values(slots.iconSet))
    if (slots.cardIllustrations) assetRefs.push(...Object.values(slots.cardIllustrations))
    if (slots.decorations) assetRefs.push(...slots.decorations.map((d) => d.image))
  }
  if (web) collectSlots(web.def.slots)
  if (mobile) {
    const decor = mobile.decor as Record<string, unknown> | undefined
    if (typeof decor?.backgroundImage === 'string') assetRefs.push(decor.backgroundImage)
    if (typeof decor?.cardImage === 'string') assetRefs.push(decor.cardImage)
    if (mobile.fonts) {
      for (const value of Object.values(mobile.fonts)) {
        if (/\.(woff2?|ttf|otf)$/i.test(value)) assetRefs.push(value)
      }
    }
    collectSlots(mobile.slots)
  }
  for (const ref of assetRefs) {
    if (!assetNames.includes(ref)) fail(`主题引用了不存在的资源：assets/${ref}`)
  }

  const id = webId ?? mobileId
  if (!id) fail('主题包缺少主题 id')
  return { id, web, mobile, assets: assetFiles }
}

async function readZipPackage(zipBuffer: Buffer): Promise<Map<string, Buffer>> {
  if (zipBuffer.length === 0) fail('压缩包为空')
  if (zipBuffer.length > LIMITS.packageBytes) {
    fail(`压缩包超过 ${Math.round(LIMITS.packageBytes / 1024 / 1024)}MB 上限`)
  }
  let directory: Awaited<ReturnType<typeof unzipper.Open.buffer>>
  try {
    directory = await unzipper.Open.buffer(zipBuffer)
  } catch (err) {
    if (isZipDecodeError(err)) fail('压缩包无法解析或已损坏')
    throw err
  }
  const entries = directory.files
    .filter((f) => f.type === 'File')
    .map((f) => ({ entry: f, rel: normalizeZipPath(f.path) }))
    .filter(({ rel }) => !isNoiseEntry(rel))
  if (entries.length === 0) fail('压缩包内没有文件')
  if (entries.length > LIMITS.entryCount) fail(`压缩包内文件数量超过上限（最多 ${LIMITS.entryCount} 个）`)

  const files = new Map<string, Buffer>()
  let total = 0
  for (const { entry, rel } of entries) {
    const declared = entry.uncompressedSize ?? 0
    total += declared
    if (total > LIMITS.packageBytes) {
      fail(`主题包解压后超过 ${Math.round(LIMITS.packageBytes / 1024 / 1024)}MB 上限`)
    }
    const buf = await entry.buffer()
    if (buf.length > LIMITS.packageBytes) {
      fail(`主题包内文件 ${rel} 过大`)
    }
    files.set(rel, buf)
  }
  return files
}

export interface ThemeSpecWeb {
  name?: unknown
  description?: unknown
  mode?: unknown
  fontFamily?: unknown
  vars?: unknown
  css?: unknown
  assets?: unknown
  slots?: unknown
}

export interface ThemeSpecMobile {
  name?: unknown
  description?: unknown
  mode?: unknown
  colors?: unknown
  radius?: unknown
  fonts?: unknown
  cardStyle?: unknown
  fab?: unknown
  decor?: unknown
  glass?: unknown
  sidebar?: unknown
  /** 移动端素材（如 decor.backgroundImage 引用的背景图） */
  assets?: unknown
}

export interface ThemeSpecInput {
  id?: unknown
  scope?: unknown
  web?: ThemeSpecWeb
  mobile?: ThemeSpecMobile
}

/** MCP 结构化 JSON 入参 → 与 zip 相同的规范化流程 */
function normalizeSpec(spec: ThemeSpecInput): NormalizedPackage {
  if (typeof spec.id !== 'string' || !THEME_ID_RE.test(spec.id)) {
    fail('id 必须是小写字母开头的 2-32 位小写字母/数字/连字符')
  }
  if (!spec.web && !spec.mobile) fail('web 与 mobile 至少提供一份定义')
  const rawFiles = new Map<string, Buffer>()

  if (spec.web) {
    if (typeof spec.web !== 'object' || Array.isArray(spec.web)) fail('web 必须是对象')
    const themeJson = {
      id: spec.id,
      name: spec.web.name,
      description: spec.web.description,
      mode: spec.web.mode,
      fontFamily: spec.web.fontFamily,
      vars: spec.web.vars,
      slots: spec.web.slots,
    }
    rawFiles.set('theme.json', Buffer.from(JSON.stringify(themeJson), 'utf8'))
    if (spec.web.css !== undefined && spec.web.css !== null) {
      if (typeof spec.web.css !== 'string') fail('web.css 必须是字符串')
      rawFiles.set('theme.css', Buffer.from(spec.web.css, 'utf8'))
    }
    if (spec.web.assets !== undefined && spec.web.assets !== null) {
      if (!Array.isArray(spec.web.assets)) fail('web.assets 必须是数组')
      for (const item of spec.web.assets) {
        if (typeof item !== 'object' || item === null) fail('web.assets 的元素必须是 { path, contentBase64 }')
        const { path: rawPath, contentBase64 } = item as { path?: unknown; contentBase64?: unknown }
        if (typeof rawPath !== 'string' || typeof contentBase64 !== 'string') {
          fail('web.assets 的元素必须包含 path 与 contentBase64 字符串')
        }
        const rel = normalizeAssetPath(rawPath).replace(/^assets\//, '')
        rawFiles.set(`assets/${rel}`, decodeBase64Asset(contentBase64))
      }
    }
  }

  if (spec.mobile) {
    if (typeof spec.mobile !== 'object' || Array.isArray(spec.mobile)) fail('mobile 必须是对象')
    const { assets: mobileAssets, ...mobileRest } = spec.mobile
    rawFiles.set('mobile.json', Buffer.from(JSON.stringify({ ...mobileRest, id: spec.id }), 'utf8'))
    if (mobileAssets !== undefined && mobileAssets !== null) {
      if (!Array.isArray(mobileAssets)) fail('mobile.assets 必须是数组')
      for (const item of mobileAssets) {
        if (typeof item !== 'object' || item === null) fail('mobile.assets 的元素必须是 { path, contentBase64 }')
        const { path: rawPath, contentBase64 } = item as { path?: unknown; contentBase64?: unknown }
        if (typeof rawPath !== 'string' || typeof contentBase64 !== 'string') {
          fail('mobile.assets 的元素必须包含 path 与 contentBase64 字符串')
        }
        const rel = normalizeAssetPath(rawPath).replace(/^assets\//, '')
        rawFiles.set(`assets/${rel}`, decodeBase64Asset(contentBase64))
      }
    }
  }

  return normalizePackageFiles(rawFiles)
}

function serializeRow(row: {
  id: string
  ownerId: string | null
  webManifest: string | null
  mobileManifest: string | null
  createdAt: Date
  updatedAt: Date
}): ThemeItem {
  const item: ThemeItem = {
    id: row.id,
    ownerId: row.ownerId,
    scope: row.ownerId === null ? 'global' : 'personal',
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
  if (row.webManifest) {
    try {
      item.web = JSON.parse(row.webManifest) as WebThemeDef
    } catch { /* 忽略损坏的旧数据 */ }
  }
  if (row.mobileManifest) {
    try {
      item.mobile = JSON.parse(row.mobileManifest) as MobileThemeDef
    } catch { /* 忽略损坏的旧数据 */ }
  }
  return item
}

function themeDir(id: string): string {
  if (!THEME_ID_RE.test(id)) fail('主题 id 非法')
  return path.join(ROOT, id)
}

/** 写入本次上传的资源文件（同路径覆盖，未提供的旧资源保留，供 Web 与移动端共用） */
function writeAssets(id: string, assets: Map<string, Buffer>) {
  const assetsDir = path.join(themeDir(id), 'assets')
  ensureDir(assetsDir)
  for (const [rel, buf] of assets) {
    const normalized = normalizeAssetPath(rel)
    const target = safeJoin(assetsDir, normalized)
    ensureDir(path.dirname(target))
    fs.writeFileSync(target, buf)
  }
}

async function savePackage(opts: {
  userId: string
  isAdmin: boolean
  scope: 'personal' | 'global'
  pkg: NormalizedPackage
}): Promise<ThemeItem> {
  const { userId, isAdmin, scope, pkg } = opts
  if (scope !== 'personal' && scope !== 'global') fail('scope 必须是 personal 或 global')
  if (scope === 'global' && !isAdmin) {
    throw Object.assign(new Error('只有管理员可以发布全局主题'), { statusCode: 403 })
  }
  const ownerId = scope === 'global' ? null : userId
  const existing = await prisma.customTheme.findUnique({ where: { id: pkg.id } })
  if (existing) {
    if (existing.ownerId !== ownerId) {
      const message = existing.ownerId === null
        ? `主题 ID "${pkg.id}" 已被全局主题占用`
        : scope === 'global'
          ? `主题 ID "${pkg.id}" 已被其他用户的个人主题占用`
          : `主题 ID "${pkg.id}" 已被占用`
      throw Object.assign(new Error(message), { statusCode: 409 })
    }
  }

  const webManifest = pkg.web ? JSON.stringify(pkg.web.def) : undefined
  const webCss = pkg.web ? pkg.web.css : undefined
  const mobileManifest = pkg.mobile ? JSON.stringify(pkg.mobile) : undefined

  let row
  if (existing) {
    // 只替换本次提供的端定义，另一端的定义与资源保持不动
    row = await prisma.customTheme.update({
      where: { id: pkg.id },
      data: {
        ...(pkg.web ? { webManifest, webCss } : {}),
        ...(pkg.mobile ? { mobileManifest } : {}),
      },
    })
  } else {
    row = await prisma.customTheme.create({
      data: {
        id: pkg.id,
        ownerId,
        webManifest: webManifest ?? null,
        webCss: webCss ?? null,
        mobileManifest: mobileManifest ?? null,
      },
    })
  }

  if (pkg.assets && pkg.assets.size > 0) writeAssets(pkg.id, pkg.assets)
  return serializeRow(row)
}

/** 上传 zip 主题包 */
export async function uploadThemeZip(opts: {
  userId: string
  isAdmin: boolean
  scope: 'personal' | 'global'
  zipBuffer: Buffer
}): Promise<ThemeItem> {
  const files = await readZipPackage(opts.zipBuffer)
  const pkg = normalizePackageFiles(files)
  return savePackage({ ...opts, pkg })
}

/** 上传结构化主题定义（MCP 使用） */
export async function uploadThemeSpec(opts: {
  userId: string
  isAdmin: boolean
  spec: ThemeSpecInput
}): Promise<ThemeItem> {
  const scope = opts.spec.scope === 'global' ? 'global' : 'personal'
  if (scope === 'global' && !opts.isAdmin) {
    throw Object.assign(new Error('只有管理员可以发布全局主题'), { statusCode: 403 })
  }
  const pkg = normalizeSpec(opts.spec)
  return savePackage({ userId: opts.userId, isAdmin: opts.isAdmin, scope, pkg })
}

/** 列出当前用户可见的主题：全局主题 + 自己的个人主题 */
export async function listThemes(viewerId?: string): Promise<ThemeItem[]> {
  const rows = await prisma.customTheme.findMany({
    where: viewerId
      ? { OR: [{ ownerId: null }, { ownerId: viewerId }] }
      : { ownerId: null },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  return rows.map(serializeRow)
}

export async function getThemeRow(id: string) {
  if (!THEME_ID_RE.test(id)) return null
  return prisma.customTheme.findUnique({ where: { id } })
}

/** 读取 Web 定义 CSS：全局主题公开，个人主题仅所有者可读 */
export async function getThemeCss(id: string, viewerId?: string): Promise<string | null> {
  const row = await getThemeRow(id)
  if (!row || !row.webCss) return null
  if (row.ownerId !== null && row.ownerId !== viewerId) {
    throw Object.assign(new Error('无权访问该主题'), { statusCode: 403 })
  }
  return row.webCss
}

/** 解析资源文件路径（静态资源公开访问） */
export function resolveAsset(id: string, rawRel: string): { filePath: string; mime: string } | null {
  if (!THEME_ID_RE.test(id)) return null
  const rel = rawRel.replace(/\\/g, '/').replace(/^\/+/, '')
  if (!rel || rel.includes('..')) return null
  const assetsDir = path.join(ROOT, id, 'assets')
  let target: string
  try {
    target = safeJoin(assetsDir, rel)
  } catch {
    return null
  }
  const ext = path.extname(target).toLowerCase()
  const mime = ASSET_MIME_TYPES[ext]
  if (!mime) return null
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return null
  return { filePath: target, mime }
}

/** 删除主题：全局仅管理员，个人仅所有者；引用回退由前端按未知 id 处理 */
export async function deleteTheme(id: string, userId: string, isAdmin: boolean): Promise<void> {
  const row = await getThemeRow(id)
  if (!row) throw Object.assign(new Error('主题不存在'), { statusCode: 404 })
  if (row.ownerId === null) {
    if (!isAdmin) throw Object.assign(new Error('只有管理员可以删除全局主题'), { statusCode: 403 })
  } else if (row.ownerId !== userId) {
    throw Object.assign(new Error('无权删除该主题'), { statusCode: 403 })
  }
  await prisma.customTheme.delete({ where: { id } })
  fs.rmSync(themeDir(id), { recursive: true, force: true })
}
