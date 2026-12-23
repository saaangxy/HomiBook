import { describe, expect, it } from 'vitest'
import { buildLatestChain } from '../src/services/ai/chat/history.js'

interface Row {
  id: string
  parentMessageId: string | null
}

describe('AI 单消息链', () => {
  it('线性链按顺序完整返回', () => {
    const rows: Row[] = [
      { id: 'u1', parentMessageId: null },
      { id: 'a1', parentMessageId: 'u1' },
      { id: 'u2', parentMessageId: 'a1' },
      { id: 'a2', parentMessageId: 'u2' },
    ]
    expect(buildLatestChain(rows).map((r) => r.id)).toEqual(['u1', 'a1', 'u2', 'a2'])
  })

  it('历史遗留的多分支数据只取最新一条链', () => {
    // u1 下有两版回复 a1-old / a1-new；旧版本继续到 u2-old，新版本继续到 u2-new/a2
    const rows: Row[] = [
      { id: 'u1', parentMessageId: null },
      { id: 'a1-old', parentMessageId: 'u1' },
      { id: 'u2-old', parentMessageId: 'a1-old' },
      { id: 'a1-new', parentMessageId: 'u1' },
      { id: 'u2-new', parentMessageId: 'a1-new' },
      { id: 'a2', parentMessageId: 'u2-new' },
    ]
    expect(buildLatestChain(rows).map((r) => r.id)).toEqual(['u1', 'a1-new', 'u2-new', 'a2'])
  })

  it('首条消息父为 greeting 或父不存在时视为根', () => {
    const rows: Row[] = [
      { id: 'u1', parentMessageId: 'greeting' },
      { id: 'a1', parentMessageId: 'u1' },
    ]
    expect(buildLatestChain(rows).map((r) => r.id)).toEqual(['u1', 'a1'])
    expect(buildLatestChain([])).toEqual([])
  })
})
