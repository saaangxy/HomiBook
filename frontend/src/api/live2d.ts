import { api } from './http'
import type { AiAvatarConfig } from '@/stores/ai-avatar'

export type Live2DVersion = 'cubism2' | 'cubism4'

export interface Live2DVariant {
  /** 服装名，来自文件名（default、2016.xmas.1 …） */
  name: string
  /** 该服装对应的 model JSON 相对路径 */
  entry: string
}

export interface Live2DModelInfo {
  id: string
  name: string
  /** cubism2 = .model.json；cubism4 = Cubism 3/4 的 .model3.json */
  version: Live2DVersion
  /** 默认服装的模型 JSON 相对路径 */
  entry: string
  /** 同一模型下的全部服装；没有多套服装时只有一项 */
  variants: Live2DVariant[]
  size: number
  createdAt: string
  /** 预览图版本（后端已保存预览图时存在）：地址带上它即可长期缓存 */
  previewVersion?: number
}

export interface AvatarLineContext {
  /** 页面元素类型：card / dialog / row / button / chart */
  kind?: string
  title: string
  summary?: string
  /** 场景：落到元素上冒泡 landing / 用户戳角色互动 interact */
  scene?: 'landing' | 'interact'
}

export interface AvatarLinesPayload {
  name: string
  description?: string
  kind?: 'live2d' | 'petx'
  tone?: string
  /** 用户自定义提示词（补充生成要求） */
  prompt?: string
  count?: number
  /** 当前所站页面元素内容：给了就只生成一句结合该内容的互动台词 */
  context?: AvatarLineContext
}

export const live2dApi = {
  list: () => api.get<{ models: Live2DModelInfo[] }>('/api/live2d/models'),

  /** 部署者是否开启了用户模型上传（运行时读取后端开关） */
  uploadStatus: () => api.get<{ enabled: boolean }>('/api/live2d/upload-status'),

  /** 当前账号的桌宠外观配置；从未保存过时返回 null */
  getConfig: () => api.get<{ config: AiAvatarConfig | null }>('/api/live2d/config'),

  /** 保存桌宠外观配置（按账号存后端，跨设备同步） */
  saveConfig: (config: AiAvatarConfig) =>
    api.put<{ success: boolean; config: AiAvatarConfig }>('/api/live2d/config', config),

  upload: (file: File) =>
    api.uploadForm<{ model: Live2DModelInfo; warnings?: string[] }>('/api/live2d/models', file, {}),

  remove: (id: string) => api.delete<{ success: boolean }>(`/api/live2d/models/${id}`),

  /** 保存模型预览图（前端渲染截图后回传，列表直接加载该图片） */
  savePreview: (modelId: string, entry: string, image: string) =>
    api.put<{ previewUrl: string; previewVersion: number }>(
      `/api/live2d/models/${encodeURIComponent(modelId)}/preview`,
      { entry, image },
    ),

  /** 模型预览图地址（后端已保存过时用） */
  previewUrl: (userId: string, modelId: string, entry: string, version: number) =>
    `/api/live2d/previews/${encodeURIComponent(userId)}/${encodeURIComponent(modelId)}` +
    `?entry=${encodeURIComponent(entry)}&v=${version}`,

  /** 模型资源地址：每个账号每个模型独立，路径带不可猜测的 UUID */
  assetUrl: (userId: string, modelId: string, entry: string) =>
    `/api/live2d/assets/${encodeURIComponent(userId)}/${encodeURIComponent(modelId)}/${entry
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`,

  /** 让 AI 根据角色形象 / 当前卡片按钮内容生成角色台词 */
  generateAvatarLines: (payload: AvatarLinesPayload) =>
    api.post<{ lines: string[] }>('/api/live2d/avatar-lines', payload),
}
