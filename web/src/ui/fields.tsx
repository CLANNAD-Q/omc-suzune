import { useEffect, useRef, useState } from 'react';
import { clampWithin, parseIntegerWithin } from './state';

export function Switch({ id, checked, onChange, label, labelledBy }: {
  id: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  labelledBy?: string;
}) {
  return (
    <button
      id={id}
      className="switch"
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-labelledby={labelledBy}
      onClick={() => onChange(!checked)}
    >
      <span className="thumb" />
    </button>
  );
}

/** Text input that mirrors the legacy HH:MM behaviour: shorthand on input, normalise on commit. */
export function TimeInput({ id, label, text, invalid, onText, onCommit }: {
  id: string;
  label: string;
  text: string;
  invalid: boolean;
  onText: (text: string) => void;
  onCommit: () => boolean;
}) {
  return (
    <input
      id={id}
      className="field field-time"
      type="text"
      inputMode="numeric"
      autoComplete="off"
      maxLength={5}
      pattern="(?:[01]\d|2[0-3]):[0-5]\d"
      value={text}
      aria-label={label}
      aria-invalid={invalid ? 'true' : undefined}
      aria-describedby={invalid ? `${id}-error` : undefined}
      onChange={event => {
        const raw = event.target.value;
        if (/^\d{3,4}$/.test(raw.trim())) {
          const digits = raw.trim();
          onText(digits.length === 3 ? `${digits[0]}:${digits.slice(1)}` : `${digits.slice(0, 2)}:${digits.slice(2)}`);
        } else {
          onText(raw);
        }
      }}
      onBlur={() => { onCommit(); }}
      onKeyDown={event => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        if (onCommit()) event.currentTarget.blur();
      }}
    />
  );
}

/** Number stepper with the legacy keyboard, clamping and validation behaviour. */
export function NumberStepper({ id, label, actionLabel, min, max, step, value, invalid, onChange, onError }: {
  id: string;
  label: string;
  actionLabel: string;
  min: number;
  max: number;
  step: number;
  value: number;
  invalid: boolean;
  onChange: (value: number) => void;
  onError: (message: string | null) => void;
}) {
  const [text, setText] = useState(String(value));
  const last = useRef(value);

  useEffect(() => {
    if (value === last.current) return;
    last.current = value;
    setText(String(value));
  }, [value]);

  const apply = (next: number) => {
    const clamped = clampWithin(next, min, max);
    last.current = clamped;
    setText(String(clamped));
    onChange(clamped);
    onError(null);
  };
  const parsed = () => parseIntegerWithin(text, min, max);
  const commit = () => {
    const next = parsed();
    if (next === null) {
      onError(`请输入 ${min}–${max} 的整数`);
      return false;
    }
    apply(next);
    return true;
  };
  const stepBy = (direction: number) => apply((parsed() ?? last.current) + direction * step);

  return (
    <div className="number-stepper" data-number-stepper="" data-min={min} data-max={max} data-step={step}>
      <button type="button" data-decrement="" aria-label={`减少${actionLabel}`} disabled={value <= min} onClick={() => stepBy(-1)}>−</button>
      <input
        id={id}
        className="field-number"
        type="text"
        inputMode="numeric"
        role="spinbutton"
        value={text}
        aria-label={label}
        aria-valuemin={min}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-invalid={invalid ? 'true' : undefined}
        onChange={event => {
          const digits = event.target.value.replace(/\D/g, '');
          setText(digits);
          onError(null);
          const next = parseIntegerWithin(digits, min, max);
          if (next === null) return;
          last.current = next;
          onChange(next);
        }}
        onBlur={() => { commit(); }}
        onKeyDown={event => {
          if (event.key === 'ArrowUp') { event.preventDefault(); stepBy(1); }
          else if (event.key === 'ArrowDown') { event.preventDefault(); stepBy(-1); }
          else if (event.key === 'Enter') { event.preventDefault(); if (commit()) event.currentTarget.blur(); }
        }}
      />
      <button type="button" data-increment="" aria-label={`增加${actionLabel}`} disabled={value >= max} onClick={() => stepBy(1)}>+</button>
    </div>
  );
}
