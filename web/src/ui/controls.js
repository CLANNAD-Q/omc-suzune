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
