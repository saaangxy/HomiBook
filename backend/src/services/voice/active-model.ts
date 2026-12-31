import fs from 'node:fs'
import path from 'node:path'
import { getVoiceRootDir } from './manifest.js'

/**
 * 服务端「当前激活的离线识别引擎」持久化状态。
 * 服务端同一时间只允许一个引擎驻留内存（SenseVoice 或 TinyASR 的某一个语言包）：
 * 加载新引擎/新语言包时先卸载旧引擎，并把激活状态写到 uploads/voice/active.json，
 * 服务重启后按该文件恢复（历史迁移：无 active.json 时回退 SenseVoice 目录下的 .server-loaded 标记）。
 */
export type ActiveEngine = 'sensevoice' | 'tinyasr'

export interface ActiveModelState {
  engine: ActiveEngine
  /** engine=tinyasr 时加载的语言包 id */
  packId?: string
}

function activeFile(): string {
  return path.join(getVoiceRootDir(), 'active.json')
}

export function getActiveModel(): ActiveModelState | null {
  try {
    const raw = fs.readFileSync(activeFile(), 'utf8')
    const parsed = JSON.parse(raw) as Partial<ActiveModelState> | null
    if (!parsed || (parsed.engine !== 'sensevoice' && parsed.engine !== 'tinyasr')) return null
    return {
      engine: parsed.engine,
      ...(parsed.packId ? { packId: parsed.packId } : {}),
    }
  } catch {
    return null
  }
}

export function setActiveModel(state: ActiveModelState): void {
  try {
    const file = activeFile()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify(state))
  } catch { /* 状态持久化失败不影响本次加载 */ }
}

/** 只有当前激活引擎匹配时才清除，避免卸载旧引擎时误清掉新引擎的状态 */
export function clearActiveModel(engine: ActiveEngine): void {
  const current = getActiveModel()
  if (!current || current.engine !== engine) return
  try {
    fs.rmSync(activeFile(), { force: true })
  } catch { /* ignore */ }
}
