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

  /** 模型资源地址：每个账号每个模型独立，路径带不可猜测的 UUID */
  assetUrl: (userId: string, modelId: string, entry: string) =>
    `/api/live2d/assets/${encodeURIComponent(userId)}/${encodeURIComponent(modelId)}/${entry
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`,
}
