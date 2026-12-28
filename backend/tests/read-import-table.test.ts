import { describe, expect, it } from 'vitest'
import { columnIndexToLabel, columnLabelToIndex, parseColumnSelection } from '../src/services/ai/tools/read-import-table.js'

describe('columnLabelToIndex / columnIndexToLabel', () => {
  it('Excel 列字母与 1-based 列号互转', () => {
    expect(columnLabelToIndex('A')).toBe(1)
    expect(columnLabelToIndex('z')).toBe(26)
    expect(columnLabelToIndex('AA')).toBe(27)
    expect(columnLabelToIndex('BC')).toBe(55)
    expect(columnLabelToIndex('1A')).toBeNull()
    expect(columnIndexToLabel(1)).toBe('A')
    expect(columnIndexToLabel(26)).toBe('Z')
    expect(columnIndexToLabel(27)).toBe('AA')
    expect(columnIndexToLabel(55)).toBe('BC')
  })
})

describe('parseColumnSelection', () => {
  it('不传或空数组返回全部列', () => {
    expect(parseColumnSelection(undefined, 3)).toEqual({ ok: true, indices: [1, 2, 3] })
    expect(parseColumnSelection([], 3)).toEqual({ ok: true, indices: [1, 2, 3] })
  })

  it('支持列字母与列序号混合,去重保序', () => {
    expect(parseColumnSelection(['A', 3, 'c', 1], 5)).toEqual({ ok: true, indices: [1, 3] })
    expect(parseColumnSelection(['B', 'AA'], 30)).toEqual({ ok: true, indices: [2, 27] })
  })

  it('非法或越界列返回可读错误', () => {
    const bad = parseColumnSelection(['A', 'ZZ'], 5)
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.error).toContain('ZZ')
    expect(parseColumnSelection([0], 5).ok).toBe(false)
    expect(parseColumnSelection('A', 5).ok).toBe(false)
  })
})
