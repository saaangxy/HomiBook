import { Platform } from 'react-native';
import * as Sharing from 'expo-sharing';
import * as FileSystem from 'expo-file-system/legacy';
import { File, UploadType } from 'expo-file-system';
import { requireNativeModule } from 'expo-modules-core';
import { secureDelete, secureGet, secureSet } from './storage';
import { showToast } from '@/components/chrome/Toast';
import { notifyErrorOnce } from '@/lib/global-error';

// HTTP 客户端:baseUrl 注入 + Bearer 凭据(JWT 与 API Key 同通道,后端自动识别)
// + 10s 超时 + 统一错误解析 + 全局 401 拦截
// + 原生 multipart 文件上传 / 附件下载(保存到本地分享面板)

const CREDENTIAL_KEY = 'homibook.credential';

/** 登录凭据:JWT(eyJ...) 或 API Key(homibook_...) */
export interface Credential {
  kind: 'jwt' | 'apikey';
  value: string;
  /** 过期时间(毫秒时间戳);缺省视为不过期(API Key 后端无过期) */
  expiresAt?: number;
}

/** 解码 JWT 的过期时间(Unix 秒) -> 毫秒时间戳;非合法 JWT 或缺少 exp 返回 null */
export function decodeJwtExp(token: string): number | null {
  try {
    // JWT 三段式:header.payload.signature
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    // base64url -> base64,RN/Expo 全局自带 atob
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/')));
    if (typeof payload.exp !== 'number') return null;
    return payload.exp * 1000;
  } catch {
    return null;
  }
}

/** 凭据是否已过期(未设置 expiresAt 视为永不过期) */
export function isCredentialExpired(cred: Credential | null): boolean {
  if (!cred || cred.expiresAt == null) return false;
  return Date.now() >= cred.expiresAt;
}

export class ApiError extends Error {
  /** 0 = 网络/超时类错误 */
  status: number;
  /** 响应体数据（如 409 回收站恢复冲突清单） */
  data?: unknown;
  constructor(status: number, message: string, data?: unknown) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

/** A7 操作日志来源标识：移动端统一带 X-Client: app（Web 端带 web） */
const CLIENT_HEADERS = { 'X-Client': 'app' };

let currentBaseUrl = '';
let onUnauthorized: (() => void) | null = null;

export function setBaseUrl(url: string) {
  currentBaseUrl = url.replace(/\/+$/, '');
}

export function getBaseUrl() {
  return currentBaseUrl;
}

/** 注册全局 401 回调(清凭据 + 回登录页) */
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

export async function saveCredential(c: Credential): Promise<void> {
  await secureSet(CREDENTIAL_KEY, JSON.stringify(c));
}

export async function getCredential(): Promise<Credential | null> {
  try {
    const raw = await secureGet(CREDENTIAL_KEY);
    return raw ? (JSON.parse(raw) as Credential) : null;
  } catch {
    return null;
  }
}

export async function clearCredential(): Promise<void> {
  await secureDelete(CREDENTIAL_KEY);
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  /**
   * 超时(ms),默认 10s。
   * 长耗时接口(如 AI 抽取:服务端要等模型返回)必须显式放大,否则会在模型还没返回时被本地掐断,
   * 表现成「连接超时」这种误导性提示。
   */
  timeoutMs?: number;
}

/** 默认请求超时:普通接口(DB 查询量级)10s 足够 */
const DEFAULT_TIMEOUT_MS = 10_000;

/** 拼接 query 参数到 URL */
function buildQuery(path: string, query?: RequestOptions['query']): string {
  if (!query) return path;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== '') sp.append(k, String(v));
  }
  const qs = sp.toString();
  return qs ? `${path}${path.includes('?') ? '&' : '?'}${qs}` : path;
}

async function request<T>(method: string, path: string, body?: unknown, opts?: RequestOptions): Promise<T> {
  const cred = await getCredential();
  const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  // 自己记标记:RN 的 fetch 被 abort 后不一定抛 AbortError(视实现可能抛 TypeError/Network request failed),
  // 只认 e.name 会把「超时」误报成「无法连接服务器」,排查时南辕北辙
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const res = await fetch(`${currentBaseUrl}${buildQuery(path, opts?.query)}`, {
      method,
      headers: {
        ...CLIENT_HEADERS,
        // 有 body 时才设置 Content-Type：DELETE 等无 body 请求若带 JSON 头，
        // Fastify 会以「Body cannot be empty」直接 400
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(cred ? { Authorization: `Bearer ${cred.value}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    if (res.status === 401) {
      const data = (await res.json().catch(() => null)) as { message?: string } | null;
      if (cred) {
        // 携带凭据仍 401 → 会话已过期(凭据失效)
        onUnauthorized?.();
        throw new ApiError(401, '登录已过期,请重新登录');
      }
      // 无凭据(登录/注册等) → 返回后端具体错误(如"账号或密码错误")
      throw new ApiError(401, data?.message ?? '认证失败');
    }
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new ApiError(res.status, data?.message ?? `请求失败 (${res.status})`, data);
    }
    if (res.status === 204) return undefined as T;
    // 2xx 但响应不是 JSON(如反向代理把 /api 指到了前端页面返回 index.html、或服务端版本过旧):
    // 以前这里会掉进下面的兜底 catch 报「无法连接服务器」,把真实原因埋掉,故单独识别并给出可行动提示
    const raw = await res.text().catch(() => '');
    if (!raw) return undefined as T;
    try {
      return JSON.parse(raw) as T;
    } catch {
      throw new ApiError(
        res.status,
        `服务端返回的不是 JSON(HTTP ${res.status}):请确认服务端已更新到最新版本,且 /api 已正确转发到后端`,
      );
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (timedOut || (e instanceof Error && e.name === 'AbortError')) {
      // 网络类失败即时轻提示(3s 节流);错误仍向上抛,由调用方处理 loading 状态
      notifyErrorOnce('网络异常,请检查网络后重试');
      throw new ApiError(0, `请求超时(${Math.round(timeoutMs / 1000)}s),请检查服务器地址或稍后重试`);
    }
    notifyErrorOnce('网络异常,请检查网络后重试');
    throw new ApiError(0, '无法连接服务器,请检查网络与地址');
  } finally {
    clearTimeout(timer);
  }
}

export const http = {
  get: <T>(path: string, opts?: RequestOptions) => request<T>('GET', path, undefined, opts),
  post: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('POST', path, body, opts),
  patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PATCH', path, body, opts),
  put: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>('PUT', path, body, opts),
  delete: <T>(path: string, opts?: RequestOptions) => request<T>('DELETE', path, undefined, opts),
};

// ── 文件上传/下载(原生实现,RN 新架构下 fetch+FormData+Blob 链路兼容性差,统一走原生通道) ──

function parseBodyLoose(body: string): Record<string, unknown> {
  try { return body ? JSON.parse(body) : {}; } catch { return {}; }
}

/**
 * 原生 multipart 上传:原样传输文件字节;返回服务端 JSON。
 * 优先用新 API File.upload —— legacy uploadAsync 在 Android(尤其 Expo Go)对上传路径
 * 做白名单可读性检查,DocumentPicker 复制出的 cache/DocumentPicker 文件会被误判
 * "isn't readable";新 API 直接原生 File IO 读取,无此限制。
 * 新 API 依赖原生模块导出的 FileSystemUploadTask 类,旧版 Expo Go 未内置(报
 * "undefined is not a function"),故探测能力后自动回退 legacy 通道。
 */
let nativeUploadSupported: boolean | null = null;
function supportsNativeUpload(): boolean {
  if (nativeUploadSupported === null) {
    try {
      const mod = requireNativeModule<{ FileSystemUploadTask?: unknown }>('FileSystem');
      nativeUploadSupported = typeof mod?.FileSystemUploadTask === 'function';
    } catch {
      nativeUploadSupported = false; // 原生模块缺失(极旧环境)
    }
  }
  return nativeUploadSupported;
}

export async function uploadFileNative<T>(
  url: string,
  fileUri: string,
  mimeType: string,
  fields?: Record<string, string>,
): Promise<T> {
  const cred = await getCredential();
  if (!url || !fileUri) throw new Error('缺少上传参数');
  if (!cred) throw new Error('请先配置服务器并登录');
  const headers = { ...CLIENT_HEADERS, Authorization: `Bearer ${cred.value}` };
  const res = supportsNativeUpload()
    ? await new File(fileUri).upload(url, {
        uploadType: UploadType.MULTIPART,
        fieldName: 'file',
        mimeType,
        headers,
        parameters: fields,
      })
    : await FileSystem.uploadAsync(url, fileUri, {
        httpMethod: 'POST',
        uploadType: FileSystem.FileSystemUploadType.MULTIPART,
        fieldName: 'file',
        mimeType,
        headers,
        parameters: fields,
      });
  const data = parseBodyLoose(res.body);
  if (res.status < 200 || res.status >= 300) {
    throw new Error((data as any).message || `上传失败(${res.status})`);
  }
  return data as T;
}

/** 附件/图片地址转可直接加载的 URL:相对路径拼 baseUrl;绝对地址若 host 与当前服务器
 *  不一致(如 RN 请求无 Origin 头时后端回退 localhost)则校准到配置的服务器 */
export function resolveRemoteUrl(url: string): string {
  if (!url) return url;
  if (!url.startsWith('http')) return `${currentBaseUrl}${url.startsWith('/') ? url : `/${url}`}`;
  const base = currentBaseUrl;
  if (!base) return url;
  try {
    const bu = new URL(base);
    const au = new URL(url);
    if (au.origin !== bu.origin) {
      au.protocol = bu.protocol;
      au.host = bu.host;
    }
    return au.toString();
  } catch {
    return url;
  }
}

/** Android SAF 授权目录(导出与附件保存共用) */
const EXPORT_DIR_KEY = 'homibook.exportDirUri';

/** SAF 目录 URI 转可读路径(内置存储 provider 解析为「内部存储/xx」,其他展示 tree 段) */
export function safDirLabel(uri: string): string {
  const tree = uri.split('/tree/')[1];
  if (!tree) return uri;
  const seg = decodeURIComponent(tree.split('/')[0]);
  if (uri.includes('externalstorage.documents') && seg.startsWith('primary:')) {
    const path = seg.slice('primary:'.length);
    return path ? `内部存储/${path}` : '内部存储';
  }
  return seg || uri;
}

/** 按扩展名推断 MIME(SAF 创建文件与分享面板用) */
export function guessMimeFromName(fileName: string): string {
  const ext = fileName.slice(fileName.lastIndexOf('.') + 1).toLowerCase();
  const MAP: Record<string, string> = {
    jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
    pdf: 'application/pdf',
    csv: 'text/csv', txt: 'text/plain',
    xls: 'application/vnd.ms-excel',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    doc: 'application/msword',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    zip: 'application/zip',
  };
  return MAP[ext] ?? 'application/octet-stream';
}

/**
 * SAF 写入用户授权的目录(首次弹出目录选择器,授权后记住,之后直接写入)。
 * 授权失效时自动清除记录并重新请求;返回写入的目录 URI,用户取消返回 null。
 */
export async function saveFileToSafDirectory(cacheUri: string, fileName: string, mimeType: string): Promise<string | null> {
  const content = await FileSystem.readAsStringAsync(cacheUri, { encoding: FileSystem.EncodingType.Base64 });
  let dirUri = await secureGet(EXPORT_DIR_KEY);
  if (!dirUri) {
    const perms = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!perms.granted) return null;
    dirUri = perms.directoryUri;
    await secureSet(EXPORT_DIR_KEY, dirUri);
  }
  try {
    const fileUri = await FileSystem.StorageAccessFramework.createFileAsync(dirUri, fileName, mimeType);
    await FileSystem.writeAsStringAsync(fileUri, content, { encoding: FileSystem.EncodingType.Base64 });
    return dirUri;
  } catch {
    // 授权可能已失效:清除记录重新授权一次
    await secureDelete(EXPORT_DIR_KEY);
    const perms = await FileSystem.StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!perms.granted) return null;
    await secureSet(EXPORT_DIR_KEY, perms.directoryUri);
    const fileUri = await FileSystem.StorageAccessFramework.createFileAsync(perms.directoryUri, fileName, mimeType);
    await FileSystem.writeAsStringAsync(fileUri, content, { encoding: FileSystem.EncodingType.Base64 });
    return perms.directoryUri;
  }
}

/** 附件下载方式:save=SAF 保存到授权目录(仅 Android);share=系统分享面板 */
export type DownloadMode = 'save' | 'share';

/** 下载附件:save 直存已授权目录并轻提示路径(取消授权静默);share 调起系统分享面板(与导出 CSV 同逻辑) */
export async function downloadAttachment(path: string, fileName: string, mode: DownloadMode): Promise<void> {
  const cred = await getCredential();
  if (!cred) throw new Error('请先配置服务器并登录');
  // 后端下载接口(GET /api/records/download?path=&name=),二进制流
  const qs = `path=${encodeURIComponent(path)}&name=${encodeURIComponent(fileName)}`;
  const url = `${currentBaseUrl}/api/records/download?${qs}`;
  const res = await FileSystem.downloadAsync(url, `${FileSystem.cacheDirectory}${fileName}`, {
    headers: { ...CLIENT_HEADERS, Authorization: `Bearer ${cred.value}` },
  });
  if (res.status < 200 || res.status >= 300) throw new Error(`下载失败(${res.status})`);
  if (mode === 'save' && Platform.OS === 'android') {
    const dirUri = await saveFileToSafDirectory(res.uri, fileName, guessMimeFromName(fileName));
    if (dirUri) showToast(`已保存到 ${safDirLabel(dirUri)}`);
    return;
  }
  const ok = await Sharing.isAvailableAsync();
  if (!ok) throw new Error('当前环境不支持保存文件');
  await Sharing.shareAsync(res.uri, { mimeType: guessMimeFromName(fileName), dialogTitle: fileName });
}
