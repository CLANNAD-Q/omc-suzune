import * as React from 'react';
import { cn } from '@/shared/lib/utils';
import {
  columnAt,
  DOCKED_PLOT_PX,
  dockedReadoutLeft,
  fitTicks,
  layoutColumns,
  readoutLeft,
  segmentAt,
  stackedAxis,
  stepColumn,
  stepSegment,
} from './stackedColumnsLayout';
import styles from './StackedColumns.module.css';

export interface StackedSeries {
  id: string;
  key: string;
  color: string;
}

export interface StackedReadoutRow {
  label: React.ReactNode;
  value: React.ReactNode;
  color?: string;
  total?: boolean;
}

export interface StackedReadout {
  heading?: React.ReactNode;
  rows: readonly StackedReadoutRow[];
}

export interface StackedColumnsProps extends Omit<React.ComponentProps<'div'>, 'children' | 'onClick'> {
  series: readonly StackedSeries[];
  values: ReadonlyArray<ReadonlyArray<number | null>>;
  label: string;
  tickIndices: readonly number[];
  tickLabel: (index: number) => string;
  readout: (index: number, seriesId: string | null) => StackedReadout | null;
  formatValue?: (value: number) => string;
  focusedId?: string | null;
  onPickSeries?: (id: string) => void;
  onClear?: () => void;
  height?: number;
}

interface Reading {
  at: number;
  id: string | null;
}

export function StackedColumns({
  series,
  values,
  label,
  tickIndices,
  tickLabel,
  readout,
  formatValue,
  focusedId = null,
  onPickSeries,
  onClear,
  height = 196,
  className,
  style,
  ...rest
}: StackedColumnsProps) {
  const count = values.length;
  const hasAxis = formatValue !== undefined;
  const plotRef = React.useRef<HTMLDivElement | null>(null);
  const readoutRef = React.useRef<HTMLDivElement | null>(null);
  const [plotSize, setPlotSize] = React.useState({ width: 0, height: 0 });
  const [readoutWidth, setReadoutWidth] = React.useState(210);
  const [reading, setReading] = React.useState<Reading | null>(null);

  React.useEffect(() => {
    const plot = plotRef.current;
    if (!plot || typeof ResizeObserver === 'undefined') return undefined;
    const update = () => {
      const rect = plot.getBoundingClientRect();
      const width = Math.round(rect.width);
      const nextHeight = Math.round(rect.height);
      setPlotSize((prev) => (prev.width === width && prev.height === nextHeight ? prev : { width, height: nextHeight }));
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(plot);
    return () => observer.disconnect();
  }, []);

  const axis = React.useMemo(() => stackedAxis(values, hasAxis, plotSize.height), [values, hasAxis, plotSize.height]);
  const tickPosition = (tick: number) => `${(axis.zero + tick / axis.span) * 100}%`;
  const layouts = React.useMemo(() => layoutColumns(values, axis), [values, axis]);
  const visibleTicks = React.useMemo(() => fitTicks(tickIndices, plotSize.width), [tickIndices, plotSize.width]);

  React.useEffect(() => {
    setReading((prev) => (prev && prev.at >= count ? null : prev));
  }, [count]);

  const activeReadout = React.useMemo(
    () => (reading ? readout(reading.at, reading.id) : null),
    [reading, readout],
  );

  React.useEffect(() => {
    const el = readoutRef.current;
    if (!el || !activeReadout) return;
    const width = Math.round(el.getBoundingClientRect().width);
    if (width > 0 && width !== readoutWidth) setReadoutWidth(width);
  }, [activeReadout, readoutWidth]);

  const pickAtPointer = (event: React.PointerEvent<HTMLDivElement>) => {
    const plot = plotRef.current;
    if (!plot || count === 0) return;
    const rect = plot.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const index = columnAt(x, rect.width, count);
    if (index === null) {
      setReading(null);
      return;
    }
    const layout = layouts[index];
    const share = rect.height > 0 ? (rect.height - y) / rect.height : 0;
    const pickedRank = segmentAt(layout, share);
    const id = pickedRank !== null ? series[pickedRank]?.id ?? null : null;
    setReading((prev) => (prev?.at === index && prev.id === id ? prev : { at: index, id }));
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      if (reading) setReading(null);
      else onClear?.();
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (reading?.id && onPickSeries) {
        event.preventDefault();
        onPickSeries(reading.id);
      }
      return;
    }
    const nextCol = stepColumn(reading?.at ?? null, event.key, count);
    if (nextCol !== null) {
      event.preventDefault();
      setReading({ at: nextCol, id: null });
      return;
    }
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && reading) {
      event.preventDefault();
      const currentRank = reading.id ? series.findIndex((item) => item.id === reading.id) : -1;
      const nextRank = stepSegment(layouts[reading.at], currentRank >= 0 ? currentRank : null, event.key);
      setReading({ at: reading.at, id: nextRank !== null ? series[nextRank]?.id ?? null : null });
    }
  };

  const docked = plotSize.width > 0 && plotSize.width < DOCKED_PLOT_PX;
  const xPos = reading && plotSize.width > 0
    ? docked
      ? dockedReadoutLeft(reading.at, count, plotSize.width, Math.min(readoutWidth, plotSize.width))
      : readoutLeft(reading.at, count, plotSize.width, readoutWidth)
    : 0;
  const activeLayout = reading ? layouts[reading.at] : undefined;

  return (
    <div
      className={cn(styles['chart'], hasAxis && styles['has-axis'], className)}
      style={{ '--n': Math.max(1, count), height, ...style } as React.CSSProperties}
      data-slot="stacked-columns"
      {...rest}
    >
      {hasAxis && (
        <div className={styles['value-axis']} aria-hidden="true">
          {axis.ticks.map((tick) => (
            <span
              key={tick}
              className={styles['value-tick']}
              style={{ bottom: tickPosition(tick) }}
            >
              {formatValue(tick)}
            </span>
          ))}
        </div>
      )}
      <div
        ref={plotRef}
        className={styles['plot']}
        role="img"
        aria-label={label}
        tabIndex={count > 0 ? 0 : -1}
        data-eased=""
        data-reading={reading ? '' : undefined}
        data-picking={reading?.id ? '' : undefined}
        data-choosing={focusedId ? '' : undefined}
        onPointerMove={pickAtPointer}
        onPointerLeave={() => setReading(null)}
        onClick={() => {
          if (reading?.id && onPickSeries) onPickSeries(reading.id);
          else if (focusedId && onClear) onClear();
        }}
        onKeyDown={handleKeyDown}
        onBlur={() => setReading(null)}
      >
        {hasAxis && axis.ticks.map((tick) => (
          <span
            key={tick}
            className={styles['gridline']}
            style={{ bottom: tickPosition(tick) }}
            aria-hidden="true"
          />
        ))}
        <span className={styles['baseline']} style={{ bottom: tickPosition(0) }} data-signed={axis.zero > 0 ? '' : undefined} aria-hidden="true" />
        {reading && activeLayout && activeLayout.top > activeLayout.bottom && (
          <span
            className={styles['plate']}
            style={{ '--at': reading.at, '--bottom': activeLayout.bottom, '--height': activeLayout.top - activeLayout.bottom } as React.CSSProperties}
            aria-hidden="true"
          />
        )}
        <div className={styles['columns']} aria-hidden="true">
          {layouts.map((layout, colIndex) => (
            <div
              key={colIndex}
              className={styles['column']}
              style={{ '--i': colIndex } as React.CSSProperties}
              data-on={reading?.at === colIndex ? '' : undefined}
            >
              {layout.segments.map((segment, rank) => {
                const entry = series[rank];
                if (!entry) return null;
                const empty = segment.h <= 0;
                return (
                  <span
                    key={entry.key}
                    className={styles['segment']}
                    data-cap={segment.isCap ? '' : undefined}
                    data-empty={empty ? '' : undefined}
                    data-chosen={focusedId === entry.id ? '' : undefined}
                    data-picked={reading?.at === colIndex && reading.id === entry.id ? '' : undefined}
                    style={{
                      '--c': entry.color,
                      bottom: `${segment.y * 100}%`,
                      height: empty ? '0px' : `calc(${segment.h * 100}% - var(--segment-gap))`,
                    } as React.CSSProperties}
                  />
                );
              })}
            </div>
          ))}
        </div>
        <div
          ref={readoutRef}
          className={styles['readout']}
          data-shown={activeReadout ? '' : undefined}
          data-dock={docked ? 'above' : undefined}
          style={{ transform: `translate3d(${Math.round(xPos)}px, 0, 0)` }}
          aria-live="polite"
        >
          {activeReadout && (
            <>
              {activeReadout.heading && <div className={styles['readout-heading']}>{activeReadout.heading}</div>}
              <div className={styles['readout-rows']}>
                {activeReadout.rows.map((row, index) => (
                  <div key={index} className={styles['readout-row']} data-total={row.total ? '' : undefined}>
                    <span className={styles['readout-label']}>
                      {row.color && <i className={styles['readout-swatch']} style={{ background: row.color }} aria-hidden="true" />}
                      <span className={styles['readout-name']}>{row.label}</span>
                    </span>
                    <span className={styles['readout-value']}>{row.value}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className={styles['time-axis']} aria-hidden="true">
        {visibleTicks.map((index) => (
          <span
            key={index}
            className={styles['time-tick']}
            style={{ '--i': index } as React.CSSProperties}
            data-edge={index === 0 ? 'start' : index === count - 1 ? 'end' : undefined}
          >
            {tickLabel(index)}
          </span>
        ))}
      </div>
    </div>
  );
}
