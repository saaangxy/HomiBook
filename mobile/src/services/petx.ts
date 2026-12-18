import { getBaseUrl, http, uploadFileNative } from './http';

/**
 * PetX 形象包（精灵图宠物）接口。
 *
 *   · 内置包：随部署者的前端发布在 /pets/{pack}/spritesheet.png，清单 /pets/pets.json
 *   · 上传/导入包：/api/petx/packs，静态资源 /api/petx/assets/{userId}/{packId}/...
 * 与 Web 端共用同一套后端接口。
 */

export interface PetxPackRow {
  id: string;
  displayName: string;
  description: string;
  spriteVersionNumber: 1 | 2;
  spritesheet: string;
  animations?: Record<string, { row: number; frames: number }>;
  author?: string;
  tags?: string[];
  size: number;
  createdAt: string;
}

/** 归一化后的形象包（内置/上传统一结构，带完整资源地址） */
export interface PetxPack {
  id: string;
  displayName: string;
  description: string;
  spriteVersionNumber: 1 | 2;
  /** 精灵图在包目录内的相对路径（写入账号配置） */
  entry: string;
  /** 精灵图完整 URL */
  url: string;
  previewUrl?: string;
  animations?: Record<string, { row: number; frames: number }>;
  author?: string;
  tags?: string[];
  source: 'builtin' | 'uploaded';
}

export const BUILTIN_PACK_PREFIX = 'builtin:';

/** 内置形象资源版本号：更换内置形象图片后递增，规避客户端图片缓存 */
export const BUILTIN_PET_ASSET_VERSION = '2';

export type PetxMarketSourceId = 'openpets' | 'codex' | 'codex-origin' | 'petdex';

export interface PetxMarketPet {
  source: PetxMarketSourceId;
  id: string;
  displayName: string;
  description: string;
  author: string;
  thumbnail: string;
  /** 上游只给整张图集时按 8×9 / 8×11 裁第一帧 */
  spriteVersionNumber?: 1 | 2;
  pageUrl: string;
}

export function isBuiltinPackId(packId: string | null | undefined): boolean {
  return !!packId && packId.startsWith(BUILTIN_PACK_PREFIX);
}

function encodePath(rel: string): string {
  return rel
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

export function fetchPetxPacks() {
  return http.get<{ packs: PetxPackRow[] }>('/api/petx/packs');
}

export function uploadPetxPack(fileUri: string) {
  return uploadFileNative<{ pack: PetxPackRow }>(
    `${getBaseUrl()}/api/petx/packs/upload`,
    fileUri,
    'application/zip',
  );
}

export function importPetxPack(url: string) {
  return http.post<{ pack: PetxPackRow }>('/api/petx/packs/import', { url });
}

export function deletePetxPack(id: string) {
  return http.delete<{ success: boolean }>(`/api/petx/packs/${encodeURIComponent(id)}`);
}

/** 在线市场列表（后端分页，已归一化） */
export function fetchPetxMarket(source: PetxMarketSourceId, q = '', page = 1, pageSize = 24) {
  const query = `source=${encodeURIComponent(source)}&q=${encodeURIComponent(q)}&page=${page}&pageSize=${pageSize}`;
  return http.get<{ pets: PetxMarketPet[]; total: number; page: number; pageSize: number }>(
    `/api/petx/market?${query}`,
    { timeoutMs: 30_000 },
  );
}

/** 从在线市场导入：后端下载并归一化成标准形象包 */
export function importPetxMarketPack(source: PetxMarketSourceId, id: string) {
  return http.post<{ pack: PetxPackRow }>('/api/petx/market/import', { source, id }, { timeoutMs: 120_000 });
}

/** 统计色块缩略图用：精灵图地址直接给定 */
export function petxAssetUrl(userId: string, packId: string, rel: string, base?: string | null): string {
  const root = base ?? getBaseUrl();
  return `${root ?? ''}/api/petx/assets/${encodeURIComponent(userId)}/${encodeURIComponent(packId)}/${encodePath(rel)}`;
}

/** 内置包资源地址（/pets/...） */
export function petxBuiltinUrl(rel: string, base?: string | null): string {
  const root = base ?? getBaseUrl();
  return `${root ?? ''}/pets/${encodePath(rel)}?v=${BUILTIN_PET_ASSET_VERSION}`;
}

/** 内置默认形象包兜底（服务端静态清单不可用或为空时使用，与前端发布包保持一致） */
function builtinPacksFallback(base: string): PetxPack[] {
  return [
    {
      id: `${BUILTIN_PACK_PREFIX}homi-cat`,
      displayName: '记账猫',
      description: '内置示例形象：一声招呼、一段奔跑、思考时抬头，都会跟着 AI 助手的状态动起来。',
      spriteVersionNumber: 1,
      entry: 'homi-cat/spritesheet.png',
      url: petxBuiltinUrl('homi-cat/spritesheet.png', base),
      previewUrl: petxBuiltinUrl('homi-cat/preview.png', base),
      author: 'HomiBook',
      tags: ['cat', 'builtin'],
      source: 'builtin',
    },
  ];
}

/** 读取内置包清单并补齐 `builtin:` 前缀与资源地址；读取失败时回退内置默认清单 */
export async function fetchBuiltinPacks(): Promise<PetxPack[]> {
  const base = getBaseUrl();
  if (!base) return [];
  try {
    const raw = await http.get<unknown>(`/pets/pets.json?v=${BUILTIN_PET_ASSET_VERSION}`);
    if (!Array.isArray(raw)) return builtinPacksFallback(base);
    const out: PetxPack[] = [];
    for (const item of raw as Record<string, unknown>[]) {
      if (!item || typeof item !== 'object') continue;
      const slug = typeof item.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(item.id) ? item.id : '';
      const spritesheet = typeof item.spritesheet === 'string' ? item.spritesheet : '';
      if (!slug || !spritesheet || spritesheet.includes('..')) continue;
      const preview = typeof item.preview === 'string' && !item.preview.includes('..') ? item.preview : '';
      out.push({
        id: `${BUILTIN_PACK_PREFIX}${slug}`,
        displayName: typeof item.displayName === 'string' && item.displayName ? item.displayName : slug,
        description: typeof item.description === 'string' ? item.description : '',
        spriteVersionNumber: Number(item.spriteVersionNumber) === 2 ? 2 : 1,
        entry: spritesheet,
        url: petxBuiltinUrl(spritesheet, base),
        previewUrl: preview ? petxBuiltinUrl(preview, base) : undefined,
        author: typeof item.author === 'string' ? item.author : '',
        tags: Array.isArray(item.tags) ? item.tags.filter((t): t is string => typeof t === 'string') : undefined,
        source: 'builtin',
      });
    }
    return out.length > 0 ? out : builtinPacksFallback(base);
  } catch {
    return builtinPacksFallback(base);
  }
}

/** 上传/导入包 → 统一结构 */
export function toPack(row: PetxPackRow, userId: string): PetxPack {
  return {
    id: row.id,
    displayName: row.displayName,
    description: row.description,
    spriteVersionNumber: row.spriteVersionNumber,
    entry: row.spritesheet,
    url: petxAssetUrl(userId, row.id, row.spritesheet),
    animations: row.animations,
    author: row.author,
    tags: row.tags,
    source: 'uploaded',
  };
}
