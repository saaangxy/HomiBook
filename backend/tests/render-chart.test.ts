import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  recordFindMany: vi.fn(),
  dictionaryFindMany: vi.fn(),
  accountFindMany: vi.fn(),
}))

vi.mock('../src/app.js', () => ({
  prisma: {
    record: { findMany: mocks.recordFindMany },
    dictionary: { findMany: mocks.dictionaryFindMany },
    account: { findMany: mocks.accountFindMany },
  },
  rawPrisma: {
    account: { findMany: mocks.accountFindMany },
  },
}))

import { renderChartTool } from '../src/services/ai/tools/render-chart.js'

const ctx = { userId: 'u1', accountBookId: 'b1' }

function rec(partial: { date: Date; amount: number; categoryCode?: string | null; accountId?: string }) {
  return {
    date: partial.date,
    amount: partial.amount,
    categoryCode: partial.categoryCode ?? null,
    accountId: partial.accountId ?? 'a1',
  }
}

describe('render_chart 工具', () => {
  beforeEach(() => {
    mocks.recordFindMany.mockReset()
    mocks.dictionaryFindMany.mockReset()
    mocks.accountFindMany.mockReset()
    mocks.dictionaryFindMany.mockResolvedValue([
      { code: '餐饮', label: '餐饮' },
      { code: '交通', label: '交通' },
      { code: '购物', label: '购物' },
    ])
    mocks.accountFindMany.mockResolvedValue([
      { id: 'a1', name: '微信' },
      { id: 'a2', name: '支付宝' },
    ])
  })

  it('饼图按分类汇总：Top N 合并其他，并带下钻条件', async () => {
    mocks.recordFindMany.mockResolvedValue([
      rec({ date: new Date(2026, 0, 3), amount: 100, categoryCode: '餐饮' }),
      rec({ date: new Date(2026, 0, 4), amount: 50, categoryCode: '交通' }),
      rec({ date: new Date(2026, 0, 5), amount: 30, categoryCode: '购物' }),
      rec({ date: new Date(2026, 0, 6), amount: 20, categoryCode: '交通' }),
    ])

    const data = (await renderChartTool.execute(
      { chartType: 'pie', startDate: '2026-01-01', endDate: '2026-01-31', dimension: 'category', limit: 2 },
      ctx,
    )) as any

    expect(data.chartType).toBe('pie')
    expect(data.bookId).toBe('b1')
    expect(data.items).toHaveLength(3)
    expect(data.items[0]).toMatchObject({ name: '餐饮', value: 100 })
    expect(data.items[0].drilldown).toMatchObject({
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      type: 'EXPENSE',
      categoryCode: '餐饮',
    })
    expect(data.items[1]).toMatchObject({ name: '交通', value: 70 })
    expect(data.items[2]).toMatchObject({ name: '其他', value: 30, drilldown: null })
  })

  it('折线图按月份补齐空周期并生成每点下钻', async () => {
    mocks.recordFindMany.mockResolvedValue([
      rec({ date: new Date(2026, 0, 15), amount: 100 }),
      rec({ date: new Date(2026, 2, 2), amount: 300 }),
    ])

    const data = (await renderChartTool.execute(
      { chartType: 'line', startDate: '2026-01-01', endDate: '2026-03-31', dimension: 'month' },
      ctx,
    )) as any

    expect(data.categories).toEqual(['2026-01', '2026-02', '2026-03'])
    expect(data.series[0].name).toBe('支出')
    expect(data.series[0].data).toEqual([100, 0, 300])
    expect(data.series[0].drilldowns[1]).toMatchObject({
      startDate: '2026-02-01',
      endDate: '2026-02-28',
      type: 'EXPENSE',
      label: '2026-02',
    })
  })

  it('堆叠柱状图按月份 × 分类堆叠', async () => {
    mocks.recordFindMany.mockResolvedValue([
      rec({ date: new Date(2026, 0, 5), amount: 100, categoryCode: '餐饮' }),
      rec({ date: new Date(2026, 0, 6), amount: 60, categoryCode: '交通' }),
      rec({ date: new Date(2026, 1, 5), amount: 80, categoryCode: '餐饮' }),
    ])

    const data = (await renderChartTool.execute(
      { chartType: 'stacked', startDate: '2026-01-01', endDate: '2026-02-28', dimension: 'month', stackBy: 'category' },
      ctx,
    )) as any

    expect(data.categories).toEqual(['2026-01', '2026-02'])
    expect(data.series.map((s: any) => s.name)).toEqual(['餐饮', '交通'])
    expect(data.series[0].data).toEqual([100, 80])
    expect(data.series[1].data).toEqual([60, 0])
    expect(data.series[1].drilldowns[0]).toMatchObject({ categoryCode: '交通', startDate: '2026-01-01', endDate: '2026-01-31' })
  })

  it('多系列对比：2026年5月 vs 2025年5月每日支出曲线（按几号对齐）', async () => {
    mocks.recordFindMany
      .mockResolvedValueOnce([
        rec({ date: new Date(2026, 4, 1), amount: 100 }),
        rec({ date: new Date(2026, 4, 2), amount: 200 }),
      ])
      .mockResolvedValueOnce([
        rec({ date: new Date(2025, 4, 1), amount: 50 }),
        rec({ date: new Date(2025, 4, 3), amount: 150 }),
      ])

    const data = (await renderChartTool.execute({
      chartType: 'line',
      dimension: 'dayOfMonth',
      title: '5月支出对比',
      series: [
        { name: '2026年5月', year: 2026, month: 5 },
        { name: '2025年5月', year: 2025, month: 5 },
      ],
    }, ctx)) as any

    expect(data.categories).toHaveLength(31)
    expect(data.categories[0]).toBe('1日')
    expect(data.series.map((s: any) => s.name)).toEqual(['2026年5月', '2025年5月'])
    expect(data.series[0].data.slice(0, 3)).toEqual([100, 200, 0])
    expect(data.series[1].data.slice(0, 3)).toEqual([50, 0, 150])
    expect(data.series[0].drilldowns[0]).toMatchObject({
      startDate: '2026-05-01',
      endDate: '2026-05-01',
      type: 'EXPENSE',
      label: '2026年5月 · 1日',
    })
    expect(data.series[1].drilldowns[2]).toMatchObject({
      startDate: '2025-05-03',
      endDate: '2025-05-03',
    })
  })

  it('多系列对比：不同分类各自继承顶层时间范围', async () => {
    mocks.recordFindMany
      .mockResolvedValueOnce([
        rec({ date: new Date(2026, 0, 5), amount: 100, categoryCode: '餐饮' }),
        rec({ date: new Date(2026, 1, 5), amount: 300, categoryCode: '餐饮' }),
      ])
      .mockResolvedValueOnce([
        rec({ date: new Date(2026, 0, 8), amount: 80, categoryCode: '交通' }),
      ])

    const data = (await renderChartTool.execute({
      chartType: 'line',
      dimension: 'month',
      startDate: '2026-01-01',
      endDate: '2026-02-28',
      series: [
        { name: '餐饮', categoryCode: '餐饮' },
        { name: '交通', categoryCode: '交通' },
      ],
    }, ctx)) as any

    expect(data.categories).toEqual(['2026-01', '2026-02'])
    expect(data.series.map((s: any) => s.name)).toEqual(['餐饮', '交通'])
    expect(data.series[0].data).toEqual([100, 300])
    expect(data.series[1].data).toEqual([80, 0])
    expect(mocks.recordFindMany).toHaveBeenNthCalledWith(1, expect.objectContaining({
      where: expect.objectContaining({ categoryCode: '餐饮' }),
    }))
    expect(mocks.recordFindMany).toHaveBeenNthCalledWith(2, expect.objectContaining({
      where: expect.objectContaining({ categoryCode: '交通' }),
    }))
  })

  it('组合图：分类消费次数(柱/左轴) + 平均金额(线/右轴)', async () => {
    const records = [
      rec({ date: new Date(2026, 0, 3), amount: 100, categoryCode: '餐饮' }),
      rec({ date: new Date(2026, 0, 4), amount: 200, categoryCode: '餐饮' }),
      rec({ date: new Date(2026, 0, 5), amount: 50, categoryCode: '交通' }),
    ]
    mocks.recordFindMany.mockResolvedValueOnce(records).mockResolvedValueOnce(records)

    const data = (await renderChartTool.execute({
      chartType: 'combo',
      dimension: 'category',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
      title: '分类消费频次与均价',
      series: [
        { name: '消费次数', agg: 'count', mark: 'bar' },
        { name: '平均金额', agg: 'avg', mark: 'line', axis: 'right' },
      ],
    }, ctx)) as any

    expect(data.categories).toEqual(['餐饮', '交通'])
    expect(data.series).toHaveLength(2)
    expect(data.series[0]).toMatchObject({ name: '消费次数', type: 'bar', unit: '次', data: [2, 1] })
    expect(data.series[1]).toMatchObject({ name: '平均金额', type: 'line', unit: '元', yAxisIndex: 1, data: [150, 50] })
    expect(data.series[0].drilldowns[0]).toMatchObject({ categoryCode: '餐饮', type: 'EXPENSE' })
  })

  it('热力图：时间 × 分类单元格与下钻', async () => {
    mocks.recordFindMany.mockResolvedValue([
      rec({ date: new Date(2026, 4, 1), amount: 100, categoryCode: '餐饮' }),
      rec({ date: new Date(2026, 4, 1), amount: 50, categoryCode: '交通' }),
      rec({ date: new Date(2026, 4, 2), amount: 200, categoryCode: '餐饮' }),
    ])

    const data = (await renderChartTool.execute({
      chartType: 'heatmap',
      dimension: 'dayOfMonth',
      yDimension: 'category',
      startDate: '2026-05-01',
      endDate: '2026-05-31',
    }, ctx)) as any

    expect(data.categories[0]).toBe('1日')
    expect(data.categories).toHaveLength(31)
    expect(data.yCategories).toEqual(['餐饮', '交通'])
    expect(data.cells).toContainEqual(expect.objectContaining({ x: 0, y: 0, value: 100 }))
    expect(data.cells).toContainEqual(expect.objectContaining({ x: 0, y: 1, value: 50 }))
    expect(data.cells).toContainEqual(expect.objectContaining({ x: 1, y: 0, value: 200 }))
    expect(data.cells[0].drilldown).toMatchObject({
      startDate: '2026-05-01',
      endDate: '2026-05-01',
      categoryCode: '餐饮',
      type: 'EXPENSE',
    })
  })

  it('雷达图：分类指标与系列下钻', async () => {
    mocks.recordFindMany.mockResolvedValue([
      rec({ date: new Date(2026, 0, 3), amount: 100, categoryCode: '餐饮' }),
      rec({ date: new Date(2026, 0, 4), amount: 50, categoryCode: '交通' }),
    ])

    const data = (await renderChartTool.execute({
      chartType: 'radar',
      dimension: 'category',
      startDate: '2026-01-01',
      endDate: '2026-01-31',
    }, ctx)) as any

    expect(data.indicators).toEqual([
      { name: '餐饮', max: 100 },
      { name: '交通', max: 50 },
    ])
    expect(data.series[0].data).toEqual([100, 50])
    expect(data.series[0].drilldowns[0]).toMatchObject({ categoryCode: '餐饮', type: 'EXPENSE' })
    expect(data.series[0].drilldown).toMatchObject({ startDate: '2026-01-01', endDate: '2026-01-31' })
  })

  it('账户维度：清洗账户名空格，软删除账户保留名称，物理孤儿引用不暴露 UUID', async () => {
    mocks.recordFindMany.mockResolvedValue([
      rec({ date: new Date(2026, 0, 3), amount: 100, accountId: 'a1' }),
      rec({ date: new Date(2026, 0, 4), amount: 50, accountId: 'e54226ce-1033-44d3-9501-ab366de879c5' }),
    ])
    mocks.accountFindMany.mockResolvedValue([
      // 带前导空格的账户名（历史脏数据）
      { id: 'a1', name: ' 农业银行储蓄卡(5172) ' },
      // 已软删除账户也应能查到名称（rawPrisma 不过滤 deletedAt）
      { id: 'a2', name: '旧账户' },
    ])

    const data = (await renderChartTool.execute({
      chartType: 'bar',
      dimension: 'account',
      startDate: '2026-01-01',
      endDate: '2026-12-24',
      title: '2026年各账户支出对比',
    }, ctx)) as any

    expect(data.categories).toEqual(['农业银行储蓄卡(5172)', '已删除账户(e54226ce)'])
    expect(data.series[0].data).toEqual([100, 50])
    expect(data.series[0].drilldowns[0]).toMatchObject({ accountId: 'a1', label: '农业银行储蓄卡(5172)' })
    expect(data.series[0].drilldowns[1]).toMatchObject({
      accountId: 'e54226ce-1033-44d3-9501-ab366de879c5',
      label: '已删除账户(e54226ce)',
    })
    // 账户名查询不能带 deletedAt 过滤（否则软删除账户会变成 UUID）
    expect(mocks.accountFindMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { accountBookId: 'b1' },
    }))
  })

  it('非法图表/维度/系列组合返回可重试业务错误', async () => {
    await expect(
      renderChartTool.execute({ chartType: 'line', dimension: 'category' }, ctx),
    ).rejects.toThrow('dimension')
    await expect(
      renderChartTool.execute({ chartType: 'pie', dimension: 'month' }, ctx),
    ).rejects.toThrow('dimension')
    await expect(
      renderChartTool.execute({ chartType: 'stacked', series: [{ name: '2026', year: 2026 }] }, ctx),
    ).rejects.toThrow('series')
    await expect(
      renderChartTool.execute({
        chartType: 'pie',
        series: [{ name: '2026', year: 2026 }, { name: '2025', year: 2025 }],
      }, ctx),
    ).rejects.toThrow('单一系列')
    expect(mocks.recordFindMany).not.toHaveBeenCalled()
  })
})
