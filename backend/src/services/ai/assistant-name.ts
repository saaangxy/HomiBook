import { prisma } from '../../app.js'

/**
 * 助手个性化配置按账号隔离存储。
 *
 * 项目没有独立的用户偏好表，这里复用 systemConfig 的键值存储，避免为几个字段新增数据库列：
 * - `ai_assistant_name:{userId}`     助手名称
 * - `ai_user_address:{userId}`       模型对用户的称呼
 * - `ai_prompt_injection:{userId}`   用户自定义提示词（人设 / 规则 / 注意事项）
 * - `ai_assistant_greeting:{userId}` 自定义打招呼文本（只影响界面欢迎语，不进提示词）
 *
 * 前三者都会拼进系统提示词；修改后当前会话的前缀缓存会失效（设置页有提示）。
 */

const NAME_KEY_PREFIX = 'ai_assistant_name:'
const ADDRESS_KEY_PREFIX = 'ai_user_address:'
const INJECTION_KEY_PREFIX = 'ai_prompt_injection:'
const GREETING_KEY_PREFIX = 'ai_assistant_greeting:'

/** 与前端输入框上限一致 */
const MAX_NAME_LENGTH = 20
const MAX_ADDRESS_LENGTH = 20
const MAX_INJECTION_LENGTH = 2000
const MAX_GREETING_LENGTH = 200

export interface AssistantProfile {
  name: string
  /** 模型对用户的称呼，例如「主人」「小明」 */
  userAddress: string
  /** 自定义补充提示词：人设、规则、注意事项 */
  promptInjection: string
  /** 自定义打招呼文本（支持 {name} 占位） */
  greeting: string
}

/** 单行文本：去掉控制字符与引号，避免破坏提示词里的「xxx」句式 */
function sanitizeInline(raw: unknown, max: number): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[「」“”"'`]/g, '')
    .trim()
    .slice(0, max)
}

export function sanitizeAssistantName(raw: unknown): string {
  return sanitizeInline(raw, MAX_NAME_LENGTH)
}

export function sanitizeUserAddress(raw: unknown): string {
  return sanitizeInline(raw, MAX_ADDRESS_LENGTH)
}

/** 多行文本：保留换行与制表符，其余控制字符去掉 */
export function sanitizePromptInjection(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_INJECTION_LENGTH)
}

export function sanitizeGreeting(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, MAX_GREETING_LENGTH)
}

function nameKey(userId: string) {
  return `${NAME_KEY_PREFIX}${userId}`
}

function addressKey(userId: string) {
  return `${ADDRESS_KEY_PREFIX}${userId}`
}

function injectionKey(userId: string) {
  return `${INJECTION_KEY_PREFIX}${userId}`
}

function greetingKey(userId: string) {
  return `${GREETING_KEY_PREFIX}${userId}`
}

export async function getAssistantProfile(userId: string): Promise<AssistantProfile> {
  const keys = [nameKey(userId), addressKey(userId), injectionKey(userId), greetingKey(userId)]
  const rows = await prisma.systemConfig.findMany({ where: { key: { in: keys } } })
  const values = new Map(rows.map((row) => [row.key, row.value]))
  return {
    name: sanitizeAssistantName(values.get(keys[0]) ?? ''),
    userAddress: sanitizeUserAddress(values.get(keys[1]) ?? ''),
    promptInjection: sanitizePromptInjection(values.get(keys[2]) ?? ''),
    greeting: sanitizeGreeting(values.get(keys[3]) ?? ''),
  }
}

/** 空字符串表示恢复默认（删除该键） */
async function writeValue(key: string, value: string) {
  if (!value) {
    await prisma.systemConfig.delete({ where: { key } }).catch(() => {})
    return
  }
  await prisma.systemConfig.upsert({
    where: { key },
    create: { key, value },
    update: { value },
  })
}

export async function setAssistantProfile(
  userId: string,
  patch: { name?: unknown; userAddress?: unknown; promptInjection?: unknown; greeting?: unknown },
): Promise<AssistantProfile> {
  if (patch.name !== undefined) {
    await writeValue(nameKey(userId), sanitizeAssistantName(patch.name))
  }
  if (patch.userAddress !== undefined) {
    await writeValue(addressKey(userId), sanitizeUserAddress(patch.userAddress))
  }
  if (patch.promptInjection !== undefined) {
    await writeValue(injectionKey(userId), sanitizePromptInjection(patch.promptInjection))
  }
  if (patch.greeting !== undefined) {
    await writeValue(greetingKey(userId), sanitizeGreeting(patch.greeting))
  }
  return getAssistantProfile(userId)
}
