// Pure pool-panel helpers; no DOM access so they are covered by `node --test`.

/**
 * Accounts a batch action may touch: selected, enabled, with a known site.
 * Only probe covers international accounts; other actions are CN personal only.
 * @param {import('../api').Account[]} accounts
 * @param {Set<string>} selected
 * @param {string} path
 * @returns {import('../api').Account[]}
 */
export function batchTargets(accounts, selected, path) {
  const probe = path === 'probe';
  return accounts.filter(account => selected.has(account.auth_index)
    && !account.disabled
    && Boolean(account.site)
    && (probe || (!account.frozen && account.site === 'workbuddy' && !account.team)));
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
