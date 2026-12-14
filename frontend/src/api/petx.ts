import { api } from './http'

/** 后端返回的形象包（上传/导入） */
export interface PetxPackRow {
  id: string
  displayName: string
  description: string
  spriteVersionNumber: 1 | 2
  spritesheet: string
  animations?: Record<string, { row: number; frames: number }>
  author?: string
  tags?: string[]
  size: number
  createdAt: string
}

export type PetxMarketSourceId = 'openpets' | 'codex' | 'codex-origin' | 'petdex'

export interface PetxMarketPet {
  source: PetxMarketSourceId
  id: string
  displayName: string
  description: string
  /** 作者署名，上游没给时为空 */
  author: string
  thumbnail: string
  /** 精灵图版本：有值时说明上游只给整张图集，卡片按 8×9 / 8×11 裁第一帧 */
  spriteVersionNumber?: 1 | 2
  pageUrl: string
}

export const petxApi = {
  /** 当前账号已安装的形象包（内置包由前端清单提供） */
  list: () => api.get<{ packs: PetxPackRow[] }>('/api/petx/packs'),

  upload: (file: File) =>
    api.uploadForm<{ pack: PetxPackRow }>('/api/petx/packs/upload', file, {}),

  /** 从 https 链接导入 zip 形象包 */
  importUrl: (url: string) => api.post<{ pack: PetxPackRow }>('/api/petx/packs/import', { url }),

  remove: (id: string) => api.delete<{ success: boolean }>(`/api/petx/packs/${id}`),

  /** 导出已上传的形象包为 zip 并触发浏览器下载；name 为展示/自定义形象名称 */
  exportPack: (id: string, name?: string) =>
    api.downloadGet(
      `/api/petx/packs/${encodeURIComponent(id)}/export${name ? `?name=${encodeURIComponent(name)}` : ''}`,
    ),

  /** 在线市场列表（后端分页，已归一化） */
  market: (source: PetxMarketSourceId, q: string, page = 1, pageSize = 24) =>
    api.get<{ pets: PetxMarketPet[]; total: number; page: number; pageSize: number }>(
      `/api/petx/market?source=${encodeURIComponent(source)}&q=${encodeURIComponent(q)}` +
        `&page=${page}&pageSize=${pageSize}`,
    ),

  /** 从市场导入：后端下载并归一化成标准形象包 */
  importMarket: (source: PetxMarketSourceId, id: string) =>
    api.post<{ pack: PetxPackRow }>('/api/petx/market/import', { source, id }),

  /** 包内静态资源：精灵图 / pet.json；路径带不可猜测的 uuid */
  assetUrl: (userId: string, packId: string, rel: string) =>
    `/api/petx/assets/${encodeURIComponent(userId)}/${encodeURIComponent(packId)}/${rel
      .split('/')
      .map(encodeURIComponent)
      .join('/')}`,
}
