import type { ToolDef } from './types.js'
import { ToolError } from '../security.js'
import { IMPORT_FILE_MISSING, loadImportFile } from '../../import/attachment-file.js'
import { isExcelFile, isPdfFile, readTableRows } from '../../import/parsers.js'

const DEFAULT_ROWS = 50
const MAX_ROWS = 200

/** Excel 列字母 → 1-based 列号(A=1, Z=26, AA=27) */
export function columnLabelToIndex(label: string): number | null {
  const s = label.trim().toUpperCase()
  if (!/^[A-Z]+$/.test(s)) return null
  let n = 0
  for (const ch of s) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n
}

/** 1-based 列号 → Excel 列字母 */
export function columnIndexToLabel(index: number): string {
  let n = index
  let label = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    label = String.fromCharCode(65 + rem) + label
    n = Math.floor((n - 1) / 26)
  }
  return label || 'A'
}

/**
 * 解析列选择参数:
 * - 支持 Excel 列字母("A"/"BC")或 1-based 列序号(1/"3");
 * - 不传/空数组 → 全部列;
 * - 去重保序;非法/越界返回 error(交给模型改正重试)。
 */
export function parseColumnSelection(
  columns: unknown,
  totalColumns: number,
): { ok: true; indices: number[] } | { ok: false; error: string } {
  if (columns === undefined || columns === null) {
    return { ok: true, indices: Array.from({ length: totalColumns }, (_, i) => i + 1) }
  }
  if (!Array.isArray(columns)) return { ok: false, error: 'columns 必须是数组(元素为列字母如 "A" 或 1-based 列序号)' }
  if (columns.length === 0) {
    return { ok: true, indices: Array.from({ length: totalColumns }, (_, i) => i + 1) }
  }
  const out: number[] = []
  const seen = new Set<number>()
  for (const raw of columns) {
    let idx: number | null = null
    if (typeof raw === 'number' && Number.isInteger(raw)) idx = raw
    else if (typeof raw === 'string') {
      const s = raw.trim()
      if (!s) continue
      if (/^\d+$/.test(s)) idx = Number(s)
      else idx = columnLabelToIndex(s)
    }
    if (idx == null || idx < 1 || idx > totalColumns) {
      return { ok: false, error: `列标识「${String(raw)}」非法或超出范围(共 ${totalColumns} 列,可用 A~${columnIndexToLabel(totalColumns)} 或 1~${totalColumns})` }
    }
    if (!seen.has(idx)) {
      seen.add(idx)
      out.push(idx)
    }
  }
  return { ok: true, indices: out }
}

export const readImportTableTool: ToolDef = {
  name: 'read_import_table',
  displayName: '读取表格数据',
  promptHint: '读取附件 CSV/Excel/文字层 PDF 表格的任意行/列,用于确认表头行、列含义、金额正负或无类型列情况',
  description: '只读查看附件表格(csv/xlsx/文字层 pdf)的任意行列原始数据。表头识别不准、需要看更多行确认列含义、判断金额正负/无类型列规则时使用;不写入任何数据。',
  // 返回的是通用表格片段,前端无需专用卡片,仅保留工具调用结果方便排查
  requireConfirm: false,
  parameters: {
    type: 'object',
    properties: {
      attachmentId: { type: 'string', description: '账单附件的 attachmentId(取自本轮附件清单),不要传文件名' },
      startRow: { type: 'integer', description: '起始行号(从 1 开始,含表头/空行在内的原始行号);默认 1' },
      endRow: { type: 'integer', description: '结束行号(含);默认 startRow+49,单次最多 200 行' },
      columns: {
        type: 'array',
        description: '要读取的列(可选):列字母如 ["A","C"] 或 1-based 列序号 [1,3];不传返回全部列',
        items: { anyOf: [{ type: 'string' }, { type: 'number' }] },
      },
    },
    required: ['attachmentId'],
  },

  async execute(args: any) {
    const { attachmentId, startRow, endRow, columns } = args as {
      attachmentId: string
      startRow?: number
      endRow?: number
      columns?: (string | number)[]
    }
    const file = await loadImportFile(attachmentId)
    if (!file) throw new ToolError(IMPORT_FILE_MISSING, false)
    const supported = isPdfFile(file.buffer, file.originalFilename)
      || isExcelFile(file.buffer, file.originalFilename)
      || /\.(csv|tsv|txt)$/i.test(file.originalFilename)
    if (!supported) throw new ToolError('该附件不是支持的表格文件(仅支持 CSV / Excel / 文字层 PDF)', false)

    let table: string[][]
    try {
      table = await readTableRows(file.buffer, file.originalFilename)
    } catch (e: any) {
      throw new ToolError(`读取表格失败：${e?.message || e}`, false)
    }
    const totalRows = table.length
    const totalColumns = table.reduce((max, r) => Math.max(max, r.length), 0)
    if (totalRows === 0) throw new ToolError('表格为空,没有可读取的数据行', false)

    const s = startRow == null ? 1 : Number(startRow)
    const defaultEnd = Math.min(totalRows, s + DEFAULT_ROWS - 1)
    const e = endRow == null ? defaultEnd : Number(endRow)
    if (!Number.isInteger(s) || !Number.isInteger(e) || s < 1 || e < s) {
      throw new ToolError(`行号范围非法：startRow=${String(startRow)}, endRow=${String(endRow)}。行号从 1 开始,endRow 须 >= startRow`, true)
    }
    if (s > totalRows) {
      throw new ToolError(`startRow=${s} 超出总行数 ${totalRows}`, true)
    }
    if (e - s + 1 > MAX_ROWS) {
      throw new ToolError(`单次最多读取 ${MAX_ROWS} 行,请缩小行号范围(当前请求 ${e - s + 1} 行)`, true)
    }
    const end = Math.min(e, totalRows)
    const colSel = parseColumnSelection(columns, totalColumns)
    if (!colSel.ok) throw new ToolError(colSel.error, true)
    const indices = colSel.indices
    const rows = table.slice(s - 1, end).map(r => indices.map(i => r[i - 1] ?? ''))

    return {
      attachmentId,
      filename: file.originalFilename,
      totalRows,
      totalColumns,
      startRow: s,
      endRow: end,
      columnLabels: indices.map(columnIndexToLabel),
      columnIndices: indices,
      rows,
    }
  },
}
