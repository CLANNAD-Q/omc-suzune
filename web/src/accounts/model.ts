import type { Account, Credits } from '../api';
import type { StatusTone } from '@/shared/components/common/StatusLabel';

export const sites = { all: '全部账号', workbuddy: '国内版', 'workbuddy-ai': '国际版' } as const;
export type SiteFilter = keyof typeof sites;
export type CreditReading = Credits | { error: string };

export function filterAccounts(accounts: Account[], filter: SiteFilter) {
  return accounts.filter(a => filter === 'all' || a.site === filter);
}

export function creditSummary(accounts: Account[], credits: Map<string, CreditReading>) {
  const read = accounts.map(a => credits.get(a.auth_index)).filter((c): c is Credits => !!c && !('error' in c));
  const expiries = read.flatMap(c => c.packages.map(p => p.expires ? Date.parse(p.expires) : NaN)).filter(Number.isFinite);
  return {
    count: read.length,
    balance: read.reduce((sum, c) => sum + c.balance, 0),
    expiry: expiries.length ? Math.min(...expiries) : null,
    truncated: read.some(c => c.truncated),
  };
}

export function accountStatus(a: Account): [string, StatusTone] {
  if (a.disabled) return ['已停用', 'neutral'];
  if (a.unavailable) return ['暂不可用', 'warn'];
  return a.status === 'active' ? ['在线', 'success'] : [a.status || '未知', 'neutral'];
}
