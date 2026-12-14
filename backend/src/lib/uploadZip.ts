import path from 'path'
import fs from 'fs'

/**
 * 上传压缩包（Live2D 模型 / PetX 形象包）共用的落盘工具。
 * 从 routes/live2d.ts 抽出：路径安全、解压搬运、zip 损坏判定。
 */

/** 目录名只允许安全字符，避免任何路径拼接风险 */
export function isSafeSegment(seg: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(seg)
}

export function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true })
}

/** 拼接后必须仍位于 root 内 */
export function safeJoin(root: string, relative: string): string {
  const target = path.resolve(root, relative)
  const prefix = path.resolve(root) + path.sep
  if (target !== path.resolve(root) && !target.startsWith(prefix)) {
    throw Object.assign(new Error('非法的文件路径'), { statusCode: 400 })
  }
  return target
}

/** 压缩包内路径统一成 posix 形式并去掉前导 ./ 与 / */
export function normalizeZipPath(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '')
}

export function walkFiles(dir: string, base = ''): string[] {
  const out: string[] = []
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${item.name}` : item.name
    if (item.isDirectory()) out.push(...walkFiles(path.join(dir, item.name), rel))
    else if (item.isFile()) out.push(rel)
  }
  return out
}

/**
 * 把解压出来的临时目录搬到正式目录。
 * Windows 上刚写入的大文件会被 Defender 扫描或 IDE 索引短暂占用，
 * 此时目录 rename 会报 EPERM —— 这不是权限配置问题，稍等或改成逐文件复制即可。
 */
export async function moveDir(from: string, to: string) {
  const delays = [0, 120, 400, 900]
  for (let i = 0; i < delays.length; i++) {
    if (delays[i] > 0) await new Promise((resolve) => setTimeout(resolve, delays[i]))
    try {
      fs.renameSync(from, to)
      return
    } catch (err: any) {
      const retryable = err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES'
      if (!retryable) throw err
      // 重试用尽：逐文件复制兜底（复制不受目录句柄占用影响）
      if (i === delays.length - 1) {
        fs.cpSync(from, to, { recursive: true })
        fs.rmSync(from, { recursive: true, force: true })
        return
      }
    }
  }
}

/** unzipper / zlib 抛出的「压缩包本身有问题」类错误：截断、签名不对、CRC 校验失败 */
export function isZipDecodeError(err: any): boolean {
  const message = typeof err?.message === 'string' ? err.message : ''
  return /FILE_ENDED|invalid (?:signature|central directory|zip)|unexpected end|incorrect header check|data error|CRC32/i.test(
    message,
  )
}
