import { live2dApi } from '@/api/live2d'
import { builtinAssetUrl, isBuiltinModelId } from './live2d-builtin'

/**
 * 读取 Live2D 模型 JSON 里定义的动作。
 *
 * 有名字的动作组按组列出（引擎会在组内随机挑一个）；
 * 但不少模型（如碧蓝航线素材）把所有动作塞在匿名组 "" 里，
 * 这时按文件名逐个列出，用 `#序号` 作为 id 交给播放端按索引播放。
 * 同时读取动作时长，试播时等上一个动作播完再切下一个。
 */

export interface ModelMotion {
  /** 绑定用的 id：有名组 = 组名，匿名组 = `#索引` */
  id: string
  /** 展示名 */
  label: string
  /** 动作时长（毫秒）；读取失败时缺失 */
  duration?: number
}

const cache = new Map<string, Promise<ModelMotion[]>>()

/** 模型入口地址：内置模型走静态目录，上传模型走账号隔离的接口 */
export function modelEntryUrl(
  modelId: string,
  entry: string,
  userId: string | null,
): string | null {
  if (!modelId || !entry) return null
  if (isBuiltinModelId(modelId)) return builtinAssetUrl(entry)
  if (!userId) return null
  return live2dApi.assetUrl(userId, modelId, entry)
}

/** 动作名 → 展示名：motions/touch_head.motion3.json → touch_head */
function motionFileLabel(file: unknown): string {
  if (typeof file !== 'string' || !file) return ''
  const base = file.split('/').pop() ?? file
  return base.replace(/\.motion3?\.json$/i, '')
}

/** 读取单个动作文件的时长（motion3.json 的 Meta.Duration，单位秒） */
async function fetchMotionDuration(baseUrl: string, file: unknown): Promise<number | undefined> {
  if (typeof file !== 'string' || !file) return undefined
  const path = file.split('/').map(encodeURIComponent).join('/')
  try {
    const res = await fetch(`${baseUrl}${path}`, { cache: 'no-cache' })
    if (!res.ok) return undefined
    const json = (await res.json()) as { Meta?: { Duration?: unknown } } | null
    const duration = Number(json?.Meta?.Duration)
    if (!Number.isFinite(duration) || duration <= 0) return undefined
    return duration * 1000
  } catch {
    return undefined
  }
}

/** 模型里可用的动作（带时长）；读取失败时返回空数组 */
export function loadModelMotions(
  modelId: string,
  entry: string,
  userId: string | null,
): Promise<ModelMotion[]> {
  const url = modelEntryUrl(modelId, entry, userId)
  if (!url) return Promise.resolve([])
  const cached = cache.get(url)
  if (cached) return cached
  const baseUrl = url.slice(0, url.lastIndexOf('/') + 1)
  const task = fetch(url, { cache: 'no-cache' })
    .then((res) => (res.ok ? (res.json() as Promise<unknown>) : null))
    .then(async (json) => {
      const motions = (json as { FileReferences?: { Motions?: unknown } } | null)?.FileReferences?.Motions
      if (!motions || typeof motions !== 'object') return []
      const out: ModelMotion[] = []
      for (const [group, raw] of Object.entries(motions as Record<string, unknown>)) {
        const list = Array.isArray(raw) ? raw : []
        const files = list.map((item) => (item as { File?: unknown } | null)?.File)
        // 逐条拿时长：匿名组每条都要，有名组取组内最长（引擎随机播其中一个）
        const durations = await Promise.all(files.map((file) => fetchMotionDuration(baseUrl, file)))
        if (group === '') {
          files.forEach((file, index) => {
            const label = motionFileLabel(file)
            out.push({
              id: `#${index}`,
              label: label || `动作 ${index + 1}`,
              duration: durations[index],
            })
          })
          continue
        }
        const known = durations.filter((d): d is number => typeof d === 'number')
        out.push({
          id: group,
          label: group,
          duration: known.length ? Math.max(...known) : undefined,
        })
      }
      return out
    })
    .catch(() => [] as ModelMotion[])
  cache.set(url, task)
  return task
}
