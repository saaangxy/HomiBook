import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import Svg, { Circle, Line as SvgLine, Path, Polygon, Polyline, Rect, Text as SvgText, G } from 'react-native-svg';
import { useTheme, alpha, useChartColors, semanticTypeColor } from '@/theme';
import { Text } from '@/components/ui/Text';
import { FormSheet } from '@/components/chrome/FormSheet';
import { fetchRecords } from '@/services/records';
import type { RecordItem } from '@/types';
import {
  formatMoneyShort,
  RECORD_TYPE_LABELS,
  type ChartData,
  type ChartDrilldown,
  type ChartSeries,
  type ChartSeriesType,
} from '@homibook/core';

interface Props {
  data: ChartData;
  /** 分类编码 → 名称 */
  labels: Map<string, string>;
  /** 兜底账本（ChartData 内优先） */
  bookId?: string;
}

interface SelectedDetail {
  title: string;
  drilldown: ChartDrilldown;
}

const CHART_HEIGHT = 178;
const AXIS_W = 40;

/** 数值短格式化：金额用 ¥+万，其他单位（次/自定义）只显示数字+单位 */
function fmtShort(v: number, unit?: string): string {
  const u = unit || '元';
  if (u === '元') return formatMoneyShort(v);
  if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(1)}万${u}`;
  return `${Math.round(v * 100) / 100}${u}`;
}

function fmtAxis(v: number, unit?: string): string {
  const u = unit || '元';
  if (Math.abs(v) >= 10000) return `${(v / 10000).toFixed(1)}万`;
  return u === '元' ? `${Math.round(v)}` : `${Math.round(v * 100) / 100}`;
}

/** X 轴短标签：日期/月份去掉年份，长文本截断 */
function shortAxisLabel(raw: string): string {
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(raw)) return raw.slice(5);
  return raw.length > 6 ? `${raw.slice(0, 6)}…` : raw;
}

function polar(cx: number, cy: number, r: number, angle: number): [number, number] {
  return [cx + r * Math.cos(angle), cy + r * Math.sin(angle)];
}

/** 环形扇区路径；比例接近 100% 时用两段半圆弧，避免起终点重合画不出来 */
function donutPath(cx: number, cy: number, r: number, innerR: number, startAngle: number, endAngle: number): string {
  const frac = (endAngle - startAngle) / (Math.PI * 2);
  if (frac >= 0.9999) {
    return `M${cx},${cy - r} A${r},${r} 0 1 1 ${cx},${cy + r} A${r},${r} 0 1 1 ${cx},${cy - r} L${cx},${cy - innerR} A${innerR},${innerR} 0 1 0 ${cx},${cy + innerR} A${innerR},${innerR} 0 1 0 ${cx},${cy - innerR} Z`;
  }
  const largeArc = frac > 0.5 ? 1 : 0;
  const [x1, y1] = polar(cx, cy, r, startAngle);
  const [x2, y2] = polar(cx, cy, r, endAngle);
  const [ix1, iy1] = polar(cx, cy, innerR, endAngle);
  const [ix2, iy2] = polar(cx, cy, innerR, startAngle);
  return `M${x1},${y1} A${r},${r} 0 ${largeArc} 1 ${x2},${y2} L${ix1},${iy1} A${innerR},${innerR} 0 ${largeArc} 0 ${ix2},${iy2} Z`;
}

function hasChartData(data: ChartData): boolean {
  switch (data.chartType) {
    case 'pie':
      return (data.items?.length ?? 0) > 0;
    case 'heatmap':
      return (data.categories?.length ?? 0) > 0 && (data.yCategories?.length ?? 0) > 0 && (data.cells?.length ?? 0) > 0;
    case 'radar':
      return (data.indicators?.length ?? 0) > 0 && (data.series?.length ?? 0) > 0;
    default:
      return (data.series?.length ?? 0) > 0 && (data.categories?.length ?? 0) > 0;
  }
}

/**
 * AI 图表卡片（移动端）：用 react-native-svg 自绘
 * 饼图 / 折线 / 柱状 / 堆叠 / 面积 / 组合 / 散点 / 热力图 / 雷达图，
 * 数据格式与 Web 端 ChartCard 共用 @homibook/core 的 ChartData，点击数据点弹出下钻明细。
 */
export function ChartCard({ data, labels, bookId: fallbackBookId }: Props) {
  const { colors } = useTheme();
  const cc = useChartColors();
  const palette = useMemo(
    () => Array.from({ length: 20 }, (_, i) => cc.chartColor(i)),
    [cc],
  );
  const bookId = data.bookId || fallbackBookId || '';

  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<SelectedDetail | null>(null);

  const openDrilldown = (dd?: ChartDrilldown | null) => {
    if (!dd) return;
    setSelected({ title: dd.label || data.title, drilldown: dd });
  };

  if (!hasChartData(data)) {
    return (
      <View style={{ borderRadius: 8, borderWidth: 1, borderColor: colors.hairline, paddingVertical: 18, alignItems: 'center' }}>
        <Text variant="muted" style={{ fontSize: 11.5 }}>{data.title ? `${data.title}：` : ''}暂无可视化数据</Text>
      </View>
    );
  }

  return (
    <View style={{ gap: 4 }}>
      {/* 标题 + 周期（标题自带周期时不再重复展示副标题） */}
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground, flexShrink: 1 }} numberOfLines={1}>{data.title}</Text>
        {data.subtitle && !data.title.includes(data.subtitle) ? (
          <Text variant="muted" style={{ fontSize: 10 }} numberOfLines={1}>{data.subtitle}</Text>
        ) : null}
      </View>

      {/* 图表区域：宽度实测后再绘制，适配不同气泡宽度 */}
      <View
        style={{
          borderRadius: 12,
          borderWidth: 1,
          borderColor: colors.hairline,
          backgroundColor: alpha(colors.foreground, 0.03),
          paddingHorizontal: 8,
          paddingVertical: 10,
          minHeight: 80,
        }}
        onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}
      >
        {width > 0 && (
          <ChartCanvas
            data={data}
            width={width}
            palette={palette}
            onPointPress={openDrilldown}
          />
        )}
      </View>

      <Text variant="muted" style={{ fontSize: 10, lineHeight: 15, paddingHorizontal: 2 }}>点击数据点可查看流水明细</Text>

      {/* 下钻明细弹层 */}
      <FormSheet
        visible={!!selected}
        title={selected?.title || '流水明细'}
        onClose={() => setSelected(null)}
        scrollBody
      >
        {selected && (
          <DrilldownDetail
            bookId={bookId}
            drilldown={selected.drilldown}
            labels={labels}
          />
        )}
      </FormSheet>
    </View>
  );
}

// ── 自绘图表分发 ──

function ChartCanvas({
  data,
  width,
  palette,
  onPointPress,
}: {
  data: ChartData;
  width: number;
  palette: string[];
  onPointPress: (dd?: ChartDrilldown | null) => void;
}) {
  const { colors } = useTheme();
  // onLayout 宽度含容器 8px×2 内边距与 1px×2 边框，扣除后得到 SVG 可用宽度
  const contentW = Math.max(120, width - 18);

  if (data.chartType === 'pie') {
    return <PieChartView data={data} width={contentW} palette={palette} onPointPress={onPointPress} colors={colors} />;
  }
  if (data.chartType === 'heatmap') {
    return <HeatmapView data={data} width={contentW} palette={palette} onPointPress={onPointPress} colors={colors} />;
  }
  if (data.chartType === 'radar') {
    return <RadarView data={data} width={contentW} palette={palette} onPointPress={onPointPress} colors={colors} />;
  }
  return <CartesianView data={data} width={contentW} palette={palette} onPointPress={onPointPress} colors={colors} />;
}

function LegendRow({
  entries,
  onPress,
}: {
  entries: { name: string; color: string; valueText?: string; dd?: ChartDrilldown | null }[];
  onPress: (dd?: ChartDrilldown | null) => void;
}) {
  const { colors } = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 6, marginTop: 8 }}>
      {entries.map((e, i) => (
        <Pressable
          key={`${e.name}-${i}`}
          onPress={() => onPress(e.dd)}
          disabled={!e.dd}
          style={{ width: '50%', flexDirection: 'row', alignItems: 'center', gap: 5, paddingVertical: 1, paddingRight: 8 }}
        >
          <View style={{ width: 8, height: 8, borderRadius: 2, backgroundColor: e.color }} />
          <Text numberOfLines={1} style={{ flex: 1, fontSize: 10.5, color: colors.mutedForeground }}>{e.name}</Text>
          {e.valueText ? (
            <Text style={{ fontSize: 10.5, fontWeight: '600', color: colors.foreground, fontVariant: ['tabular-nums'] }}>{e.valueText}</Text>
          ) : null}
        </Pressable>
      ))}
    </View>
  );
}

// ── 饼图 ──

function PieChartView({
  data,
  width,
  palette,
  onPointPress,
  colors,
}: {
  data: ChartData;
  width: number;
  palette: string[];
  onPointPress: (dd?: ChartDrilldown | null) => void;
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  const items = data.items ?? [];
  const unit = data.unit || '元';
  // 尺寸受卡片宽度与上限约束；圆心必须基于实际画布 size 计算，
  // 否则宽卡片下 cx 偏移会使饼图右半部分被 SVG 画布裁掉
  const size = Math.min(width, 166);
  const cx = size / 2;
  const cy = size / 2;
  const r = size / 2 - 8;
  const innerR = r * 0.56;
  const total = items.reduce((s, it) => s + Math.max(0, it.value), 0) || 1;

  let angle = -Math.PI / 2;
  const slices = items.map((it, i) => {
    const start = angle;
    const end = start + (Math.max(0, it.value) / total) * Math.PI * 2;
    angle = end;
    return { it, i, start, end };
  });

  return (
    <View>
      <View style={{ alignItems: 'center' }}>
        <Svg width={size} height={size}>
          {slices.map(({ it, i, start, end }) => {
            if (it.value <= 0) return null;
            const color = palette[i % palette.length];
            return (
              <Path
                key={i}
                d={donutPath(cx, cy, r, innerR, start, end)}
                fill={color}
                stroke={colors.card}
                strokeWidth={1.5}
                onPress={it.drilldown ? () => onPointPress(it.drilldown) : undefined}
              />
            );
          })}
          {/* 中心合计 */}
          <SvgText x={cx} y={cy + 2} fontSize={14} fontWeight="700" fill={colors.foreground} textAnchor="middle">
            {fmtShort(total, unit)}
          </SvgText>
          <SvgText x={cx} y={cy + 16} fontSize={9} fill={colors.mutedForeground} textAnchor="middle">
            合计
          </SvgText>
        </Svg>
      </View>
      <LegendRow
        entries={items.map((it, i) => ({
          name: it.name,
          color: palette[i % palette.length],
          valueText: `${Math.round((it.value / total) * 100)}%`,
          dd: it.drilldown,
        }))}
        onPress={onPointPress}
      />
    </View>
  );
}

// ── 笛卡尔图：折线 / 柱状 / 堆叠 / 面积 / 组合 / 散点统一渲染 ──

function markOf(s: ChartSeries, chartType: ChartData['chartType']): ChartSeriesType {
  if (s.type) return s.type;
  if (chartType === 'area') return 'area';
  if (chartType === 'scatter') return 'scatter';
  if (chartType === 'line') return 'line';
  return 'bar';
}

function CartesianView({
  data,
  width,
  palette,
  onPointPress,
  colors,
}: {
  data: ChartData;
  width: number;
  palette: string[];
  onPointPress: (dd?: ChartDrilldown | null) => void;
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  const categories = data.categories ?? [];
  const series = data.series ?? [];
  const n = categories.length;
  const height = CHART_HEIGHT + (series.length > 1 ? 4 : 0);
  const hasRight = series.some((s) => s.yAxisIndex === 1);
  const padL = AXIS_W;
  const padR = hasRight ? AXIS_W : 10;
  const padT = 10;
  const padB = 24;
  const chartW = Math.max(10, width - padL - padR);
  const chartH = height - padT - padB;
  const baseY = padT + chartH;
  const bandW = chartW / Math.max(1, n);
  const xCenter = (i: number) => padL + (i + 0.5) * bandW;
  const labelStep = Math.max(1, Math.ceil(n / 6));

  const marks = series.map((s) => markOf(s, data.chartType));
  const axisMax = (axis: 0 | 1): number => {
    let max = 0;
    const stacks = new Map<string, number[]>();
    series.forEach((s, si) => {
      if ((s.yAxisIndex ?? 0) !== axis) return;
      if (marks[si] === 'bar' && s.stack) {
        let totals = stacks.get(s.stack);
        if (!totals) { totals = new Array(n).fill(0); stacks.set(s.stack, totals); }
        for (let i = 0; i < n; i++) totals[i] += Math.max(0, s.data[i] ?? 0);
      } else {
        for (const v of s.data) max = Math.max(max, Math.max(0, v));
      }
    });
    for (const totals of stacks.values()) for (const v of totals) max = Math.max(max, v);
    return Math.max(max, 1);
  };
  const maxLeft = axisMax(0);
  const maxRight = hasRight ? axisMax(1) : 1;
  const yFor = (v: number, axis: 0 | 1) => {
    const max = axis === 1 ? maxRight : maxLeft;
    return baseY - (Math.max(0, v) / max) * chartH;
  };

  const leftUnit = series.find((s) => (s.yAxisIndex ?? 0) === 0)?.unit || data.unit || '元';
  const rightUnit = series.find((s) => s.yAxisIndex === 1)?.unit || data.unit || '元';

  // 条形槽位：同 stack 的柱共享一个槽（堆叠），无 stack 的柱各占一个槽（分组）
  const barSlots: { stack?: string; indices: number[] }[] = [];
  series.forEach((s, si) => {
    if (marks[si] !== 'bar') return;
    if (s.stack) {
      const slot = barSlots.find((b) => b.stack === s.stack);
      if (slot) slot.indices.push(si);
      else barSlots.push({ stack: s.stack, indices: [si] });
    } else {
      barSlots.push({ indices: [si] });
    }
  });
  const slotCount = Math.max(1, barSlots.length);
  const slotW = (bandW * 0.68) / slotCount;
  const barW = Math.max(2, Math.min(36, slotW * 0.84));

  return (
    <View>
      <Svg width={width} height={height}>
        {/* 网格与左轴刻度 */}
        {[0, 0.5, 1].map((t, i) => {
          const val = t * maxLeft;
          const yy = yFor(val, 0);
          return (
            <G key={i}>
              <SvgLine x1={padL} y1={yy} x2={width - padR} y2={yy} stroke={colors.border} strokeWidth={0.5} strokeDasharray="3,3" />
              <SvgText x={padL - 4} y={yy + 3} fontSize={9} fill={colors.mutedForeground} textAnchor="end">{fmtAxis(val, leftUnit)}</SvgText>
              {hasRight ? (
                <SvgText x={width - padR + 4} y={yy + 3} fontSize={9} fill={colors.mutedForeground} textAnchor="start">
                  {fmtAxis(t * maxRight, rightUnit)}
                </SvgText>
              ) : null}
            </G>
          );
        })}

        {/* 柱状 / 堆叠 / 分组 */}
        {categories.map((_, ci) => {
          const groupStart = xCenter(ci) - (slotW * slotCount) / 2 + (slotW - barW) / 2;
          return (
            <G key={`bars-${ci}`}>
              {barSlots.map((slot, slotIdx) => {
                const slotX = groupStart + slotIdx * slotW;
                if (slot.stack) {
                  let accH = 0;
                  return (
                    <G key={`slot-${slotIdx}`}>
                      {slot.indices.map((si) => {
                        const s = series[si];
                        const v = Math.max(0, s.data[ci] ?? 0);
                        if (v <= 0) return null;
                        const axis = (s.yAxisIndex ?? 0) as 0 | 1;
                        const max = axis === 1 ? maxRight : maxLeft;
                        const h = (v / max) * chartH;
                        const rectY = baseY - accH - h;
                        accH += h;
                        const dd = s.drilldowns?.[ci];
                        return (
                          <Rect
                            key={si}
                            x={slotX}
                            y={rectY}
                            width={barW}
                            height={h}
                            fill={palette[si % palette.length]}
                            onPress={dd ? () => onPointPress(dd) : undefined}
                          />
                        );
                      })}
                    </G>
                  );
                }
                const si = slot.indices[0];
                const s = series[si];
                const v = Math.max(0, s.data[ci] ?? 0);
                if (v <= 0) return null;
                const axis = (s.yAxisIndex ?? 0) as 0 | 1;
                const h = (v / (axis === 1 ? maxRight : maxLeft)) * chartH;
                const dd = s.drilldowns?.[ci];
                return (
                  <Rect
                    key={`slot-${slotIdx}`}
                    x={slotX}
                    y={baseY - h}
                    width={barW}
                    height={h}
                    rx={2}
                    fill={palette[si % palette.length]}
                    onPress={dd ? () => onPointPress(dd) : undefined}
                  />
                );
              })}
            </G>
          );
        })}

        {/* 折线 / 面积 / 散点（叠加在柱状之上） */}
        {series.map((s, si) => {
          const mark = marks[si];
          if (mark === 'bar') return null;
          const color = palette[si % palette.length];
          const axis = (s.yAxisIndex ?? 0) as 0 | 1;
          const pts = s.data.map((v, i) => ({ x: xCenter(i), y: yFor(v, axis) }));

          if (mark === 'scatter') {
            return (
              <G key={`pts-${si}`}>
                {pts.map((p, i) => {
                  const dd = s.drilldowns?.[i];
                  return (
                    <G key={i}>
                      <Circle cx={p.x} cy={p.y} r={4.5} fill={color} stroke={colors.card} strokeWidth={1} />
                      {dd ? <Circle cx={p.x} cy={p.y} r={11} fill={color} fillOpacity={0} onPress={() => onPointPress(dd)} /> : null}
                    </G>
                  );
                })}
              </G>
            );
          }

          const pointsStr = pts.map((p) => `${p.x},${p.y}`).join(' ');
          const areaD = pts.length > 0
            ? `M${pts[0].x},${baseY} L${pts.map((p) => `${p.x},${p.y}`).join(' L')} L${pts[pts.length - 1].x},${baseY} Z`
            : '';
          return (
            <G key={`line-${si}`}>
              {mark === 'area' && areaD ? <Path d={areaD} fill={color} fillOpacity={0.14} /> : null}
              <Polyline points={pointsStr} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
              {pts.map((p, i) => {
                const dd = s.drilldowns?.[i];
                return (
                  <G key={i}>
                    <Circle cx={p.x} cy={p.y} r={3} fill={color} />
                    {dd ? <Circle cx={p.x} cy={p.y} r={13} fill={color} fillOpacity={0} onPress={() => onPointPress(dd)} /> : null}
                  </G>
                );
              })}
            </G>
          );
        })}

        {/* X 轴分类标签 */}
        {categories.map((c, i) => (
          i % labelStep === 0 ? (
            <SvgText key={i} x={xCenter(i)} y={height - 6} fontSize={9} fill={colors.mutedForeground} textAnchor="middle">
              {shortAxisLabel(c)}
            </SvgText>
          ) : null
        ))}
      </Svg>
      {series.length > 1 ? (
        <LegendRow
          entries={series.map((s, i) => ({ name: s.name, color: palette[i % palette.length] }))}
          onPress={onPointPress}
        />
      ) : null}
    </View>
  );
}

// ── 热力图 ──

function HeatmapView({
  data,
  width,
  palette,
  onPointPress,
  colors,
}: {
  data: ChartData;
  width: number;
  palette: string[];
  onPointPress: (dd?: ChartDrilldown | null) => void;
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  const xCats = data.categories ?? [];
  const yCats = data.yCategories ?? [];
  const cells = data.cells ?? [];
  const labelW = Math.min(58, Math.max(36, width * 0.3));
  const gridW = Math.max(20, width - labelW - 2);
  const cellW = gridW / Math.max(1, xCats.length);
  const cellH = 20;
  const height = yCats.length * cellH + 22;
  const maxVal = Math.max(...cells.map((c) => c.value), 1);
  const color = palette[0] || colors.primary;
  const labelStep = Math.max(1, Math.ceil(xCats.length / 6));

  return (
    <View>
      <Svg width={width} height={height}>
        {cells.map((c, i) => {
          const x = labelW + c.x * cellW;
          const y = c.y * cellH;
          const ratio = Math.max(0, Math.min(1, c.value / maxVal));
          return (
            <Rect
              key={`c-${i}`}
              x={x + 0.5}
              y={y + 1}
              width={Math.max(1, cellW - 1)}
              height={cellH - 2}
              rx={2}
              fill={color}
              fillOpacity={0.12 + ratio * 0.82}
              onPress={c.drilldown ? () => onPointPress(c.drilldown) : undefined}
            />
          );
        })}
        {/* Y 轴分类标签 */}
        {yCats.map((name, i) => (
          <SvgText
            key={`y-${i}`}
            x={labelW - 4}
            y={i * cellH + cellH - 6}
            fontSize={8.5}
            fill={colors.mutedForeground}
            textAnchor="end"
          >
            {name.length > 4 ? `${name.slice(0, 4)}…` : name}
          </SvgText>
        ))}
        {/* X 轴分类标签 */}
        {xCats.map((name, i) => (
          i % labelStep === 0 ? (
            <SvgText
              key={`x-${i}`}
              x={labelW + (i + 0.5) * cellW}
              y={height - 4}
              fontSize={8.5}
              fill={colors.mutedForeground}
              textAnchor="middle"
            >
              {shortAxisLabel(name)}
            </SvgText>
          ) : null
        ))}
      </Svg>
    </View>
  );
}

// ── 雷达图 ──

function RadarView({
  data,
  width,
  palette,
  onPointPress,
  colors,
}: {
  data: ChartData;
  width: number;
  palette: string[];
  onPointPress: (dd?: ChartDrilldown | null) => void;
  colors: ReturnType<typeof useTheme>['colors'];
}) {
  const indicators = data.indicators ?? [];
  const series = data.series ?? [];
  const n = indicators.length;
  const size = Math.min(width, 190);
  const cx = width / 2;
  const cy = size / 2;
  const radius = size / 2 - 26;
  const angleFor = (i: number) => (Math.PI * 2 * i) / Math.max(1, n) - Math.PI / 2;
  const pointAt = (i: number, ratio: number): [number, number] => polar(cx, cy, radius * ratio, angleFor(i));
  const rings = [0.25, 0.5, 0.75, 1];

  return (
    <View>
      <View style={{ alignItems: 'center' }}>
        <Svg width={width} height={size}>
          {rings.map((t, ri) => {
            const pts = Array.from({ length: n }, (_, i) => pointAt(i, t).join(',')).join(' ');
            return <Polygon key={ri} points={pts} fill="none" stroke={colors.border} strokeWidth={0.5} />;
          })}
          {indicators.map((_, i) => {
            const [x, y] = pointAt(i, 1);
            return <SvgLine key={`axis-${i}`} x1={cx} y1={cy} x2={x} y2={y} stroke={colors.border} strokeWidth={0.5} />;
          })}

          {series.map((s, si) => {
            const color = palette[si % palette.length];
            const pts = indicators.map((ind, i) => {
              const max = ind.max && ind.max > 0 ? ind.max : 1;
              const ratio = Math.max(0, Math.min(1, (s.data[i] ?? 0) / max));
              return pointAt(i, ratio);
            });
            return (
              <G key={`series-${si}`}>
                <Polygon
                  points={pts.map((p) => p.join(',')).join(' ')}
                  fill={color}
                  fillOpacity={0.14}
                  stroke={color}
                  strokeWidth={2}
                />
                {pts.map(([x, y], i) => {
                  const dd = s.drilldowns?.[i];
                  return (
                    <G key={i}>
                      <Circle cx={x} cy={y} r={3.5} fill={color} />
                      {dd ? <Circle cx={x} cy={y} r={11} fill={color} fillOpacity={0} onPress={() => onPointPress(dd)} /> : null}
                    </G>
                  );
                })}
              </G>
            );
          })}

          {/* 指标名称 */}
          {indicators.map((ind, i) => {
            const [x, y] = pointAt(i, 1);
            const [lx, ly] = polar(cx, cy, radius + 12, angleFor(i));
            const anchor = Math.abs(lx - cx) < 6 ? 'middle' : lx > cx ? 'start' : 'end';
            return (
              <SvgText key={`label-${i}`} x={lx} y={ly + 3} fontSize={8.5} fill={colors.mutedForeground} textAnchor={anchor}>
                {ind.name.length > 5 ? `${ind.name.slice(0, 5)}…` : ind.name}
              </SvgText>
            );
          })}
        </Svg>
      </View>
      {series.length > 1 ? (
        <LegendRow
          entries={series.map((s, i) => ({ name: s.name, color: palette[i % palette.length] }))}
          onPress={onPointPress}
        />
      ) : null}
    </View>
  );
}

// ── 下钻明细 ──

function DrilldownDetail({
  bookId,
  drilldown,
  labels,
}: {
  bookId: string;
  drilldown: ChartDrilldown;
  labels: Map<string, string>;
}) {
  const { colors } = useTheme();
  const [records, setRecords] = useState<RecordItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!bookId) {
      setLoading(false);
      setError('缺少账本信息，无法查询明细');
      return;
    }
    setLoading(true);
    setError(null);
    setRecords([]);
    fetchRecords(bookId, {
      page: 1,
      pageSize: 50,
      dateFrom: drilldown.startDate,
      dateTo: drilldown.endDate,
      types: drilldown.type ? [drilldown.type] : undefined,
      categoryCode: drilldown.categoryCode,
      accountId: drilldown.accountId,
    }).then((list) => {
      if (!cancelled) setRecords(list);
    }).catch((e: any) => {
      if (!cancelled) setError(e?.message || '查询明细失败');
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [bookId, drilldown]);

  if (loading) {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 28 }}>
        <ActivityIndicator size="small" color={colors.mutedForeground} />
        <Text variant="muted" style={{ fontSize: 12 }}>正在加载明细...</Text>
      </View>
    );
  }
  if (error) {
    return <Text style={{ fontSize: 12, color: colors.expense, textAlign: 'center', paddingVertical: 28 }}>{error}</Text>;
  }
  if (records.length === 0) {
    return <Text variant="muted" style={{ fontSize: 12, textAlign: 'center', paddingVertical: 28 }}>没有符合条件的流水</Text>;
  }

  const rangeText = [drilldown.startDate, drilldown.endDate].filter(Boolean).join(' ~ ');
  const typeText = drilldown.type ? RECORD_TYPE_LABELS[drilldown.type] || drilldown.type : '';

  return (
    <View style={{ gap: 8, paddingBottom: 8 }}>
      <Text variant="muted" style={{ fontSize: 11 }}>
        共 {records.length} 条{records.length >= 50 ? '（最多展示前 50 条）' : ''}
        {rangeText ? ` · ${rangeText}` : ''}{typeText ? ` · ${typeText}` : ''}
      </Text>
      {records.map((r) => {
        const sign = r.type === 'INCOME' ? '+' : r.type === 'EXPENSE' ? '-' : '';
        const color = semanticTypeColor(colors, r.type);
        const catName = r.categoryCode ? (labels.get(r.categoryCode) || r.categoryCode) : '未分类';
        return (
          <View key={r.id} style={{ paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: colors.hairline, gap: 2 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Text style={{ fontSize: 12, color: colors.foreground, flex: 1 }} numberOfLines={1}>
                {(r.date || '').slice(0, 10)} · {RECORD_TYPE_LABELS[r.type] || r.type}
              </Text>
              <Text style={{ fontSize: 12.5, fontWeight: '700', color, fontVariant: ['tabular-nums'] }}>
                {sign}{(r.amount ?? 0).toFixed(2)}
              </Text>
            </View>
            <Text variant="muted" style={{ fontSize: 10.5 }} numberOfLines={1}>
              {catName} · {(r.accountName || '-').trim()}{r.remark ? ` · ${r.remark}` : (r.counterparty ? ` · ${r.counterparty}` : '')}
            </Text>
          </View>
        );
      })}
    </View>
  );
}
