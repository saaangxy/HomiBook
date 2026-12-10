import type { Live2DModelInfo, Live2DVersion } from '@/api/live2d'

/**
 * 内置模型：随前端一起发布，所有账号可选，不需要上传。
 * 清单放在 public/live2d/models/models.json，模型文件按 entry 相对该目录解析。
 */

export const BUILTIN_MODEL_PREFIX = 'builtin:'
const MANIFEST_URL = '/live2d/models/models.json'

interface BuiltinManifestItem {
  id?: unknown
  name?: unknown
  version?: unknown
  entry?: unknown
  variants?: unknown
}

/** 只允许普通的相对路径，避免清单被改成 ../ 之类的越界路径 */
function sanitizeEntry(value: unknown): string {
  if (typeof value !== 'string') return ''
  const entry = value.replace(/\\/g, '/').replace(/^\.?\//, '')
  if (!entry || entry.includes('..') || !/^[A-Za-z0-9._/-]+$/.test(entry)) return ''
  return entry
}

function sanitizeId(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value) ? value : ''
}

function sanitizeVersion(value: unknown): Live2DVersion | null {
  return value === 'cubism2' || value === 'cubism4' ? value : null
}

export function isBuiltinModelId(modelId: string | null | undefined): boolean {
  return !!modelId && modelId.startsWith(BUILTIN_MODEL_PREFIX)
}

/** 内置模型在 public/live2d/models 下的资源地址 */
export function builtinAssetUrl(entry: string): string {
  return `/live2d/models/${entry
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`
}

/** 内置模型同目录下的静态预览图：缺少运行库时用它兜底展示 */
export function builtinPreviewUrl(entry: string): string {
  const dir = entry.includes('/') ? entry.slice(0, entry.lastIndexOf('/')) : ''
  return builtinAssetUrl(dir ? `${dir}/preview.png` : 'preview.png')
}

/** 读取内置模型清单；文件缺失或格式错误时回退为空列表，不影响上传模型 */
export async function loadBuiltinModels(): Promise<Live2DModelInfo[]> {
  try {
    const res = await fetch(MANIFEST_URL, { cache: 'no-cache' })
    if (!res.ok) return []
    const raw = (await res.json()) as unknown
    if (!Array.isArray(raw)) return []

    const models: Live2DModelInfo[] = []
    for (const item of raw as BuiltinManifestItem[]) {
      if (!item || typeof item !== 'object') continue
      const id = sanitizeId(item.id)
      const version = sanitizeVersion(item.version)
      const entry = sanitizeEntry(item.entry)
      if (!id || !version || !entry) continue

      const variants = Array.isArray(item.variants)
        ? item.variants
            .map((variant) => {
              if (!variant || typeof variant !== 'object') return null
              const v = variant as { name?: unknown; entry?: unknown }
              const vEntry = sanitizeEntry(v.entry)
              if (!vEntry) return null
              return { name: typeof v.name === 'string' && v.name ? v.name.slice(0, 40) : '默认', entry: vEntry }
            })
            .filter((variant): variant is { name: string; entry: string } => !!variant)
        : []

      models.push({
        id: `${BUILTIN_MODEL_PREFIX}${id}`,
        name: typeof item.name === 'string' && item.name ? item.name.slice(0, 60) : id,
        version,
        entry,
        variants: variants.length > 0 ? variants : [{ name: '默认', entry }],
        size: 0,
        createdAt: '',
      })
    }
    return models
  } catch {
    return []
  }
}
