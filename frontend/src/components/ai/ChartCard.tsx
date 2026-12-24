import { useEffect, useMemo, useState } from 'react'
import ReactECharts from 'echarts-for-react'
import type { EChartsOption } from 'echarts'
import { formatMoney, formatMoneyShort, type ChartData, type ChartDrilldown } from '@homibook/core'
import { useChartTheme, generateChartColors } from '@/hooks/useChartTheme'
import { recordApi, type RecordItem } from '@/api/record'
import { useBookStore } from '@/stores/book'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Spinner } from '@/components/ui/spinner'
import { RECORD_TYPE_LABELS, RECORD_TYPE_TEXT_CLASS, RECORD_TYPE_BADGE_CLASS } from '@/lib/record-type'
import { cn } from '@/lib/utils'

interface Props {
  data: ChartData
  /** 分类编码 → 名称 */
  labels: Map<string, string>
}

/**
 * AI 图表卡片（Web）：用 ECharts 渲染 render_chart 工具返回的统一 ChartData，
 * 支持饼图/折线/柱状/堆叠/面积/组合/散点/热力/雷达，点击数据点按下钻条件查询流水明细。
 */
export function ChartCard({ data, labels }: Props) {
  const t = useChartTheme()
  const currentBookId = useBookStore((s) => s.currentBookId)
  const bookId = data.bookId || currentBookId || ''
  const [selected, setSelected] = useState<{ title: string; drilldown: ChartDrilldown } | null>(null)

  const hasData = useMemo(() => hasChartData(data), [data])
  const { option, height } = useMemo(() => buildOption(data, t), [data, t])

  if (!hasData) {
    return (
      <div className="rounded-lg border bg-background/60 px-3 py-4 text-center text-xs text-muted-foreground">
        {data.title ? `${data.title}：` : ''}暂无可视化数据
      </div>
    )
  }

  const handleChartClick = (params: any) => {
    let dd: ChartDrilldown | null | undefined
    if (data.chartType === 'pie') {
      dd = data.items?.[params.dataIndex]?.drilldown
    } else if (data.chartType === 'heatmap') {
      dd = data.cells?.[params.dataIndex]?.drilldown
    } else if (data.chartType === 'radar') {
      dd = data.series?.[params.dataIndex]?.drilldown
    } else {
      dd = data.series?.[params.seriesIndex]?.drilldowns?.[params.dataIndex]
    }
    if (dd) setSelected({ title: dd.label || data.title, drilldown: dd })
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline gap-2">
        <span className="text-xs font-medium">{data.title}</span>
        {data.subtitle && !data.title.includes(data.subtitle) && (
          <span className="text-[10px] text-muted-foreground">{data.subtitle}</span>
        )}
      </div>
      <div className="rounded-lg border bg-background/60 p-2">
        <ReactECharts
          option={option}
          style={{ width: '100%', height }}
          opts={{ renderer: 'canvas' }}
          notMerge
          lazyUpdate
          onEvents={{ click: handleChartClick }}
        />
      </div>
      <div className="text-[10px] text-muted-foreground">点击图表数据点可下钻查看流水明细</div>

      <Dialog
        open={!!selected}
        onOpenChange={(open) => { if (!open) setSelected(null) }}
      >
        <DialogContent className="max-w-2xl max-h-[80vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-base">{selected?.title || '流水明细'}</DialogTitle>
            <DialogDescription>{describeDrilldown(selected?.drilldown)}</DialogDescription>
          </DialogHeader>
          {selected && (
            <DrilldownDetail
              bookId={bookId}
              drilldown={selected.drilldown}
              labels={labels}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}

function hasChartData(data: ChartData): boolean {
  switch (data.chartType) {
    case 'pie':
      return (data.items?.length ?? 0) > 0
    case 'heatmap':
      return (data.categories?.length ?? 0) > 0 && (data.yCategories?.length ?? 0) > 0 && (data.cells?.length ?? 0) > 0
    case 'radar':
      return (data.indicators?.length ?? 0) > 0 && (data.series?.length ?? 0) > 0
    default:
      return (data.series?.length ?? 0) > 0 && (data.categories?.length ?? 0) > 0
  }
}

function describeDrilldown(dd?: ChartDrilldown): string {
  if (!dd) return ''
  const parts: string[] = []
  if (dd.startDate || dd.endDate) parts.push(`${dd.startDate || '...'} ~ ${dd.endDate || '...'}`)
  if (dd.type) parts.push(RECORD_TYPE_LABELS[dd.type] || dd.type)
  if (parts.length === 0) return '对应流水明细'
  return `${parts.join(' · ')}`
}

function DrilldownDetail({
  bookId,
  drilldown,
  labels,
}: {
  bookId: string
  drilldown: ChartDrilldown
  labels: Map<string, string>
}) {
  const [records, setRecords] = useState<RecordItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    if (!bookId) {
      setLoading(false)
      setError('缺少账本信息，无法查询明细')
      return
    }
    setLoading(true)
    setError(null)
    setRecords([])
    recordApi.list({
      bookId,
      page: 1,
      pageSize: 50,
      dateFrom: drilldown.startDate,
      dateTo: drilldown.endDate,
      type: drilldown.type,
      categoryCode: drilldown.categoryCode,
      accountId: drilldown.accountId,
    }).then((res) => {
      if (cancelled) return
      setRecords(res.records || [])
      setTotal(res.total || 0)
    }).catch((e: any) => {
      if (cancelled) return
      setError(e?.message || '查询明细失败')
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [bookId, drilldown])

  if (loading) {
    return <div className="flex items-center gap-2 py-8 justify-center text-xs text-muted-foreground"><Spinner size="sm" />正在加载明细...</div>
  }
  if (error) {
    return <div className="py-8 text-center text-xs text-destructive">{error}</div>
  }
  if (records.length === 0) {
    return <div className="py-8 text-center text-xs text-muted-foreground">没有符合条件的流水</div>
  }

  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="text-xs text-muted-foreground mb-1.5">
        共 <span className="font-medium text-foreground">{total}</span> 条
        {total > records.length && `（仅展示前 ${records.length} 条）`}
      </div>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/50 hover:bg-muted/50">
              <TableHead className="text-xs">日期</TableHead>
              <TableHead className="text-xs">类型</TableHead>
              <TableHead className="text-xs text-right">金额</TableHead>
              <TableHead className="text-xs">账户</TableHead>
              <TableHead className="text-xs">分类</TableHead>
              <TableHead className="text-xs">说明</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {records.map((r) => {
              const sign = r.type === 'INCOME' ? '+' : r.type === 'EXPENSE' ? '-' : ''
              return (
                <TableRow key={r.id} className="hover:bg-accent/50">
                  <TableCell className="text-xs whitespace-nowrap">{(r.date || '').slice(0, 10)}</TableCell>
                  <TableCell className="text-xs">
                    <span className={cn('inline-block px-1.5 rounded text-[10px] leading-4 whitespace-nowrap', RECORD_TYPE_BADGE_CLASS[r.type] || 'bg-muted text-muted-foreground')}>
                      {RECORD_TYPE_LABELS[r.type] || r.type}
                    </span>
                  </TableCell>
                  <TableCell className={cn('text-xs text-right font-medium whitespace-nowrap', RECORD_TYPE_TEXT_CLASS[r.type] || '')}>
                    {sign}{(r.amount ?? 0).toFixed(2)}
                  </TableCell>
                  <TableCell className="text-xs whitespace-nowrap max-w-24 truncate">{(r.account?.name || '-').trim()}</TableCell>
                  <TableCell className="text-xs whitespace-nowrap max-w-24 truncate">
                    {r.categoryCode ? (labels.get(r.categoryCode) || r.categoryCode) : '未分类'}
                  </TableCell>
                  <TableCell className="text-xs text-muted-foreground max-w-36 truncate">{r.remark || r.payer || '-'}</TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
    </div>
  )
}

// ── 数值格式化（按单位区分金额与计数/均值） ──

function formatValue(v: number, unit?: string): string {
  const u = unit || '元'
  if (u === '元') return formatMoney(v)
  const num = v.toLocaleString('zh-CN', { maximumFractionDigits: 2 })
  return `${num}${u}`
}

function formatAxisValue(v: number, unit?: string): string {
  const u = unit || '元'
  if (u === '元') return formatMoneyShort(v)
  if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(1)}万`
  return `${Math.round(v * 100) / 100}`
}

// ── ECharts option 构建 ──

function buildOption(data: ChartData, t: ReturnType<typeof useChartTheme>): { option: EChartsOption; height: number } {
  if (data.chartType === 'heatmap') return buildHeatmapOption(data, t)
  if (data.chartType === 'radar') return buildRadarOption(data, t)
  if (data.chartType === 'pie') return buildPieOption(data, t)
  return buildCartesianOption(data, t)
}

function buildPieOption(data: ChartData, t: ReturnType<typeof useChartTheme>): { option: EChartsOption; height: number } {
  const items = data.items ?? []
  const unit = data.unit || '元'
  const colors = generateChartColors(items.length, t.COLORS)
  const legendLines = Math.ceil(items.length / 4)
  const height = 240 + Math.max(0, legendLines - 1) * 16
  const option: EChartsOption = {
    color: colors,
    tooltip: {
      trigger: 'item',
      backgroundColor: t.tooltipBg,
      borderColor: t.tooltipBorder,
      textStyle: { color: t.tooltipText, fontSize: 12 },
      formatter: (p: any) => `${p.name}: ${formatValue(p.value, unit)}（${p.percent}%）`,
    },
    legend: {
      type: 'scroll',
      orient: 'horizontal',
      bottom: 0,
      textStyle: { color: t.mutedForeground, fontSize: 11 },
      itemWidth: 10,
      itemHeight: 10,
    },
    series: [{
      type: 'pie',
      radius: ['40%', '68%'],
      center: ['50%', '45%'],
      cursor: 'pointer',
      itemStyle: { borderRadius: 3, borderColor: t.bg, borderWidth: 2 },
      label: { show: false },
      emphasis: { label: { show: true, fontSize: 12, fontWeight: 'bold' }, scaleSize: 6 },
      data: items.map((it) => ({ name: it.name, value: it.value })),
    }],
  } as EChartsOption
  return { option, height }
}

function buildCartesianOption(data: ChartData, t: ReturnType<typeof useChartTheme>): { option: EChartsOption; height: number } {
  const categories = data.categories ?? []
  const series = data.series ?? []
  const colors = generateChartColors(series.length, t.COLORS)
  const hasRight = series.some((s) => s.yAxisIndex === 1)
  const longLabels = categories.length > 8
  const height = 240 + (series.length > 1 ? 16 : 0)

  const seriesOf = (si: number) => series[si]
  const unitOfSeries = (si: number) => seriesOf(si)?.unit || data.unit || '元'
  const axisUnit = (axisIndex: 0 | 1) => {
    const matched = series.find((s) => (s.yAxisIndex ?? 0) === axisIndex)
    return matched?.unit || data.unit || '元'
  }

  const leftUnit = axisUnit(0)
  const rightUnit = axisUnit(1)
  const yAxisBase = {
    type: 'value' as const,
    axisLine: { show: false },
    axisLabel: { color: t.mutedForeground, fontSize: 10, formatter: (v: number) => formatAxisValue(v, leftUnit) },
    splitLine: { lineStyle: { color: t.border, type: 'dashed' as const } },
  }
  const yAxis = hasRight
    ? [
      yAxisBase,
      {
        type: 'value' as const,
        axisLine: { show: false },
        axisLabel: { color: t.mutedForeground, fontSize: 10, formatter: (v: number) => formatAxisValue(v, rightUnit) },
        splitLine: { show: false },
      },
    ]
    : yAxisBase

  const option: EChartsOption = {
    color: colors,
    tooltip: {
      trigger: data.chartType === 'scatter' ? 'item' : 'axis',
      backgroundColor: t.tooltipBg,
      borderColor: t.tooltipBorder,
      textStyle: { color: t.tooltipText, fontSize: 12 },
      formatter: (params: any) => {
        const list = Array.isArray(params) ? params : [params]
        const first = list[0]
        const head = first?.axisValue ?? categories[first?.dataIndex] ?? first?.name ?? ''
        const rows = list.map((p: any) => {
          const unit = unitOfSeries(p.seriesIndex)
          const rawVal = Array.isArray(p.value) ? p.value[1] : p.value
          return `${p.marker}${p.seriesName}: ${formatValue(Number(rawVal) || 0, unit)}`
        })
        return [head, ...rows].join('<br/>')
      },
    },
    legend: {
      show: series.length > 1,
      type: 'scroll',
      top: 0,
      textStyle: { color: t.mutedForeground, fontSize: 11 },
      itemWidth: 10,
      itemHeight: 10,
    },
    grid: {
      left: 8,
      right: hasRight ? 8 : 12,
      top: series.length > 1 ? 30 : 14,
      bottom: longLabels ? 4 : 8,
      containLabel: true,
    },
    xAxis: {
      type: 'category',
      data: categories,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: t.border } },
      axisLabel: {
        color: t.mutedForeground,
        fontSize: 10,
        rotate: longLabels ? 35 : 0,
        interval: categories.length > 16 ? 'auto' : 0,
      },
    },
    yAxis,
    series: series.map((s, si) => {
      const mark = s.type
        ?? (data.chartType === 'area' ? 'area'
          : data.chartType === 'scatter' ? 'scatter'
            : data.chartType === 'line' ? 'line'
              : 'bar')
      const yAxisIndex = s.yAxisIndex ?? 0
      if (mark === 'area') {
        return {
          name: s.name,
          type: 'line' as const,
          smooth: true,
          symbol: 'circle',
          symbolSize: 6,
          cursor: 'pointer',
          areaStyle: { opacity: 0.18 },
          lineStyle: { width: 2 },
          data: s.data,
          yAxisIndex,
        }
      }
      if (mark === 'scatter') {
        return {
          name: s.name,
          type: 'scatter' as const,
          symbolSize: 10,
          cursor: 'pointer',
          itemStyle: { borderColor: t.bg, borderWidth: 1 },
          // 类目轴散点需显式给出 [类目下标, 值]
          data: s.data.map((v, i) => [i, v]),
          yAxisIndex,
        }
      }
      if (mark === 'line') {
        return {
          name: s.name,
          type: 'line' as const,
          smooth: true,
          symbol: 'circle',
          symbolSize: 6,
          cursor: 'pointer',
          lineStyle: { width: 2 },
          data: s.data,
          yAxisIndex,
        }
      }
      return {
        name: s.name,
        type: 'bar' as const,
        stack: s.stack,
        barMaxWidth: s.stack ? 26 : 30,
        cursor: 'pointer',
        itemStyle: { borderRadius: s.stack ? 0 : [4, 4, 0, 0] },
        data: s.data,
        yAxisIndex,
      }
    }) as EChartsOption['series'],
  } as EChartsOption
  return { option, height }
}

function buildHeatmapOption(data: ChartData, t: ReturnType<typeof useChartTheme>): { option: EChartsOption; height: number } {
  const categories = data.categories ?? []
  const yCategories = data.yCategories ?? []
  const cells = data.cells ?? []
  const unit = data.unit || '元'
  const maxVal = Math.max(...cells.map((c) => c.value), 1)
  const option: EChartsOption = {
    tooltip: {
      trigger: 'item',
      backgroundColor: t.tooltipBg,
      borderColor: t.tooltipBorder,
      textStyle: { color: t.tooltipText, fontSize: 12 },
      formatter: (p: any) => {
        const cell = cells[p.dataIndex]
        if (!cell) return ''
        const x = categories[cell.x] ?? ''
        const y = yCategories[cell.y] ?? ''
        return `${x} · ${y}<br/>${p.marker || ''}${formatValue(cell.value, unit)}`
      },
    },
    grid: { left: 8, right: 12, top: 10, bottom: 54, containLabel: true },
    xAxis: {
      type: 'category',
      data: categories,
      splitArea: { show: true },
      axisTick: { show: false },
      axisLine: { lineStyle: { color: t.border } },
      axisLabel: {
        color: t.mutedForeground,
        fontSize: 10,
        interval: categories.length > 14 ? 'auto' : 0,
        rotate: categories.length > 10 ? 35 : 0,
      },
    },
    yAxis: {
      type: 'category',
      data: yCategories,
      splitArea: { show: true },
      axisTick: { show: false },
      axisLine: { lineStyle: { color: t.border } },
      axisLabel: { color: t.mutedForeground, fontSize: 10 },
    },
    visualMap: {
      min: 0,
      max: maxVal,
      calculable: false,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      textStyle: { color: t.mutedForeground, fontSize: 10 },
      inRange: { color: [t.primaryRgba(0.08), t.primary] },
    },
    series: [{
      type: 'heatmap',
      cursor: 'pointer',
      data: cells.map((c) => [c.x, c.y, c.value]),
      emphasis: { itemStyle: { borderColor: t.foreground, borderWidth: 1 } },
    }],
  } as EChartsOption
  return { option, height: 250 }
}

function buildRadarOption(data: ChartData, t: ReturnType<typeof useChartTheme>): { option: EChartsOption; height: number } {
  const indicators = data.indicators ?? []
  const series = data.series ?? []
  const colors = generateChartColors(series.length, t.COLORS)
  const showLegend = series.length > 1
  const height = showLegend ? 290 : 265
  const option: EChartsOption = {
    color: colors,
    tooltip: {
      trigger: 'item',
      backgroundColor: t.tooltipBg,
      borderColor: t.tooltipBorder,
      textStyle: { color: t.tooltipText, fontSize: 12 },
      formatter: (p: any) => {
        const s = series[p.dataIndex]
        if (!s) return ''
        const unit = s.unit || data.unit || '元'
        const lines = indicators.map((ind, i) => `${ind.name}: ${formatValue(s.data[i] ?? 0, unit)}`)
        return [`${p.name}`, ...lines].join('<br/>')
      },
    },
    legend: {
      show: showLegend,
      type: 'scroll',
      bottom: 0,
      textStyle: { color: t.mutedForeground, fontSize: 11 },
      itemWidth: 10,
      itemHeight: 10,
    },
    radar: {
      indicator: indicators.map((i) => ({ name: i.name, max: i.max ?? 1 })),
      radius: showLegend ? '58%' : '66%',
      center: ['50%', showLegend ? '46%' : '50%'],
      axisName: { color: t.mutedForeground, fontSize: 10 },
      axisLine: { lineStyle: { color: t.border } },
      splitLine: { lineStyle: { color: t.border } },
      splitArea: { areaStyle: { color: [t.primaryRgba(0.05), t.primaryRgba(0.02)] } },
    },
    series: [{
      type: 'radar',
      cursor: 'pointer',
      areaStyle: { opacity: 0.12 },
      data: series.map((s) => ({ name: s.name, value: s.data })),
    }],
  } as EChartsOption
  return { option, height }
}
