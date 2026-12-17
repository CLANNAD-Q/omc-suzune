import type { Account, Credits } from '../api';
import type { StatusTone } from '@/shared/components/common/StatusLabel';

export const sites = { all: '全部账号', workbuddy: '国内版', 'workbuddy-ai': '国际版' } as const;
export type SiteFilter = keyof typeof sites;
export const usagePeriods = ['7', '1', '30'] as const;
export type CreditReading = { last?: { data: Credits; at: number }; error?: string };
export const dueWindow = 7 * 24 * 60 * 60 * 1000;

export const canReadUsageHistory = (a: Account) => Boolean(a.site) && !a.disabled;
export const canReadUsage = (a: Account) => canReadUsageHistory(a) && !a.expired;
export const canReadCredits = (a: Account) => canReadUsage(a) && !a.team;
export const canRunActivity = (a: Account, kind: 'checkin' | 'growth' | 'travel' | 'adopt' | 'task-sync') =>
  (a.site === 'workbuddy' || (a.site === 'workbuddy-ai' && kind === 'checkin'))
  && (!a.disabled || (kind === 'checkin' && a.independent_activity === true))
  && !a.expired && !a.team && !a.frozen && !a.unavailable;

export function uniqueAccounts(accounts: Account[]) {
  const seen = new Set<string>();
  return accounts.filter(account => {
    const key = account.usage_key || account.auth_index;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function filterAccounts(accounts: Account[], filter: SiteFilter) {
  return accounts.filter(a => filter === 'all' || a.site === filter);
}

export function creditExpiry(credits: Credits | undefined, now: number) {
  let soon = 0;
  let next = Infinity;
  for (const pack of credits?.packages ?? []) {
    const end = pack.expires ? Date.parse(pack.expires) : NaN;
    if (pack.left <= 0 || !Number.isFinite(end) || end <= now) continue;
    if (end - now <= dueWindow) soon += pack.left;
    next = Math.min(next, end);
  }
  return { soon, next };
}

export const hasUnknownBalance = (c?: Credits) => Boolean((c?.unknown || c?.truncated) && c?.packages.length === 0);

export function creditSummary(accounts: Account[], credits: Map<string, CreditReading>, now: number) {
  const readings = uniqueAccounts(accounts.filter(canReadCredits)).map(a => credits.get(a.auth_index));
  const read = readings.flatMap(r => r?.last ? [r.last.data] : []);
  const knownRead = read.filter(c => !hasUnknownBalance(c));
  const expiry = knownRead.map(c => creditExpiry(c, now));
  const next = expiry.reduce((min, item) => Math.min(min, item.next), Infinity);
  return {
    count: knownRead.length,
    eligible: readings.length,
    stale: readings.filter(r => r?.last && r.error).length,
    balance: knownRead.reduce((sum, c) => sum + c.balance, 0),
    expiry: Number.isFinite(next) ? next : null,
    soon: expiry.reduce((sum, item) => sum + item.soon, 0),
    truncated: read.some(c => c.truncated || c.unknown),
  };
}

export function accountStatus(a: Account): [string, StatusTone] {
  if (a.disabled) return ['已停用', 'neutral'];
  if (a.expired) return ['登录过期', 'warn'];
  if (a.frozen) return ['已限制', 'warn'];
  if (a.unavailable) return ['暂不可用', 'warn'];
  return a.status === 'active' ? ['在线', 'success'] : [a.status || '未知', 'neutral'];
}
