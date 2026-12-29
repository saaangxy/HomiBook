import * as cheerio from 'cheerio'
import { ToolError, loadAccessibleProviderConfigs } from '../security.js'
import { prisma } from '../../../app.js'
import { DEFAULT_BASE_URLS } from '../providers.js'
import type { ToolDef, ToolContext } from './types.js'
import { sanitizeExternalText as sanitizeText } from '../sanitize-text.js'

/** 搜索引擎 id */
export type SearchEngineId = 'deepseek' | 'baidu' | '360' | 'bing'
export const SEARCH_ENGINE_IDS: readonly SearchEngineId[] = ['deepseek', 'baidu', '360', 'bing']

/** 默认回退顺序：已配 key 的 DeepSeek → 百度 → 360 → Bing（Bing 无 Cookie 抓取结果易跑偏，放最后兜底）；管理员可在设置页调整 */
export const DEFAULT_SEARCH_ORDER: readonly SearchEngineId[] = [...SEARCH_ENGINE_IDS]

/** 单引擎请求超时 */
const ENGINE_TIMEOUT_MS = 8000
/** 单次搜索总耗时预算（覆盖多个引擎依次回退） */
const TOTAL_BUDGET_MS = 15000
/** 失败引擎的进程内冷却时长 */
const COOLDOWN_MS = 5 * 60 * 1000
/** 常规 snippet 截断长度；DeepSeek summary 例外，全文保留 */
const SNIPPET_MAX_LEN = 500
const TITLE_MAX_LEN = 200

interface SearchResult {
  title: string
  url: string
  snippet: string
}

/** 失败分类：决定日志与是否冷却 */
type FailureKind = 'timeout' | 'http' | 'auth' | 'bot-wall' | 'empty' | 'invalid-response' | 'no-key' | 'irrelevant'

class EngineFailure extends Error {
  constructor(public kind: FailureKind, message: string) {
    super(message)
    this.name = 'EngineFailure'
  }
}

interface SearchContext {
  query: string
  limit: number
  userId: string
  signal: AbortSignal
}

interface EngineDef {
  id: SearchEngineId
  /** true 时 snippet 不做截断（DeepSeek 长摘要全文保留） */
  fullSnippet?: boolean
  search: (ctx: SearchContext) => Promise<SearchResult[]>
}

// ---- 配置读取 ----

const SEARCH_ORDER_KEY = 'search_engines'
const LEGACY_ENGINE_KEY = 'search_engine'
const DEEPSEEK_CONFIG_KEY = 'search_deepseek_config_id'
/** 用户个人选择的 DeepSeek 搜索配置（按账号隔离存 systemConfig） */
export const DEEPSEEK_USER_CONFIG_KEY_PREFIX = 'ai_search_deepseek_config:'

function normalizeOrder(raw: unknown): SearchEngineId[] | null {
  if (!Array.isArray(raw)) return null
  const ids = raw.filter((v): v is SearchEngineId =>
    typeof v === 'string' && (SEARCH_ENGINE_IDS as readonly string[]).includes(v))
  if (ids.length !== raw.length || ids.length === 0 || new Set(ids).size !== ids.length) return null
  return ids
}

/**
 * 读取引擎回退顺序（管理员在设置页调整）。
 * 优先读 search_engines；没有时兼容旧单选 search_engine：
 * 旧值若是具体引擎则把它排第一、其余按默认顺序补齐；auto/历史值（如 google）走默认顺序。
 */
export async function getConfiguredSearchOrder(): Promise<SearchEngineId[]> {
  const rows = await prisma.systemConfig.findMany({
    where: { key: { in: [SEARCH_ORDER_KEY, LEGACY_ENGINE_KEY] } },
  })
  const values = new Map(rows.map((r) => [r.key, r.value]))

  const savedRaw = values.get(SEARCH_ORDER_KEY)
  if (savedRaw) {
    try {
      const saved = normalizeOrder(JSON.parse(savedRaw))
      if (saved) return saved
    } catch { /* 非法 JSON 时回退旧值/默认顺序 */ }
  }

  const legacy = values.get(LEGACY_ENGINE_KEY)
  if (legacy && (SEARCH_ENGINE_IDS as readonly string[]).includes(legacy)) {
    const first = legacy as SearchEngineId
    return [first, ...DEFAULT_SEARCH_ORDER.filter((id) => id !== first)]
  }
  return [...DEFAULT_SEARCH_ORDER]
}

/** 读取管理员指定的 DeepSeek 搜索配置 id；空字符串表示自动匹配当前用户的配置 */
export async function getConfiguredDeepseekConfigId(): Promise<string> {
  const row = await prisma.systemConfig.findUnique({ where: { key: DEEPSEEK_CONFIG_KEY } })
  return row?.value || ''
}

/** 读取用户个人选择的 DeepSeek 搜索配置 id；空字符串表示未单独选择 */
export async function getConfiguredUserDeepseekConfigId(userId: string): Promise<string> {
  const row = await prisma.systemConfig.findUnique({ where: { key: `${DEEPSEEK_USER_CONFIG_KEY_PREFIX}${userId}` } })
  return row?.value || ''
}

// ---- 进程内冷却 ----

const cooldowns = new Map<string, number>()

/** DeepSeek 密钥按用户区分，避免一个用户的无效 key 冷却影响其他人 */
function cooldownKey(engineId: SearchEngineId, userId: string): string {
  return engineId === 'deepseek' ? `deepseek:${userId}` : engineId
}

function isCooling(key: string): boolean {
  const until = cooldowns.get(key)
  if (!until) return false
  if (until <= Date.now()) {
    cooldowns.delete(key)
    return false
  }
  return true
}

// ---- 抓取公共工具 ----

function browserHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    'Accept-Encoding': 'gzip, deflate, br',
    'Connection': 'keep-alive',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document',
    'Sec-Fetch-Mode': 'navigate',
    'Sec-Fetch-Site': 'none',
    'Sec-Fetch-User': '?1',
    ...extra,
  }
}

function cleanText(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function isHttpUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

const BOT_WALL_KEYWORDS = ['安全验证', '验证码', '人机验证', 'captcha', 'unusual traffic', '访问异常']

/** 无结果时再看页面是否像风控/验证页，用于失败分类日志 */
function looksLikeBotWall(html: string): boolean {
  const lower = html.toLowerCase()
  return BOT_WALL_KEYWORDS.some((kw) => lower.includes(kw.toLowerCase()))
}

// ---- DeepSeek Search API（管理员可指定配置；未指定时复用当前用户可用的 DeepSeek 供应商配置） ----

async function resolveDeepseekSearchConfig(userId: string) {
  // 1. 用户个人选择优先（要求配置仍属于本人或公开、provider 为 deepseek 且有密钥）
  const userSelectedId = await getConfiguredUserDeepseekConfigId(userId)
  if (userSelectedId) {
    const selected = await prisma.userProviderConfig.findFirst({
      where: { id: userSelectedId, provider: 'deepseek', OR: [{ userId }, { shared: true }] },
    })
    if (selected && selected.apiKey) return selected
    console.log(`[web_search] deepseek 用户选择的配置不可用(${userSelectedId})，继续回退`)
  }
  // 2. 管理员全局指定的配置
  const configuredId = await getConfiguredDeepseekConfigId()
  if (configuredId) {
    const configured = await prisma.userProviderConfig.findUnique({ where: { id: configuredId } })
    if (configured && configured.provider === 'deepseek' && configured.apiKey) return configured
    console.log(`[web_search] deepseek 指定的配置不可用(${configuredId})，回退到用户可用配置`)
  }
  // 3. 自动：用户可用配置（本人配置排在公开配置之前）
  const configs = await loadAccessibleProviderConfigs(userId)
  return configs.find((c) => c.provider === 'deepseek' && c.apiKey) ?? null
}

async function deepseekSearch(ctx: SearchContext): Promise<SearchResult[]> {
  const cfg = await resolveDeepseekSearchConfig(ctx.userId)
  if (!cfg) throw new EngineFailure('no-key', '未配置 DeepSeek 密钥')

  const base = (cfg.baseURL || DEFAULT_BASE_URLS.deepseek).replace(/\/v1\/?$/, '')
  const res = await fetch(`${base}/v1/tools/search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({ query: ctx.query, count: ctx.limit, need_content: false }),
    signal: ctx.signal,
  })
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new EngineFailure('auth', `HTTP ${res.status}`)
    throw new EngineFailure('http', `HTTP ${res.status}`)
  }

  const data = await res.json().catch(() => null) as { results?: Array<Record<string, unknown>> } | null
  if (!data || !Array.isArray(data.results)) throw new EngineFailure('invalid-response', '响应格式异常')

  const results: SearchResult[] = []
  for (const raw of data.results) {
    const title = cleanText(String(raw?.title ?? ''))
    const url = String(raw?.url ?? '').trim()
    // DeepSeek 的长摘要 summary 信息更完整，优先使用并全文保留（不截断）
    const snippet = cleanText(String(raw?.summary || raw?.snippet || ''))
    if (title && isHttpUrl(url)) results.push({ title, url, snippet })
    if (results.length >= ctx.limit) break
  }
  return results
}

// ---- 百度 HTML ----

async function baiduSearch(ctx: SearchContext): Promise<SearchResult[]> {
  const url = `https://www.baidu.com/s?wd=${encodeURIComponent(ctx.query)}&rn=${Math.min(ctx.limit * 2, 20)}&ie=utf-8`
  const res = await fetch(url, {
    headers: browserHeaders({ Referer: 'https://www.baidu.com/' }),
    signal: ctx.signal,
  })
  if (!res.ok) throw new EngineFailure('http', `HTTP ${res.status}`)
  const html = await res.text()
  const $ = cheerio.load(html)
  const results: SearchResult[] = []

  $('div.result, div.result-op, div.c-container').each((_, el) => {
    if (results.length >= ctx.limit) return false
    const $el = $(el)
    const titleEl = $el.find('h3 a').first()
    const title = cleanText(titleEl.text())
    if (!title) return
    // 容器 mu 属性是真实目标地址；缺失或百度内部推荐地址时退回跳转链接
    const mu = ($el.attr('mu') || '').trim()
    const href = (titleEl.attr('href') || '').trim()
    const link = isHttpUrl(mu) && !/nourl|recommend_list/.test(mu) ? mu : (isHttpUrl(href) ? href : '')
    if (!link) return
    const snippet = cleanText(
      $el.find('.c-abstract').first().text() ||
      $el.find('[class*="summary"]').first().text() ||
      $el.find('[class*="content-right"]').first().text() ||
      $el.find('.c-span-last').first().text()
    )
    results.push({ title, url: link, snippet })
  })

  if (!results.length && looksLikeBotWall(html)) throw new EngineFailure('bot-wall', '百度返回验证页')
  return results
}

// ---- 360 搜索 HTML ----

async function so360Search(ctx: SearchContext): Promise<SearchResult[]> {
  const url = `https://www.so.com/s?q=${encodeURIComponent(ctx.query)}`
  const res = await fetch(url, {
    headers: browserHeaders({ Referer: 'https://www.so.com/' }),
    signal: ctx.signal,
  })
  if (!res.ok) throw new EngineFailure('http', `HTTP ${res.status}`)
  const html = await res.text()
  const $ = cheerio.load(html)
  const results: SearchResult[] = []

  $('li.res-list').each((_, el) => {
    if (results.length >= ctx.limit) return false
    const $el = $(el)
    const titleEl = $el.find('h3 a').first()
    const title = cleanText(titleEl.text())
    const link = (titleEl.attr('href') || '').trim()
    if (!title || !isHttpUrl(link)) return
    const snippet = cleanText(
      $el.find('p.res-desc').first().text() ||
      $el.find('.res-desc').first().text() ||
      $el.find('[class*="summary"]').first().text() ||
      $el.find('.g-ellipsis').first().text()
    )
    results.push({ title, url: link, snippet })
  })

  if (!results.length && looksLikeBotWall(html)) throw new EngineFailure('bot-wall', '360 搜索返回验证页')
  return results
}

// ---- Bing HTML（末位兜底） ----

/**
 * Bing 无 Cookie 抓取有两条 SERP 分支：带 ensearch=1 与模拟浏览器首页表单参数（form=QBLH 等），
 * 两者各自在不同查询上会退化（返回随机无关页），交替使用并做质量校验可互相补位。
 */
type BingRequestMode = 'en' | 'web'

function randomCvid(): string {
  let s = ''
  for (let i = 0; i < 32; i++) s += '0123456789ABCDEF'[Math.floor(Math.random() * 16)]
  return s
}

/** 单次 Bing 搜索请求 */
async function bingRequest(query: string, limit: number, signal: AbortSignal, mode: BingRequestMode): Promise<SearchResult[]> {
  const params = mode === 'web'
    ? `form=QBLH&sp=-1&lq=0&pq=&sc=0-0&qs=n&sk=&cvid=${randomCvid()}&count=${limit}`
    : `count=${limit}&ensearch=1`
  const url = `https://cn.bing.com/search?q=${encodeURIComponent(query)}&${params}`
  const res = await fetch(url, {
    headers: browserHeaders({ Referer: 'https://cn.bing.com/' }),
    signal,
  })
  if (!res.ok) throw new EngineFailure('http', `HTTP ${res.status}`)
  const html = await res.text()
  const $ = cheerio.load(html)
  const results: SearchResult[] = []

  // Bing 桌面版结果在 #b_results > li.b_algo
  $('#b_results > li.b_algo').each((_, el) => {
    if (results.length >= limit) return false
    const $el = $(el)
    const titleEl = $el.find('h2 a').first()
    const title = cleanText(titleEl.text())
    const link = (titleEl.attr('href') || '').trim()
    const snippet = cleanText(
      $el.find('.b_caption p').text() ||
      $el.find('.b_lineclamp2').text() ||
      $el.find('.b_lineclamp3').text() ||
      $el.find('.b_lineclamp4').text() ||
      $el.find('[class*="caption"]').text()
    )
    if (title && link) results.push({ title, url: link, snippet })
  })

  if (!results.length && looksLikeBotWall(html)) throw new EngineFailure('bot-wall', 'Bing 返回验证页')
  return results
}

/**
 * 结果相关性评分：查询词在标题/摘要中的命中占比（0 = 完全无关）。
 * Bing 无 Cookie 抓取遇到长中文词/数字代码开头等查询时，会返回 200 但内容是随机无关页，
 * 用该评分识别退化并触发改写重试，避免把无效结果直接喂给模型。
 */
function scoreBingResults(query: string, results: SearchResult[]): number {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return 0
  const text = results.map((r) => `${r.title} ${r.snippet}`).join(' ').toLowerCase()
  let total = 0
  let hit = 0
  for (const term of terms) {
    total += term.length
    if (text.includes(term)) hit += term.length
  }
  return total ? hit / total : 0
}

/** 针对 Bing 退化诱因的查询改写候选：长中文词拆词、前置代码后移、多词倒序 */
function buildBingFallbackQueries(query: string): string[] {
  const tokens = query.trim().split(/\s+/).filter(Boolean)
  const variants: string[] = []
  const push = (q: string) => {
    const normalized = q.replace(/\s+/g, ' ').trim()
    if (normalized && normalized !== query && !variants.includes(normalized)) variants.push(normalized)
  }

  // 前置纯数字/股票代码等 token 会触发退化，移到末尾
  const first = tokens[0] ?? ''
  if (tokens.length > 1 && /^[0-9A-Za-z.]+$/.test(first) && /\d/.test(first)) {
    push([...tokens.slice(1), first].join(' '))
  }

  // 超过 4 字且无空格的中文长词会被 Bing 拆坏，按 3 字 / 2 字切分重试
  const expandTokens = (size: number) => tokens.map((t) => {
    if (!/^[\u4e00-\u9fff]+$/.test(t) || t.length <= 4) return t
    const parts: string[] = []
    for (let i = 0; i < t.length; i += size) parts.push(t.slice(i, i + size))
    return parts.join(' ')
  }).join(' ')
  push(expandTokens(3))
  push(expandTokens(2))

  // 多词倒序：例如「火锅 海底捞」只命中首个词时，换成「海底捞 火锅」
  if (tokens.length >= 2 && tokens.length <= 4) push([...tokens].reverse().join(' '))
  return variants
}

async function bingSearch(ctx: SearchContext): Promise<SearchResult[]> {
  const attempts: Array<{ query: string; mode: BingRequestMode }> = [
    { query: ctx.query, mode: 'en' },
    { query: ctx.query, mode: 'web' },
    ...buildBingFallbackQueries(ctx.query).map((query) => ({ query, mode: 'en' as const })),
  ]
  let best: { query: string; mode: BingRequestMode; results: SearchResult[]; score: number } | null = null

  for (const { query, mode } of attempts) {
    if (ctx.signal.aborted) break
    let results: SearchResult[]
    try {
      results = await bingRequest(query, ctx.limit, ctx.signal, mode)
    } catch (err) {
      if (!best) throw err
      break
    }
    const score = results.length ? scoreBingResults(query, results) : 0
    if (!best || score > best.score) best = { query, mode, results, score }
    // 命中率足够高直接采用，否则继续尝试其他请求模式/改写候选
    if (score >= 0.8) {
      if (query !== ctx.query) console.log(`[web_search] bing 改写查询生效: "${ctx.query}" -> "${query}"`)
      return results
    }
  }

  if (!best || !best.results.length) {
    if (best && !best.results.length) return []
    throw new EngineFailure('irrelevant', '未返回与查询相关的结果')
  }
  if (best.score === 0) throw new EngineFailure('irrelevant', '返回结果与查询无关')
  if (best.query !== ctx.query) {
    console.log(`[web_search] bing 改写查询生效: "${ctx.query}" -> "${best.query}" (score=${best.score.toFixed(2)})`)
  }
  return best.results
}

// ---- 引擎注册表 ----

const ENGINES: Record<SearchEngineId, EngineDef> = {
  deepseek: { id: 'deepseek', fullSnippet: true, search: deepseekSearch },
  baidu: { id: 'baidu', search: baiduSearch },
  '360': { id: '360', search: so360Search },
  bing: { id: 'bing', search: bingSearch },
}

function classifyFailure(err: unknown): { kind: FailureKind; message: string } {
  if (err instanceof EngineFailure) return { kind: err.kind, message: err.message }
  const e = err as { name?: string; message?: string } | null
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') return { kind: 'timeout', message: '请求超时' }
  return { kind: 'http', message: e?.message || '网络错误' }
}

function sanitizeResults(results: SearchResult[], fullSnippet: boolean): SearchResult[] {
  return results.map((r) => ({
    title: sanitizeText(r.title, TITLE_MAX_LEN),
    url: r.url,
    // DeepSeek summary 全文保留，仅做注入话术清洗；其余引擎维持 500 字截断
    snippet: sanitizeText(r.snippet, fullSnippet ? Number.POSITIVE_INFINITY : SNIPPET_MAX_LEN),
  }))
}

/** 按配置的回退顺序尝试引擎，首个成功即返回；失败按分类冷却并继续下一个 */
async function runSearch(
  query: string,
  limit: number,
  order: readonly SearchEngineId[],
  userId: string,
): Promise<{ engine: SearchEngineId; results: SearchResult[] }> {
  const startedAt = Date.now()
  const failures: string[] = []

  for (const id of order) {
    const engine = ENGINES[id]
    const key = cooldownKey(id, userId)
    if (isCooling(key)) {
      console.log(`[web_search] ${id} skipped (cooldown)`)
      continue
    }

    const remaining = TOTAL_BUDGET_MS - (Date.now() - startedAt)
    if (remaining <= 0) break
    const timeoutMs = Math.min(ENGINE_TIMEOUT_MS, remaining)

    try {
      const results = await engine.search({
        query,
        limit,
        userId,
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!results.length) throw new EngineFailure('empty', '未返回有效结果')
      cooldowns.delete(key)
      console.log(`[web_search] ${id}: query="${query}" found=${results.length}`)
      return { engine: id, results }
    } catch (err) {
      const failure = classifyFailure(err)
      // 用户侧问题（没配 key / key 无效）不冷却，方便配置后立即生效
      if (failure.kind !== 'no-key' && failure.kind !== 'auth') {
        cooldowns.set(key, Date.now() + COOLDOWN_MS)
      }
      console.log(`[web_search] ${id} failed (${failure.kind}): ${failure.message}`)
      failures.push(`${id}: ${failure.message}`)
    }
  }

  if (failures.length === 0) throw new ToolError('所有搜索引擎均处于冷却中，请稍后重试', true)
  throw new ToolError(`搜索失败: ${failures.join('; ')}`, true)
}

export const webSearchTool: ToolDef = {
  name: 'web_search',
  displayName: '网络搜索',
  promptHint: '判断分类、商家等信息不足时搜索获取参考',
  description: '网络搜索。当判断分类、商家、产品等信息不足时，可通过搜索引擎获取参考信息。例如：不确定某商家的行业分类、查询某产品的用途等。',
  requireConfirm: false,
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: '搜索关键词' },
      maxResults: { type: 'number', description: '返回结果数量，默认 5，最多 10' },
    },
    required: ['query'],
  },

  async execute(args: any, ctx: ToolContext) {
    const { query, maxResults } = args as { query: string; maxResults?: number }
    const limit = Math.min(maxResults || 5, 10)

    try {
      const order = await getConfiguredSearchOrder()
      const { engine, results } = await runSearch(query, limit, order, ctx.userId)
      const sanitized = sanitizeResults(results, !!ENGINES[engine].fullSnippet)
      return {
        engine,
        query,
        count: sanitized.length,
        results: sanitized,
      }
    } catch (err) {
      if (err instanceof ToolError) throw err
      throw new ToolError(`搜索失败: ${(err as Error)?.message || '网络错误'}`, true)
    }
  },
}
