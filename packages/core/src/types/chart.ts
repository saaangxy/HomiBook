/** AI 图表工具返回、Web 与移动端图表渲染器共享的载荷类型 */

import type { RecordType } from './record.js';

export type ChartType =
  | 'pie'
  | 'line'
  | 'bar'
  | 'stacked'
  | 'area'
  | 'combo'
  | 'scatter'
  | 'heatmap'
  | 'radar';

/** 笛卡尔图中单条系列的呈现形态（combo 图可混合） */
export type ChartSeriesType = 'line' | 'bar' | 'area' | 'scatter';

/** 图表数据点的下钻筛选条件（与流水列表查询参数对齐） */
export interface ChartDrilldown {
  /** 下钻弹层标题（如「餐饮」「2026-12」） */
  label: string;
  startDate?: string;
  endDate?: string;
  type?: RecordType;
  categoryCode?: string;
  accountId?: string;
}

export interface ChartItem {
  name: string;
  value: number;
  /** 该数据点对应的明细筛选；无下钻信息（如「其他」合并项）时缺省 */
  drilldown?: ChartDrilldown | null;
}

export interface ChartSeries {
  name: string;
  /** 单系列形态：combo 图可分别为 line / bar / area / scatter */
  type?: ChartSeriesType;
  /** 堆叠分组名（同组条形堆叠） */
  stack?: string;
  /** 双轴：0 左轴（默认），1 右轴 */
  yAxisIndex?: 0 | 1;
  /** 该系列的数值单位（默认取 ChartData.unit；如「次」「元」） */
  unit?: string;
  data: number[];
  /** 与 data 下标一一对应的下钻筛选 */
  drilldowns?: (ChartDrilldown | null)[];
  /** 整条系列的下钻（雷达图等无法定位到单个指标时使用） */
  drilldown?: ChartDrilldown | null;
}

/** 热力图单元格（x/y 为 categories 下标） */
export interface ChartHeatCell {
  x: number;
  y: number;
  value: number;
  drilldown?: ChartDrilldown | null;
}

export interface ChartRadarIndicator {
  name: string;
  max?: number;
}

export interface ChartData {
  chartType: ChartType;
  title: string;
  subtitle?: string;
  /** 数值单位（默认「元」；计数聚合时为「次」） */
  unit?: string;
  /** 数据所属账本（用于下钻查询明细） */
  bookId?: string;
  /** 饼图数据 */
  items?: ChartItem[];
  /** 折线 / 柱状 / 堆叠 / 组合 / 散点 / 热力图的 X 轴分类 */
  categories?: string[];
  /** 折线 / 柱状 / 堆叠 / 组合 / 散点 / 雷达图的数据系列 */
  series?: ChartSeries[];
  /** 热力图 Y 轴分类 */
  yCategories?: string[];
  /** 热力图单元格 */
  cells?: ChartHeatCell[];
  /** 雷达图指标 */
  indicators?: ChartRadarIndicator[];
}
