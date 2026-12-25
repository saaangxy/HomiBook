import { z } from 'zod'
import { ALL_PROVIDERS } from '../services/ai/providers.js'

// 供应商取值以后端注册表(ALL_PROVIDERS)为唯一来源,避免与前端列表漂移;
// 存进非法 provider 会让该配置的模型调用直接失败,导致该用户 AI 完全不可用
const providerField = z.string().refine(
  (v) => (ALL_PROVIDERS.map((p) => p.value) as string[]).includes(v),
  { message: '无效的供应商' },
)

// 发送消息
export const sendMessageSchema = z.object({
  sessionId: z.string().optional().describe('会话ID，不传则自动创建新会话'),
  accountBookId: z.string().describe('账本ID'),
  message: z.string().max(5000).default('').describe('消息文本，纯图片时可为空'),
  resendFromMessageId: z.string().optional().describe('从该用户消息节点重新发送（移除该消息及其后的全部消息）'),
  attachmentIds: z.array(z.string()).optional().describe('附件ID列表（小票图片等）'),
  enableWebSearch: z.boolean().optional().describe('是否启用网络搜索工具'),
}).refine((data) => data.message.trim().length > 0 || (data.attachmentIds && data.attachmentIds.length > 0), {
  message: '消息内容或附件至少需要提供一个',
  path: ['message'],
})

// 创建会话
export const createSessionSchema = z.object({
  title: z.string().max(100).optional().describe('会话标题'),
  modelProvider: z.string().optional().describe('模型供应商'),
  modelName: z.string().optional().describe('模型名称'),
  accountBookId: z.string().optional().describe('关联账本ID'),
})

// 更新会话
export const updateSessionSchema = z.object({
  title: z.string().max(100).optional().describe('会话标题'),
  modelProvider: z.string().optional().describe('模型供应商'),
  modelName: z.string().optional().describe('模型名称'),
  status: z.enum(['active', 'archived']).optional().describe('会话状态'),
})

// 确认/拒绝操作（始终批量）
export const confirmActionSchema = z.object({
  decisions: z.array(z.object({
    toolCallId: z.string().describe('工具调用ID'),
    approved: z.boolean().describe('是否批准'),
    data: z.object({}).passthrough().optional().describe('附加数据（导入 overrides / suggest_options 的 values / switch_book 的 bookId）'),
  })).min(1).describe('决策列表'),
  /** 本轮联网开关:与 /send 同口径,续写时同样要在执行层拦截 web 工具(不传视为开启) */
  enableWebSearch: z.boolean().optional().describe('是否启用网络搜索工具'),
})

// 更新助手配置
export const updateAIConfigSchema = z.object({
  enabled: z.boolean().optional().describe('是否启用 AI 助手'),
  simpleProviderConfigId: z.string().nullable().optional().describe('简单任务供应商配置ID'),
  simpleModel: z.string().optional().describe('简单任务模型'),
  complexProviderConfigId: z.string().nullable().optional().describe('复杂任务供应商配置ID'),
  complexModel: z.string().optional().describe('复杂任务模型'),
  autoConfirmCreate: z.boolean().optional().describe('是否自动确认创建操作'),
  language: z.string().optional().describe('回复语言，如 zh-CN'),
  temperature: z.number().min(0).max(2).optional().describe('温度参数 0-2'),
  maxTokens: z.number().min(1).max(1000000).optional().describe('最大输出token数'),
  maxSteps: z.number().min(1).max(100).optional().describe('最大工具调用步数'),
  visionProviderConfigId: z.string().nullable().optional().describe('视觉识别供应商配置ID'),
  visionModel: z.string().optional().describe('视觉识别模型'),
  disabledTools: z.array(z.string()).optional().describe('已禁用的工具名称列表'),
})

// 供应商配置
export const createProviderConfigSchema = z.object({
  name: z.string().optional().describe('配置名称'),
  provider: providerField.describe('供应商类型：openai/anthropic/deepseek等'),
  apiKey: z.string().optional().describe('API密钥'),
  baseURL: z.string().optional().describe('API基础URL'),
  models: z.string().optional().describe('可用模型列表，逗号分隔'),
  temperature: z.number().min(0).max(2).nullable().optional().describe('默认温度'),
  maxTokens: z.number().min(1).max(1000000).nullable().optional().describe('默认最大token'),
  contextWindow: z.number().int().min(1024).max(10000000).nullable().optional().describe('模型上下文窗口大小（token）'),
  multimodal: z.boolean().optional().describe('是否为多模态模型：聊天图片直接发送给该模型，不调用 OCR 工具'),
  shared: z.boolean().optional().describe('公开给他人使用（其他账号可选用，API Key 不回传）'),
})

export const updateProviderConfigSchema = z.object({
  name: z.string().optional().describe('配置名称'),
  provider: providerField.optional().describe('供应商类型'),
  apiKey: z.string().optional().describe('API密钥'),
  baseURL: z.string().optional().describe('API基础URL'),
  models: z.string().optional().describe('可用模型列表'),
  temperature: z.number().min(0).max(2).nullable().optional().describe('默认温度'),
  maxTokens: z.number().min(1).max(1000000).nullable().optional().describe('默认最大token'),
  contextWindow: z.number().int().min(1024).max(10000000).nullable().optional().describe('模型上下文窗口大小（token）'),
  multimodal: z.boolean().optional().describe('是否为多模态模型：聊天图片直接发送给该模型，不调用 OCR 工具'),
  shared: z.boolean().optional().describe('公开给他人使用（其他账号可选用，API Key 不回传）'),
})
