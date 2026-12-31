// ---- 401 拦截 ----

/**
 * 凭据失效(401)时的处理器,**由应用入口注入**(见 main.tsx)。
 * 本文件不直接 import store:`stores/chat → api/chat → api/http`,反向依赖会成环。
 */
type UnauthorizedHandler = () => void
let onUnauthorized: UnauthorizedHandler | null = null

export function setUnauthorizedHandler(handler: UnauthorizedHandler) {
  onUnauthorized = handler
}

/**
 * 记录已处理过的失效凭据。并发请求用的是同一个 token,会同时收到 401,
 * 靠它保证只清理/跳转一次;重新登录后 token 变了,自然能再次触发。
 */
let handledToken: string | null = null

/** 登录/注册接口的 401 表示「账号密码错误」,不是凭据失效,不能把人踢去登录页 */
const AUTH_ENDPOINTS = ['/api/auth/login', '/api/auth/register']

/**
 * 401 统一处理。只有**带了 token** 的请求才算「登录态失效」;
 * SSE 等自持 fetch 的调用方也复用这套判定。
 */
export function notifyUnauthorized(status: number, token: string | null, url?: string) {
  if (status !== 401 || !token) return
  if (url && AUTH_ENDPOINTS.some((p) => url.includes(p))) return
  if (handledToken === token) return
  handledToken = token
  onUnauthorized?.()
}

/** A7 操作日志来源标识：Web 端统一带 X-Client: web（移动端带 app） */
const CLIENT_HEADERS = { 'X-Client': 'web' }

/** 把失败响应统一转成 Error,并顺带处理 401；附带 status 与响应体 data（如 409 恢复冲突清单） */
async function toError(res: Response, token: string | null, fallback: string, url?: string): Promise<Error> {
  notifyUnauthorized(res.status, token, url)
  const error = await res.json().catch(() => ({ message: fallback }))
  const err = new Error(error.message || `请求失败（HTTP ${res.status}）`) as Error & { status?: number; data?: unknown }
  err.status = res.status
  err.data = error
  return err
}

/** fetch 统一包装：网络断开/跨域失败等原生 TypeError 转成可读中文提示，避免页面直接显示 "Failed to fetch" */
async function safeFetch(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch (e) {
    if ((e as Error)?.name === 'AbortError') throw new Error('请求超时，请稍后重试', { cause: e })
    throw new Error('网络异常，请检查网络连接后重试', { cause: e })
  }
}

export function getAuthToken(): string | null {
  try {
    const raw = localStorage.getItem('auth-storage')
    if (!raw) return null
    const parsed = JSON.parse(raw)
    return parsed?.state?.token || null
  } catch {
    return null
  }
}

const getToken = getAuthToken

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const token = getToken()
  const headers: Record<string, string> = {
    ...CLIENT_HEADERS,
    ...options.headers as Record<string, string>,
  }
  // 有 body 时才设置 Content-Type，避免 DELETE 等无 body 请求被 Fastify 拒绝
  if (options.body) {
    headers['Content-Type'] = 'application/json'
  }
  if (token) {
    headers['Authorization'] = `Bearer ${token}`
  }

  const res = await safeFetch(url, { ...options, headers })
  if (!res.ok) throw await toError(res, token, '请求失败', url)
  if (res.status === 204) return undefined as T
  const text = await res.text()
  if (!text) return undefined as T
  try {
    return JSON.parse(text) as T
  } catch {
    throw new Error('服务端返回格式异常，请确认服务端版本与 /api 代理配置')
  }
}

async function uploadFile(url: string, file: File): Promise<{ id: string; url: string; fullUrl: string; originalFilename: string }> {
  const token = getToken()
  const formData = new FormData()
  formData.append('file', file)

  const headers: Record<string, string> = { ...CLIENT_HEADERS }
  if (token) headers['Authorization'] = `Bearer ${token}`

  const res = await safeFetch(url, { method: 'POST', headers, body: formData })
  if (!res.ok) throw await toError(res, token, '上传失败', url)
  return res.json()
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function uploadForm<T = any>(url: string, file: File, extraFields: Record<string, string>): Promise<T> {
  const token = getToken()
  const formData = new FormData()
  formData.append('file', file)
  for (const [key, value] of Object.entries(extraFields)) {
    formData.append(key, value)
  }
  const headers: Record<string, string> = { ...CLIENT_HEADERS }
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await safeFetch(url, { method: 'POST', headers, body: formData })
  if (!res.ok) throw await toError(res, token, '上传失败', url)
  return res.json()
}

/** 从 Content-Disposition 头解析文件名（下载备份 zip 用）；优先支持 RFC 5987 的 filename* 中文名 */
function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null
  const star = header.match(/filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i)
  if (star) {
    const raw = star[1].trim().replace(/^"|"$/g, '')
    try {
      return decodeURIComponent(raw)
    } catch {
      return raw
    }
  }
  const m = header.match(/filename\s*=\s*"?([^";]+)"?/i)
  return m ? m[1] : null
}

/** POST 下载：请求返回二进制 blob，触发浏览器保存文件。返回 X-Export-Counts header（如有） */
async function download(url: string, data?: unknown): Promise<Record<string, number> | null> {
  const token = getToken()
  const headers: Record<string, string> = { ...CLIENT_HEADERS }
  if (data) headers['Content-Type'] = 'application/json'
  if (token) headers['Authorization'] = `Bearer ${token}`

  const res = await safeFetch(url, { method: 'POST', headers, body: data ? JSON.stringify(data) : undefined })
  if (!res.ok) throw await toError(res, token, '下载失败', url)

  // 读取各表导出数量（后端通过 X-Export-Counts header 返回）
  const countsHeader = res.headers.get('X-Export-Counts')
  const counts = countsHeader ? JSON.parse(countsHeader) as Record<string, number> : null

  const blob = await res.blob()
  const filename = filenameFromDisposition(res.headers.get('content-disposition')) || 'download.zip'
  const objectUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = objectUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)

  return counts
}

/** GET 下载：用于服务端快照等直接返回二进制的接口 */
async function downloadGet(url: string): Promise<void> {
  const token = getToken()
  const headers: Record<string, string> = { ...CLIENT_HEADERS }
  if (token) headers['Authorization'] = `Bearer ${token}`

  const res = await safeFetch(url, { method: 'GET', headers })
  if (!res.ok) throw await toError(res, token, '下载失败', url)

  const blob = await res.blob()
  const filename = filenameFromDisposition(res.headers.get('content-disposition')) || 'download.zip'
  const objectUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = objectUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000)
}

export const api = {
  get: <T>(url: string) => request<T>(url),
  post: <T>(url: string, data: unknown) => request<T>(url, { method: 'POST', body: JSON.stringify(data) }),
  put: <T>(url: string, data: unknown) => request<T>(url, { method: 'PUT', body: JSON.stringify(data) }),
  patch: <T>(url: string, data: unknown) => request<T>(url, { method: 'PATCH', body: JSON.stringify(data) }),
  delete: <T>(url: string, data?: unknown) => request<T>(url, { method: 'DELETE', body: data ? JSON.stringify(data) : undefined }),
  uploadFile,
  uploadForm,
  download,
  downloadGet,
}