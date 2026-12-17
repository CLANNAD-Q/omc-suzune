// Pure helpers for schedule settings and activity history.
import { cleanSelectedAccounts } from '../settings/model.js';
// No DOM access in this module so it can be unit tested with plain `node --test`.

/** @param {number} value */
const pad = value => String(value).padStart(2, '0');

/** Accepts "9:05", "0905" and "09:05"; returns "HH:MM" or null.
 * @param {string} raw @returns {string | null} */
export function normalizeTimeValue(raw) {
  const value = String(raw).trim();
  const match = value.match(/^(\d{1,2}):(\d{2})$/) || value.match(/^(\d{2})(\d{2})$/);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return `${pad(hour)}:${pad(minute)}`;
}

/** Returns the integer in range, or null when the text is not a plain integer in range.
 * @param {string} raw @param {number} min @param {number} max @returns {number | null} */
export function parseIntegerWithin(raw, min, max) {
  const text = String(raw).trim();
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isInteger(value) || value < min || value > max) return null;
  return value;
}

/** @param {{ ok: boolean; error?: string; recovered?: string } | undefined} persistence @returns {string} */
export function persistenceMessage(persistence) {
  if (!persistence) return '';
  if (!persistence.ok) return `自动活动记录无法持久化：${persistence.error || '状态目录不可写'}`;
  if (persistence.recovered) return `检测到损坏的记录文件，已重建为默认配置；旧文件保留为 ${persistence.recovered}`;
  return '';
}

/** Maps persisted activity events to table rows: [time, account, action, result].
 * @param {Array<{ at: string; auth_index: string; kind: string; message: string; auto?: boolean }> | undefined} history
 * @param {{ labelOf: (index: string) => string; kindOf: (kind: string) => string; formatTime: (at: string) => string }} options
 * @returns {string[][]} */
export function historyRows(history, { labelOf, kindOf, formatTime }) {
  return (history ?? []).map(event => [
    formatTime(event.at),
    labelOf(event.auth_index),
    `${event.auto ? '自动' : '手动'}${kindOf(event.kind)}`,
    event.message,
  ]);
}

/**
 * @param {{ checkin: boolean; checkinIntl: boolean; checkinByAccount?: boolean;
 *   checkinAccounts?: Record<string, boolean>; claimAccounts?: Record<string, boolean>;
 *   tasks: boolean; travel: boolean; checkinAt: string; checkinRandomMinutes?: number;
 *   tasksAt: string; travelMinutes: number; independentAccounts?: Record<string, boolean> }} form
 */
export function schedulePayload({ checkin, checkinIntl, checkinByAccount, checkinAccounts, claimAccounts, tasks, travel, checkinAt, checkinRandomMinutes, tasksAt, travelMinutes, independentAccounts }) {
  const checked = cleanSelectedAccounts(checkinAccounts);
  const claims = cleanSelectedAccounts(claimAccounts);
  const independent = cleanSelectedAccounts(independentAccounts);
  const base = {
    auto_checkin: checkinByAccount ? false : Boolean(checkin),
    auto_checkin_intl: checkinByAccount ? false : checkinIntl === true,
    checkin_at: checkinAt,
    auto_tasks: claimAccounts ? false : Boolean(tasks),
    tasks_at: tasksAt,
    auto_travel: Boolean(travel),
    travel_minutes: travelMinutes,
  };
  return {
    ...base,
    ...(checkinByAccount ? { checkin_by_account: true } : {}),
    ...(Object.keys(checked).length > 0 ? { checkin_accounts: checked } : {}),
    ...(Object.keys(claims).length > 0 ? { claim_accounts: claims } : {}),
    ...(Number.isInteger(checkinRandomMinutes) ? { checkin_random_minutes: checkinRandomMinutes } : {}),
    ...(Object.keys(independent).length > 0 ? { independent_accounts: independent } : {}),
  };
}
