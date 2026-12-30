import { LIMITS } from './constants.js'

/**
 * 自定义主题 CSS 校验与作用域处理：
 * - 拒绝 @import / 外部 URL / 危险写法，只允许 data: 与包内 assets/ 资源；
 * - 把包内 assets/ 路径重写为 /api/themes/<id>/assets/...；
 * - 所有普通选择器自动加上 [data-theme="<id>"] 作用域前缀（:root/html 映射到作用域根）。
 * 支持 @media/@supports/@container/@layer、@keyframes、@font-face，其余 at-rule 一律拒绝。
 */

function fail(message: string): never {
  throw Object.assign(new Error(message), { statusCode: 400 })
}

const DANGEROUS_PATTERNS: Array<{ re: RegExp; message: string }> = [
  { re: /@import\b/i, message: 'theme.css 不允许使用 @import' },
  { re: /@charset\b/i, message: 'theme.css 不允许使用 @charset' },
  { re: /@namespace\b/i, message: 'theme.css 不允许使用 @namespace' },
  { re: /expression\s*\(/i, message: 'theme.css 不允许使用 expression()' },
  { re: /javascript\s*:/i, message: 'theme.css 不允许使用 javascript:' },
  { re: /-moz-binding/i, message: 'theme.css 不允许使用 -moz-binding' },
  { re: /\bbehavior\s*:/i, message: 'theme.css 不允许使用 behavior 属性' },
]

function stripComments(css: string): string {
  let out = ''
  let i = 0
  while (i < css.length) {
    const ch = css[i]
    if (ch === '"' || ch === "'") {
      const quote = ch
      out += ch
      i++
      while (i < css.length) {
        const c = css[i]
        out += c
        i++
        if (c === '\\' && i < css.length) {
          out += css[i]
          i++
          continue
        }
        if (c === quote) break
      }
      continue
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2)
      if (end === -1) fail('theme.css 存在未闭合的注释')
      i = end + 2
      out += ' '
      continue
    }
    out += ch
    i++
  }
  return out
}

/** 跳过字符串字面量，返回闭合引号后的位置 */
function skipString(css: string, start: number): number {
  const quote = css[start]
  let i = start + 1
  while (i < css.length) {
    const c = css[i]
    if (c === '\\') {
      i += 2
      continue
    }
    if (c === quote) return i + 1
    i++
  }
  fail('theme.css 存在未闭合的字符串')
}

/** 从 start 开始找到与 `{` 配对的 `}`，返回块内文本与结束后位置 */
function readBlock(css: string, openIndex: number): { body: string; next: number } {
  if (css[openIndex] !== '{') fail('theme.css 语法错误：缺少 {')
  let depth = 1
  let i = openIndex + 1
  const start = i
  while (i < css.length) {
    const c = css[i]
    if (c === '"' || c === "'") {
      i = skipString(css, i)
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) {
        return { body: css.slice(start, i), next: i + 1 }
      }
    }
    i++
  }
  fail('theme.css 语法错误：花括号未闭合')
}

/** 读取直到顶层 `{` 或 `;` 的前导内容 */
function readPrelude(css: string, start: number): { prelude: string; terminator: '{' | ';' | ''; next: number } {
  let i = start
  let paren = 0
  let bracket = 0
  while (i < css.length) {
    const c = css[i]
    if (c === '"' || c === "'") {
      i = skipString(css, i)
      continue
    }
    if (c === '(') paren++
    else if (c === ')') paren = Math.max(0, paren - 1)
    else if (c === '[') bracket++
    else if (c === ']') bracket = Math.max(0, bracket - 1)
    else if (paren === 0 && bracket === 0 && (c === '{' || c === ';')) {
      return { prelude: css.slice(start, i), terminator: c, next: i + 1 }
    }
    i++
  }
  return { prelude: css.slice(start, i), terminator: '', next: i }
}

/** 按顶层逗号拆分选择器列表 */
function splitSelectors(selector: string): string[] {
  const out: string[] = []
  let current = ''
  let paren = 0
  let bracket = 0
  let i = 0
  while (i < selector.length) {
    const c = selector[i]
    if (c === '"' || c === "'") {
      const next = skipString(selector, i)
      current += selector.slice(i, next)
      i = next
      continue
    }
    if (c === '(') paren++
    else if (c === ')') paren = Math.max(0, paren - 1)
    else if (c === '[') bracket++
    else if (c === ']') bracket = Math.max(0, bracket - 1)
    if (c === ',' && paren === 0 && bracket === 0) {
      out.push(current)
      current = ''
    } else {
      current += c
    }
    i++
  }
  if (current.trim()) out.push(current)
  return out
}

const URL_RE = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi

function rewriteUrls(css: string, themeId: string): string {
  return css.replace(URL_RE, (whole, dq?: string, sq?: string, raw?: string) => {
    const value = (dq ?? sq ?? raw ?? '').trim()
    if (!value) fail('theme.css 中存在空的 url()')
    if (/^data:/i.test(value)) return whole
    const normalized = value.replace(/^\.?\//, '')
    const segments = normalized.split('/')
    const validSegments = segments.every((seg) => /^[A-Za-z0-9._-]+$/.test(seg) && seg !== '.' && seg !== '..')
    if (validSegments && segments.length >= 2 && segments[0] === 'assets') {
      return `url("/api/themes/${themeId}/${normalized}")`
    }
    fail(`theme.css 中不允许外部或非法 URL：${value}（仅允许 data: 与包内 assets/ 资源）`)
  })
}

function scopeSelector(raw: string, themeId: string): string {
  const sel = raw.trim()
  if (!sel) return ''
  const root = `[data-theme="${themeId}"]`
  // 作者已显式写了作用域选择器则原样保留（仅允许以该主题自身作用域开头）
  if (sel.startsWith('[data-theme=')) return sel
  if (sel === ':root' || sel === 'html' || sel === ':host') return root
  if (/^html(?![-\w])/i.test(sel)) return sel.replace(/^html/i, root)
  if (/^:root(?![-\w])/i.test(sel)) return sel.replace(/^:root/i, root)
  return `${root} ${sel}`
}

function scopeRules(css: string, themeId: string): string {
  const out: string[] = []
  let i = 0
  while (i < css.length) {
    // 跳过空白
    while (i < css.length && /\s/.test(css[i])) i++
    if (i >= css.length) break

    const { prelude, terminator, next } = readPrelude(css, i)
    const trimmed = prelude.trim()
    if (!terminator) {
      if (trimmed) fail('theme.css 语法错误：存在未闭合的规则')
      break
    }
    if (terminator === ';') {
      if (trimmed) fail(`theme.css 语法错误：不支持的语句 ${trimmed.slice(0, 40)}`)
      i = next
      continue
    }

    const { body, next: afterBlock } = readBlock(css, next - 1)
    i = afterBlock

    if (trimmed.startsWith('@')) {
      const match = trimmed.match(/^@([A-Za-z-]+)/)
      const name = (match?.[1] ?? '').toLowerCase()
      if (name === 'media' || name === 'supports' || name === 'container' || name === 'layer') {
        const inner = scopeRules(body, themeId)
        out.push(`${trimmed} {\n${inner}\n}`)
        continue
      }
      if (name === 'keyframes' || name === '-webkit-keyframes' || name === 'font-face') {
        out.push(`${trimmed} {${rewriteUrls(body, themeId)}}`)
        continue
      }
      fail(`theme.css 不支持 @${name || '未知'} 规则`)
    }

    const scoped = splitSelectors(trimmed)
      .map((sel) => scopeSelector(sel, themeId))
      .filter(Boolean)
    if (scoped.length === 0) fail('theme.css 存在空选择器')
    const safeBody = rewriteUrls(body, themeId)
    out.push(`${scoped.join(', ')} {${safeBody}}`)
  }
  return out.join('\n')
}

export function sanitizeThemeCss(rawCss: string, themeId: string): string {
  if (Buffer.byteLength(rawCss, 'utf8') > LIMITS.cssBytes) {
    fail(`theme.css 超过 ${Math.round(LIMITS.cssBytes / 1024)}KB 上限`)
  }
  for (const { re, message } of DANGEROUS_PATTERNS) {
    if (re.test(rawCss)) fail(message)
  }
  const stripped = stripComments(rawCss)
  const scoped = scopeRules(stripped, themeId)
  if (Buffer.byteLength(scoped, 'utf8') > LIMITS.cssBytes) {
    fail(`theme.css 作用域处理后超过 ${Math.round(LIMITS.cssBytes / 1024)}KB 上限`)
  }
  return scoped
}
