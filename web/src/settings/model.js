// Pure settings helpers; no DOM access so they are covered by `node --test`.

/** @param {Record<string, unknown> | undefined} raw @returns {Record<string, boolean>} */
export function cleanSelectedAccounts(raw) {
  /** @type {Record<string, boolean>} */
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (key && value === true) out[key] = true;
  }
  return out;
}

export const defaultSchedule = {
  auto_checkin: false,
  auto_checkin_intl: false,
  checkin_by_account: false,
  auto_tasks: false,
  auto_travel: false,
  checkin_at: '09:05',
  checkin_random_minutes: 5,
  tasks_at: '09:10',
  travel_minutes: 30,
  checkin_accounts: /** @type {Record<string, boolean>} */ ({}),
  claim_accounts: /** @type {Record<string, boolean>} */ ({}),
  independent_accounts: /** @type {Record<string, boolean>} */ ({}),
};

/**
 * Resolves the effective per-account check-in map, migrating legacy site flags when needed.
 * @param {Partial<typeof defaultSchedule>} schedule
 * @param {Array<{ auth_index: string; site?: string; disabled?: boolean; team?: boolean }>} accounts
 * @returns {Record<string, boolean>}
 */
export function resolveCheckinAccounts(schedule, accounts) {
  if (schedule.checkin_by_account === true) {
    return cleanSelectedAccounts(schedule.checkin_accounts);
  }
  /** @type {Record<string, boolean>} */
  const out = {};
  for (const account of accounts) {
    if ((account.site !== 'workbuddy' && account.site !== 'workbuddy-ai') || account.team) continue;
    const legacySiteOn = !account.disabled && (
      (account.site === 'workbuddy' && Boolean(schedule.auto_checkin)) ||
      (account.site === 'workbuddy-ai' && schedule.auto_checkin_intl === true)
    );
    const optedIn = schedule.checkin_accounts?.[account.auth_index] === true || schedule.independent_accounts?.[account.auth_index] === true;
    if (legacySiteOn || optedIn) out[account.auth_index] = true;
  }
  return out;
}

/**
 * A legacy global growth plan only covers enabled domestic personal accounts.
 * Check-in selections never grant permission to claim a reward.
 * @param {Partial<typeof defaultSchedule>} schedule
 * @param {Array<{ auth_index: string; site?: string; disabled?: boolean; team?: boolean }>} accounts
 */
export function resolveClaimAccounts(schedule, accounts) {
  const out = cleanSelectedAccounts(schedule.claim_accounts);
  if (schedule.auto_tasks) {
    for (const account of accounts) {
      if (account.site === 'workbuddy' && !account.team && !account.disabled) out[account.auth_index] = true;
    }
  }
  return out;
}

/** @param {Record<string, boolean>} a @param {Record<string, boolean>} b */
export function sameSelection(a, b) {
  return Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(key => b[key] === a[key]);
}

/**
 * Normalises whatever the host stored into a complete, renderable schedule.
 * @param {Partial<typeof defaultSchedule> | undefined} raw
 * @returns {typeof defaultSchedule}
 */
export function applySchedule(raw) {
  const merged = { ...defaultSchedule, ...(raw ?? {}) };
  return {
    auto_checkin: Boolean(merged.auto_checkin),
    auto_checkin_intl: merged.auto_checkin_intl === true,
    checkin_by_account: merged.checkin_by_account === true,
    auto_tasks: Boolean(merged.auto_tasks),
    auto_travel: Boolean(merged.auto_travel),
    checkin_at: typeof merged.checkin_at === 'string' && merged.checkin_at ? merged.checkin_at : defaultSchedule.checkin_at,
    checkin_random_minutes: Number.isInteger(merged.checkin_random_minutes) && merged.checkin_random_minutes >= 0 && merged.checkin_random_minutes <= 180
      ? merged.checkin_random_minutes
      : defaultSchedule.checkin_random_minutes,
    tasks_at: typeof merged.tasks_at === 'string' && merged.tasks_at ? merged.tasks_at : defaultSchedule.tasks_at,
    travel_minutes: Number.isInteger(merged.travel_minutes) && merged.travel_minutes >= 5 && merged.travel_minutes <= 1440
      ? merged.travel_minutes
      : defaultSchedule.travel_minutes,
    checkin_accounts: cleanSelectedAccounts(raw?.checkin_accounts),
    claim_accounts: cleanSelectedAccounts(raw?.claim_accounts),
    independent_accounts: cleanSelectedAccounts(raw?.independent_accounts),
  };
}
