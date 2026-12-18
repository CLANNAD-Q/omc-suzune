import React from 'react';
import { ChevronRight, Clock } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/shared/components/ui/popover';
import { Button } from '@/shared/components/ui/button';
import { DropdownCaret } from '@/shared/components/ui/dropdown-caret';
import { Checkbox } from '@/shared/components/ui/checkbox';
import { useIsPhoneViewport } from '@/shared/hooks/useIsPhoneViewport';
import { RangeCalendar } from './RangeCalendar';
import {
  beijingDateParts,
  clampEndTime,
  draftFromWindow,
  effectiveEndDay,
  formatClockInput,
  isPickingEnd,
  monthOf,
  pickDay,
  resolveDraft,
  type CivilDay,
  type RangeDraft,
  type RangeGranularity,
} from './rangeDraft';
import './TimeRangePicker.css';

export interface TimeRangePreset {
  key: string;
  label: string;
}

export interface TimeRangePresetGroup {
  key: string;
  label?: string;
  isPaired?: boolean;
  presets: readonly TimeRangePreset[];
}

export interface TimeRangePickerProps {
  preset?: string;
  from?: number;
  to?: number | null;
  groups: readonly TimeRangePresetGroup[];
  granularity: RangeGranularity;
  maxSpanDays?: number;
  label: string;
  className?: string;
  size?: 'default' | 'sm';
  placement?: 'bottomLeft' | 'bottomRight';
  ariaLabelledBy?: string;
  onPresetChange: (preset: string) => void;
  onRangeChange: (from: number, to: number | null) => void;
  isDisabled?: boolean;
}

type PanelMode = 'quick' | 'custom';

const ERROR_TEXT: Record<string, string | undefined> = {
  reversed: '开始时间必须早于结束时间。',
  future: '时间范围不能超出当前时间。',
  too_long: '时间范围最多支持 90 天。',
};

function isMotionReduced(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.reducedMotion === 'true';
}

export const TimeRangePicker: React.FC<TimeRangePickerProps> = ({
  preset,
  from,
  to,
  groups,
  granularity,
  maxSpanDays,
  label,
  className,
  size = 'sm',
  placement = 'bottomLeft',
  ariaLabelledBy,
  onPresetChange,
  onRangeChange,
  isDisabled = false,
}) => {
  const isPhone = useIsPhoneViewport();
  const isCustom = from !== undefined;
  const [isOpen, setIsOpen] = React.useState(false);
  const [isPanelMounted, setIsPanelMounted] = React.useState(false);
  const [mode, setMode] = React.useState<PanelMode>('quick');
  const [draft, setDraft] = React.useState<RangeDraft>(() => draftFromWindow({ from, to }));
  const today: CivilDay = beijingDateParts(Date.now()).day;
  const [viewMonth, setViewMonth] = React.useState(() => monthOf(today));

  const close = React.useCallback(() => setIsOpen(false), []);

  const panelRef = React.useRef<HTMLDivElement | null>(null);
  const panelSizeBefore = React.useRef<{ width: number; height: number } | null>(null);
  const switchMode = (next: PanelMode) => {
    const panel = panelRef.current;
    panelSizeBefore.current = panel ? { width: panel.offsetWidth, height: panel.offsetHeight } : null;
    setMode(next);
  };
  React.useLayoutEffect(() => {
    const panel = panelRef.current;
    const before = panelSizeBefore.current;
    panelSizeBefore.current = null;
    if (!panel || !before || isMotionReduced()) return;
    const after = { width: panel.offsetWidth, height: panel.offsetHeight };
    if (after.width === before.width && after.height === before.height) return;
    const resize = panel.animate(
      [
        { width: `${before.width}px`, height: `${before.height}px`, overflow: 'clip' },
        { width: `${after.width}px`, height: `${after.height}px`, overflow: 'clip' },
      ],
      { duration: 260, easing: 'cubic-bezier(0.2, 0, 0, 1)' },
    );
    return () => resize.cancel();
  }, [mode, isOpen, isPhone]);

  React.useEffect(() => {
    if (!isOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [isOpen, close]);

  const open = () => {
    const nextDraft = draftFromWindow({ from, to });
    setDraft(nextDraft);
    setViewMonth(monthOf(effectiveEndDay(nextDraft) ?? today));
    setMode(isCustom ? 'custom' : 'quick');
    setIsOpen(true);
  };

  const resolved = resolveDraft(draft, granularity, Date.now(), maxSpanDays);
  const errorMessage = resolved.error ? ERROR_TEXT[resolved.error] : undefined;

  const applyDraft = () => {
    if (resolved.error || resolved.from === undefined) return;
    onRangeChange(resolved.from, resolved.to ?? null);
    close();
  };

  const updateDraft = (next: RangeDraft) => {
    setDraft(granularity === 'minute' ? clampEndTime(next, Date.now()) : next);
  };

  const endDay = effectiveEndDay(draft);
  const isEndNext = isPickingEnd(draft);

  const renderField = (edge: 'start' | 'end') => {
    const isStart = edge === 'start';
    const day = isStart ? draft.startDay : endDay;
    const isOpenEnd = !isStart && draft.isOpenEnded;
    return (
      <div className={`time-range-field${isStart !== isEndNext && !isOpenEnd ? ' is-next' : ''}`}>
        <span className="time-range-field-label">{isStart ? '开始' : '结束'}</span>
        <span className={`time-range-field-value${day === undefined && !isOpenEnd ? ' is-empty' : ''}`}>
          {isOpenEnd ? '至今' : day ?? '选择日期'}
        </span>
        {granularity === 'minute' && day !== undefined && !isOpenEnd && (
          <input
            type="text"
            inputMode="numeric"
            maxLength={5}
            placeholder="HH:mm"
            className="time-range-time"
            aria-label={isStart ? '开始时间' : '结束时间'}
            value={isStart ? draft.startTime : draft.endTime}
            onChange={(event) =>
              setDraft({ ...draft, [isStart ? 'startTime' : 'endTime']: formatClockInput(event.target.value) })
            }
          />
        )}
      </div>
    );
  };

  const presetList = (
    <div className="time-range-rail">
      <div className="time-range-presets" role="listbox" aria-label="快捷范围">
        {groups.map((group) => (
          <div key={group.key} className="time-range-group" role="group" aria-label={group.label}>
            {group.label && <div className="time-range-group-label" aria-hidden="true">{group.label}</div>}
            <div className={`time-range-group-options${group.isPaired ? ' is-paired' : ''}`}>
              {group.presets.map((option) => {
                const isSelected = !isCustom && option.key === preset;
                return (
                  <button
                    key={option.key}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    data-preset={option.key}
                    className={`time-range-option${isSelected ? ' is-active' : ''}`}
                    onClick={() => {
                      onPresetChange(option.key);
                      close();
                    }}
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>
      <button
        type="button"
        className={`time-range-option time-range-custom-toggle${isCustom ? ' is-active' : ''}`}
        aria-expanded={mode === 'custom'}
        onClick={() => switchMode(mode === 'custom' ? 'quick' : 'custom')}
      >
        自定义范围
        <ChevronRight className="size-3.5 time-range-custom-caret" aria-hidden="true" />
      </button>
    </div>
  );

  const customForm = (
    <div className="time-range-custom">
      <RangeCalendar
        draft={draft}
        today={today}
        locale="zh-CN"
        viewMonth={viewMonth}
        monthCount={isPhone ? 1 : 2}
        onViewMonthChange={setViewMonth}
        onPick={(day) => updateDraft(pickDay(draft, day))}
      />
      <div className="time-range-fields">
        {renderField('start')}
        <span className="time-range-fields-arrow" aria-hidden="true">→</span>
        {renderField('end')}
      </div>
      <p className="time-range-error" role="alert">{errorMessage ?? ''}</p>
      <div className="time-range-footer">
        <Checkbox
          className="time-range-open-end"
          checked={draft.isOpenEnded}
          onCheckedChange={(checked) => updateDraft({ ...draft, isOpenEnded: checked, endDay: undefined })}
        >
          至今
        </Checkbox>
        <span className="time-range-zone">UTC+8</span>
        <div className="time-range-actions">
          <Button size="sm" onClick={close}>取消</Button>
          <Button size="sm" variant="primary" data-testid="time-range-apply" disabled={resolved.error !== undefined} onClick={applyDraft}>
            应用
          </Button>
        </div>
      </div>
    </div>
  );

  const trigger = (
    <Button
      variant="filled"
      size={size}
      className={[
        'time-range-trigger',
        isCustom && typeof to === 'number' ? 'is-frozen' : '',
        className ?? '',
      ].filter(Boolean).join(' ')}
      icon={<Clock className="size-3.5" aria-hidden="true" />}
      disabled={isDisabled}
      data-tip="时间范围"
      aria-labelledby={ariaLabelledBy}
      aria-label={ariaLabelledBy ? undefined : '统计周期'}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
    >
      <span className="time-range-trigger-text">{label}</span>
      <DropdownCaret className="time-range-trigger-caret" />
    </Button>
  );

  return (
    <Popover
      open={isOpen}
      onOpenChange={(next) => (next ? open() : close())}
      afterOpenChange={setIsPanelMounted}
    >
      <PopoverTrigger render={trigger} />
      <PopoverContent placement={placement} className="time-range-popover p-0">
        <div ref={panelRef} className="time-range-panel" role="dialog" aria-label="时间范围" data-mode={mode}>
          {(isOpen || isPanelMounted) && presetList}
          {(isOpen || isPanelMounted) && mode === 'custom' && customForm}
        </div>
      </PopoverContent>
    </Popover>
  );
};
