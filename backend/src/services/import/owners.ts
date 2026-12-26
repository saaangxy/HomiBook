import { matchImportOwnerMember } from '@homibook/core'
import { prisma } from '../../app.js'
import type { ParsedRow } from './shared.js'

/** 「归属人映射」决议:指定账本成员,或显式按默认归属人分配 */
export interface OwnerResolutionInput {
  sourceOwnerName: string
  /** 指定为账本成员 userId */
  targetOwnerId?: string
  /** 不按归属人列分配,使用整批默认归属人 */
  useDefault?: boolean
}

export interface OwnerMember {
  id: string
  name: string
  email?: string | null
  username?: string | null
}

export interface UnmatchedOwner {
  sourceOwnerName: string
  rowCount: number
}

/**
 * 按行解析「归属人」列(账单中的归属人名称 → 账本成员):
 * 显式决议 > DB 归属人映射规则 > 成员昵称/邮箱/用户名自动匹配。
 * 未解析的名称进入 unmatchedOwners,由预览页/导入卡片「归属人映射」指定(或选「默认归属人」)。
 */
export async function applyOwnerMappings(
  source: string,
  rows: ParsedRow[],
  accountBookId: string,
  ownerResolutions?: OwnerResolutionInput[],
): Promise<{
  members: OwnerMember[]
  ownerMatched: Record<string, string>
  unmatchedOwners: UnmatchedOwner[]
}> {
  const names: string[] = []
  const rowCount = new Map<string, number>()
  for (const r of rows) {
    const name = (r.ownerName || '').trim()
    if (!name) continue
    if (!rowCount.has(name)) names.push(name)
    rowCount.set(name, (rowCount.get(name) || 0) + 1)
  }
  if (names.length === 0) return { members: [], ownerMatched: {}, unmatchedOwners: [] }

  // 账本成员(账本所有者 + 成员):校验目标 id 与自动匹配都用它
  const book = await prisma.accountBook.findUnique({
    where: { id: accountBookId },
    select: {
      owner: { select: { id: true, nickname: true, email: true, username: true } },
      members: { select: { user: { select: { id: true, nickname: true, email: true, username: true } } } },
    },
  })
  const userList = [
    ...(book?.owner ? [book.owner] : []),
    ...(book?.members.map(m => m.user) ?? []),
  ]
  const seen = new Set<string>()
  const members: OwnerMember[] = []
  for (const u of userList) {
    if (seen.has(u.id)) continue
    seen.add(u.id)
    members.push({
      id: u.id,
      name: u.nickname || u.email || u.username,
      email: u.email,
      username: u.username,
    })
  }
  const memberIds = new Set(members.map(m => m.id))

  const explicit = new Map<string, OwnerResolutionInput>()
  for (const res of ownerResolutions ?? []) {
    const key = (res.sourceOwnerName || '').trim()
    if (key) explicit.set(key, res)
  }

  // 该来源下已有的归属人映射规则(目标成员已不在账本时忽略规则,回到自动匹配)
  const rules = await prisma.importOwnerMapping.findMany({
    where: { source, sourceOwnerName: { in: names } },
  })
  const ruleBySource = new Map(rules.map(r => [r.sourceOwnerName, r.targetOwnerId]))

  // 值:成员 id = 解析到成员;null = 显式按默认归属人;undefined = 未决
  const resolvedBySource = new Map<string, string | null>()
  for (const name of names) {
    const res = explicit.get(name)
    if (res?.useDefault) {
      resolvedBySource.set(name, null)
      continue
    }
    const explicitId = (res?.targetOwnerId || '').trim()
    if (explicitId && memberIds.has(explicitId)) {
      resolvedBySource.set(name, explicitId)
      continue
    }
    const ruleId = ruleBySource.get(name)
    if (ruleId && memberIds.has(ruleId)) {
      resolvedBySource.set(name, ruleId)
      continue
    }
    const autoId = matchImportOwnerMember(name, members)
    if (autoId) resolvedBySource.set(name, autoId)
  }

  // 写回每行:解析到成员 → ownerId;默认/未决 → null(执行期回退整批 ownerId)
  for (const r of rows) {
    const name = (r.ownerName || '').trim()
    if (!name) continue
    r.ownerId = resolvedBySource.get(name) ?? null
  }

  // 来源归属人名 → 成员 id;空字符串表示「显式按默认归属人」
  const ownerMatched: Record<string, string> = {}
  const unmatchedOwners: UnmatchedOwner[] = []
  for (const name of names) {
    const resolved = resolvedBySource.get(name)
    if (typeof resolved === 'string') ownerMatched[name] = resolved
    else if (resolved === null) ownerMatched[name] = ''
    else unmatchedOwners.push({ sourceOwnerName: name, rowCount: rowCount.get(name) || 0 })
  }

  return { members, ownerMatched, unmatchedOwners }
}
