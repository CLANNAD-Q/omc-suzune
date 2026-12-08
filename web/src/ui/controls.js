let dialogSequence = 0;

const focusableSelector = 'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function actionButton(label, className) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  return button;
}

/** A themed replacement for window.confirm. */
export function confirmAction({ title, message, confirmLabel = '确认', cancelLabel = '取消', danger = false }) {
  return new Promise(resolve => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const sequence = ++dialogSequence;
    const titleId = `suzune-confirm-title-${sequence}`;
    const messageId = `suzune-confirm-message-${sequence}`;
    const layer = document.createElement('div');
    const dialog = document.createElement('div');
    const heading = document.createElement('h2');
    const body = document.createElement('p');
    const actions = document.createElement('div');
    const cancel = actionButton(cancelLabel, 'btn btn-sm');
    const confirm = actionButton(confirmLabel, danger ? 'btn btn-danger-ghost btn-sm' : 'btn btn-primary btn-sm');
    let settled = false;

    layer.className = 'confirm-layer';
    layer.dataset.slot = 'confirm-layer';
    dialog.className = 'confirm-dialog';
    dialog.dataset.slot = 'confirm-dialog';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', titleId);
    dialog.setAttribute('aria-describedby', messageId);
    heading.className = 'confirm-title';
    heading.id = titleId;
    heading.textContent = title;
    body.className = 'confirm-message';
    body.id = messageId;
    body.textContent = message;
    actions.className = 'confirm-actions';
    cancel.dataset.slot = 'confirm-cancel';
    confirm.dataset.slot = 'confirm-accept';
    actions.append(cancel, confirm);
    dialog.append(heading, body, actions);
    layer.append(dialog);

    const close = result => {
      if (settled) return;
      settled = true;
      document.removeEventListener('keydown', onKeyDown);
      layer.remove();
      document.body.classList.remove('modal-open');
      previous?.focus();
      resolve(result);
    };
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close(false);
        return;
      }
      if (event.key !== 'Tab') return;
      const focusable = [...dialog.querySelectorAll(focusableSelector)].filter(node => !node.hasAttribute('hidden'));
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    cancel.addEventListener('click', () => close(false));
    confirm.addEventListener('click', () => close(true));
    layer.addEventListener('pointerdown', event => {
      if (event.target === layer) close(false);
    });
    document.addEventListener('keydown', onKeyDown);
    document.body.classList.add('modal-open');
    document.body.append(layer);
    requestAnimationFrame(() => (danger ? cancel : confirm).focus());
  });
}

const pad = value => String(value).padStart(2, '0');

function normalizeTime(raw) {
  const match = String(raw).trim().match(/^(\d{1,2}):?(\d{1,2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

export function normalizeTimeValue(raw) {
  return normalizeTime(raw);
}

function bindTimeField(input) {
  if (input.dataset.bound === 'true') return;
  input.dataset.bound = 'true';
  let last = normalizeTime(input.value) || '09:00';
  input.value = last;
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '').slice(0, 4);
    input.value = digits.length > 2 ? `${digits.slice(0, 2)}:${digits.slice(2)}` : digits;
    const parsed = normalizeTime(input.value);
    if (parsed) last = parsed;
  });
  const commit = () => {
    const value = normalizeTime(input.value) || last;
    input.value = value;
    last = value;
  };
  input.addEventListener('blur', commit);
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    commit();
    input.blur();
  });
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function bindNumberStepper(root) {
  if (root.dataset.bound === 'true') return;
  root.dataset.bound = 'true';
  const input = root.querySelector('input');
  const decrement = root.querySelector('[data-decrement]');
  const increment = root.querySelector('[data-increment]');
  if (!input || !decrement || !increment) return;
  const min = Number(root.dataset.min ?? 0);
  const max = Number(root.dataset.max ?? Number.MAX_SAFE_INTEGER);
  const step = Number(root.dataset.step ?? 1);
  let last = clamp(Number(input.value) || min, min, max);
  const update = value => {
    last = clamp(Number.isFinite(value) ? value : last, min, max);
    input.value = String(last);
    input.setAttribute('aria-valuenow', String(last));
    decrement.disabled = last <= min;
    increment.disabled = last >= max;
  };
  input.setAttribute('role', 'spinbutton');
  input.setAttribute('aria-valuemin', String(min));
  input.setAttribute('aria-valuemax', String(max));
  update(last);
  decrement.addEventListener('click', () => update(last - step));
  increment.addEventListener('click', () => update(last + step));
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '');
    input.value = digits;
    const parsed = Number(digits);
    if (digits && Number.isInteger(parsed) && parsed >= min && parsed <= max) {
      last = parsed;
      input.setAttribute('aria-valuenow', String(parsed));
    }
  });
  input.addEventListener('blur', () => update(Number(input.value) || min));
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      update(last + step);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      update(last - step);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      update(Number(input.value) || min);
      input.blur();
    }
  });
}

function bindFilePicker(root) {
  if (root.dataset.bound === 'true') return;
  root.dataset.bound = 'true';
  const input = root.querySelector('input[type="file"]');
  const trigger = root.querySelector('[data-file-trigger]');
  const name = root.querySelector('[data-file-name]');
  if (!input || !trigger) return;
  trigger.addEventListener('click', () => input.click());
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (name) {
      name.textContent = file ? file.name : '未选择文件';
      name.classList.toggle('is-selected', Boolean(file));
    }
  });
}

export function bindControls(root = document) {
  for (const input of root.querySelectorAll('[data-time-field]')) bindTimeField(input);
  for (const stepper of root.querySelectorAll('[data-number-stepper]')) bindNumberStepper(stepper);
  for (const picker of root.querySelectorAll('[data-file-picker]')) bindFilePicker(picker);
}