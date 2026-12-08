let dialogSequence = 0;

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
    const dialog = document.createElement('dialog');
    const heading = document.createElement('h2');
    const body = document.createElement('p');
    const actions = document.createElement('div');
    const cancel = actionButton(cancelLabel, 'btn btn-sm');
    const confirm = actionButton(confirmLabel, danger ? 'btn btn-danger-ghost btn-sm' : 'btn btn-primary btn-sm');
    let settled = false;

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

    const close = result => {
      if (settled) return;
      settled = true;
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('click', onBackdrop);
      if (dialog.open) dialog.close();
      dialog.remove();
      document.body.classList.remove('modal-open');
      if (previous?.isConnected) previous.focus();
      resolve(result);
    };
    const onCancel = event => {
      event.preventDefault();
      close(false);
    };
    const onBackdrop = event => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) close(false);
    };

    cancel.addEventListener('click', () => close(false));
    confirm.addEventListener('click', () => close(true));
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('click', onBackdrop);
    document.body.classList.add('modal-open');
    document.body.append(dialog);
    dialog.showModal();
    requestAnimationFrame(() => (danger ? cancel : confirm).focus());
  });
}

const pad = value => String(value).padStart(2, '0');

function normalizeTime(raw) {
  const value = String(raw).trim();
  const match = value.match(/^(\d{1,2}):(\d{2})$/) || value.match(/^(\d{2})(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

export function normalizeTimeValue(raw) {
  return normalizeTime(raw);
}

function fieldHost(input) {
  return input.closest('.setting') ?? input;
}

function fieldError(input) {
  const host = fieldHost(input);
  let error = host.parentElement?.querySelector(`[data-field-error="${input.id}"]`);
  if (!error) {
    error = document.createElement('span');
    error.className = 'field-error';
    error.dataset.fieldError = input.id;
    error.id = `${input.id}-error`;
    error.setAttribute('role', 'alert');
    host.insertAdjacentElement('afterend', error);
  }
  return error;
}

function setFieldError(input, message) {
  const error = fieldError(input);
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', error.id);
  error.textContent = message;
  error.hidden = false;
}

function clearFieldError(input) {
  input.removeAttribute('aria-invalid');
  const host = fieldHost(input);
  const error = host.parentElement?.querySelector(`[data-field-error="${input.id}"]`);
  if (error) {
    error.hidden = true;
    error.textContent = '';
  }
  if (input.getAttribute('aria-describedby') === error?.id) input.removeAttribute('aria-describedby');
}

export function validateTimeField(input) {
  const parsed = normalizeTime(input.value);
  if (!parsed) {
    setFieldError(input, '请输入有效时间（HH:MM）');
    return null;
  }
  input.value = parsed;
  clearFieldError(input);
  return parsed;
}

function bindTimeField(input) {
  if (input.dataset.bound === 'true') return;
  input.dataset.bound = 'true';
  input.addEventListener('input', () => {
    clearFieldError(input);
    const raw = input.value.trim();
    if (/^\d{3,4}$/.test(raw)) {
      input.value = raw.length === 3 ? `${raw[0]}:${raw.slice(1)}` : `${raw.slice(0, 2)}:${raw.slice(2)}`;
    }
  });
  input.addEventListener('blur', () => validateTimeField(input));
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (validateTimeField(input)) input.blur();
  });
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function numberBounds(root) {
  return {
    min: Number(root.dataset.min ?? 0),
    max: Number(root.dataset.max ?? Number.MAX_SAFE_INTEGER),
    step: Number(root.dataset.step ?? 1),
  };
}

export function validateNumberStepper(root) {
  const input = root?.querySelector('input');
  if (!input) return null;
  const { min, max } = numberBounds(root);
  const raw = input.value.trim();
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isInteger(value) || value < min || value > max) {
    setFieldError(input, `请输入 ${min}–${max} 的整数`);
    return null;
  }
  input.value = String(value);
  input.setAttribute('aria-valuenow', String(value));
  const decrement = root.querySelector('[data-decrement]');
  const increment = root.querySelector('[data-increment]');
  if (decrement) decrement.disabled = value <= min;
  if (increment) increment.disabled = value >= max;
  clearFieldError(input);
  return value;
}

function bindNumberStepper(root) {
  if (root.dataset.bound === 'true') return;
  root.dataset.bound = 'true';
  const input = root.querySelector('input');
  const decrement = root.querySelector('[data-decrement]');
  const increment = root.querySelector('[data-increment]');
  if (!input || !decrement || !increment) return;
  const { min, max, step } = numberBounds(root);
  let last = clamp(Number(input.value) || min, min, max);
  const update = value => {
    last = clamp(Number.isFinite(value) ? value : last, min, max);
    input.value = String(last);
    input.setAttribute('aria-valuenow', String(last));
    decrement.disabled = last <= min;
    increment.disabled = last >= max;
    clearFieldError(input);
  };
  input.setAttribute('role', 'spinbutton');
  input.setAttribute('aria-valuemin', String(min));
  input.setAttribute('aria-valuemax', String(max));
  update(last);
  decrement.addEventListener('click', () => {
    const current = validateNumberStepper(root);
    update((current ?? last) - step);
  });
  increment.addEventListener('click', () => {
    const current = validateNumberStepper(root);
    update((current ?? last) + step);
  });
  input.addEventListener('input', () => {
    const digits = input.value.replace(/\D/g, '');
    input.value = digits;
    clearFieldError(input);
    const parsed = Number(digits);
    if (digits && Number.isInteger(parsed) && parsed >= min && parsed <= max) {
      last = parsed;
      input.setAttribute('aria-valuenow', String(parsed));
    }
  });
  input.addEventListener('blur', () => validateNumberStepper(root));
  input.addEventListener('keydown', event => {
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      update(last + step);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      update(last - step);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (validateNumberStepper(root) !== null) input.blur();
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
