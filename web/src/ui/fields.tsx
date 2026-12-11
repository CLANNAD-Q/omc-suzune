import { Input } from '@/shared/components/ui/input';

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
    <Input
      id={id}
      className="schedule-time"
      size="sm"
      monospace
      status={invalid ? 'error' : undefined}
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
