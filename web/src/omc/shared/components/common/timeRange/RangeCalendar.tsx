import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import {
  buildMonthGrid,
  firstWeekdayOf,
  isPickingEnd,
  monthOf,
  shiftDay,
  shiftMonth,
  type CivilDay,
  type RangeDraft,
} from './rangeDraft';

const REFERENCE_SUNDAY = '2023-01-01';
const DAYS_PER_WEEK = 7;

const KEY_STEPS: Record<string, number> = {
  ArrowLeft: -1,
  ArrowRight: 1,
  ArrowUp: -DAYS_PER_WEEK,
  ArrowDown: DAYS_PER_WEEK,
};

function formatCalendarDay(day: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' }).format(new Date(`${day}T00:00:00Z`));
}

interface RangeCalendarProps {
  draft: RangeDraft;
  today: CivilDay;
  locale: string;
  viewMonth: string;
  monthCount: 1 | 2;
  onViewMonthChange: (month: string) => void;
  onPick: (day: CivilDay) => void;
}

export const RangeCalendar: React.FC<RangeCalendarProps> = ({
  draft,
  today,
  locale,
  viewMonth,
  monthCount,
  onViewMonthChange,
  onPick,
}) => {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const [hoverDay, setHoverDay] = React.useState<CivilDay>();
  const [focusDay, setFocusDay] = React.useState<CivilDay>();
  const shouldMoveFocus = React.useRef(false);

  const firstWeekday = React.useMemo(() => firstWeekdayOf(locale), [locale]);
  const months = monthCount === 2 ? [shiftMonth(viewMonth, -1), viewMonth] : [viewMonth];
  const currentMonth = monthOf(today);

  const previewDay = isPickingEnd(draft) ? hoverDay : undefined;
  const otherEnd = draft.isOpenEnded ? today : draft.endDay ?? previewDay ?? draft.startDay;
  const rangeStart = draft.startDay !== undefined && otherEnd !== undefined && otherEnd < draft.startDay ? otherEnd : draft.startDay;
  const rangeEnd = draft.startDay !== undefined && otherEnd !== undefined && otherEnd < draft.startDay ? draft.startDay : otherEnd;

  const isVisible = (day: CivilDay | undefined): day is CivilDay => day !== undefined && months.includes(monthOf(day));
  const tabDay = [focusDay, draft.startDay, today].find(isVisible) ?? `${viewMonth}-01`;

  React.useEffect(() => {
    if (!shouldMoveFocus.current || focusDay === undefined) return;
    shouldMoveFocus.current = false;
    containerRef.current?.querySelector<HTMLButtonElement>(`[data-day="${focusDay}"]`)?.focus();
  }, [focusDay, viewMonth]);

  const moveFocus = (target: CivilDay) => {
    const day = target > today ? today : target;
    const month = monthOf(day);
    if (month > viewMonth) onViewMonthChange(month);
    else if (month < months[0]) onViewMonthChange(monthCount === 2 ? shiftMonth(month, 1) : month);
    shouldMoveFocus.current = true;
    setFocusDay(day);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const day = (event.target as HTMLElement).dataset.day;
    if (day === undefined) return;
    if (event.key in KEY_STEPS) {
      event.preventDefault();
      moveFocus(shiftDay(day, KEY_STEPS[event.key]));
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      event.preventDefault();
      const month = shiftMonth(monthOf(day), event.key === 'PageUp' ? -1 : 1);
      const lastDay = shiftDay(`${shiftMonth(month, 1)}-01`, -1);
      const sameDay = `${month}-${day.slice(8)}`;
      moveFocus(sameDay > lastDay ? lastDay : sameDay);
    }
  };

  return (
    <div
      ref={containerRef}
      className="time-range-calendar"
      onKeyDown={handleKeyDown}
      onMouseLeave={() => setHoverDay(undefined)}
    >
      {months.map((month, monthIndex) => (
        <div key={month} className="time-range-month" role="group" aria-label={formatCalendarDay(`${month}-01`, locale, { year: 'numeric', month: 'long' })}>
          <div className="time-range-month-head">
            {monthIndex === 0 ? (
              <button
                type="button"
                className="time-range-month-step"
                aria-label="上个月"
                onClick={() => onViewMonthChange(shiftMonth(viewMonth, -1))}
              >
                <ChevronLeft className="size-3.5" aria-hidden="true" />
              </button>
            ) : <span className="time-range-month-step is-spacer" />}
            <span className="time-range-month-title" aria-live="polite">
              {formatCalendarDay(`${month}-01`, locale, { year: 'numeric', month: 'long' })}
            </span>
            {monthIndex === months.length - 1 ? (
              <button
                type="button"
                className="time-range-month-step"
                aria-label="下个月"
                disabled={viewMonth >= currentMonth}
                onClick={() => onViewMonthChange(shiftMonth(viewMonth, 1))}
              >
                <ChevronRight className="size-3.5" aria-hidden="true" />
              </button>
            ) : <span className="time-range-month-step is-spacer" />}
          </div>
          <div className="time-range-weekdays" aria-hidden="true">
            {Array.from({ length: DAYS_PER_WEEK }, (_, weekday) => (
              <span key={weekday}>
                {formatCalendarDay(shiftDay(REFERENCE_SUNDAY, firstWeekday + weekday), locale, { weekday: 'short' })}
              </span>
            ))}
          </div>
          <div className="time-range-days">
            {buildMonthGrid(month, firstWeekday).map((day) => {
              if (monthOf(day) !== month) return <span key={day} className="time-range-day-gap" />;
              const isEdgeStart = day === rangeStart;
              const isEdgeEnd = day === rangeEnd;
              const isInRange = rangeStart !== undefined && rangeEnd !== undefined && day >= rangeStart && day <= rangeEnd;
              const classes = [
                'time-range-day',
                day === today && 'is-today',
                isInRange && 'is-in-range',
                isEdgeStart && 'is-range-start',
                isEdgeEnd && 'is-range-end',
                (day === draft.startDay || day === draft.endDay) && 'is-picked',
              ].filter(Boolean).join(' ');
              return (
                <button
                  key={day}
                  type="button"
                  className={classes}
                  data-day={day}
                  tabIndex={day === tabDay ? 0 : -1}
                  disabled={day > today}
                  aria-label={formatCalendarDay(day, locale, { dateStyle: 'full' })}
                  aria-pressed={day === draft.startDay || day === draft.endDay}
                  aria-current={day === today ? 'date' : undefined}
                  onPointerEnter={(event) => { if (event.pointerType !== 'touch') setHoverDay(day); }}
                  onFocus={() => setHoverDay(day)}
                  onClick={() => {
                    setFocusDay(day);
                    onPick(day);
                  }}
                >
                  {Number(day.slice(8))}
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
};
