// 业务时区统一日期语义工具。
// 时区 = 运行环境本地时区:容器部署由 TZ 环境变量控制(docker-compose 默认 Asia/Shanghai,可经 .env 覆盖),
// Node 按 TZ 解析本地墙上时间;导入流水按账单时区(+08:00)解析入库。
// 双端展示按用户本地格式化;若后端查询边界/统计分桶按 UTC 切日,本地凌晨的交易会被归错天或漏算,
// 故所有日期边界与分桶统一锚定业务时区当日(勿再用 toISOString().slice 按 UTC 切日)。
const pad2 = (n: number) => String(n).padStart(2, '0')

/** 'YYYY-MM-DD' → 业务时区当日 00:00:00.000 对应的 UTC 时刻(ISO 日期时间无时区后缀按本地解析) */
export function dayStart(day: string): Date {
  return new Date(`${day}T00:00:00`)
}

/** 'YYYY-MM-DD' → 业务时区当日 23:59:59.999 对应的 UTC 时刻 */
export function dayEnd(day: string): Date {
  return new Date(`${day}T23:59:59.999`)
}

/**
 * 'YYYY-MM-DD' → 严格校验后的当日 00:00；非法返回 null。
 *
 * 与 dayStart 的差别：`new Date('2026-02-30')` 会**静默进位**到 3 月 2 日，
 * `new Date('2026-13-01')` 则是 Invalid Date（继续算下去会产出 NaN 日期）。
 * 这里回读年月日做一致性校验，用于贷款起算日这类「错一天就整张还款计划偏移」的场景。
 */
export function parseStrictDay(raw: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null
  const [y, mo, d] = raw.split('-').map(Number)
  const date = new Date(`${raw}T00:00:00`)
  if (Number.isNaN(date.getTime())) return null
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null
  return date
}

/**
 * 解析「日历日期」入参（贷款开始日期等）：
 * - 'YYYY-MM-DD'：严格按业务时区当日 00:00 解析
 * - 历史 ISO 字符串：先换算到业务时区日历日，再取当日 00:00（避免 UTC 偏移导致日期少一天）
 */
export function parseCalendarDay(raw: string): Date | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return parseStrictDay(raw)
  const parsed = new Date(raw)
  if (Number.isNaN(parsed.getTime())) return null
  return parseStrictDay(dateKey(parsed))
}

/** 任意时刻 → 其所在业务时区日的 00:00(UTC 时刻),用于"按日对齐"基准点(如余额调整);setHours 按 DST 正确处理 */
export function dayStartOf(date: Date): Date {
  const d = new Date(date)
  d.setHours(0, 0, 0, 0)
  return d
}

/** 任意时刻 → 业务时区日期键 YYYY-MM-DD(统计分桶/展示,本地日历字段,勿再用 toISOString().slice) */
export function dateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** 任意时刻 → 业务时区月份键 YYYY-MM(统计分桶) */
export function monthKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`
}

/**
 * 任意时刻 → 业务时区本地日期时间键 YYYY-MM-DDTHH:mm:ss(不带时区后缀)。
 * 供接口返回/本地存储使用,避免 toISOString 的 UTC 偏移;
 * 同格式字符串可被 new Date()/dayjs() 按本地时区解析回同一时刻。
 */
export function dateTimeKey(input: Date | string | number): string {
  const date = input instanceof Date ? input : new Date(input)
  return `${dateKey(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

/** 日期过滤起始:'YYYY-MM-DD' 锚定业务时区当日起点;带时间/时区的字符串原样解析 */
export function parseDayStart(raw: string): Date {
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? dayStart(raw) : new Date(raw)
}

/** 日期过滤截止:'YYYY-MM-DD' 锚定业务时区当日终点(含整天);带时间/时区的字符串原样解析 */
export function parseDayEnd(raw: string): Date {
  return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? dayEnd(raw) : new Date(raw)
}
