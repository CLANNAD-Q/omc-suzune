// Pure pool-panel helpers; no DOM access so they are covered by `node --test`.

/**
 * Accounts a batch action may touch: selected, enabled, with a known site.
 * Probe and personal check-in cover both sites; growth is domestic only.
 * @param {import('../api').Account[]} accounts
 * @param {Set<string>} selected
 * @param {string} path
 * @returns {import('../api').Account[]}
 */
export function batchTargets(accounts, selected, path) {
  const probe = path === 'probe';
  return accounts.filter(account => selected.has(account.auth_index)
    && !account.disabled
    && !account.expired
    && Boolean(account.site)
    && (probe || (!account.frozen && !account.unavailable && !account.team
      && (account.site === 'workbuddy' || (path === 'checkin' && account.site === 'workbuddy-ai')))));
}

/** @param {string} label @param {number} done @param {number} total */
export function batchProgress(label, done, total) {
  return `${label} ${done} / ${total}…`;
}

/**
 * @param {{ message?: string; plan?: { name?: string }; history_warning?: string } | undefined} reply
 */
export function batchMessage(reply) {
  const message = reply?.message || (reply?.plan?.name ? `登录有效 · ${reply.plan.name}` : '登录有效');
  return reply?.history_warning ? `${message}（${reply.history_warning}）` : message;
}

/** @param {{ added?: number; disabled?: number; duplicate?: number; invalid?: number; failed?: number }} summary */
export function importSummary({ added = 0, disabled = 0, duplicate = 0, invalid = 0, failed = 0 }) {
  return `新增 ${added}（停用 ${disabled}）· 重复 ${duplicate} · 无效 ${invalid} · 失败 ${failed}`;
}

/** @param {unknown} data @param {boolean} enable */
export function planImport(data, enable) {
  const maxBytes = 512 * 1024;
  const maxAccounts = 100;
  const encoder = new TextEncoder();
  /** @param {unknown} value */
  const size = value => encoder.encode(JSON.stringify(value)).length;
  const rows = Array.isArray(data) ? data
    : data && typeof data === 'object' && 'accounts' in data && Array.isArray(data.accounts) ? data.accounts
      : null;
  if (!rows) {
    const body = { data, enable };
    if (size(body) > maxBytes) throw new Error('非列表格式的账号备份不能超过 512 KiB');
    return [body];
  }
  if (!rows.length) throw new Error('文件没有可导入的账号');

  /** @type {{ data: unknown[]; enable: boolean }[]} */
  const batches = [];
  const envelopeBytes = size({ data: [], enable });
  /** @type {unknown[]} */
  let batch = [];
  let bytes = envelopeBytes;
  for (const row of rows) {
    const rowBytes = size(row);
    if (envelopeBytes + rowBytes > maxBytes) throw new Error('文件中有一条账号记录超过导入大小限制');
    if (batch.length === maxAccounts || (batch.length > 0 && bytes + 1 + rowBytes > maxBytes)) {
      batches.push({ data: batch, enable });
      batch = [];
      bytes = envelopeBytes;
    }
    bytes += rowBytes + (batch.length ? 1 : 0);
    batch.push(row);
  }
  batches.push({ data: batch, enable });
  return batches;
}
