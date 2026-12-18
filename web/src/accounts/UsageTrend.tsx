import { useMemo, useState } from 'react';
import { Panel } from '@/shared/components/common/Panel';
import { ChartLegend, type ChartLegendItem } from '@/shared/components/common/ChartLegend';
import { Segmented } from '@/shared/components/ui/segmented';
import { StackedColumns, type StackedReadout, type StackedReadoutRow, type StackedSeries } from '@/shared/charts/StackedColumns';
import { evenTickIndices } from '@/shared/charts/stackedColumnsLayout';
import { num, type Bucket, type UsageSeriesPoint } from '../api';
import { usePreference } from '../ui/usePreference';

const SERIES_COLORS = [
  'var(--series-1)',
  'var(--series-2)',
  'var(--series-3)',
  'var(--series-4)',
  'var(--series-5)',
];
const MAX_NAMED_MODELS = 5;
const FOLDED_ID = '__folded__';
const TOTAL_ID = '__total__';
const UNKNOWN_HOUR = 'unknown-hour';

function buildDayRange(endDay: string, count: number): string[] {
  const endMs = Date.parse(`${endDay}T00:00:00Z`);
  if (!Number.isFinite(endMs) || count <= 0) return [];
  const out: string[] = [];
  for (let offset = count - 1; offset >= 0; offset -= 1) {
    out.push(new Date(endMs - offset * 86_400_000).toISOString().slice(0, 10));
  }
  return out;
}

function buildHourRange(lastHour: number, firstHour = 0): string[] {
  const start = Math.max(0, Math.min(23, firstHour));
  const end = Math.max(start, Math.min(23, lastHour));
  return Array.from({ length: end - start + 1 }, (_, i) => `${String(start + i).padStart(2, '0')}:00`);
}

function formatAxisLabel(bucket: string, hourly: boolean): string {
  if (hourly) return bucket === UNKNOWN_HOUR ? '时间未知' : bucket;
  return bucket.length >= 10 ? bucket.slice(5, 10) : bucket;
}

export interface UsageTrendProps {
  days: string;
  endDay: string;
  startHour?: number;
  endHour: number;
  archived: boolean;
  granularity?: 'hour' | 'day';
  dayBuckets: readonly Bucket[];
  series: readonly UsageSeriesPoint[];
}

export function UsageTrend({ days, endDay, startHour = 0, endHour, archived, granularity, dayBuckets, series }: UsageTrendProps) {
  const [metric, setMetric] = usePreference('usage.metric', ['credits', 'requests']);
  const [focusedId, setFocusedId] = useState<string | null>(null);

  const hourly = !archived && granularity === 'hour';
  const hasUnknownHour = hourly && series.some(point => point.bucket === UNKNOWN_HOUR);
  const unit = metric === 'credits' ? '积分' : '次请求';

  const modelData = useMemo(() => {
    const lastHour = hourly ? series.reduce((latest, point) => {
      const hour = Number.parseInt(point.bucket, 10);
      return hour >= 0 && hour < 24 ? Math.max(latest, hour) : latest;
    }, endHour) : endHour;
    const buckets = archived
      ? buildDayRange(endDay, Number(days) + 1).slice(0, -1)
      : hourly
        ? [...buildHourRange(lastHour, startHour), ...(hasUnknownHour ? [UNKNOWN_HOUR] : [])]
        : buildDayRange(endDay, Number(days) || 7);

    const hasModelSeries = !archived && series.length > 0;
    if (!hasModelSeries) {
      const byDay = new Map(dayBuckets.map((b) => [b.name, b[metric]]));
      const values = buckets.map((bucket) => [byDay.get(bucket) ?? 0]);
      const seriesList: StackedSeries[] = [{ id: TOTAL_ID, key: 'total', color: 'var(--series-1)' }];
      const names = new Map([[TOTAL_ID, archived ? '已保存日报' : '合计用量']]);
      const hasData = values.some(([value]) => value !== 0);
      return { buckets, seriesList, values, names, hasData, toggleable: false };
    }

    // Rank by magnitude so a credit adjustment cannot hide a model's activity.
    const weights = new Map<string, number>();
    for (const point of series) {
      const weight = Math.abs(point[metric]);
      if (weight) weights.set(point.model, (weights.get(point.model) ?? 0) + weight);
    }
    const ranked = [...weights.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([name]) => name);

    const named = ranked.slice(0, MAX_NAMED_MODELS);
    const hasFolded = ranked.length > MAX_NAMED_MODELS;
    const namedIndex = new Map(named.map((name, idx) => [name, idx]));
    const seriesCount = named.length + (hasFolded ? 1 : 0);

    const seriesList: StackedSeries[] = named.map((name, rank) => ({
      id: `model:${name}`,
      key: `rank:${rank}`,
      color: SERIES_COLORS[rank] ?? 'var(--series-1)',
    }));
    const names = new Map(named.map((name) => [`model:${name}`, name]));
    if (hasFolded) {
      seriesList.push({ id: FOLDED_ID, key: 'folded', color: 'var(--muted)' });
      names.set(FOLDED_ID, '其他模型');
    }

    const bucketIndex = new Map(buckets.map((b, idx) => [b, idx]));
    const values = buckets.map(() => Array.from({ length: seriesCount }, () => 0));
    for (const point of series) {
      const colIdx = bucketIndex.get(point.bucket);
      if (colIdx === undefined || point[metric] === 0) continue;
      const slot = namedIndex.get(point.model) ?? named.length;
      values[colIdx][slot] += point[metric];
    }
    const hasData = values.some(column => column.some(value => value !== 0));
    return { buckets, seriesList, values, names, hasData, toggleable: seriesList.length > 1 };
  }, [archived, dayBuckets, days, endDay, endHour, hasUnknownHour, hourly, metric, series, startHour]);

  const activeFocus = modelData.seriesList.some((item) => item.id === focusedId) ? focusedId : null;
  const toggleFocus = (id: string) => setFocusedId((prev) => (prev === id ? null : id));

  const trendSummary = useMemo(() => {
    let total = 0;
    let activeCount = 0;
    let peakBucket = '';
    let peakValue = -Infinity;
    for (let i = 0; i < modelData.buckets.length; i += 1) {
      const col = modelData.values[i] ?? [];
      const colSum = col.reduce((acc, v) => acc + v, 0);
      total += colSum;
      if (col.some((v) => v !== 0)) activeCount += 1;
      if (colSum > peakValue && col.some((v) => v !== 0)) {
        peakValue = colSum;
        peakBucket = modelData.buckets[i] ?? '';
      }
    }
    return { total, activeCount, peakBucket, peakValue: Number.isFinite(peakValue) ? peakValue : 0 };
  }, [modelData]);

  const legendItems: ChartLegendItem[] = modelData.seriesList.map((entry) => {
    const isFolded = entry.id === FOLDED_ID;
    const label = modelData.names.get(entry.id) ?? entry.id;
    return {
      id: entry.id,
      color: entry.color,
      content: <span className="min-w-0 truncate font-mono">{label}</span>,
      onToggle: modelData.toggleable && !isFolded ? () => toggleFocus(entry.id) : undefined,
      isPressed: activeFocus === entry.id,
      isDimmed: activeFocus !== null && activeFocus !== entry.id,
      title: modelData.toggleable && !isFolded ? `点击聚焦 ${label}` : undefined,
    };
  });

  const tickIndices = useMemo(
    () => evenTickIndices(modelData.buckets.length, hourly ? 4 : 6),
    [hourly, modelData.buckets.length],
  );

  const buildReadout = (index: number): StackedReadout | null => {
    const column = modelData.values[index];
    const bucket = modelData.buckets[index];
    if (!column || !bucket) return null;
    const heading = hourly ? endDay + ' ' + formatAxisLabel(bucket, hourly) : bucket;
    if (archived && !dayBuckets.some(day => day.name === bucket)) {
      return { heading, rows: [{ label: '无已保存记录', value: '—' }] };
    }
    const rows: StackedReadoutRow[] = modelData.seriesList
      .map((entry, rank) => ({ entry, value: column[rank] ?? 0 }))
      .filter(({ value }) => value !== 0)
      .sort((a, b) => b.value - a.value)
      .map(({ entry, value }) => ({
        label: modelData.names.get(entry.id) ?? entry.id,
        value: `${num.format(value)} ${unit}`,
        color: entry.color,
      }));
    if (rows.length === 0) {
      return { heading, rows: [{ label: '合计', value: `0 ${unit}` }] };
    }
    if (rows.length > 1) {
      const total = column.reduce((sum, v) => sum + v, 0);
      rows.push({ label: '合计', value: `${num.format(total)} ${unit}`, total: true });
    }
    return {
      heading,
      rows,
    };
  };

  return (
    <Panel
      className="usage-trend-panel"
      title={<span className="text-muted-foreground">{metric === 'credits' ? '积分趋势' : '请求趋势'}</span>}
      extra={
        <Segmented
          aria-label="趋势指标"
          value={metric}
          onChange={setMetric}
          options={[
            { value: 'credits', label: '按积分' },
            { value: 'requests', label: '按请求' },
          ]}
        />
      }
    >
      {modelData.hasData ? (
        <>
          <div className="usage-trend-hero">
            <div className="bento-hero-figure">
              <strong className="usage-trend-total">{num.format(trendSummary.total)}</strong>
              <span className="bento-hero-unit">{unit}</span>
            </div>
            <div className="usage-trend-stats">
              {trendSummary.peakBucket && (
                <span className="balance-pill">
                  峰值 {formatAxisLabel(trendSummary.peakBucket, hourly)} · <strong>{num.format(trendSummary.peakValue)}</strong> {unit}
                </span>
              )}
              <span className="usage-trend-meta">
                {trendSummary.activeCount} 个活跃{hourly ? '小时' : '自然日'}
              </span>
            </div>
          </div>
          {modelData.values.some(column => column.some(value => value < 0)) && (
            <p className="text-caption text-muted-foreground">负积分显示在零线下方，合计按净值计算。</p>
          )}
          <ChartLegend items={legendItems} label="模型图例" className="usage-trend-legend" />
          <StackedColumns
            series={modelData.seriesList}
            values={modelData.values}
            label={`${metric === 'credits' ? '积分趋势' : '请求趋势'}柱状图`}
            tickIndices={tickIndices}
            tickLabel={(index) => formatAxisLabel(modelData.buckets[index] ?? '', hourly)}
            readout={buildReadout}
            focusedId={activeFocus}
            onPickSeries={modelData.toggleable ? toggleFocus : undefined}
            onClear={() => setFocusedId(null)}
            className="usage-trend-chart"
          />
        </>
      ) : (
        <p className="muted">{metric === 'credits' && dayBuckets.some(day => day.requests > 0)
          ? '有请求，但未读到非零积分。可切换至「按请求」查看。'
          : '所选时段内暂无用量记录'}</p>
      )}
    </Panel>
  );
}
