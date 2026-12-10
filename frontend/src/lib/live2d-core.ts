import { useSyncExternalStore } from 'react'
import type { Live2DVersion } from '@/api/live2d'
import { api } from '@/api/http'

/**
 * Live2D 运行库（Cubism Core）管理。
 *
 * 出于授权与分发考虑，项目本身不打包 Cubism Core：
 *   - 由部署管理员上传，保存在服务器（uploads/live2d/core）；
 *   - 全站共享：任何浏览器直接从这里加载，不需要每个用户再传一次；
 *   - 缺失时桌宠优雅降级为静态形象，并在设置页给出安装提示；
 */

export type Live2DCoreKind = Live2DVersion

export interface Live2DCoreStatus {
  cubism2: boolean
  cubism4: boolean
  cubism2Version: string
  cubism4Version: string
}

/** 服务器上某个运行库的状态 */
export interface Live2DCoreServerEntry {
  installed: boolean
  size: number
  updatedAt: string
}

export interface Live2DCoreServerStatus {
  cubism2: Live2DCoreServerEntry
  cubism4: Live2DCoreServerEntry
}

const MAX_CORE_SIZE = 8 * 1024 * 1024
const LOCAL_PATHS: Record<Live2DCoreKind, string> = {
  cubism2: '/live2d/live2d.min.js',
  cubism4: '/live2d/live2dcubismcore.min.js',
}

const listeners = new Set<() => void>()
const inflight = new Map<Live2DCoreKind, Promise<boolean>>()

/** 服务器状态短缓存：同一次页面会话内只请求一次，上传/删除后主动失效 */
let serverStatusTask: Promise<Live2DCoreServerStatus | null> | null = null

function fetchServerCoreStatus(): Promise<Live2DCoreServerStatus | null> {
  if (serverStatusTask) return serverStatusTask
  serverStatusTask = api
    .get<{ core: Live2DCoreServerStatus }>('/api/live2d/core/status')
    .then((res) => res.core)
    .catch(() => {
      // 失败不常驻，下次进入页面或设置页时重试
      serverStatusTask = null
      return null
    })
  return serverStatusTask
}

export function invalidateLive2DServerStatus() {
  serverStatusTask = null
}

function cubism4Core() {
  return (window as unknown as {
    Live2DCubismCore?: { Version?: { csmGetVersion?: () => number } }
  }).Live2DCubismCore
}

function cubism2Core() {
  return (window as unknown as { Live2D?: { getVersion?: () => unknown } }).Live2D
}

function formatCubism4Version(value: number): string {
  if (!value) return ''
  const major = (value >>> 24) & 0xff
  const minor = (value >>> 16) & 0xff
  const patch = (value >>> 8) & 0xff
  const build = value & 0xff
  return `${major}.${minor}.${patch}.${build}`
}

function computeStatus(): Live2DCoreStatus {
  const core4 = cubism4Core()
  const core2 = cubism2Core()
  let v4 = ''
  let v2 = ''
  try {
    v4 = formatCubism4Version(core4?.Version?.csmGetVersion?.() ?? 0)
  } catch {
    /* ignore */
  }
  try {
    const raw = core2?.getVersion?.()
    v2 = Array.isArray(raw) ? raw.join('.') : typeof raw === 'string' ? raw : ''
  } catch {
    /* ignore */
  }
  return { cubism2: !!core2, cubism4: !!core4, cubism2Version: v2, cubism4Version: v4 }
}

let snapshot: Live2DCoreStatus = computeStatus()

function notify() {
  snapshot = computeStatus()
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function getLive2DCoreStatus(): Live2DCoreStatus {
  return snapshot
}

export function useLive2DCoreStatus(): Live2DCoreStatus {
  return useSyncExternalStore(subscribe, getLive2DCoreStatus, getLive2DCoreStatus)
}

export function isLive2DCoreReady(kind: Live2DCoreKind): boolean {
  return kind === 'cubism2' ? !!cubism2Core() : !!cubism4Core()
}

/** 根据模型版本决定需要哪个 Core；旧配置没有 version 时按入口后缀推断 */
export function coreKindForModel(version: Live2DVersion | '', entry: string): Live2DCoreKind {
  if (version === 'cubism2') return 'cubism2'
  if (version === 'cubism4') return 'cubism4'
  return entry.toLowerCase().endsWith('.model3.json') ? 'cubism4' : 'cubism2'
}

function coreFileUrl(kind: Live2DCoreKind, version: string): string {
  const suffix = version ? `?v=${encodeURIComponent(version)}` : ''
  return `/api/live2d/core/file/${kind}${suffix}`
}

function injectScript(src: string): Promise<boolean> {
  return new Promise((resolve) => {
    const script = document.createElement('script')
    script.src = src
    script.async = true
    script.onload = () => resolve(true)
    script.onerror = () => {
      script.remove()
      resolve(false)
    }
    document.head.appendChild(script)
  })
}

/**
 * 确保指定 Core 可用：优先从服务器加载，其次尝试 public/live2d/ 下的本地文件。
 */
export function ensureLive2DCore(kind: Live2DCoreKind): Promise<boolean> {
  if (isLive2DCoreReady(kind)) return Promise.resolve(true)
  const existing = inflight.get(kind)
  if (existing) return existing

  const task = (async () => {
    const status = await fetchServerCoreStatus()
    const serverEntry = status?.[kind]
    if (serverEntry?.installed) {
      const ok = await injectScript(coreFileUrl(kind, serverEntry.updatedAt))
      if (ok && isLive2DCoreReady(kind)) {
        notify()
        return true
      }
    }

    const ok = await injectScript(LOCAL_PATHS[kind])
    if (ok && isLive2DCoreReady(kind)) {
      notify()
      return true
    }
    return false
  })()

  inflight.set(kind, task)
  void task.finally(() => {
    if (inflight.get(kind) === task) inflight.delete(kind)
  })
  return task
}

/**
 * 管理员上传 Core 到服务器。
 * 返回 needsReload：如果同类 Core 已经加载，浏览器无法卸载旧脚本，需要刷新页面才会生效。
 */
export async function saveLive2DCore(kind: Live2DCoreKind, file: File): Promise<{ needsReload: boolean }> {
  if (!/\.js$/i.test(file.name)) throw new Error('请选择 .js 文件')
  if (file.size === 0) throw new Error('文件为空')
  if (file.size > MAX_CORE_SIZE) throw new Error('运行库文件异常，请确认选择了正确的 Core')

  const text = await file.text()
  if (kind === 'cubism4' && !text.includes('Live2DCubismCore')) {
    throw new Error('这不是 Cubism 3/4 的 live2dcubismcore.min.js')
  }
  if (kind === 'cubism2' && !text.includes('Live2D')) {
    throw new Error('这不是 Cubism 2.1 的 live2d.min.js')
  }

  const alreadyLoaded = isLive2DCoreReady(kind)
  await api.uploadForm(`/api/live2d/core/${kind}`, file, {})
  invalidateLive2DServerStatus()

  // 当前页面尚未加载时，直接从服务器注入新文件；已加载则只能刷新后生效
  if (!alreadyLoaded) {
    const ok = await injectScript(coreFileUrl(kind, String(Date.now())))
    if (!ok || !isLive2DCoreReady(kind)) {
      throw new Error('运行库已保存到服务器，但当前页面加载失败，请刷新后重试')
    }
  }

  notify()
  return { needsReload: alreadyLoaded }
}

/** 从服务器移除 Core；已加载的脚本要刷新页面才会真正卸载 */
export async function removeLive2DCore(kind: Live2DCoreKind): Promise<{ needsReload: boolean }> {
  const loaded = isLive2DCoreReady(kind)
  await api.delete(`/api/live2d/core/${kind}`)
  invalidateLive2DServerStatus()
  notify()
  return { needsReload: loaded }
}
