import { prisma } from '../../app.js'

/** 与前端/台词语气预设保持一致 */
const TONES = [
  '元气', '温柔', '沉稳', '俏皮', '冷淡', '傲娇',
  '慵懒', '毒舌', '治愈', '中二',
] as const
const CONFIG_KEY_PREFIX = 'ai_live2d_config:'

export interface PetInjectionInfo {
  /** 桌宠语气；空串表示未指定（不追加到助手提示词） */
  voiceTone: string
  /** 已选择形象（Live2D 模型 / 桌宠包）的名称；未选择时为空串 */
  avatarName: string
}

/**
 * 读取账号已保存的桌宠配置中，供助手提示词动态注入使用的信息：
 * - 语气：未配置时返回空串（不追加）；旧配置缺少字段时也保持为空
 * - 形象名称：未选择形象时返回空串
 */
export async function getPetInjectionInfo(userId: string): Promise<PetInjectionInfo> {
  const row = await prisma.systemConfig
    .findUnique({ where: { key: `${CONFIG_KEY_PREFIX}${userId}` } })
    .catch(() => null)
  if (!row) return { voiceTone: '', avatarName: '' }
  try {
    const parsed = JSON.parse(row.value) as {
      kind?: unknown
      modelName?: unknown
      packName?: unknown
      voiceTone?: unknown
    }
    const voiceTone =
      typeof parsed.voiceTone === 'string' && (TONES as readonly string[]).includes(parsed.voiceTone)
        ? parsed.voiceTone
        : ''
    const selectedName =
      parsed.kind === 'petx'
        ? typeof parsed.packName === 'string' ? parsed.packName : ''
        : typeof parsed.modelName === 'string' ? parsed.modelName : ''
    return { voiceTone, avatarName: selectedName.trim() }
  } catch {
    return { voiceTone: '', avatarName: '' }
  }
}
