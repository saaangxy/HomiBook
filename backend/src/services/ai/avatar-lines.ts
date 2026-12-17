/**
 * 桌宠角色台词生成：根据角色形象 + 语气，让 LLM 写角色台词；
 * 或者结合宠物当前所站页面元素（卡片 / 列表行 / 按钮 / 图表）生成一句贴合的互动台词。
 *
 * 使用账号已配置的 AI 模型（优先简单模型，其次复杂模型），不引入新的配置项。
 */
import { generateText } from 'ai'
import { createModel, DEFAULT_BASE_URLS, type ProviderType } from './providers.js'
import { loadAIConfig } from './chat/session.js'
import { loadUserProviderConfig } from './security.js'

const TONES = [
  '元气', '温柔', '沉稳', '俏皮', '冷淡', '傲娇',
  '慵懒', '毒舌', '治愈', '中二',
] as const
const TONE_DEFAULT = ''
const MAX_LINE_LENGTH = 50
const MAX_LINES = 10

const SURFACE_KIND_LABEL: Record<string, string> = {
  card: '卡片',
  dialog: '弹窗',
  row: '列表行',
  button: '按钮',
  chart: '图表',
}

export interface AvatarLineContextInput {
  kind?: string
  title?: string
  summary?: string
  /** 场景：落到元素上主动冒泡 landing / 用户戳角色互动 interact */
  scene?: 'landing' | 'interact'
}

export interface AvatarLinesInput {
  /** 角色名称（形象名 / 包名） */
  name?: unknown
  /** 角色描述 / 形象简介 */
  description?: unknown
  /** 形象类型：petx = 精灵图，live2d = Live2D */
  kind?: unknown
  /** 语气预设 */
  tone?: unknown
  /** 用户自定义提示词（补充要求，例如希望角色多说什么） */
  prompt?: unknown
  /** 生成条数（上下文模式最多 3 句，非上下文模式最多 10 句） */
  count?: unknown
  /** 当前所站页面元素内容：结合标题/摘要/类型与场景生成贴合台词 */
  context?: unknown
}

function cleanText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

function sanitizeTone(value: unknown): string {
  if (value === '') return TONE_DEFAULT
  return typeof value === 'string' && (TONES as readonly string[]).includes(value)
    ? value
    : TONE_DEFAULT
}

function sanitizeContext(value: unknown): {
  kind: string
  title: string
  summary: string
  scene: 'landing' | 'interact'
} | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const title = cleanText(raw.title, 60)
  const summary = cleanText(raw.summary, 120)
  if (!title && !summary) return null
  const kind = typeof raw.kind === 'string' && raw.kind in SURFACE_KIND_LABEL ? raw.kind : 'card'
  const scene = raw.scene === 'landing' ? 'landing' : 'interact'
  return { kind, title, summary, scene }
}

/** 取出当前用户可用的文本模型：优先简单模型，缺失时退回复杂模型 */
async function resolveTextModel(userId: string) {
  const prefs = await loadAIConfig(userId)
  let config = await loadUserProviderConfig(userId, prefs.simpleProviderConfigId)
  let modelName = prefs.simpleModel
  if (!config || !modelName) {
    config = await loadUserProviderConfig(userId, prefs.complexProviderConfigId)
    modelName = prefs.complexModel
  }
  if (!config || !modelName) {
    throw Object.assign(new Error('尚未配置 AI 模型，请先在「设置 → AI 助手」里配置供应商与模型'), {
      statusCode: 400,
    })
  }
  const provider = config.provider as ProviderType
  const baseURL = config.baseURL || DEFAULT_BASE_URLS[provider] || ''
  return createModel(provider, modelName, { apiKey: config.apiKey || '', baseURL })
}

/** 清理模型输出：去掉思考块、序号、引号、项目符号，拆成一句一行 */
function parseLines(text: string, limit: number): string[] {
  const stripped = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/<think>[\s\S]*$/i, '')
    .trim()
  const seen = new Set<string>()
  const lines: string[] = []
  for (const raw of stripped.split(/\r?\n/)) {
    let line = raw.trim()
    if (!line) continue
    line = line.replace(/^(?:[-*•·]|\d+[.、)\]]|[（(]\d+[)）])\s*/, '')
    line = line.replace(/^["'“”‘’「『\[【]+/, '').replace(/["'“”‘’」』\]】]+$/, '').trim()
    line = line.replace(/[「」]/g, '').trim()
    if (!line) continue
    line = line.slice(0, MAX_LINE_LENGTH)
    if (seen.has(line)) continue
    seen.add(line)
    lines.push(line)
    if (lines.length >= limit) break
  }
  return lines
}

/**
 * 生成角色台词。
 * 带 context 时只生成一句结合该页面元素内容的互动台词；否则按角色形象批量生成。
 */
export async function generateAvatarLines(userId: string, input: AvatarLinesInput): Promise<string[]> {
  const name = cleanText(input.name, 60)
  if (!name) throw Object.assign(new Error('缺少角色名称'), { statusCode: 400 })
  const description = cleanText(input.description, 300)
  const kind = input.kind === 'petx' ? 'petx' : 'live2d'
  const tone = sanitizeTone(input.tone)
  const customPrompt = cleanText(input.prompt, 300)
  const context = sanitizeContext(input.context)
  const count = context
    ? Math.min(3, Math.max(1, Math.round(Number(input.count) || 1)))
    : Math.min(MAX_LINES, Math.max(1, Math.round(Number(input.count) || 6)))

  const model = await resolveTextModel(userId)

  const system =
    '你是桌面宠物角色的台词设计师。请代入下面给出的角色形象与设定，适当添加角色剧集中的台词，写出自然、口语化的短台词。\n' +
    '要求：\n' +
    '- 每句 5~24 个汉字，像角色真的在对用户说话\n' +
    '- 不要出现「AI」「模型」等字眼，不要解释\n' +
    '- 不要加序号、引号或项目符号，也不要用方括号、圆括号、书名号、直角引号「」等任何符号包裹台词\n' +
    '- 只输出台词本身，每句一行'

  const kindLabel = SURFACE_KIND_LABEL[context?.kind ?? 'card'] ?? '卡片'
  const contextText = context
    ? [`内容：${context.title || context.summary}`, context.title && context.summary ? `补充：${context.summary}` : '']
        .filter(Boolean)
        .join('；')
    : ''
  const sceneText =
    context?.scene === 'landing'
      ? `你刚刚跳/落到了这个${kindLabel}上，正站在它上面`
      : `用户戳了戳你，你正站在这个${kindLabel}上`
  const kindHint =
    context?.kind === 'button'
      ? '可以围绕这个按钮的用途或是否需要帮忙按来说，但不要假装已经执行了操作'
      : context?.kind === 'row'
        ? '可以提到这条记录的内容，像在帮忙核对或提醒'
        : context?.kind === 'chart'
          ? '可以点评图表数据或提出分析建议'
          : context?.kind === 'dialog'
            ? '可以提到这个弹窗的主题'
            : '可以自然提到卡片标题或摘要内容，并结合当前场景表达'
  // 固定说明放最前面，动态角色设定与场景放后面，尽量复用不同请求间相同的前缀缓存
  const prompt = [
    '请根据下面的角色设定与场景要求生成角色台词。',
    '输出格式：只输出台词本身，每句单独一行；不要序号、引号、项目符号；不要用方括号、圆括号、书名号、直角引号「」等符号包裹台词；不要解释。',
    '',
    '【角色设定】',
    `角色名称：${name}`,
    `形象类型：${kind === 'petx' ? '桌宠' : 'Live2D 桌宠'}`,
    `角色描述：${description || '（未提供，请结合名称自由发挥）'}`,
    ...(tone ? [`语气风格：${tone}`] : []),
    ...(customPrompt ? [`补充要求：${customPrompt}`] : []),
    '',
    '【生成要求】',
    context
      ? `现在角色${sceneText}，${contextText}。${kindHint}。请写 ${count} 句与此${kindLabel}内容相关、符合上述角色形象和语气的话，每句单独一行。`
      : `请写 ${count} 句适合在用户右键点击角色时随机说出的互动台词，每句单独一行。`,
  ].join('\n')

  let text = ''
  try {
    const result = await generateText({
      model,
      system,
      messages: [{ role: 'user', content: prompt }],
      temperature: context ? 0.8 : 0.95,
      maxOutputTokens: 800,
    })
    text = result.text || ''
  } catch (err) {
    console.error('[avatar-lines] LLM 调用失败:', err)
    throw Object.assign(new Error('AI 台词生成失败，请稍后重试'), { statusCode: 502 })
  }

  const lines = parseLines(text, count)
  if (lines.length === 0) {
    throw Object.assign(new Error('AI 没有返回有效台词，请稍后重试'), { statusCode: 502 })
  }
  return lines
}
