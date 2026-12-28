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

function buildDateKey(y: number, m: number, d: number, h = 0, min = 0, s = 0): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1) return null
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate()
  if (d > daysInMonth) return null
  if (h < 0 || h > 23 || min < 0 || min > 59 || s < 0 || s > 59) return null
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  const date = new Date(`${pad(y, 4)}-${pad(m)}-${pad(d)}T${pad(h)}:${pad(min)}:${pad(s)}+08:00`)
  if (isNaN(date.getTime())) return null
  return dateTimeKey(date)
}

/**
 * 账单日期解析(兼容多种常见导出格式):
 * - 20260101 / 202601011030 / 20260101103000(紧凑数字,PDF/银行流水常见)
 * - 20260101 10:30:00(紧凑日期 + 空格时间)
 * - 2024-01-15 10:30:00 / 2024/1/5 / 2024.01.05 / 2024年1月15日 10时30分
 * - Excel 序列号(5 位数字 20000~80000,单元格为日期格式但读出数值时)
 */
function parseDateStr(raw: string): string | null {
  const text = (raw ?? '').normalize('NFKC').trim()
  if (!text) return null

  // Excel 日期序列号(1900 日期系统,基准 1899-12-30)
  if (/^\d{5}(\.\d+)?$/.test(text)) {
    const serial = Number(text)
    if (serial >= 20000 && serial <= 80000) {
      const utc = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000)
      return buildDateKey(utc.getUTCFullYear(), utc.getUTCMonth() + 1, utc.getUTCDate())
    }
  }

  // 紧凑格式 YYYYMMDD / YYYYMMDDHHmm / YYYYMMDDHHmmss(可带空格与冒号时间)
  const compact = text.match(/^(\d{4})(\d{2})(\d{2})(?:\s*(\d{2})(?::?(\d{2}))?(?::?(\d{2}))?)?$/)
  if (compact) {
    const [, y, m, d, h = '0', min = '0', s = '0'] = compact
    return buildDateKey(+y, +m, +d, +h, +min, +s)
  }

  const nums = text.match(/\d+/g)
  if (!nums || nums.length < 3) return null
  // 首段是 YYYYMMDD(后接空格分隔的时分秒):20260101 10:30:00
  if (nums[0].length === 8) {
    const [h = '0', min = '0', s = '0', ...rest] = nums.slice(1)
    // 若第二段其实是两位年份?不猜,按时间解析
    void rest
    return buildDateKey(+nums[0].slice(0, 4), +nums[0].slice(4, 6), +nums[0].slice(6, 8), +h, +min, +s)
  }
  // 首段是 14 位 YYYYMMDDHHmmss
  if (nums[0].length === 14) {
    const v = nums[0]
    return buildDateKey(+v.slice(0, 4), +v.slice(4, 6), +v.slice(6, 8), +v.slice(8, 10), +v.slice(10, 12), +v.slice(12, 14))
  }
  const [y, m, d, h = '0', min = '0', s = '0'] = nums
  if (y.length < 4) return null
  return buildDateKey(+y, +m, +d, +h, +min, +s)
}

/**
 * 金额解析(返回带符号数值,调用方按需取绝对值):
 * - 千分位逗号/空格、货币符号(¥/$/€/£/元、RMB/CNY 等)、全角数字与符号(NFKC)
 * - 括号负数 (1,234.56)、尾随负号 1234.56-、正负号
 */
function parseAmountStr(raw: string): number | null {
  if (!raw) return null
  let s = raw.normalize('NFKC').replace(/[−–—]/g, '-').trim()
  if (!s) return null
  let parenNegative = false
  if (/^\(.*\)$/.test(s)) {
    parenNegative = true
    s = s.slice(1, -1).trim()
  }
  let trailingNegative = false
  if (/[-−]$/.test(s)) {
    trailingNegative = true
    s = s.slice(0, -1).trim()
  }
  s = s
    .replace(/[¥$€£元\s,'_]/g, '')
    .replace(/人民币/g, '')
    .replace(/^(RMB|CNY|USD|HKD|JPY)/i, '')
    .replace(/(RMB|CNY|USD|HKD|JPY)$/i, '')
  if (!s) return null
  if (!/^[+-]?\d+(\.\d+)?$/.test(s)) return null
  const num = Number(s)
  if (!Number.isFinite(num)) return null
  const negative = parenNegative || trailingNegative
  return negative ? -Math.abs(num) : num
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
      if (/^\d{4}[-\/.]\d{1,2}[-\/.]\d{1,2}/.test(c)) numericCols++
      if (/^\d{8}(\d{4,6})?$/.test(c)) numericCols++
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

/** 判断一行是否像表头(命中表头关键词且不含日期/金额等数据值),用于识别双语/多行表头 */
function isHeaderLikeRow(cells: string[]): boolean {
  const vals = (cells || []).map(c => (c || '').trim()).filter(Boolean)
  if (vals.length === 0) return false
  const hits = vals.filter(c => HEADER_PATTERNS.some(p => p.pattern.test(c))).length
  const hasDataLike = vals.some(c =>
    /^\d{4}[-/.年]?\d{1,2}/.test(c)
    || /^\d{8}(\d{4,6})?$/.test(c)
    || /^\(?[-+]?\d[\d,]*(\.\d+)?\)?-?$/.test(c))
  return hits >= Math.min(2, vals.length) && !hasDataLike
}

/** 表头变体(如中英文双语表头相邻两行):跨页重复时任意一行匹配都按表头过滤 */
function collectHeaderVariants(rows: string[][], headerIndex: number): string[][] {
  const variants: string[][] = [(rows[headerIndex] || []).map(c => (c || '').trim())]
  for (const idx of [headerIndex - 1, headerIndex + 1]) {
    const row = rows[idx]
    if (row && isHeaderLikeRow(row)) variants.push(row.map(c => (c || '').trim()))
  }
  return variants
}

function matchesAnyHeaderRow(cells: string[], variants: string[][]): boolean {
  return variants.some(h => sameRow(cells, h))
}

interface MappedSourceRow {
  rowIndex: number
  empty: boolean
  getField: (field: string) => string
}

type MappingRecordType = 'INCOME' | 'EXPENSE' | 'TRANSFER'

/**
 * CSV / Excel / PDF 共用的「按列映射 → ParsedRow」转换。
 *
 * 无收支类型列时的类型决策(按优先级):
 * 1. 映射了类型列且值在 typeMapping / 兜底正则命中 → 用列值;
 * 2. 指定了 fixedType(整表固定类型) → 用 fixedType;
 * 3. 类型列缺失或该行为空 → 按金额正负推断(负数=支出、正数=收入),金额统一取绝对值。
 */
function buildRowsFromMapping(
  items: MappedSourceRow[],
  typeMapping: Record<string, string>,
  tags: string[],
  fixedType?: MappingRecordType | string,
): { rows: ParsedRow[]; errors: string[] } {
  const rows: ParsedRow[] = []
  const errors: string[] = []
  const fixed = fixedType === 'INCOME' || fixedType === 'EXPENSE' || fixedType === 'TRANSFER' ? fixedType : undefined

  for (const item of items) {
    if (item.empty) continue
    const { rowIndex, getField } = item

    try {
      const dateStr = getField('date')
      const timeStr = getField('time')
      const amountStr = getField('amount')
      const typeStr = getField('type')
      const account = getField('account')
      const toAccount = getField('toAccount')
      const payer = getField('payer')
      const category = getField('category')
      const owner = getField('owner')
      const remark = getField('remark')

      // 日期与时间分列时(如交易日期 20261226 + 交易时间 160434)拼接后解析,保留时分秒
      const dateInput = timeStr ? `${dateStr.trim()} ${timeStr.trim()}`.trim() : dateStr
      const date = parseDateStr(dateInput)
      if (!date) {
        errors.push(`第${rowIndex}行: 日期格式无法解析 "${dateStr}"${timeStr ? ` / 时间 "${timeStr}"` : ''}`)
        continue
      }

      const signedAmount = parseAmountStr(amountStr)
      if (signedAmount == null || signedAmount === 0) continue
      const amount = Math.abs(signedAmount)

      let recordType: 'INCOME' | 'EXPENSE' | 'TRANSFER' | 'UNKNOWN' = 'UNKNOWN'
      let resolvedByColumn = false
      if (typeStr && typeMapping[typeStr]) {
        recordType = typeMapping[typeStr] as MappingRecordType
        resolvedByColumn = true
      } else if (typeStr) {
        if (/^收入|^入账|^收款|income/i.test(typeStr)) { recordType = 'INCOME'; resolvedByColumn = true }
        else if (/^不计收支|^不计|^转账|^transfer/i.test(typeStr)) { recordType = 'TRANSFER'; resolvedByColumn = true }
        else if (/^支出|^出账|^付款|^expense/i.test(typeStr)) { recordType = 'EXPENSE'; resolvedByColumn = true }
      }
      if (!resolvedByColumn) {
        if (fixed) recordType = fixed
        else if (!typeStr) recordType = signedAmount < 0 ? 'EXPENSE' : 'INCOME'
        // 类型列有值但无法识别且未指定 fixedType:保持 UNKNOWN,交给「需处理」而不是猜错
      }

      rows.push({
        date, type: recordType, amount,
        accountName: account || '导入账户', accountId: null,
        toAccountName: toAccount || null, toAccountId: null,
        categoryCode: category || null, mappedCategoryCode: null,
        payer: payer || null,
        remark: remark || '',
        tags, rowIndex,
        ownerName: owner || null,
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
  fixedType?: string,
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

  return buildRowsFromMapping(items, typeMapping, ['导入', 'Excel'], fixedType)
}

export function parseCsvWithMapping(
  buffer: Buffer,
  columnMapping: Record<string, string>,
  typeMapping: Record<string, string>,
  headerRow?: number,
  fixedType?: string,
): { rows: ParsedRow[]; errors: string[] } {
  // 「其他文件」来源同时支持 CSV 与 Excel —— 按文件内容(魔数)分流
  if (isExcelFile(buffer)) return parseExcelWithMapping(buffer, columnMapping, typeMapping, headerRow, fixedType)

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

  return buildRowsFromMapping(items, typeMapping, ['导入', 'CSV'], fixedType)
}

// ---- 通用表格(其他 CSV/Excel):表结构分析 + 助手字段映射校验/解析 ----

/** 可映射的系统字段(顺序与 IMPORT_COLUMN_FIELDS 一致,date/amount 必填;time/type 等可选) */
export const IMPORT_MAPPING_FIELDS: ImportColumnField[] = ['date', 'time', 'amount', 'type', 'account', 'toAccount', 'payer', 'category', 'owner', 'remark']
const REQUIRED_MAPPING_FIELDS: ImportColumnField[] = ['date', 'amount']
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
  /** 无收支类型列(或类型值无法识别)时的整表固定收支类型 */
  fixedType?: 'INCOME' | 'EXPENSE' | 'TRANSFER'
}

/** PDF 单次导入页数上限(防止超大 PDF 长时间解析/撑爆上下文) */
const MAX_PDF_PAGES = 50

/** 文件是否为 PDF:扩展名 .pdf,或文件头为 %PDF-(拖入的文件可能没扩展名) */
export function isPdfFile(buffer: Buffer, filename = ''): boolean {
  if (/\.pdf$/i.test(filename)) return true
  return buffer.length >= 5 && buffer.subarray(0, 5).toString('latin1') === '%PDF-'
}

interface PdfTextItem {
  str: string
  x: number
  y: number
  w: number
  h: number
  /** 纯空白项(用于还原同一单元格内词间空格,不参与列切分) */
  space: boolean
}

/** 拼接同一单元格内的换行续行(中文直接拼接,英文/数字之间补空格) */
function joinWrappedText(a: string, b: string): string {
  if (!a) return b
  if (!b) return a
  // 纯英文单词折行补空格;数字/单号折行(如商家单号 ONP...685 + 89173216)直接拼接
  if (/[A-Za-z]$/.test(a) && /^[A-Za-z]/.test(b)) return `${a} ${b}`
  return `${a}${b}`
}

/**
 * 把一页 PDF 的文字项按坐标聚成二维表:
 * ① 按 y 从大到小聚类成行(y 容差半行高内视为同一行);
 * ② 以「列数最多的一行」(通常是表头)的非空文字项 x 坐标为列锚点,按列边界把所有行对齐成固定列数:
 *    - 某行缺列(如无「交易时间」的结息行)会保留空字符串占位,不会导致后续列整体左移;
 *    - 中文长文本在单元格内溢出/折行(文字项 x 起点仍落在本列锚点)时按文字项起点归列,不会把下一列吃进来;
 *    - 文本折行多出的紧凑续行(仅部分列有值、行距显著小于正常行距)按列拼回上一逻辑行。
 */
function pdfItemsToRows(items: PdfTextItem[], opts: { skipPreamble?: boolean } = {}): string[][] {
  const nonSpace = items.filter(i => !i.space)
  if (nonSpace.length === 0) return []
  const heights = nonSpace.map(i => i.h).sort((a, b) => a - b)
  const medianH = heights[Math.floor(heights.length / 2)] || 10
  const gapThreshold = Math.max(6, medianH * 0.8)

  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x)
  const buckets: { y: number; items: PdfTextItem[] }[] = []
  for (const it of sorted) {
    const tol = Math.max(2, it.h * 0.45 || medianH * 0.45)
    const last = buckets[buckets.length - 1]
    if (last && Math.abs(last.y - it.y) <= tol) last.items.push(it)
    else buckets.push({ y: it.y, items: [it] })
  }
  const visualRows = buckets
    .map(b => ({ y: b.y, items: b.items.sort((a, b) => a.x - b.x) }))
    .filter(r => r.items.some(i => !i.space))
  if (visualRows.length === 0) return []

  /** 按水平间隙把一行文字项切成单元格(仅用于表头之前的标题/说明行) */
  const buildLooseCells = (rowItems: PdfTextItem[]): string[] => {
    const cells: string[] = []
    let cell = ''
    let prevEnd: number | null = null
    let pendingSpace = false
    for (const it of rowItems) {
      if (it.space) { pendingSpace = true; continue }
      if (prevEnd !== null) {
        if (it.x - prevEnd > gapThreshold) {
          if (cell.trim()) cells.push(cell.trim())
          cell = ''
        } else if (pendingSpace) {
          cell += ' '
        }
      }
      cell += it.str
      prevEnd = it.x + it.w
      pendingSpace = false
    }
    if (cell.trim()) cells.push(cell.trim())
    return cells
  }

  // 列锚点行:非空文字项最多的一行(并列取靠前者);若某数据行因文本碎片比表头多一两个项,
  // 取最早达到最大项数 80% 的行,避免错过表头。
  const maxItems = Math.max(...visualRows.map(r => r.items.filter(i => !i.space).length))
  let anchorIdx = visualRows.findIndex(r => r.items.filter(i => !i.space).length >= Math.ceil(maxItems * 0.8))
  if (anchorIdx < 0) anchorIdx = 0
  const anchorXs = visualRows[anchorIdx].items.filter(i => !i.space).map(i => i.x)
  const colCount = anchorXs.length

  const rows: string[][] = []
  // 锚点行之前的标题/说明行保持原样(不按表列强行对齐);
  // 多页 PDF 的第 2 页起常重复页眉/户名等说明行,跳过以免被当成数据行报日期错误
  if (!opts.skipPreamble) {
    for (let i = 0; i < anchorIdx; i++) {
      const cells = buildLooseCells(visualRows[i].items)
      if (cells.length > 0) rows.push(cells)
    }
  }
  if (colCount === 0) return rows
  if (colCount === 1) {
    for (let i = anchorIdx; i < visualRows.length; i++) {
      const text = visualRows[i].items.filter(it => !it.space).map(it => it.str).join(' ').trim()
      if (text) rows.push([text])
    }
    return rows
  }

  // 列边界 = 相邻锚点 x 的中点;文字项起点落在哪个区间就归属哪一列
  const boundaries = anchorXs.slice(1).map((x, i) => (anchorXs[i] + x) / 2)
  const colForX = (x: number): number => {
    for (let c = 0; c < boundaries.length; c++) if (x < boundaries[c]) return c
    return colCount - 1
  }

  // 对齐成视觉行(保留 y 坐标,供合并折行续行判断上下顺序)
  const alignedVisualRows: { y: number; cells: string[] }[] = []
  for (let i = anchorIdx; i < visualRows.length; i++) {
    const row = visualRows[i]
    const aligned = new Array<string>(colCount).fill('')
    let pendingSpace = false
    for (const it of row.items) {
      if (it.space) { pendingSpace = true; continue }
      const col = colForX(it.x)
      aligned[col] = aligned[col] ? `${aligned[col]}${pendingSpace ? ' ' : ''}${it.str}` : it.str
      pendingSpace = false
    }
    if (aligned.some(v => v.trim() !== '')) alignedVisualRows.push({ y: row.y, cells: aligned })
  }

  // 逻辑行 = 首列有值的行;首列为空的行是单元格折行续行(可能出现在逻辑行上方或下方,如招行 PDF 对手信息居中多行)
  const mainRows = alignedVisualRows.filter(r => r.cells[0].trim() !== '')
  if (mainRows.length === 0) {
    return [...rows, ...alignedVisualRows.map(r => r.cells)]
  }
  const cellsByMain = mainRows.map(r => r.cells.map(c => (c ? [{ y: r.y, text: c }] : []) as { y: number; text: string }[]))
  for (const r of alignedVisualRows) {
    if (r.cells[0].trim() !== '') continue
    let target = 0
    let bestDist = Infinity
    for (let m = 0; m < mainRows.length; m++) {
      const dist = Math.abs(mainRows[m].y - r.y)
      if (dist < bestDist) { bestDist = dist; target = m }
    }
    for (let c = 0; c < colCount; c++) {
      if (r.cells[c]) cellsByMain[target][c].push({ y: r.y, text: r.cells[c] })
    }
  }
  for (const perCol of cellsByMain) {
    rows.push(perCol.map(list => list
      .sort((a, b) => b.y - a.y)
      .reduce((acc, it) => (acc ? joinWrappedText(acc, it.text) : it.text), '')))
  }
  return rows
}

/**
 * 抽取 PDF 文字层还原成二维表(仅支持电子版/文字层 PDF;扫描件无文字层会报错)。
 * 按页顺序拼接所有页的行;跨页重复的表头行在 analyzeGenericTable / parseGenericTable 里过滤。
 */
async function readPdfRows(buffer: Buffer): Promise<string[][]> {
  // 动态加载:仅 PDF 路径才引入 pdfjs-dist,避免 CSV/Excel 导入与单测为其付出加载成本
  let pdfjs: any
  try {
    pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  } catch (e: any) {
    throw new Error(`PDF解析组件加载失败: ${e?.message || e}`)
  }
  let doc: any
  try {
    doc = await pdfjs.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      isEvalSupported: false,
      disableFontFace: true,
      verbosity: 0,
    }).promise
  } catch (e: any) {
    if (e?.name === 'PasswordException') throw new Error('PDF 已加密(需要密码)，暂不支持导入加密 PDF')
    throw new Error(`PDF解析失败: ${e?.message || '文件损坏或格式不受支持'}`)
  }
  try {
    if (doc.numPages > MAX_PDF_PAGES) {
      throw new Error(`PDF 共 ${doc.numPages} 页，超过单次导入上限 ${MAX_PDF_PAGES} 页，请拆分后重试`)
    }
    const allRows: string[][] = []
    let extractedText = false
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p)
      const tc = await page.getTextContent()
      const items: PdfTextItem[] = []
      for (const raw of tc.items as any[]) {
        if (typeof raw?.str !== 'string') continue
        const t: number[] = Array.isArray(raw.transform) ? raw.transform : [1, 0, 0, 1, 0, 0]
        const h = Math.abs(t[3] ?? raw.height ?? 10) || 10
        const space = raw.str.trim() === ''
        items.push({
          str: space ? ' ' : raw.str.replace(/\s+/g, ' ').trim(),
          x: Number(t[4]) || 0,
          y: Number(t[5]) || 0,
          w: Number(raw.width) || 0,
          h,
          space,
        })
      }
      if (items.some(i => !i.space)) extractedText = true
      const pageRows = pdfItemsToRows(items, { skipPreamble: p > 1 })
      // 去掉页脚(免责声明/页码/尾部说明等只有 1~2 个单元格且不含日期/金额的行),避免被当成数据行报日期错误
      while (pageRows.length > 0) {
        const last = pageRows[pageRows.length - 1]
        const nonEmpty = last.filter(Boolean)
        const hasDateLike = nonEmpty.some(c => /^\d{4}[-/.年]?\d{1,2}/.test(c) || /^\d{8}(\d{4,6})?$/.test(c))
        if (nonEmpty.length <= 2 && !hasDateLike) pageRows.pop()
        else break
      }
      allRows.push(...pageRows)
    }
    if (!extractedText) {
      throw new Error('未从 PDF 中提取到文字内容(可能是扫描件/图片型 PDF)，暂不支持导入这类 PDF')
    }
    return allRows
  } finally {
    await Promise.resolve(doc.destroy?.()).catch(() => {})
  }
}

/** 判断两行内容是否相同(用于过滤 PDF 跨页重复表头) */
function sameRow(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if ((a[i] || '').trim() !== (b[i] || '').trim()) return false
  }
  return true
}

/** 读取表格为二维字符串数组:PDF 抽取文字层,Excel 取第一个工作表,CSV 按编码检测解码后解析 */
export async function readTableRows(buffer: Buffer, filename = ''): Promise<string[][]> {
  if (isPdfFile(buffer, filename)) return readPdfRows(buffer)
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
 * 通用表格分析(非支付宝/微信/京东的任意 CSV/Excel/文字层 PDF):返回表头、样例行、各列去重取值与建议映射。
 * 供 AI analyze 分支产出字段映射;手动向导的 /import/csv/analyze 路由复用同一份实现。
 * TODO(未来): 支持多工作表选择(sheetName),目前固定读取第一个工作表;扫描件 PDF 暂不支持。
 */
export async function analyzeGenericTable(buffer: Buffer, filename = '', headerRowOverride?: number): Promise<GenericTableAnalysis> {
  const rows = await readTableRows(buffer, filename)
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

  // 过滤空行与跨页重复的表头行(PDF 多页导出常在每页顶部重复表头;双语表头相邻两行都过滤)
  const headerVariants = collectHeaderVariants(rows, headerIndex)
  const dataRows = rows.slice(headerIndex + 1).filter(r => r.some(c => (c || '').trim() !== '') && !matchesAnyHeaderRow(r, headerVariants))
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
  let typeValues = autoColumnMapping.type ? (distinctByCol.get(autoColumnMapping.type) ?? []).slice(0, 30) : []
  let autoTypeMapping = autoDetectTypeMapping(typeValues)
  // 形似类型列但取值不是收支方向(如招行 Transaction Type = 快捷支付/银联代付)且金额本身带正负号时,
  // 不建议把该列当 type(否则所有行会识别失败);改由金额正负推断,该列可留作 category
  if (autoColumnMapping.type && typeValues.length > 0 && Object.keys(autoTypeMapping).length === 0) {
    const amountVals = (autoColumnMapping.amount ? (distinctByCol.get(autoColumnMapping.amount) ?? []) : []).map(v => v.trim()).filter(Boolean)
    const hasNegative = amountVals.some(v => v.startsWith('-'))
    const hasPositive = amountVals.some(v => !v.startsWith('-'))
    if (hasNegative && hasPositive) {
      delete autoColumnMapping.type
      typeValues = []
      autoTypeMapping = {}
    }
  }
  return {
    headerRow,
    headers,
    sampleRows,
    columns,
    autoSuggestedMapping: { columnMapping: autoColumnMapping, typeMapping: autoTypeMapping },
    totalRows: dataRows.length,
    firstRows: rows.slice(0, 10),
  }
}

export type MappingParamsCheck =
  | { ok: true; mapping: ImportTableMapping }
  | { ok: false; error: string }

/** 校验映射参数形状(不依赖文件内容):必填字段、未知字段、typeMapping/fixedType 取值、headerRow 合法性 */
export function validateMappingParams(input: { columnMapping?: unknown; typeMapping?: unknown; headerRow?: unknown; fixedType?: unknown }): MappingParamsCheck {
  const { columnMapping, typeMapping, headerRow, fixedType } = input
  if (!columnMapping || typeof columnMapping !== 'object' || Array.isArray(columnMapping)) {
    return { ok: false, error: 'columnMapping 必须是对象：{ date: 列名, amount: 列名, 可选 time/type/account/toAccount/payer/category/owner/remark }' }
  }
  const rawCm = columnMapping as Record<string, unknown>
  const missing = REQUIRED_MAPPING_FIELDS.filter(k => typeof rawCm[k] !== 'string' || !(rawCm[k] as string).trim())
  if (missing.length > 0) {
    return { ok: false, error: `columnMapping 缺少必填字段：${missing.join('、')}（需要 date/amount 两类列；无 type 列时可不传或传 fixedType/按金额正负推断）` }
  }
  const known = new Set<string>(IMPORT_MAPPING_FIELDS)
  const columnMappingClean: Record<string, string> = {}
  for (const [k, v] of Object.entries(rawCm)) {
    if (!known.has(k)) return { ok: false, error: `columnMapping 含未知字段「${k}」，可用字段：${IMPORT_MAPPING_FIELDS.join('、')}` }
    if (v === undefined || v === null || v === '') continue
    if (typeof v !== 'string') return { ok: false, error: `columnMapping.${k} 必须是列名(字符串)` }
    columnMappingClean[k] = v.trim()
  }
  // typeMapping 可省略(无类型列时直接传 {} 或不传)
  if (typeMapping !== undefined && typeMapping !== null && (typeof typeMapping !== 'object' || Array.isArray(typeMapping))) {
    return { ok: false, error: 'typeMapping 必须是对象：{ 源类型值: "INCOME" | "EXPENSE" | "TRANSFER" }' }
  }
  const typeMappingClean: Record<string, string> = {}
  for (const [k, v] of Object.entries((typeMapping as Record<string, unknown> | undefined | null) ?? {})) {
    const key = k.trim()
    if (!key) continue
    if (typeof v !== 'string' || !VALID_RECORD_TYPES.includes(v)) {
      return { ok: false, error: `typeMapping["${k}"] 的值「${String(v)}」非法，只能是 ${VALID_RECORD_TYPES.join('、')}` }
    }
    typeMappingClean[key] = v
  }
  let fixedTypeClean: 'INCOME' | 'EXPENSE' | 'TRANSFER' | undefined
  if (fixedType !== undefined && fixedType !== null && fixedType !== '') {
    if (typeof fixedType !== 'string' || !VALID_RECORD_TYPES.includes(fixedType.trim())) {
      return { ok: false, error: `fixedType 的值「${String(fixedType)}」非法，只能是 ${VALID_RECORD_TYPES.join('、')}` }
    }
    fixedTypeClean = fixedType.trim() as 'INCOME' | 'EXPENSE' | 'TRANSFER'
  }
  let headerRowNum: number | undefined
  if (headerRow !== undefined && headerRow !== null && headerRow !== '') {
    const n = typeof headerRow === 'number' ? headerRow : Number(headerRow)
    if (!Number.isInteger(n) || n < 1) return { ok: false, error: 'headerRow 必须是正整数(从 1 开始的行号)' }
    headerRowNum = n
  }
  return {
    ok: true,
    mapping: {
      columnMapping: columnMappingClean,
      typeMapping: typeMappingClean,
      headerRow: headerRowNum,
      ...(fixedTypeClean ? { fixedType: fixedTypeClean } : {}),
    },
  }
}

export type GenericTableParseResult =
  | { ok: true; rows: ParsedRow[]; errors: string[] }
  | { ok: false; error: string }

/**
 * 按助手产出的字段映射解析通用 CSV/Excel/文字层 PDF。
 * 错误信息附真实表头(便于助手自纠后重试);类型列未映射到的值沿用 buildRowsFromMapping 的正则兜底,兜不住落 UNKNOWN。
 */
export async function parseGenericTable(buffer: Buffer, filename: string, mapping: ImportTableMapping): Promise<GenericTableParseResult> {
  let rows: string[][]
  try {
    rows = await readTableRows(buffer, filename)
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

  const headerVariants = collectHeaderVariants(rows, headerIndex)
  const rawDataRows = rows.slice(headerIndex + 1)
  if (!rawDataRows.some(cells => cells.some(c => (c || '').trim() !== '') && !matchesAnyHeaderRow(cells, headerVariants))) {
    return { ok: false, error: `表头行(第 ${headerIndex + 1} 行)之后没有数据行，请检查 headerRow 是否指向了表头行` }
  }

  const items: MappedSourceRow[] = rawDataRows.map((cells, i) => ({
    rowIndex: headerIndex + i + 2,
    // 空行与跨页重复的表头行(含双语表头另一种语言行)都跳过
    empty: !cells.some(c => (c || '').trim() !== '') || matchesAnyHeaderRow(cells, headerVariants),
    getField: (field: string): string => {
      const col = mapping.columnMapping[field]
      if (!col) return ''
      const idx = headerCells.indexOf(col)
      if (idx < 0) return ''
      return (cells[idx] || '').trim()
    },
  }))

  const tags = isPdfFile(buffer, filename) ? ['导入', 'PDF'] : isExcelFile(buffer, filename) ? ['导入', 'Excel'] : ['导入', 'CSV']
  const result = buildRowsFromMapping(items, mapping.typeMapping ?? {}, tags, mapping.fixedType)
  if (result.rows.length === 0 && result.errors.length === 0) {
    return { ok: false, error: '没有解析到任何有效流水(金额为空或为 0 的行会被跳过)，请检查 amount 列是否映射正确' }
  }
  return { ok: true, rows: result.rows, errors: result.errors }
}

// 兼容：导出 detectEncoding 供 CSV analyze 路由使用
export { detectEncoding, parseDateStr }
