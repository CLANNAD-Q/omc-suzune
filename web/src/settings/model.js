// Pure settings helpers; no DOM access so they are covered by `node --test`.

/** @param {Record<string, unknown> | undefined} raw @returns {Record<string, boolean>} */
export function cleanIndependentAccounts(raw) {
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
  auto_tasks: false,
  auto_travel: false,
  checkin_at: '09:05',
  tasks_at: '09:10',
  travel_minutes: 30,
  independent_accounts: /** @type {Record<string, boolean>} */ ({}),
};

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
    auto_tasks: Boolean(merged.auto_tasks),
    auto_travel: Boolean(merged.auto_travel),
    checkin_at: typeof merged.checkin_at === 'string' && merged.checkin_at ? merged.checkin_at : defaultSchedule.checkin_at,
    tasks_at: typeof merged.tasks_at === 'string' && merged.tasks_at ? merged.tasks_at : defaultSchedule.tasks_at,
    travel_minutes: Number.isInteger(merged.travel_minutes) && merged.travel_minutes >= 5 && merged.travel_minutes <= 1440
      ? merged.travel_minutes
      : defaultSchedule.travel_minutes,
    independent_accounts: cleanIndependentAccounts(raw?.independent_accounts),
  };
}
