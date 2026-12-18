/**
 * Pure civil-date (`YYYY-MM-DD`) and Beijing wall-clock (`HH:mm`) rules for TimeRangePicker.
 * Adapted from Oh My CPA (`shared/components/common/timeRange/rangeDraft.ts`) for UTC+8.
 */

export type CivilDay = string;

export type RangeGranularity = 'day' | 'minute';

export interface RangeDraft {
  startDay?: CivilDay;
  endDay?: CivilDay;
  startTime: string;
  endTime: string;
  isOpenEnded: boolean;
}

export interface RangeWindow {
  from?: number;
  to?: number | null;
}

export type RangeDraftError = 'incomplete' | 'reversed' | 'future' | 'too_long';

export interface ResolvedRange {
  from?: number;
  to?: number | null;
  error?: RangeDraftError;
}

export const CALENDAR_CELLS = 42;
const DAY_MS = 86_400_000;
const BEIJING_OFFSET_MS = 8 * 3_600_000;
const DEFAULT_START_TIME = '00:00';
const DEFAULT_END_TIME = '23:59';

export function beijingDateParts(ms: number): { day: CivilDay; clock: string; dateTime: string } {
  const iso = new Date(ms + BEIJING_OFFSET_MS).toISOString();
  return {
    day: iso.slice(0, 10),
    clock: iso.slice(11, 16),
    dateTime: `${iso.slice(0, 10)} ${iso.slice(11, 19)}`,
  };
}

function utcDay(day: CivilDay): number {
  return Date.parse(`${day}T00:00:00Z`);
}

function civilDay(utcMs: number): CivilDay {
  return new Date(utcMs).toISOString().slice(0, 10);
}

export function shiftDay(day: CivilDay, delta: number): CivilDay {
  return civilDay(utcDay(day) + delta * DAY_MS);
}

export function monthOf(day: CivilDay): string {
  return day.slice(0, 7);
}

export function shiftMonth(month: string, delta: number): string {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + delta, 1)).toISOString().slice(0, 7);
}

export function buildMonthGrid(month: string, firstWeekday: number): CivilDay[] {
  const first = `${month}-01`;
  const lead = (new Date(utcDay(first)).getUTCDay() - firstWeekday + 7) % 7;
  return Array.from({ length: CALENDAR_CELLS }, (_, cell) => shiftDay(first, cell - lead));
}

export function firstWeekdayOf(locale: string): number {
  try {
    const info = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number };
      weekInfo?: { firstDay: number };
    };
    const firstDay = (info.getWeekInfo?.() ?? info.weekInfo)?.firstDay;
    return typeof firstDay === 'number' ? firstDay % 7 : 1;
  } catch {
    return 1;
  }
}

export function draftFromWindow(window: RangeWindow): RangeDraft {
  if (window.from === undefined) {
    return { startTime: DEFAULT_START_TIME, endTime: DEFAULT_END_TIME, isOpenEnded: false };
  }
  const start = beijingDateParts(window.from);
  const end = typeof window.to === 'number' ? beijingDateParts(window.to) : undefined;
  return {
    startDay: start.day,
    startTime: start.clock,
    endDay: end?.day,
    endTime: end?.clock ?? DEFAULT_END_TIME,
    isOpenEnded: window.to === null,
  };
}

export function pickDay(draft: RangeDraft, day: CivilDay): RangeDraft {
  if (draft.isOpenEnded) return { ...draft, startDay: day, endDay: undefined };
  if (draft.startDay === undefined || draft.endDay !== undefined) {
    return { ...draft, startDay: day, endDay: undefined };
  }
  return day < draft.startDay
    ? { ...draft, startDay: day, endDay: draft.startDay }
    : { ...draft, endDay: day };
}

export function isPickingEnd(draft: RangeDraft): boolean {
  return !draft.isOpenEnded && draft.startDay !== undefined && draft.endDay === undefined;
}

export function effectiveEndDay(draft: RangeDraft): CivilDay | undefined {
  return draft.isOpenEnded ? undefined : draft.endDay ?? draft.startDay;
}

export function clampEndTime(draft: RangeDraft, now: number): RangeDraft {
  const current = beijingDateParts(now);
  if (effectiveEndDay(draft) !== current.day) return draft;
  return draft.endTime > current.clock ? { ...draft, endTime: current.clock } : draft;
}

const CLOCK_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

export function formatClockInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 4);
  return digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
}

function wallClockInstant(day: CivilDay, clock: string): number {
  return Date.parse(`${day}T${clock}+08:00`);
}

export function resolveDraft(draft: RangeDraft, granularity: RangeGranularity, now: number, maxSpanDays?: number): ResolvedRange {
  if (draft.startDay === undefined) return { error: 'incomplete' };
  const isMinute = granularity === 'minute';
  if (isMinute && !CLOCK_PATTERN.test(draft.startTime)) return { error: 'incomplete' };
  const from = wallClockInstant(draft.startDay, isMinute ? `${draft.startTime}:00.000` : '00:00:00.000');
  if (from > now) return { error: 'future' };
  const endDay = effectiveEndDay(draft);
  const checkSpan = (endCivil: CivilDay) => {
    if (!maxSpanDays) return false;
    const span = Math.floor((utcDay(endCivil) - utcDay(draft.startDay!)) / DAY_MS) + 1;
    return span > maxSpanDays;
  };
  if (endDay === undefined) {
    if (checkSpan(beijingDateParts(now).day)) return { error: 'too_long' };
    return { from, to: null };
  }
  if (checkSpan(endDay)) return { error: 'too_long' };
  if (!isMinute) {
    const to = wallClockInstant(endDay, '23:59:59.999');
    return to > from ? { from, to } : { error: 'reversed' };
  }
  if (!CLOCK_PATTERN.test(draft.endTime)) return { error: 'incomplete' };
  const endMinute = wallClockInstant(endDay, `${draft.endTime}:00.000`);
  if (endMinute > now) return { error: 'future' };
  const to = Math.min(endMinute + 59_999, now);
  return to > from ? { from, to } : { error: 'reversed' };
}
