import { parse } from 'csv-parse/sync'
import iconv from 'iconv-lite'
import * as XLSX from 'xlsx'
import { autoDetectColumns, autoDetectTypeMapping, IMPORT_AI_SOURCES, type ImportColumnField } from '@homibook/core'
import { dateTimeKey } from '../../lib/date-time.js'
import type { ParsedRow } from './shared.js'

/** 能自动识别来源的账单(与 AI 导入工具支持的来源同源,见 core IMPORT_AI_SOURCES) */
export type BillSource = (typeof IMPORT_AI_SOURCES)[number]

// ---- 通用工具 ----

function detectEncoding(buffer: Buffer): string {
  if (buffer.length >= 3 && buffer[0] === 0xEF && buffer[1] === 0xBB && buffer[2] === 0xBF) {
    return 'utf8'
  }
  // 严格 UTF-8 解码:GBK 中文按 UTF-8 解码必抛错,合法 UTF-8(含无 BOM 的通用 CSV)必成功,纯 ASCII 两种编码等价
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    return 'utf8'
  } catch {
    return 'gbk'
  }
}

/** 文件是否为 Excel:扩展名 .xls/.xlsx,或内容带 zip(xlsx)/OLE2(xls) 文件头(拖入的文件可能没扩展名) */
export function isExcelFile(buffer: Buffer, filename = ''): boolean {
  if (/\.xlsx?$/i.test(filename)) return true
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) return true
  if (buffer.length >= 4 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) return true
  return false
}

/**
 * 读取 Excel 第一个工作表 → 二维字符串数组(全部按单元格显示格式转字符串)。
 * `blankrows: true` 且按工作表起始行补齐前置空行,让数组下标与 Excel 行号一一对应(表头行号按原始行号计)。
 */
export function readExcelRows(buffer: Buffer): string[][] {
  const workbook = XLSX.read(buffer, { type: 'buffer' })
  const sheet = workbook.Sheets[workbook.SheetNames[0]]
  if (!sheet || !sheet['!ref']) return []
  const range = XLSX.utils.decode_range(sheet['!ref'])
  const raw = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '', raw: false, blankrows: true })
  const rows = raw.map(r => (Array.isArray(r) ? r : []).map(c => String(c ?? '').trim()))
  for (let i = 0; i < range.s.r; i++) rows.unshift([])
  return rows
}

/**
 * 从**文件内容**识别账单来源(只认表头特征,不解析字段);认不出返回 null —— 调用方按普通附件处理。
 *
 * 支付宝 / 京东导出的都是 CSV,表头行都以「交易时间,」开头,靠其余列区分:
 *   京东有「商户名称 / 交易说明」,支付宝有「交易对方 / 商品说明」。
 * 微信导出的账单是 xlsx,认「当前状态 / 交易单号」这类微信专属列。
 */
export function detectBillSource(buffer: Buffer, filename = ''): BillSource | null {
  try {
    // xlsx 本质是 zip:看文件头比看扩展名可靠(拖进来的文件可能没有扩展名)
    const isZip = buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04
    if (isZip || /\.xlsx?$/i.test(filename)) {
      const workbook = XLSX.read(buffer, { type: 'buffer' })
      const sheet = workbook.Sheets[workbook.SheetNames[0]]
      if (!sheet) return null
      const rows: unknown[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })
      // 表头在文件前若干行(前面是账单说明/汇总),不必扫全表
      for (const row of rows.slice(0, 30)) {
        const cells = row.map((c) => String(c).trim())
        if (!cells.includes('交易时间')) continue
        return cells.includes('当前状态') || cells.includes('交易单号') ? 'wechat' : null
      }
      return null
    }

    const encoding = detectEncoding(buffer)
    const text = encoding === 'utf8' ? buffer.toString('utf8') : iconv.decode(buffer, 'gbk')
    const headerLine = text
      .split(/\r?\n/)
      .find((l) => l.replace(/^\uFEFF/, '').trimStart().startsWith('交易时间,'))
    if (!headerLine) return null
    const cols = headerLine.split(',').map((s) => s.trim().replace(/^"|"$/g, ''))
    if (cols.includes('商户名称') || cols.includes('交易说明')) return 'jd'
    if (cols.includes('交易对方') || cols.includes('商品说明')) return 'alipay'
    return null
  } catch {
    // 不是表格 / 文件损坏 / 加密:一律当普通文件
    return null
  }
}

function parseDateStr(raw: string): string | null {
  if (!raw) return null
  const nums = raw.match(/\d+/g)
  if (!nums || nums.length < 3) return null
  const [y, m, d, h = '0', min = '0', s = '0'] = nums
  const pad = (n: string, len = 2) => n.padStart(len, '0')
  const date = new Date(`${pad(y, 4)}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(min)}:${pad(s)}+08:00`)
  if (isNaN(date.getTime())) return null
  return dateTimeKey(date)
}

// ---- 支付宝 ----

/** 仅用于「提现指向外部银行卡」的判断:对方属于支付宝体系内部时不当作提现 */
const ALIPAY_INTERNAL_PATTERN = /花呗|余额宝|余额|账户余额|集分宝|红包|淘金币|支付宝|他人代付/

/**
 * 支付宝体系里的**独立资金账户**,各自成户,不再合并进「支付宝」。
 *
 * 合并会让三种性质完全不同的东西混在一个余额里:
 *   · 花呗 —— 信用(负债):消费不是钱包减少、还款也不是钱包增加
 *   · 余额宝/余利宝 —— 货币基金
 *   · 蚂蚁财富 —— 基金持仓
 * 结果是「支付宝余额」长期偏离真实值,且花呗还款会变成「支付宝 → 支付宝」净 0。
 */
const ALIPAY_SUB_ACCOUNTS: { pattern: RegExp; name: string }[] = [
  { pattern: /花呗/, name: '花呗' },
  { pattern: /余利宝/, name: '余利宝' },
  { pattern: /余额宝/, name: '余额宝' },
  { pattern: /蚂蚁财富/, name: '蚂蚁财富' },
]

/** 仍然属于「支付宝钱包余额」本身的表述 */
const ALIPAY_WALLET_PATTERN = /余额|账户余额|集分宝|红包|淘金币|支付宝|他人代付/

export function resolveAlipayAccountName(name: string) {
  if (!name) return '支付宝'
  for (const sub of ALIPAY_SUB_ACCOUNTS) {
    if (sub.pattern.test(name)) return sub.name
  }
  if (ALIPAY_WALLET_PATTERN.test(name)) return '支付宝'
  return name
}

export function parseAlipayCSV(buffer: Buffer): { rows: ParsedRow[]; errors: string[] } {
  const encoding = detectEncoding(buffer)
  const text = encoding === 'utf8' ? buffer.toString('utf8') : iconv.decode(buffer, 'gbk')

  const lines = text.split(/\r?\n/)
  let headerIndex = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('交易时间,')) {
      headerIndex = i
      break
    }
  }
  if (headerIndex === -1) {
    return { rows: [], errors: ['无法找到CSV表头行，请确认是支付宝导出的交易明细文件'] }
  }

  const csvContent = lines.slice(headerIndex).join('\n')
  let records: string[][]
  try {
    records = parse(csvContent, { columns: true, skip_empty_lines: true, trim: true, relax_column_count: true })
  } catch (e: any) {
    return { rows: [], errors: [`CSV解析失败: ${e.message}`] }
  }

  const rows: ParsedRow[] = []
  const errors: string[] = []

  for (let i = 0; i < records.length; i++) {
    const r = records[i] as unknown as Record<string, string>
    const rowIndex = headerIndex + i + 2
    try {
      const tradeTime = r['交易时间'] || ''
      const category = r['交易分类'] || ''
      const counterparty = r['交易对方'] || ''
      const counterpartyAccount = r['对方账号'] || ''
      const description = r['商品说明'] || ''
      const direction = r['收/支'] || ''
      const amountStr = r['金额'] || ''
      const paymentMethod = r['收/付款方式'] || r['收/支方式'] || ''
      const status = r['交易状态'] || ''
      const orderNo = (r['交易订单号'] || '').trim()
      const merchantNo = (r['商家订单号'] || '').trim()
      const remark = r['备注'] || ''

      if (status === '交易关闭' || status === '已关闭') continue

      const amount = parseFloat(amountStr)
      if (isNaN(amount) || amount === 0) continue

      const date = parseDateStr(tradeTime)
      if (!date) {
        errors.push(`第${rowIndex}行: 日期格式无法解析 "${tradeTime}"`)
        continue
      }

      let recordType: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'UNKNOWN' = 'EXPENSE'
      let toAccountName: string | null = null
      // 少数场景里「收/付款方式」是**收款方**(余额宝/蚂蚁财富转出到银行卡、提现),
      // 此时付款方是支付宝本身,需要覆盖默认取「收/付款方式」的账户名
      let fromAccountNameOverride: string | null = null

      if (direction === '收入') {
        recordType = 'INCOME'
      } else if (direction === '支出') {
        recordType = 'EXPENSE'
      } else if (direction === '不计支出' || direction === '不计收支') {
        const isHuabeiRepay = (category === '金融借贷' || category === '信用借还' || counterparty === '花呗')
          && (counterparty === '花呗' || /花呗/.test(description))
        // 余额宝/余利宝均为支付宝系理财(网商银行),转入转出按理财转账处理
        const isYueBaoTransfer = category === '投资理财'
          && (counterparty === '余额宝' || /余额宝|余利宝/.test(description))
        const isAntTransfer = category === '投资理财'
          && (counterparty === '蚂蚁财富' || /蚂蚁财富/.test(description) || /蚂蚁智还/.test(description))
        const isIncome = /收益|分红/.test(description) || /收益/.test(counterparty)
        const isWithdraw = /提现/.test(description)
          && (counterparty || '').length > 0
          && !ALIPAY_INTERNAL_PATTERN.test(counterparty)
        const isTopup = /充值/.test(description)

        if (isHuabeiRepay) {
          // 还款是「银行卡 → 花呗」:减少的是负债,不进入支付宝钱包
          recordType = 'TRANSFER'
          toAccountName = '花呗'
        } else if (isIncome) {
          recordType = 'INCOME'
        } else if (isWithdraw) {
          recordType = 'TRANSFER'
          toAccountName = counterparty
        } else if (isTopup) {
          recordType = 'TRANSFER'
          toAccountName = '支付宝'
        } else if (isYueBaoTransfer) {
          // 余额宝与余利宝是两只不同的货基,分开成户
          const fundName = /余利宝/.test(description) || counterparty === '余利宝' ? '余利宝' : '余额宝'
          recordType = 'TRANSFER'
          if (/转出到银行卡|提现/.test(description)) {
            // 余额宝/余利宝 → 银行卡:钱从货基出、进「收/付款方式」那张卡。
            // 此前无条件把「支付宝」当转入方,导致方向整个反了(2026-09 真实账单)。
            fromAccountNameOverride = fundName
            toAccountName = paymentMethod || counterparty
          } else {
            // 银行卡 → 余额宝/余利宝
            toAccountName = fundName
          }
        } else if (isAntTransfer) {
          if (/转出到银行卡/.test(description)) {
            recordType = 'TRANSFER'
            toAccountName = counterparty
          } else {
            recordType = 'TRANSFER'
            toAccountName = '蚂蚁财富'
          }
        } else if (status === '退款成功') {
          recordType = 'INCOME'
        } else {
          recordType = 'UNKNOWN'
        }
      } else {
        recordType = 'EXPENSE'
      }

      const resolvedAccountName = resolveAlipayAccountName(fromAccountNameOverride ?? paymentMethod)
      const resolvedToAccountName = toAccountName ? resolveAlipayAccountName(toAccountName) : null

      // 拆出花呗/余额宝/余利宝/蚂蚁财富后,「支付宝 → 余额宝」这类是真实的账户间搬运,要保留;
      // 只有转出与转入落到同一个账户(纯内部空转)才跳过
      if (recordType === 'TRANSFER' && resolvedAccountName === resolvedToAccountName) {
        continue
      }

      const remarkParts: string[] = []
      if (description) remarkParts.push(description)
      if (counterpartyAccount) remarkParts.push(`对方:${counterpartyAccount}`)
      if (status && status !== '交易成功') remarkParts.push(`状态:${status}`)
      if (orderNo) remarkParts.push(`订单:${orderNo}`)
      if (merchantNo) remarkParts.push(`商户单:${merchantNo}`)
      if (remark) remarkParts.push(remark)
      const combinedRemark = remarkParts.join(' | ')

      rows.push({
        date, type: recordType, amount, accountName: resolvedAccountName, accountId: null,
        toAccountName: resolvedToAccountName, toAccountId: null,
        categoryCode: category || null, mappedCategoryCode: null,
        payer: counterparty || null, remark: combinedRemark,
        tags: ['导入', '支付宝'], rowIndex,
      })
    } catch (e: any) {
      errors.push(`第${rowIndex}行: ${e.message}`)
    }
  }

  return { rows, errors }
}

// ---- 微信 ----

const WECHAT_INTERNAL_PATTERN = /零钱|零钱通/
export function resolveWechatAccountName(name: string) {
  if (!name || name === '/' || name === '\\') return '微信'
  if (WECHAT_INTERNAL_PATTERN.test(name)) return '微信'
  return name
}

function excelSerialToISO(serial: number): string {
  const excelEpoch = Date.UTC(1899, 11, 30)
  // Excel 序列号是无时区的墙上时间(北京时间语义),须减 8h 转 UTC,与字符串路径 +08:00 解析保持一致
  return dateTimeKey(new Date(excelEpoch + serial * 86400000 - 8 * 3600000))
}

export function parseWechatXlsx(buffer: Buffer): { rows: ParsedRow[]; errors: string[] } {
  const workbook = XLSX.read(buffer, { type: 'buffer' })
  const sheetName = workbook.SheetNames[0]
  const sheet = workbook.Sheets[sheetName]

  const data: unknown[][] = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' })

  let headerIndex = -1
  for (let i = 0; i < data.length; i++) {
    const row = data[i]
    if (row.some(cell => String(cell).includes('交易时间'))) {
      headerIndex = i
      break
    }
  }
  if (headerIndex === -1) {
    return { rows: [], errors: ['无法找到表头行，请确认是微信导出的账单文件'] }
  }

  const headerRow = data[headerIndex].map(h => String(h).trim())
  const colIndex: Record<string, number> = {}
  for (let i = 0; i < headerRow.length; i++) colIndex[headerRow[i]] = i

  const getCell = (row: unknown[], colName: string): string =>
    String(row[colIndex[colName]] ?? '').trim()

  const rows: ParsedRow[] = []
  const errors: string[] = []

  for (let i = headerIndex + 1; i < data.length; i++) {
    const row = data[i]
    const rowIndex = i + 1
    try {
      const firstCell = String(row[0] ?? '').trim()
      if (!firstCell || firstCell.startsWith('---')) continue

      const tradeTimeRaw = row[colIndex['交易时间']]
      const tradeType = getCell(row, '交易类型')
      const counterparty = getCell(row, '交易对方')
      const product = getCell(row, '商品')
      const direction = getCell(row, '收/支')
      const amountStr = getCell(row, '金额(元)')
      const paymentMethod = getCell(row, '支付方式')
      const status = getCell(row, '当前状态')
      const orderNo = getCell(row, '交易单号')
      const merchantNo = getCell(row, '商户单号')
      const remark = getCell(row, '备注')

      let date: string
      if (typeof tradeTimeRaw === 'number') {
        date = excelSerialToISO(tradeTimeRaw)
      } else {
        const parsed = new Date(String(tradeTimeRaw) + '+08:00')
        if (!isNaN(parsed.getTime())) {
          date = dateTimeKey(parsed)
        } else {
          errors.push(`第${rowIndex}行: 日期格式无法解析`)
          continue
        }
      }
      if (isNaN(new Date(date).getTime())) {
        errors.push(`第${rowIndex}行: 日期格式无法解析`)
        continue
      }

      const amount = parseFloat(amountStr)
      if (isNaN(amount) || amount === 0) continue

      let recordType: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'UNKNOWN' = 'EXPENSE'
      let toAccountName: string | null = null

      // 方向完全由「收/支」列决定 —— 微信的退款是**成对**出现的:
      //   原消费行(收/支=支出,状态「已退款(¥X)」或「已全额退款」)
      // + 退款行(收/支=收入,状态「已退款¥X」,交易类型「XXX-退款」)
      // 状态列只描述这笔交易退了多少,不能拿来翻方向:翻一次就会把消费记成退款/收入,
      // 全额退款还会和退款行一起重复计收入。
      // 「收/支」为「/」的只有零钱充值/提现,按交易类型判为账户间转账。
      if (tradeType === '零钱充值') {
        recordType = 'TRANSFER'
        toAccountName = '微信'
      } else if (tradeType === '零钱提现') {
        recordType = 'TRANSFER'
        toAccountName = paymentMethod || null
      } else if (direction === '收入') {
        recordType = 'INCOME'
      } else {
        recordType = 'EXPENSE'
      }

      const resolvedAccountName = resolveWechatAccountName(paymentMethod)
      const resolvedToAccountName = toAccountName ? resolveWechatAccountName(toAccountName) : null

      if (recordType === 'TRANSFER' && resolvedAccountName === '微信' && resolvedToAccountName === '微信') {
        continue
      }

      const remarkParts: string[] = []
      if (product && product !== '/') remarkParts.push(product)
      if (status && status !== '支付成功') remarkParts.push(`状态:${status}`)
      if (orderNo && orderNo !== '/') remarkParts.push(`订单:${orderNo}`)
      if (merchantNo && merchantNo !== '/') remarkParts.push(`商户单:${merchantNo}`)
      if (remark && remark !== '/') remarkParts.push(remark)
      const combinedRemark = remarkParts.join(' | ')

      rows.push({
        date, type: recordType, amount, accountName: resolvedAccountName, accountId: null,
        toAccountName: resolvedToAccountName, toAccountId: null,
        categoryCode: tradeType || null, mappedCategoryCode: null,
        payer: counterparty || null, remark: combinedRemark,
        tags: ['导入', '微信'], rowIndex,
      })
    } catch (e: any) {
      errors.push(`第${rowIndex}行: ${e.message}`)
    }
  }

  return { rows, errors }
}

// ---- 京东 ----

const JD_INTERNAL_PATTERN = /京东白条/
function resolveJdAccountName(name: string) {
  if (!name) return '京东'
  if (JD_INTERNAL_PATTERN.test(name)) return '京东'
  return name
}

export function parseJdCSV(buffer: Buffer): { rows: ParsedRow[]; errors: string[] } {
  const encoding = detectEncoding(buffer)
  const text = encoding === 'utf8' ? buffer.toString('utf8') : iconv.decode(buffer, 'gbk')

  const lines = text.split(/\r?\n/)
  let headerIndex = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('交易时间,')) {
      headerIndex = i
      break
    }
  }
  if (headerIndex === -1) {
    return { rows: [], errors: ['无法找到CSV表头行，请确认是京东导出的交易明细文件'] }
  }

  const csvContent = lines.slice(headerIndex).join('\n')
  let records: string[][]
  try {
    records = parse(csvContent, { columns: true, skip_empty_lines: true, trim: true, relax_column_count: true })
  } catch (e: any) {
    return { rows: [], errors: [`CSV解析失败: ${e.message}`] }
  }

  const rows: ParsedRow[] = []
  const errors: string[] = []

  for (let i = 0; i < records.length; i++) {
    const r = records[i] as unknown as Record<string, string>
    const rowIndex = headerIndex + i + 2
    try {
      const tradeTime = r['交易时间'] || ''
      const merchantName = r['商户名称'] || ''
      const description = r['交易说明'] || ''
      const direction = r['收/支'] || ''
      const amountStr = r['金额'] || ''
      const paymentMethod = r['收/付款方式'] || ''
      const status = r['交易状态'] || ''
      const category = r['交易分类'] || ''
      const orderNo = (r['交易订单号'] || '').trim()
      const merchantOrderNo = (r['商家订单号'] || '').trim()
      const remark = r['备注'] || ''

      const amount = parseFloat(amountStr)
      if (isNaN(amount) || amount === 0) continue

      const date = parseDateStr(tradeTime)
      if (!date) {
        errors.push(`第${rowIndex}行: 日期格式无法解析 "${tradeTime}"`)
        continue
      }

      let recordType: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'UNKNOWN' = 'EXPENSE'
      let toAccountName: string | null = null

      if (direction === '支出') {
        recordType = 'EXPENSE'
      } else if (direction === '收入') {
        recordType = 'INCOME'
      } else if (direction === '不计收支') {
        if (/白条主动还款|白条还款/.test(description)) {
          recordType = 'TRANSFER'
          toAccountName = '京东'
        } else if (/退款/.test(status) || /退款/.test(description)) {
          recordType = 'INCOME'
        } else {
          recordType = 'UNKNOWN'
        }
      }

      const resolvedAccountName = resolveJdAccountName(paymentMethod)
      const resolvedToAccountName = toAccountName ? resolveJdAccountName(toAccountName) : null

      if (recordType === 'TRANSFER' && resolvedAccountName === '京东' && resolvedToAccountName === '京东') {
        continue
      }

      const remarkParts: string[] = []
      if (description) remarkParts.push(description)
      if (merchantName) remarkParts.push(`商户:${merchantName}`)
      if (status && status !== '交易成功') remarkParts.push(`状态:${status}`)
      if (orderNo) remarkParts.push(`订单:${orderNo}`)
      if (merchantOrderNo) remarkParts.push(`商户单:${merchantOrderNo}`)
      if (remark) remarkParts.push(remark)
      const combinedRemark = remarkParts.join(' | ')

      rows.push({
        date, type: recordType, amount, accountName: resolvedAccountName, accountId: null,
        toAccountName: resolvedToAccountName, toAccountId: null,
        categoryCode: category || null, mappedCategoryCode: null,
        payer: merchantName || null, remark: combinedRemark,
        tags: ['导入', '京东'], rowIndex,
      })
    } catch (e: any) {
      errors.push(`第${rowIndex}行: ${e.message}`)
    }
  }

  return { rows, errors }
}

// ---- 通用 CSV ----

const HEADER_PATTERNS: { pattern: RegExp; score: number }[] = [
  { pattern: /日期|时间|date|time/i, score: 3 },
  { pattern: /金额|amount/i, score: 3 },
  { pattern: /收支|方向|类型|type/i, score: 2 },
  { pattern: /账户|账号|支付方式|付款方式|收款方式|account/i, score: 2 },
  { pattern: /分类|category/i, score: 1 },
  { pattern: /说明|备注|remark|note|desc|附言/i, score: 1 },
  { pattern: /交易方|商户|对方|payer|merchant|counterparty/i, score: 1 },
  { pattern: /商品|描述|description/i, score: 1 },
  { pattern: /状态|status/i, score: 1 },
  { pattern: /订单|order|单号/i, score: 1 },
]

/** 按表头特征评分从二维表(CSV 拆列 / Excel 行)里挑最像表头的一行 */
export function detectHeaderIndexFromRows(rows: string[][], maxScan = 60): number {
  let bestIndex = 0
  let bestScore = -Infinity

  for (let i = 0; i < Math.min(rows.length, maxScan); i++) {
    const cols = rows[i]
    if (!cols || !cols.some((c) => c.trim())) continue
    if (cols.length < 3) continue

    let score = 0
    let numericCols = 0
    let emptyCols = 0

    for (const col of cols) {
      const c = col.trim().replace(/^["']|["']$/g, '')
      if (!c) { emptyCols++; continue }

      if (/^\d+(\.\d+)?$/.test(c)) numericCols++
      if (/^\d{4}[-\/]\d{1,2}[-\/]\d{1,2}/.test(c)) numericCols++
      if (/^\d{4}年\d{1,2}月\d{1,2}日/.test(c)) numericCols++

      for (const { pattern, score: s } of HEADER_PATTERNS) {
        if (pattern.test(c)) {
          score += s
          break
        }
      }
    }

    const validCols = cols.length - emptyCols
    if (validCols > 0) {
      const numericRatio = numericCols / validCols
      if (numericRatio > 0.5) score -= 4
      else if (numericRatio > 0.3) score -= 2
    }

    score += Math.min(validCols, 12) * 0.3

    if (score > bestScore) {
      bestScore = score
      bestIndex = i
    }
  }

  return bestScore >= 2 ? bestIndex : 0
}

export function detectHeaderIndex(lines: string[], maxScan = 60): number {
  return detectHeaderIndexFromRows(lines.map((l) => l.split(',')), maxScan)
}

interface MappedSourceRow {
  rowIndex: number
  empty: boolean
  getField: (field: string) => string
}

/** CSV / Excel 共用的「按列映射 → ParsedRow」转换 */
function buildRowsFromMapping(
  items: MappedSourceRow[],
  typeMapping: Record<string, string>,
  tags: string[],
): { rows: ParsedRow[]; errors: string[] } {
  const rows: ParsedRow[] = []
  const errors: string[] = []

  for (const item of items) {
    if (item.empty) continue
    const { rowIndex, getField } = item

    try {
      const dateStr = getField('date')
      const amountStr = getField('amount')
      const typeStr = getField('type')
      const account = getField('account')
      const toAccount = getField('toAccount')
      const payer = getField('payer')
      const category = getField('category')
      const remark = getField('remark')

      const date = parseDateStr(dateStr)
      if (!date) {
        errors.push(`第${rowIndex}行: 日期格式无法解析 "${dateStr}"`)
        continue
      }

      const amount = parseFloat(amountStr.replace(/[¥￥$，,\s元€£]/g, ''))
      if (isNaN(amount) || amount === 0) continue

      let recordType: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'UNKNOWN'
      if (typeStr && typeMapping[typeStr]) {
        recordType = typeMapping[typeStr] as 'INCOME' | 'EXPENSE' | 'TRANSFER'
      } else if (typeStr) {
        if (/^收入|^入账|^收款|income/i.test(typeStr)) recordType = 'INCOME'
        else if (/^不计收支|^不计|^转账|^transfer/i.test(typeStr)) recordType = 'TRANSFER'
        else if (/^支出|^出账|^付款|^expense/i.test(typeStr)) recordType = 'EXPENSE'
        else recordType = 'UNKNOWN'
      } else {
        recordType = 'UNKNOWN'
      }

      rows.push({
        date, type: recordType, amount,
        accountName: account || '导入账户', accountId: null,
        toAccountName: toAccount || null, toAccountId: null,
        categoryCode: category || null, mappedCategoryCode: null,
        payer: payer || null,
        remark: remark || '',
        tags, rowIndex,
      })
    } catch (e: any) {
      errors.push(`第${rowIndex}行: ${e.message}`)
    }
  }

  return { rows, errors }
}

function parseExcelWithMapping(
  buffer: Buffer,
  columnMapping: Record<string, string>,
  typeMapping: Record<string, string>,
  headerRow?: number,
): { rows: ParsedRow[]; errors: string[] } {
  let sheetRows: string[][]
  try {
    sheetRows = readExcelRows(buffer)
  } catch (e: any) {
    return { rows: [], errors: [`Excel解析失败: ${e?.message || e}`] }
  }

  let headerIndex = -1
  if (headerRow !== undefined && headerRow > 0) {
    headerIndex = headerRow - 1
    if (headerIndex >= sheetRows.length) {
      return { rows: [], errors: [`表头行号 ${headerRow} 超出文件总行数 ${sheetRows.length}`] }
    }
  } else {
    const colNames = Object.values(columnMapping)
    for (let i = 0; i < sheetRows.length; i++) {
      const matchCount = colNames.filter(c => sheetRows[i].some(cell => cell.includes(c))).length
      if (matchCount >= 2) {
        headerIndex = i
        break
      }
    }
    if (headerIndex === -1) {
      return { rows: [], errors: ['无法定位CSV表头行，请检查列名是否正确或手动指定表头行号'] }
    }
  }

  const headerCells = (sheetRows[headerIndex] || []).map(c => c.trim())
  const items: MappedSourceRow[] = sheetRows.slice(headerIndex + 1).map((cells, i) => {
    const rowIndex = headerIndex + i + 2
    return {
      rowIndex,
      empty: !cells.some(c => c.trim() !== ''),
      getField: (field: string): string => {
        const col = columnMapping[field]
        if (!col) return ''
        const idx = headerCells.indexOf(col.trim())
        if (idx < 0) return ''
        return (cells[idx] || '').trim()
      },
    }
  })

  return buildRowsFromMapping(items, typeMapping, ['导入', 'Excel'])
}

export function parseCsvWithMapping(
  buffer: Buffer,
  columnMapping: Record<string, string>,
  typeMapping: Record<string, string>,
  headerRow?: number,
): { rows: ParsedRow[]; errors: string[] } {
  // 「其他文件」来源同时支持 CSV 与 Excel —— 按文件内容(魔数)分流
  if (isExcelFile(buffer)) return parseExcelWithMapping(buffer, columnMapping, typeMapping, headerRow)

  const encoding = detectEncoding(buffer)
  const text = encoding === 'utf8' ? buffer.toString('utf8') : iconv.decode(buffer, 'gbk')

  const lines = text.split(/\r?\n/)
  let headerIndex = -1
  if (headerRow !== undefined && headerRow > 0) {
    headerIndex = headerRow - 1
    if (headerIndex >= lines.length) {
      return { rows: [], errors: [`表头行号 ${headerRow} 超出文件总行数 ${lines.length}`] }
    }
  } else {
    const colNames = Object.values(columnMapping)
    for (let i = 0; i < lines.length; i++) {
      const matchCount = colNames.filter(c => lines[i].includes(c)).length
      if (matchCount >= 2) {
        headerIndex = i
        break
      }
    }
    if (headerIndex === -1) {
      return { rows: [], errors: ['无法定位CSV表头行，请检查列名是否正确或手动指定表头行号'] }
    }
  }

  const csvContent = lines.slice(headerIndex).join('\n')
  let records: string[][]
  try {
    records = parse(csvContent, { columns: true, skip_empty_lines: true, trim: true, relax_column_count: true })
  } catch (e: any) {
    return { rows: [], errors: [`CSV解析失败: ${e.message}`] }
  }

  const items: MappedSourceRow[] = records.map((r, i) => {
    const rec = r as unknown as Record<string, string>
    return {
      rowIndex: headerIndex + i + 2,
      empty: Object.values(rec).filter(v => v).length === 0,
      getField: (field: string): string => {
        const col = columnMapping[field]
        if (!col) return ''
        return (rec[col] || '').trim()
      },
    }
  })

  return buildRowsFromMapping(items, typeMapping, ['导入', 'CSV'])
}

// ---- 通用表格(其他 CSV/Excel):表结构分析 + 助手字段映射校验/解析 ----

/** 可映射的系统字段(顺序与 IMPORT_COLUMN_FIELDS 一致,date/amount/type 必填) */
export const IMPORT_MAPPING_FIELDS: ImportColumnField[] = ['date', 'amount', 'type', 'account', 'toAccount', 'payer', 'category', 'remark']
const REQUIRED_MAPPING_FIELDS: ImportColumnField[] = ['date', 'amount', 'type']
const VALID_RECORD_TYPES = ['INCOME', 'EXPENSE', 'TRANSFER']

export interface GenericTableColumn {
  header: string
  /** 去重后的非空样本值(最多 10 个) */
  samples: string[]
  distinctCount: number
  truncated: boolean
}

export interface GenericTableAnalysis {
  /** 自动检测建议的表头行号(1-based) */
  headerRow: number
  headers: string[]
  /** 表头后前 5 行(列名 → 值) */
  sampleRows: Record<string, string>[]
  columns: GenericTableColumn[]
  /** 服务端按列名/取值预填的建议映射,仅供参考,由助手产出最终映射 */
  autoSuggestedMapping: {
    columnMapping: Partial<Record<ImportColumnField, string>>
    typeMapping: Partial<Record<string, string>>
  }
  totalRows: number
  /** 文件前 10 行原始行(自动表头行识别不准时供助手改 headerRow) */
  firstRows: string[][]
}

export interface ImportTableMapping {
  columnMapping: Record<string, string>
  typeMapping: Record<string, string>
  headerRow?: number
}

/** 读取表格为二维字符串数组:Excel 取第一个工作表,CSV 按编码检测解码后解析 */
function readTableRows(buffer: Buffer, filename = ''): string[][] {
  if (isExcelFile(buffer, filename)) return readExcelRows(buffer)
  const encoding = detectEncoding(buffer)
  const text = (encoding === 'utf8' ? buffer.toString('utf8') : iconv.decode(buffer, 'gbk')).replace(/^\uFEFF/, '')
  try {
    return (parse(text, { columns: false, skip_empty_lines: true, trim: true, relax_column_count: true }) as string[][])
      .map(r => r.map(c => String(c ?? '').trim()))
  } catch (e: any) {
    throw new Error(`CSV解析失败: ${e.message}`)
  }
}

/**
 * 通用表格分析(非支付宝/微信/京东的任意 CSV/Excel):返回表头、样例行、各列去重取值与建议映射。
 * 供 AI analyze 分支产出字段映射;手动向导的 /import/csv/analyze 路由复用同一份实现。
 * TODO(未来): 支持多工作表选择(sheetName),目前固定读取第一个工作表。
 */
export function analyzeGenericTable(buffer: Buffer, filename = '', headerRowOverride?: number): GenericTableAnalysis {
  const rows = readTableRows(buffer, filename)
  if (rows.length === 0) throw new Error('文件无数据')

  let headerIndex: number
  if (headerRowOverride !== undefined) {
    if (!Number.isInteger(headerRowOverride) || headerRowOverride < 1) throw new Error('表头行号必须为正整数')
    if (headerRowOverride > rows.length) throw new Error(`表头行号 ${headerRowOverride} 超出文件总行数 ${rows.length}`)
    headerIndex = headerRowOverride - 1
  } else {
    headerIndex = detectHeaderIndexFromRows(rows)
  }
  const headerRow = headerIndex + 1
  const headerCells = (rows[headerIndex] || []).map(c => c.trim())
  const cols = headerCells.map((name, idx) => ({ name, idx })).filter(c => c.name !== '')
  if (cols.length === 0) throw new Error('表头行为空，无法识别列名')

  const dataRows = rows.slice(headerIndex + 1).filter(r => r.some(c => (c || '').trim() !== ''))
  if (dataRows.length === 0) throw new Error('文件无数据')

  const headers = cols.map(c => c.name)
  const sampleRows = dataRows.slice(0, 5).map(r =>
    Object.fromEntries(cols.map(c => [c.name, (r[c.idx] || '').trim()])),
  )
  const distinctByCol = new Map<string, string[]>()
  const columns: GenericTableColumn[] = cols.map(c => {
    const values = new Set<string>()
    for (const r of dataRows) {
      const v = (r[c.idx] || '').trim()
      if (v) values.add(v)
    }
    const all = Array.from(values)
    distinctByCol.set(c.name, all)
    const samples = all.slice(0, 10)
    return { header: c.name, samples, distinctCount: all.length, truncated: all.length > samples.length }
  })

  const autoColumnMapping = autoDetectColumns(headers)
  const typeValues = autoColumnMapping.type ? (distinctByCol.get(autoColumnMapping.type) ?? []).slice(0, 30) : []
  return {
    headerRow,
    headers,
    sampleRows,
    columns,
    autoSuggestedMapping: { columnMapping: autoColumnMapping, typeMapping: autoDetectTypeMapping(typeValues) },
    totalRows: dataRows.length,
    firstRows: rows.slice(0, 10),
  }
}

export type MappingParamsCheck =
  | { ok: true; mapping: ImportTableMapping }
  | { ok: false; error: string }

/** 校验映射参数形状(不依赖文件内容):必填字段、未知字段、typeMapping 取值、headerRow 合法性 */
export function validateMappingParams(input: { columnMapping?: unknown; typeMapping?: unknown; headerRow?: unknown }): MappingParamsCheck {
  const { columnMapping, typeMapping, headerRow } = input
  if (!columnMapping || typeof columnMapping !== 'object' || Array.isArray(columnMapping)) {
    return { ok: false, error: 'columnMapping 必须是对象：{ date: 列名, amount: 列名, type: 列名, 可选 account/toAccount/payer/category/remark }' }
  }
  const rawCm = columnMapping as Record<string, unknown>
  const missing = REQUIRED_MAPPING_FIELDS.filter(k => typeof rawCm[k] !== 'string' || !(rawCm[k] as string).trim())
  if (missing.length > 0) {
    return { ok: false, error: `columnMapping 缺少必填字段：${missing.join('、')}（需要 date/amount/type 三类列）` }
  }
  const known = new Set<string>(IMPORT_MAPPING_FIELDS)
  const columnMappingClean: Record<string, string> = {}
  for (const [k, v] of Object.entries(rawCm)) {
    if (!known.has(k)) return { ok: false, error: `columnMapping 含未知字段「${k}」，可用字段：${IMPORT_MAPPING_FIELDS.join('、')}` }
    if (v === undefined || v === null || v === '') continue
    if (typeof v !== 'string') return { ok: false, error: `columnMapping.${k} 必须是列名(字符串)` }
    columnMappingClean[k] = v.trim()
  }
  if (!typeMapping || typeof typeMapping !== 'object' || Array.isArray(typeMapping)) {
    return { ok: false, error: 'typeMapping 必须是对象：{ 源类型值: "INCOME" | "EXPENSE" | "TRANSFER" }' }
  }
  const typeMappingClean: Record<string, string> = {}
  for (const [k, v] of Object.entries(typeMapping as Record<string, unknown>)) {
    const key = k.trim()
    if (!key) continue
    if (typeof v !== 'string' || !VALID_RECORD_TYPES.includes(v)) {
      return { ok: false, error: `typeMapping["${k}"] 的值「${String(v)}」非法，只能是 ${VALID_RECORD_TYPES.join('、')}` }
    }
    typeMappingClean[key] = v
  }
  let headerRowNum: number | undefined
  if (headerRow !== undefined && headerRow !== null && headerRow !== '') {
    const n = typeof headerRow === 'number' ? headerRow : Number(headerRow)
    if (!Number.isInteger(n) || n < 1) return { ok: false, error: 'headerRow 必须是正整数(从 1 开始的行号)' }
    headerRowNum = n
  }
  return { ok: true, mapping: { columnMapping: columnMappingClean, typeMapping: typeMappingClean, headerRow: headerRowNum } }
}

export type GenericTableParseResult =
  | { ok: true; rows: ParsedRow[]; errors: string[] }
  | { ok: false; error: string }

/**
 * 按助手产出的字段映射解析通用 CSV/Excel。
 * 错误信息附真实表头(便于助手自纠后重试);类型列未映射到的值沿用 buildRowsFromMapping 的正则兜底,兜不住落 UNKNOWN。
 */
export function parseGenericTable(buffer: Buffer, filename: string, mapping: ImportTableMapping): GenericTableParseResult {
  let rows: string[][]
  try {
    rows = readTableRows(buffer, filename)
  } catch (e: any) {
    return { ok: false, error: e?.message || '表格读取失败' }
  }
  if (rows.length === 0) return { ok: false, error: '文件无数据' }

  let headerIndex = -1
  if (mapping.headerRow !== undefined) {
    headerIndex = mapping.headerRow - 1
    if (headerIndex >= rows.length) {
      return { ok: false, error: `headerRow=${mapping.headerRow} 超出文件总行数 ${rows.length}，请从 1 ~ ${rows.length} 中重新指定` }
    }
  } else {
    const colNames = Object.values(mapping.columnMapping)
    for (let i = 0; i < rows.length; i++) {
      const matchCount = colNames.filter(c => rows[i].some(cell => (cell || '').includes(c))).length
      if (matchCount >= 2) { headerIndex = i; break }
    }
    if (headerIndex === -1) {
      return { ok: false, error: '无法自动定位表头行(没有一行同时包含至少 2 个映射列名)，请结合 analyze 返回的 firstRows 显式传入 headerRow' }
    }
  }

  const headerCells = (rows[headerIndex] || []).map(c => c.trim())
  const missingCols = Object.entries(mapping.columnMapping).filter(([, col]) => !headerCells.includes(col))
  if (missingCols.length > 0) {
    const detail = missingCols.map(([field, col]) => `${field}→「${col}」`).join('、')
    return {
      ok: false,
      error: `columnMapping 引用了表头行(第 ${headerIndex + 1} 行)中不存在的列：${detail}。该行真实表头：${headerCells.filter(Boolean).join('、') || '(空)'}`,
    }
  }

  const dataRows = rows.slice(headerIndex + 1)
  if (!dataRows.some(cells => cells.some(c => (c || '').trim() !== ''))) {
    return { ok: false, error: `表头行(第 ${headerIndex + 1} 行)之后没有数据行，请检查 headerRow 是否指向了表头行` }
  }

  const items: MappedSourceRow[] = dataRows.map((cells, i) => ({
    rowIndex: headerIndex + i + 2,
    empty: !cells.some(c => (c || '').trim() !== ''),
    getField: (field: string): string => {
      const col = mapping.columnMapping[field]
      if (!col) return ''
      const idx = headerCells.indexOf(col)
      if (idx < 0) return ''
      return (cells[idx] || '').trim()
    },
  }))

  const tags = isExcelFile(buffer, filename) ? ['导入', 'Excel'] : ['导入', 'CSV']
  const result = buildRowsFromMapping(items, mapping.typeMapping, tags)
  if (result.rows.length === 0 && result.errors.length === 0) {
    return { ok: false, error: '没有解析到任何有效流水(金额为空或为 0 的行会被跳过)，请检查 amount 列是否映射正确' }
  }
  return { ok: true, rows: result.rows, errors: result.errors }
}

// 兼容：导出 detectEncoding 供 CSV analyze 路由使用
export { detectEncoding, parseDateStr }
