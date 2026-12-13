/**
 * The geometry of `StackedColumns`, kept free of React and the DOM so it can be held by logic tests.
 *
 * Heights are fractions of the value axis, not pixels: the stylesheet turns them into lengths, so a
 * column follows its card's height without measuring it, and a transition between two drawings is a
 * transition between two fractions.
 */

export interface ColumnSegment {
  y: number;
  h: number;
  isCap: boolean;
}

export interface ColumnLayout {
  segments: ColumnSegment[];
  bottom: number;
  top: number;
}

type Columns = ReadonlyArray<ReadonlyArray<number | null>>;

const SLIVER_PX = 5;
const MIN_BAR_PX = 2;

export function stackedAxis(values: Columns, withTicks: boolean, height: number) {
  let above = 0;
  let below = 0;
  for (const column of values) {
    let positive = 0;
    let negative = 0;
    for (const value of column) {
      if (value === null) continue;
      if (value > 0) positive += value;
      else negative -= value;
    }
    above = Math.max(above, positive);
    below = Math.max(below, negative);
  }
  const scale = (max: number) => withTicks && max > 0 ? niceAxis(max) : { max, ticks: [] };
  const upper = scale(above);
  const lower = scale(below);
  // Reserve the minimum visible bar height on each occupied side of zero.
  const minBar = height > 0 ? Math.min(0.5, MIN_BAR_PX / height) : 0;
  const reserve = Math.max(upper.max, lower.max) * minBar / (1 - minBar);
  const positive = above > 0 ? Math.max(upper.max, reserve) : 0;
  const negative = below > 0 ? Math.max(lower.max, reserve) : 0;
  const span = positive + negative || 1;
  const ticks = withTicks ? [...lower.ticks.slice(1).reverse().map(t => -t), 0, ...upper.ticks.slice(1)] : [];
  return { span, zero: negative / span, ticks, minBar, minShare: height > 0 ? SLIVER_PX / height : 0 };
}

// Merge sub-pixel slivers only with segments on the same side of zero.
function visibleStack(amounts: number[], minimum: number) {
  const isDrawn = amounts.map(amount => amount > 0 && amount >= minimum);
  if (!isDrawn.includes(true)) {
    const largest = amounts.reduce((best, amount, index) => (amount > (amounts[best] ?? 0) ? index : best), 0);
    if ((amounts[largest] ?? 0) > 0) isDrawn[largest] = true;
  }
  const drawn = amounts.map(() => 0);
  let holder = isDrawn.indexOf(true);
  amounts.forEach((amount, index) => {
    if (isDrawn[index]) holder = index;
    if (holder >= 0) drawn[holder] += amount;
  });
  return drawn;
}

export function layoutColumns(values: Columns, { span, zero, minBar, minShare }: ReturnType<typeof stackedAxis>): ColumnLayout[] {
  return values.map(column => {
    const upper = visibleStack(column.map(v => Math.max(0, v ?? 0)), minShare * span);
    const lower = zero > 0 ? visibleStack(column.map(v => Math.max(0, -(v ?? 0))), minShare * span) : [];
    const upperCap = upper.map(v => v > 0).lastIndexOf(true);
    const lowerCap = lower.findIndex(v => v > 0);
    let top = zero;
    let bottom = zero;
    const segments = upper.map((amount, index) => {
      if (lower[index] > 0) {
        const h = Math.max(minBar, lower[index] / span);
        bottom -= h;
        return { y: bottom, h, isCap: index === lowerCap };
      }
      const segment = { y: top, h: amount > 0 ? Math.max(minBar, amount / span) : 0, isCap: index === upperCap };
      top += segment.h;
      return segment;
    });
    return { segments, bottom, top };
  });
}

export function niceAxis(max: number, count = 4): { max: number; ticks: number[] } {
  if (!(max > 0) || !Number.isFinite(max)) return { max: 1, ticks: [0] };
  const raw = max / Math.max(1, count);
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((factor) => raw <= factor * magnitude) ?? 10) * magnitude;
  const top = Math.ceil(max / step - 1e-9) * step;
  const ticks: number[] = [];
  for (let index = 0; index * step <= top + step / 2; index += 1) ticks.push(Number((index * step).toPrecision(12)));
  return { max: top, ticks };
}

export function evenTickIndices(columns: number, count: number): number[] {
  if (columns <= 0) return [];
  if (columns === 1) return [0];
  const step = Math.ceil((columns - 1) / Math.max(1, count - 1));
  const ticks: number[] = [];
  for (let index = 0; index < columns; index += step) ticks.push(index);
  const last = columns - 1;
  if (ticks.at(-1) !== last) {
    if (ticks.length > 1 && last - ticks.at(-1)! <= step / 2) ticks.pop();
    ticks.push(last);
  }
  return ticks;
}

export const TICK_SPACING_PX = 64;

export function fitTicks(indices: readonly number[], width: number): readonly number[] {
  if (width <= 0) return indices;
  const budget = Math.max(2, Math.floor(width / TICK_SPACING_PX));
  if (indices.length <= budget) return indices;
  const step = Math.ceil(indices.length / budget);
  return indices.filter((_, position) => position % step === 0);
}

export const MAX_COLUMN_WIDTH = 28;
export const MAX_COLUMN_GAP = 6;
const GAP_SHARE = 0.4;

export function columnBox(index: number, columns: number, width: number): { left: number; width: number } {
  const band = columns > 0 ? width / columns : 0;
  const bar = Math.min(MAX_COLUMN_WIDTH, band - Math.min(MAX_COLUMN_GAP, band * GAP_SHARE));
  return { left: band * index + (band - bar) / 2, width: bar };
}

export function columnAt(x: number, width: number, columns: number): number | null {
  if (columns <= 0 || width <= 0) return null;
  return Math.min(columns - 1, Math.max(0, Math.floor((x / width) * columns)));
}

export function readoutLeft(index: number, columns: number, width: number, readoutWidth: number, offset = 8): number {
  const box = columnBox(index, columns, width);
  const right = box.left + box.width + offset;
  const left = box.left - offset - readoutWidth;
  const x = right + readoutWidth <= width || left < 0 ? right : left;
  return Math.max(0, Math.min(x, width - readoutWidth));
}

export const DOCKED_PLOT_PX = 600;

export function dockedReadoutLeft(index: number, columns: number, width: number, readoutWidth: number): number {
  const box = columnBox(index, columns, width);
  const x = box.left + box.width / 2 - readoutWidth / 2;
  return Math.max(0, Math.min(x, width - readoutWidth));
}

export function segmentAt(layout: ColumnLayout | undefined, share: number): number | null {
  if (!layout || share < layout.bottom || share > layout.top) return null;
  let best: number | null = null;
  let bestDistance = Infinity;
  layout.segments.forEach((segment, rank) => {
    if (segment.h <= 0) return;
    const distance = share < segment.y ? segment.y - share : Math.max(0, share - (segment.y + segment.h));
    if (distance < bestDistance) {
      best = rank;
      bestDistance = distance;
    }
  });
  return best;
}

export function stepSegment(layout: ColumnLayout | undefined, current: number | null, key: string): number | null {
  if (!layout) return null;
  const drawn = layout.segments.flatMap((segment, rank) => (segment.h > 0 ? [rank] : []))
    .sort((a, b) => layout.segments[a].y - layout.segments[b].y);
  if (drawn.length === 0) return null;
  const position = current === null ? -1 : drawn.indexOf(current);
  if (position < 0) return key === 'ArrowUp' ? drawn[0]! : drawn.at(-1)!;
  return drawn[Math.min(drawn.length - 1, Math.max(0, position + (key === 'ArrowUp' ? 1 : -1)))]!;
}

export function stepColumn(current: number | null, key: string, columns: number): number | null {
  if (columns <= 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return columns - 1;
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return null;
  if (current === null) return key === 'ArrowLeft' ? columns - 1 : 0;
  return Math.min(columns - 1, Math.max(0, current + (key === 'ArrowLeft' ? -1 : 1)));
}
