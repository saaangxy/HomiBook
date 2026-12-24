import { prisma, rawPrisma } from '../../../app.js'
import { checkEnums, ToolError } from '../security.js'
import type { ToolDef, ToolContext } from './types.js'
import { parseDayStart, parseDayEnd, dateKey, monthKey } from '../../../lib/date-time.js'
import type {
  ChartData,
  ChartDrilldown,
  ChartHeatCell,
  ChartItem,
  ChartSeries,
  ChartSeriesType,
  ChartType,
} from '@homibook/core'

type ChartDimension = 'category' | 'account' | 'month' | 'day' | 'dayOfMonth' | 'monthOfYear'
type ChartStackBy = 'category' | 'account'
type ChartMetric = 'EXPENSE' | 'INCOME'
type ChartAgg = 'sum' | 'count' | 'avg'
type ChartMark = 'line' | 'bar' | 'area' | 'scatter'
type ChartAxis = 'left' | 'right'

/** 对比系列内的单条配置：可独立指定数据范围、口径、聚合方式与呈现形态 */
interface SeriesSpec {
  name?: string
  startDate?: string
  endDate?: string
  year?: number
  month?: number
  type?: ChartMetric
  categoryCode?: string
  accountId?: string
  /** 聚合方式：sum 求和（默认）/ count 条数 / avg 平均 */
  agg?: ChartAgg
  /** combo 图中该系列的呈现形态；其他图表类型按 chartType 推断 */
  mark?: ChartMark
  /** 堆叠分组名（combo/bar 中同组系列堆叠） */
  stack?: string
  /** 双轴：left 左轴（默认）/ right 右轴（combo 常用） */
  axis?: ChartAxis
  /** 数值单位（覆盖顶层 unit；不传按聚合方式推断） */
  unit?: string
}

interface RenderChartArgs extends SeriesSpec {
  chartType?: ChartType
  title?: string
  dimension?: ChartDimension
  stackBy?: ChartStackBy
  limit?: number
  /** 热力图 Y 轴维度（默认 category） */
  yDimension?: ChartStackBy
  series?: SeriesSpec[]
}

interface AggRecord {
  date: Date
  amount: number
  categoryCode: string | null
  accountId: string
}

interface Bucket {
  sum: number
  count: number
}

interface DateArgs {
  startDate?: string
  endDate?: string
  year?: number
  month?: number
}

interface ResolvedSeries {
  spec: SeriesSpec
  name: string
  metric: ChartMetric
  startDate: string
  endDate: string
  period: string
  categoryCode?: string
  accountId?: string
  agg: ChartAgg
  mark?: ChartMark
  stack?: string
  axis: ChartAxis
  records: AggRecord[]
}

const CHART_TYPES: readonly ChartType[] = ['pie', 'line', 'bar', 'stacked', 'area', 'combo', 'scatter', 'heatmap', 'radar']
const DIMENSIONS: readonly ChartDimension[] = ['category', 'account', 'month', 'day', 'dayOfMonth', 'monthOfYear']
const STACK_BYS: readonly ChartStackBy[] = ['category', 'account']
const METRICS: readonly ChartMetric[] = ['EXPENSE', 'INCOME']
const AGGS: readonly ChartAgg[] = ['sum', 'count', 'avg']
const MARKS: readonly ChartMark[] = ['line', 'bar', 'area', 'scatter']
const AXES: readonly ChartAxis[] = ['left', 'right']
const TIME_DIMENSIONS: readonly ChartDimension[] = ['month', 'day', 'dayOfMonth', 'monthOfYear']
const PIE_DIMENSIONS: readonly ChartDimension[] = ['category', 'account']

const r2 = (v: number) => Math.round(v * 100) / 100
const pad2 = (n: number) => String(n).padStart(2, '0')

/** 清洗展示标签：折叠空白并去除首尾空格、零宽字符（历史流水里可能带前导空格） */
function cleanLabel(value: string): string {
  return value.replace(/[\u200B-\u200D\uFEFF]/g, '').replace(/\s+/g, ' ').trim()
}

/** 账户被物理删除后的兜底名称：避免图表直接暴露 UUID */
function orphanAccountLabel(id: string): string {
  return id ? `已删除账户(${id.slice(0, 8)})` : '未知账户'
}

function parseStrictParts(day: string): { y: number; m: number; d: number } | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null
  const [y, m, d] = day.split('-').map(Number)
  const dt = new Date(`${day}T00:00:00`)
  if (Number.isNaN(dt.getTime()) || dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null
  return { y, m, d }
}

function hasDateArgs(a: DateArgs): boolean {
  return Boolean(a.startDate || a.endDate || a.year != null || a.month != null)
}

/** 解析一组时间参数为具体的起止日期与展示周期 */
function resolveRange(a: DateArgs, fallbackYear: number | undefined, now: Date): { startDate: string; endDate: string; period: string } {
  const today = dateKey(now)
  const year = a.year != null ? Number(a.year) : (fallbackYear ?? Number(today.slice(0, 4)))
  const month = a.month != null ? Number(a.month) : undefined

  if (a.startDate || a.endDate) {
    const startDate = a.startDate || `${(a.endDate || today).slice(0, 4)}-01-01`
    let endDate = a.endDate || today
    if (endDate < startDate) endDate = startDate
    return { startDate, endDate, period: `${startDate} ~ ${endDate}` }
  }
  if (month) {
    const mm = pad2(month)
    const lastDay = new Date(year, month, 0).getDate()
    const startDate = `${year}-${mm}-01`
    const endDate = `${year}-${mm}-${pad2(lastDay)}`
    return { startDate, endDate, period: `${year}年${month}月` }
  }
  return { startDate: `${year}-01-01`, endDate: `${year}-12-31`, period: `${year}年` }
}

function monthBounds(month: string): { startDate: string; endDate: string } {
  const [y, m] = month.split('-').map(Number)
  const lastDay = new Date(y, m, 0).getDate()
  return { startDate: `${month}-01`, endDate: `${month}-${pad2(lastDay)}` }
}

function dayBounds(day: string): { startDate: string; endDate: string } {
  return { startDate: day, endDate: day }
}

/** 枚举区间内所有月份（最多 60 个，超限返回空由调用方回退为实际数据周期） */
function enumerateMonths(start: string, end: string): string[] {
  const s = parseStrictParts(start)
  const e = parseStrictParts(end)
  if (!s || !e) return []
  const out: string[] = []
  let y = s.y
  let m = s.m
  while (y < e.y || (y === e.y && m <= e.m)) {
    if (out.length >= 60) return []
    out.push(`${y}-${pad2(m)}`)
    m += 1
    if (m > 12) { m = 1; y += 1 }
  }
  return out
}

/** 枚举区间内所有日期（最多 120 天） */
function enumerateDays(start: string, end: string): string[] {
  const s = parseStrictParts(start)
  const e = parseStrictParts(end)
  if (!s || !e) return []
  const out: string[] = []
  const cur = new Date(s.y, s.m - 1, s.d)
  const last = new Date(e.y, e.m - 1, e.d)
  while (cur.getTime() <= last.getTime()) {
    if (out.length >= 120) return []
    out.push(dateKey(cur))
    cur.setDate(cur.getDate() + 1)
  }
  return out
}

function isTimeDimension(d: ChartDimension): boolean {
  return TIME_DIMENSIONS.includes(d)
}

function addBucket(map: Map<string, Bucket>, key: string, amount: number) {
  let b = map.get(key)
  if (!b) { b = { sum: 0, count: 0 }; map.set(key, b) }
  b.sum += amount
  b.count += 1
}

function bucketValue(b: Bucket | undefined, agg: ChartAgg): number {
  if (!b || b.count === 0) return 0
  if (agg === 'count') return b.count
  if (agg === 'avg') return r2(b.sum / b.count)
  return r2(b.sum)
}

const DIMENSION_LABEL: Record<ChartDimension, string> = {
  category: '分类',
  account: '账户',
  month: '月度',
  day: '每日',
  dayOfMonth: '按日',
  monthOfYear: '按月',
}

export const renderChartTool: ToolDef = {
  name: 'render_chart',
  displayName: '图表绘制',
  promptHint: '生成图表',
  description:
    '根据账本真实流水聚合并直接渲染可视化图表回复用户（数据无需手工传入）。' +
    'chartType 支持 pie(饼图)、line(折线)、bar(柱状)、stacked(堆叠柱状)、area(面积)、combo(组合图)、scatter(散点)、heatmap(热力图)、radar(雷达图)。' +
    '用户要求画图/图表/可视化/占比/趋势/构成/对比时调用本工具，不要只用文字或表格描述数据。' +
    '支持 series 多系列对比（line/bar/area/combo/scatter/radar）：每个系列可独立指定时间范围、收支口径、分类/账户、聚合方式(agg=sum/count/avg)与呈现形态(combo 用 mark 指定 line/bar/area/scatter，可用 axis=right 放右轴)。' +
    '组合图示例：各分类消费次数(柱)+平均金额(线) → chartType="combo", dimension="category", series=[{name:"消费次数",agg:"count",mark:"bar"},{name:"平均金额",agg:"avg",mark:"line",axis:"right"}]。' +
    '热力图用 dimension 作 X 轴(时间维度)+ yDimension(category/account)；雷达图用 dimension 作指标维度。' +
    '对比不同年份/月份的曲线用 dimension=dayOfMonth（按几号对齐）或 monthOfYear（按几月对齐）。图表每个数据点支持点击下钻明细。',
  parameters: {
    type: 'object',
    properties: {
      chartType: { type: 'string', enum: [...CHART_TYPES], description: '图表类型：pie / line / bar / stacked / area / combo / scatter / heatmap / radar' },
      title: { type: 'string', description: '图表标题（不传按周期与维度自动生成）' },
      startDate: { type: 'string', description: '开始日期 YYYY-MM-DD，与 endDate 配合使用' },
      endDate: { type: 'string', description: '结束日期 YYYY-MM-DD，与 startDate 配合使用' },
      year: { type: 'number', description: '年份，默认当前年份' },
      month: { type: 'number', description: '月份 (1-12)，仅与 year 配合使用' },
      type: { type: 'string', enum: [...METRICS], description: '统计口径：EXPENSE 支出（默认）/ INCOME 收入；series 项可覆盖' },
      dimension: {
        type: 'string',
        enum: [...DIMENSIONS],
        description:
          '统计维度（X 轴或饼图切片）：category 分类 / account 账户 / month 月份 / day 日期 / dayOfMonth 按几号(1-31) / monthOfYear 按几月(1-12)。' +
          'pie 仅支持 category/account；line/area/stacked/heatmap 仅支持时间维度；bar/combo/scatter/radar 支持全部。' +
          '对比不同年份或不同月份的曲线时用 dayOfMonth 或 monthOfYear 做对齐（如 2026年5月 vs 2025年5月 每日支出：dayOfMonth）。',
      },
      stackBy: {
        type: 'string',
        enum: [...STACK_BYS],
        description: '仅 stacked 使用：堆叠分组维度，category 按分类（默认）或 account 按账户',
      },
      categoryCode: { type: 'string', description: '只统计某个分类（分类编码，如 餐饮）；series 项可覆盖' },
      accountId: { type: 'string', description: '只统计某个账户（账户 ID）；series 项可覆盖' },
      limit: { type: 'number', description: '分类/账户维度最多展示的条数（默认 10，范围 1-20；超出合并为「其他」）' },
      agg: { type: 'string', enum: [...AGGS], description: '默认聚合方式：sum 求和（默认）/ count 条数 / avg 平均值；series 项可覆盖' },
      unit: { type: 'string', description: '数值单位（默认元；count 聚合默认「次」）' },
      yDimension: {
        type: 'string',
        enum: [...STACK_BYS],
        description: '仅 heatmap 使用：Y 轴维度，category 分类（默认）或 account 账户',
      },
      series: {
        type: 'array',
        description:
          '多系列/对比系列（stacked、heatmap 不支持多系列；pie/heatmap 最多 1 个）。每项可独立指定时间范围、收支口径、分类/账户、聚合方式与形态。' +
          '例：对比 2026年5月 与 2025年5月 每日支出曲线 → chartType="line", dimension="dayOfMonth", series=[{name:"2026年5月",year:2026,month:5},{name:"2025年5月",year:2025,month:5}]。' +
          '例：对比餐饮与交通近半年月度支出 → series=[{name:"餐饮",categoryCode:"餐饮"},{name:"交通",categoryCode:"交通"}]，顶层传 startDate/endDate、dimension="month"。' +
          '例：收入/支出组合图 → chartType="combo", dimension="month", series=[{name:"支出",type:"EXPENSE",mark:"bar"},{name:"收入",type:"INCOME",mark:"line",axis:"right"}]。',
        items: {
          type: 'object',
          properties: {
            name: { type: 'string', description: '图例名称（如 "2026年5月"、"餐饮"）；不传自动生成' },
            startDate: { type: 'string', description: '该系列开始日期 YYYY-MM-DD' },
            endDate: { type: 'string', description: '该系列结束日期 YYYY-MM-DD' },
            year: { type: 'number', description: '该系列年份' },
            month: { type: 'number', description: '该系列月份 (1-12)，与 year 配合使用' },
            type: { type: 'string', enum: [...METRICS], description: '该系列统计口径，覆盖顶层 type' },
            categoryCode: { type: 'string', description: '该系列限定分类编码' },
            accountId: { type: 'string', description: '该系列限定账户 ID' },
            agg: { type: 'string', enum: [...AGGS], description: '该系列聚合方式：sum / count / avg' },
            mark: { type: 'string', enum: [...MARKS], description: 'combo 图中该系列形态：line / bar / area / scatter' },
            stack: { type: 'string', description: '堆叠分组名；同组系列互相堆叠' },
            axis: { type: 'string', enum: [...AXES], description: 'left 左轴（默认）/ right 右轴' },
            unit: { type: 'string', description: '该系列数值单位' },
          },
        },
      },
    },
  },

  async execute(args: RenderChartArgs, ctx: ToolContext) {
    const chartType = args.chartType
    if (!chartType) throw new ToolError('缺少 chartType（pie / line / bar / stacked / area / combo / scatter / heatmap / radar）', true)

    const badEnum = checkEnums({
      chartType: [chartType, CHART_TYPES],
      type: [args.type, METRICS],
      dimension: [args.dimension, DIMENSIONS],
      stackBy: [args.stackBy, STACK_BYS],
      agg: [args.agg, AGGS],
      mark: [args.mark, MARKS],
      axis: [args.axis, AXES],
      yDimension: [args.yDimension, STACK_BYS],
    })
    if (badEnum) throw new ToolError(badEnum.error ?? '参数非法', badEnum.retryable)

    if (args.series !== undefined && !Array.isArray(args.series)) {
      throw new ToolError('series 必须是数组', true)
    }
    const rawSeries = (args.series ?? []).filter((s): s is SeriesSpec => {
      if (s == null || typeof s !== 'object' || Array.isArray(s)) {
        throw new ToolError('series 的每一项必须是对象', true)
      }
      return true
    })
    for (let i = 0; i < rawSeries.length; i++) {
      const item = rawSeries[i]
      const badSeriesEnum = checkEnums({
        [`series[${i}].type`]: [item.type, METRICS],
        [`series[${i}].agg`]: [item.agg, AGGS],
        [`series[${i}].mark`]: [item.mark, MARKS],
        [`series[${i}].axis`]: [item.axis, AXES],
      })
      if (badSeriesEnum) throw new ToolError(badSeriesEnum.error ?? '参数非法', badSeriesEnum.retryable)
    }

    const dimension: ChartDimension = args.dimension ?? (chartType === 'pie' ? 'category' : 'month')

    // 组合合法性校验
    if (chartType === 'pie' && !PIE_DIMENSIONS.includes(dimension)) {
      throw new ToolError('饼图的 dimension 仅支持 category 或 account', true)
    }
    if ((chartType === 'line' || chartType === 'area') && !isTimeDimension(dimension)) {
      throw new ToolError('折线/面积图的 dimension 仅支持时间维度（month / day / dayOfMonth / monthOfYear）', true)
    }
    if (chartType === 'stacked' && !isTimeDimension(dimension)) {
      throw new ToolError('堆叠柱状图的 dimension 仅支持时间维度（month / day / dayOfMonth / monthOfYear）', true)
    }
    if (chartType === 'heatmap' && !isTimeDimension(dimension)) {
      throw new ToolError('热力图的 dimension（X 轴）仅支持时间维度（month / day / dayOfMonth / monthOfYear）', true)
    }
    if (chartType === 'stacked' && rawSeries.length > 0) {
      throw new ToolError('堆叠图不支持 series 多系列，请改用 combo / bar / line，或分别生成图表', true)
    }
    if ((chartType === 'pie' || chartType === 'heatmap') && rawSeries.length > 1) {
      throw new ToolError('饼图/热力图仅支持单一系列；对比多个系列请改用 bar / combo / line，或分别生成图表', true)
    }

    const stackBy: ChartStackBy = args.stackBy ?? 'category'
    const yDimension: ChartStackBy = args.yDimension ?? 'category'
    const limitRaw = Number(args.limit)
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(20, Math.floor(limitRaw)) : 10

    const now = new Date()
    const topRange = resolveRange(args, undefined, now)
    const topMetric: ChartMetric = args.type ?? 'EXPENSE'
    const topAgg: ChartAgg = args.agg ?? 'sum'
    const topCategory = args.categoryCode?.trim() || undefined
    const topAccount = args.accountId?.trim() || undefined
    const topUnit = args.unit?.trim() || undefined

    // 解析每条系列的实际时间范围与筛选条件（未指定时继承顶层）
    const seeds: ResolvedSeries[] = (rawSeries.length > 0 ? rawSeries : [{}]).map((spec) => {
      const ownTime = hasDateArgs(spec)
      const range = ownTime ? resolveRange(spec, args.year, now) : topRange
      return {
        spec,
        name: '',
        metric: spec.type ?? topMetric,
        startDate: range.startDate,
        endDate: range.endDate,
        period: range.period,
        categoryCode: (spec.categoryCode?.trim() || topCategory) || undefined,
        accountId: (spec.accountId?.trim() || topAccount) || undefined,
        agg: spec.agg ?? topAgg,
        mark: spec.mark,
        stack: spec.stack?.trim() || undefined,
        axis: spec.axis ?? 'left',
        records: [],
      }
    })

    const needCategories = dimension === 'category'
      || (chartType === 'stacked' && stackBy === 'category')
      || (chartType === 'heatmap' && yDimension === 'category')
      || seeds.some((s) => Boolean(s.spec.categoryCode))
    const needAccounts = dimension === 'account'
      || (chartType === 'stacked' && stackBy === 'account')
      || (chartType === 'heatmap' && yDimension === 'account')
      || seeds.some((s) => Boolean(s.spec.accountId))

    const [recordSets, dictRows, accounts] = await Promise.all([
      Promise.all(seeds.map((s) => prisma.record.findMany({
        where: {
          accountBookId: ctx.accountBookId,
          date: { gte: parseDayStart(s.startDate), lte: parseDayEnd(s.endDate) },
          offsetAt: null,
          type: s.metric,
          ...(s.categoryCode ? { categoryCode: s.categoryCode } : {}),
          ...(s.accountId ? { accountId: s.accountId } : {}),
        },
        select: { date: true, amount: true, categoryCode: true, accountId: true },
      }))),
      needCategories
        ? prisma.dictionary.findMany({
          where: { group: { in: ['transaction_category_income', 'transaction_category_expense'] } },
          select: { code: true, label: true },
        })
        : Promise.resolve([] as { code: string; label: string }[]),
      needAccounts
        // 用 rawPrisma 查出包括软删除账户在内的名称：历史流水仍引用已删除账户，
        // 只用 prisma 会过滤掉这些账户，图表标签会退化成 UUID（孤儿账户引用）
        ? rawPrisma.account.findMany({
          where: { accountBookId: ctx.accountBookId },
          select: { id: true, name: true },
        })
        : Promise.resolve([] as { id: string; name: string }[]),
    ])
    seeds.forEach((s, i) => { s.records = recordSets[i] as AggRecord[] })

    const categoryLabels = new Map(dictRows.map((d) => [d.code, cleanLabel(d.label)]))
    const categoryName = (code: string) => (code ? categoryLabels.get(code) || cleanLabel(code) : '未分类')
    const accountNames = new Map(accounts.map((a) => [a.id, cleanLabel(a.name)]))
    const accountName = (id: string) => accountNames.get(id) || orphanAccountLabel(id)

    // 生成系列名称：显式 name > 分类/账户 > 周期（多系列且周期不同） > 收支口径
    const metricLabelOf = (m: ChartMetric) => (m === 'INCOME' ? '收入' : '支出')
    const uniquePeriods = Array.from(new Set(seeds.map((s) => s.period)))
    const multi = seeds.length > 1
    for (const s of seeds) {
      if (s.spec.name?.trim()) { s.name = s.spec.name.trim(); continue }
      if (s.spec.categoryCode?.trim()) { s.name = categoryName(s.spec.categoryCode.trim()); continue }
      if (s.spec.accountId?.trim()) { s.name = accountName(s.spec.accountId.trim()); continue }
      if (multi && uniquePeriods.length > 1) { s.name = s.period; continue }
      s.name = metricLabelOf(s.metric)
    }

    const metricSet = new Set(seeds.map((s) => s.metric))
    const overallMetricLabel = metricSet.size === 1 ? metricLabelOf(seeds[0].metric) : '收支'
    const subtitle = rawSeries.length > 0
      ? (uniquePeriods.length <= 2 ? uniquePeriods.join(' vs ') : `${seeds.length}个对比系列`)
      : topRange.period
    const defaultTitle =
      chartType === 'pie' ? `${subtitle}${overallMetricLabel}${DIMENSION_LABEL[dimension]}占比`
        : chartType === 'line' || chartType === 'area' ? `${subtitle}${overallMetricLabel}趋势`
          : chartType === 'stacked' ? `${subtitle}${overallMetricLabel}构成`
            : chartType === 'heatmap' ? `${subtitle}${overallMetricLabel}${DIMENSION_LABEL[dimension]} × ${DIMENSION_LABEL[yDimension]}热力图`
              : chartType === 'radar' ? `${subtitle}${overallMetricLabel}${DIMENSION_LABEL[dimension]}雷达图`
                : chartType === 'scatter' ? `${subtitle}${overallMetricLabel}${DIMENSION_LABEL[dimension]}分布`
                  : `${subtitle}${overallMetricLabel}${DIMENSION_LABEL[dimension]}对比`
    const title = args.title?.trim() || defaultTitle

    const overallUnit = topUnit || (seeds.every((s) => s.agg === 'count') ? '次' : '元')
    const unitOf = (s: ResolvedSeries) => topUnit || s.spec.unit?.trim() || (s.agg === 'count' ? '次' : '元')

    const base: ChartData = {
      chartType,
      title,
      subtitle,
      unit: overallUnit,
      bookId: ctx.accountBookId,
    }

    if (seeds.every((s) => s.records.length === 0)) {
      if (chartType === 'pie') return { ...base, items: [] }
      if (chartType === 'heatmap') return { ...base, categories: [], yCategories: [], cells: [] }
      if (chartType === 'radar') return { ...base, indicators: [], series: [] }
      return { ...base, categories: [], series: [] }
    }

    // 全周期基础下钻条件（与各系列筛选保持一致）
    const baseDrill = (s: ResolvedSeries): Omit<ChartDrilldown, 'label' | 'startDate' | 'endDate'> => ({
      type: s.metric,
      ...(s.categoryCode ? { categoryCode: s.categoryCode } : {}),
      ...(s.accountId ? { accountId: s.accountId } : {}),
    })
    const pointLabel = (s: ResolvedSeries, label: string) => (multi ? `${s.name} · ${label}` : label)

    const buildBuckets = (s: ResolvedSeries, keyOf: (r: AggRecord) => string): Map<string, Bucket> => {
      const map = new Map<string, Bucket>()
      for (const r of s.records) addBucket(map, keyOf(r), r.amount)
      return map
    }

    const groupDrill = (s: ResolvedSeries, dim: 'category' | 'account', key: string, label: string): ChartDrilldown | null => {
      if (dim === 'category') {
        if (!key) return null // 未分类无法通过流水接口按 categoryCode 过滤
        return { ...baseDrill(s), startDate: s.startDate, endDate: s.endDate, categoryCode: key, label: pointLabel(s, label) }
      }
      return { ...baseDrill(s), startDate: s.startDate, endDate: s.endDate, accountId: key, label: pointLabel(s, label) }
    }

    /** 按当前维度组装统一的 X 轴分类与各系列数据（含下钻） */
    const buildAxisData = () => {
      if (isTimeDimension(dimension)) {
        const keys = buildTimeAxis(seeds, dimension)
        const labels = keys.map((k) => axisLabel(k, dimension))
        const payloads = seeds.map((s) => {
          const buckets = buildBuckets(s, (r) => recordKey(r, dimension))
          return {
            seed: s,
            data: keys.map((k) => bucketValue(buckets.get(k), s.agg)),
            drilldowns: keys.map((k) => {
              const bounds = timePointBounds(s, k, dimension)
              if (!bounds) return null
              return { ...baseDrill(s), ...bounds, label: pointLabel(s, axisLabel(k, dimension)) }
            }) as (ChartDrilldown | null)[],
          }
        })
        return { labels, payloads }
      }

      const dim = dimension as 'category' | 'account'
      const keyOf = (r: AggRecord) => (dim === 'category' ? r.categoryCode || '' : r.accountId)
      const maps = seeds.map((s) => buildBuckets(s, keyOf))
      const totals = new Map<string, number>()
      maps.forEach((m, si) => {
        for (const [k, b] of m) totals.set(k, (totals.get(k) ?? 0) + bucketValue(b, seeds[si].agg))
      })
      const sorted = Array.from(totals.entries()).sort(([, a], [, b]) => b - a)
      const topKeys = sorted.slice(0, limit).map(([k]) => k)
      const hasOther = sorted.length > limit
      const topSet = new Set(topKeys)
      const labels = topKeys.map((k) => (dim === 'category' ? categoryName(k) : accountName(k)))
      if (hasOther) labels.push('其他')

      const payloads = seeds.map((s, si) => {
        const m = maps[si]
        const data = topKeys.map((k) => bucketValue(m.get(k), s.agg))
        const drilldowns: (ChartDrilldown | null)[] = topKeys.map((k, ki) => groupDrill(s, dim, k, labels[ki]))
        if (hasOther) {
          const other: Bucket = { sum: 0, count: 0 }
          for (const [k, b] of m) {
            if (topSet.has(k)) continue
            other.sum += b.sum
            other.count += b.count
          }
          data.push(bucketValue(other, s.agg))
          drilldowns.push(null)
        }
        return { seed: s, data, drilldowns }
      })
      return { labels, payloads }
    }

    // ── 饼图：分类/账户占比（单系列） ──
    if (chartType === 'pie') {
      const axis = buildAxisData()
      const p = axis.payloads[0]
      const items: ChartItem[] = axis.labels.map((name, i) => ({
        name,
        value: p.data[i],
        drilldown: p.drilldowns[i],
      }))
      return { ...base, items }
    }

    // ── 热力图：时间 × 分类/账户 ──
    if (chartType === 'heatmap') {
      const s = seeds[0]
      const axisKeys = buildTimeAxis([s], dimension)
      const axisLabels = axisKeys.map((k) => axisLabel(k, dimension))
      const yKeyOf = (r: AggRecord) => (yDimension === 'category' ? r.categoryCode || '' : r.accountId)
      const yBuckets = new Map<string, Bucket>()
      const cellMap = new Map<string, Map<string, Bucket>>()
      for (const r of s.records) {
        const xk = recordKey(r, dimension)
        const yk = yKeyOf(r)
        addBucket(yBuckets, yk, r.amount)
        let row = cellMap.get(xk)
        if (!row) { row = new Map(); cellMap.set(xk, row) }
        addBucket(row, yk, r.amount)
      }
      const sortedY = Array.from(yBuckets.entries())
        .sort(([, a], [, b]) => bucketValue(b, s.agg) - bucketValue(a, s.agg))
      const topY = sortedY.slice(0, limit).map(([k]) => k)
      const hasOther = sortedY.length > limit
      const topSet = new Set(topY)
      const yLabels = topY.map((k) => (yDimension === 'category' ? categoryName(k) : accountName(k)))
      if (hasOther) yLabels.push('其他')

      const cells: ChartHeatCell[] = []
      axisKeys.forEach((xk, xi) => {
        const row = cellMap.get(xk)
        if (!row) return
        const bounds = timePointBounds(s, xk, dimension)
        topY.forEach((yk, yi) => {
          const b = row.get(yk)
          if (!b || b.count === 0) return
          let dd: ChartDrilldown | null = null
          if (bounds) {
            const yName = yLabels[yi]
            dd = yDimension === 'category'
              ? (yk
                ? { ...baseDrill(s), ...bounds, categoryCode: yk, label: `${yName} · ${axisLabels[xi]}` }
                : null)
              : { ...baseDrill(s), ...bounds, accountId: yk, label: `${yName} · ${axisLabels[xi]}` }
          }
          cells.push({ x: xi, y: yi, value: bucketValue(b, s.agg), drilldown: dd })
        })
        if (hasOther) {
          const other: Bucket = { sum: 0, count: 0 }
          for (const [yk, b] of row) {
            if (topSet.has(yk)) continue
            other.sum += b.sum
            other.count += b.count
          }
          if (other.count > 0) cells.push({ x: xi, y: topY.length, value: bucketValue(other, s.agg), drilldown: null })
        }
      })
      return { ...base, categories: axisLabels, yCategories: yLabels, cells }
    }

    // ── 堆叠柱状图：时间轴 × 分类/账户 ──
    if (chartType === 'stacked') {
      const s = seeds[0]
      const axisKeys = buildTimeAxis([s], dimension)
      const axisLabels = axisKeys.map((k) => axisLabel(k, dimension))
      const stackKeyOf = (r: AggRecord) => (stackBy === 'category' ? r.categoryCode || '' : r.accountId)
      const totals = new Map<string, Bucket>()
      const cellMap = new Map<string, Map<string, Bucket>>()
      for (const r of s.records) {
        const p = recordKey(r, dimension)
        const k = stackKeyOf(r)
        addBucket(totals, k, r.amount)
        let cell = cellMap.get(p)
        if (!cell) { cell = new Map(); cellMap.set(p, cell) }
        addBucket(cell, k, r.amount)
      }

      const sortedStack = Array.from(totals.entries())
        .sort(([, a], [, b]) => bucketValue(b, s.agg) - bucketValue(a, s.agg))
      const topStacks = sortedStack.slice(0, limit).map(([k]) => k)
      const restStacks = sortedStack.slice(limit).map(([k]) => k)

      const makeStackDrill = (stackKey: string, key: string, name: string, keyIndex: number): ChartDrilldown | null => {
        const bounds = timePointBounds(s, key, dimension)
        if (!bounds) return null
        const labelText = axisLabels[keyIndex]
        if (stackBy === 'category') {
          if (!stackKey) return null
          return { ...baseDrill(s), ...bounds, categoryCode: stackKey, label: `${name} · ${labelText}` }
        }
        return { ...baseDrill(s), ...bounds, accountId: stackKey, label: `${name} · ${labelText}` }
      }

      const series: ChartSeries[] = topStacks.map((key) => {
        const name = stackBy === 'category' ? categoryName(key) : accountName(key)
        return {
          name,
          type: 'bar',
          stack: 'total',
          unit: unitOf(s),
          data: axisKeys.map((k) => bucketValue(cellMap.get(k)?.get(key), s.agg)),
          drilldowns: axisKeys.map((k, ki) => makeStackDrill(key, k, name, ki)),
        }
      })
      if (restStacks.length > 0) {
        series.push({
          name: '其他',
          type: 'bar',
          stack: 'total',
          unit: unitOf(s),
          data: axisKeys.map((k) => {
            const cell = cellMap.get(k)
            const other: Bucket = { sum: 0, count: 0 }
            if (cell) {
              for (const key of restStacks) {
                const b = cell.get(key)
                if (!b) continue
                other.sum += b.sum
                other.count += b.count
              }
            }
            return bucketValue(other, s.agg)
          }),
          drilldowns: axisKeys.map(() => null),
        })
      }
      return { ...base, categories: axisLabels, series }
    }

    // ── 雷达图 ──
    if (chartType === 'radar') {
      const axis = buildAxisData()
      const indicators = axis.labels.map((name, i) => ({
        name,
        max: Math.max(...axis.payloads.map((p) => p.data[i] ?? 0), 1),
      }))
      const series: ChartSeries[] = axis.payloads.map((p) => ({
        name: p.seed.name,
        unit: unitOf(p.seed),
        data: p.data,
        drilldowns: p.drilldowns,
        // 整条系列下钻（Web 端点击雷达多边形时使用）
        drilldown: {
          ...baseDrill(p.seed),
          startDate: p.seed.startDate,
          endDate: p.seed.endDate,
          label: p.seed.name,
        },
      }))
      return { ...base, indicators, series }
    }

    // ── 其余笛卡尔图：line / area / bar / scatter / combo ──
    const axis = buildAxisData()
    const seriesTypeOf = (s: ResolvedSeries): ChartSeriesType => {
      if (chartType === 'combo') return s.mark ?? 'line'
      if (chartType === 'scatter') return 'scatter'
      if (chartType === 'area') return 'area'
      if (chartType === 'bar') return 'bar'
      return 'line'
    }
    const series: ChartSeries[] = axis.payloads.map((p) => ({
      name: p.seed.name,
      type: seriesTypeOf(p.seed),
      ...(p.seed.stack ? { stack: p.seed.stack } : {}),
      ...(p.seed.axis === 'right' ? { yAxisIndex: 1 as const } : {}),
      unit: unitOf(p.seed),
      data: p.data,
      drilldowns: p.drilldowns,
    }))
    return { ...base, categories: axis.labels, series }
  },
}

// ── 时间轴辅助 ──

/** 记录 → 对应时间轴 key */
function recordKey(r: AggRecord, dimension: ChartDimension): string {
  switch (dimension) {
    case 'day': return dateKey(r.date)
    case 'dayOfMonth': return String(r.date.getDate())
    case 'monthOfYear': return String(r.date.getMonth() + 1)
    default: return monthKey(r.date)
  }
}

/** 时间轴 key → 展示标签 */
function axisLabel(key: string, dimension: ChartDimension): string {
  if (dimension === 'dayOfMonth') return `${key}日`
  if (dimension === 'monthOfYear') return `${key}月`
  return key
}

/** 生成时间轴分类 key 列表（按各系列范围自动补齐与对齐） */
function buildTimeAxis(seeds: ResolvedSeries[], dimension: ChartDimension): string[] {
  if (dimension === 'dayOfMonth') {
    const maxDay = Math.max(...seeds.map((s) => parseStrictParts(s.endDate)?.d ?? 31), 1)
    return Array.from({ length: Math.min(31, maxDay) }, (_, i) => String(i + 1))
  }
  if (dimension === 'monthOfYear') {
    const maxMonth = Math.max(...seeds.map((s) => parseStrictParts(s.endDate)?.m ?? 12), 1)
    return Array.from({ length: Math.min(12, maxMonth) }, (_, i) => String(i + 1))
  }
  const minStart = seeds.reduce((min, s) => (s.startDate < min ? s.startDate : min), seeds[0].startDate)
  const maxEnd = seeds.reduce((max, s) => (s.endDate > max ? s.endDate : max), seeds[0].endDate)
  const filled = dimension === 'month' ? enumerateMonths(minStart, maxEnd) : enumerateDays(minStart, maxEnd)
  if (filled.length > 0) return filled

  const keys = new Set<string>()
  for (const s of seeds) for (const r of s.records) keys.add(recordKey(r, dimension))
  return Array.from(keys).sort()
}

/** 某系列在时间轴某 key 上的下钻日期范围（并裁剪到该系列自己的时间范围） */
function timePointBounds(s: ResolvedSeries, key: string, dimension: ChartDimension): { startDate: string; endDate: string } | null {
  let bounds: { startDate: string; endDate: string } | null = null
  if (dimension === 'month') {
    bounds = monthBounds(key)
  } else if (dimension === 'day') {
    bounds = dayBounds(key)
  } else if (dimension === 'dayOfMonth') {
    const dayNum = Number(key)
    const ym = s.startDate.slice(0, 7)
    const parts = parseStrictParts(`${ym}-${pad2(dayNum)}`)
    if (!parts) return null // 该月无此日期（如 2 月 30 日）
    bounds = dayBounds(`${ym}-${pad2(dayNum)}`)
  } else if (dimension === 'monthOfYear') {
    const monthNum = Number(key)
    const ym = `${s.startDate.slice(0, 4)}-${pad2(monthNum)}`
    bounds = monthBounds(ym)
  }
  if (!bounds) return null
  // 裁剪到系列自己的时间范围，保证下钻明细与图表数据口径一致
  const startDate = bounds.startDate < s.startDate ? s.startDate : bounds.startDate
  const endDate = bounds.endDate > s.endDate ? s.endDate : bounds.endDate
  if (startDate > endDate) return null
  return { startDate, endDate }
}
