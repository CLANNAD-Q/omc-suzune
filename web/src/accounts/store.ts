import { useSyncExternalStore } from 'react';
import { api, APIError, beijingDay, date, readBilling, type Account, type TodayUsage } from '../api';
import { canReadCredits, canReadUsage, type CreditReading } from './model';

export type TodayUsageReading = { last?: TodayUsage; error?: string; attemptedAt?: number };
type Snapshot = { accounts: Account[]; credits: Map<string, CreditReading>; usage: Map<string, TodayUsageReading>; selected: Set<string>; phase: 'loading' | 'ready' | 'error'; message: string };
const usageRefreshMs = 5 * 60_000;
export const billingKey = (account: Account) => account.usage_key || account.auth_index;

export function createAccounts() {
  let data: Snapshot = { accounts: [], credits: new Map(), usage: new Map(), selected: new Set(), phase: 'loading', message: '正在读取 WorkBuddy 账号…' };
  const listeners = new Set<() => void>();
  function update(patch: Partial<Snapshot>) {
    data = { ...data, ...patch };
    listeners.forEach(listener => listener());
  }
  let inFlight: Promise<void> | undefined;
  let queued = false;
  let queuedForce = false;
  let usageInFlight: Promise<void> | undefined;

  function refreshUsage() {
    if (usageInFlight || data.phase !== 'ready') return;
    usageInFlight = loadUsage().finally(() => { usageInFlight = undefined; });
  }

  async function loadUsage() {
    const now = Date.now();
    const today = beijingDay.format(now);
    const keys = new Set(data.accounts.filter(account => canReadUsage(account) && !account.frozen).map(billingKey));
    for (const key of keys) {
      if (data.phase !== 'ready' || beijingDay.format(Date.now()) !== today) break;
      const account = data.accounts.find(row => billingKey(row) === key && canReadUsage(row) && !row.frozen);
      if (!account) continue;
      const previous = data.usage.get(key);
      const previousAt = previous?.attemptedAt ?? previous?.last?.at ?? 0;
      if (beijingDay.format(previousAt) === today && now - previousAt < usageRefreshMs) continue;
      let reading: TodayUsageReading;
      let restricted = false;
      try {
        const usage = await readBilling('today-usage', account);
        if (usage.day !== beijingDay.format(Date.now())) continue;
        reading = { last: usage, attemptedAt: Date.now() };
      } catch (e) {
        const error = e instanceof Error ? e.message : '用量读取失败';
        reading = { last: previous?.last, error, attemptedAt: Date.now() };
        restricted = e instanceof APIError && e.status === 409 && error.includes('限制');
      }
      if (!data.accounts.some(row => billingKey(row) === key)) continue;
      const usage = new Map(data.usage).set(key, reading);
      const accounts = restricted ? data.accounts.map(row => billingKey(row) === key
        ? { ...row, frozen: true, frozen_reason: row.frozen_reason || reading.error }
        : row) : data.accounts;
      update({ usage, accounts });
    }
  }

  async function refresh(forceCredits: boolean) {
    update({ phase: 'loading', message: '正在读取 WorkBuddy 账号…' });
    try {
      const { accounts } = await api('accounts');
      const liveKeys = new Set(accounts.map(a => a.auth_index));
      const selected = new Set([...data.selected].filter(key => liveKeys.has(key)));
      const retained = new Map([...data.credits].filter(([key]) => liveKeys.has(key)));
      const usageKeys = new Set(accounts.map(billingKey));
      const usage = new Map([...data.usage].filter(([key]) => usageKeys.has(key)));
      for (const account of accounts) {
        const snapshot = account.balance_snapshot;
        const previous = retained.get(account.auth_index);
        if (snapshot && snapshot.at > (previous?.last?.at ?? 0)) {
          retained.set(account.auth_index, { last: snapshot });
        }
        const meter = account.today_usage;
        const key = billingKey(account);
        if (meter && meter.at > (usage.get(key)?.last?.at ?? 0)) {
          usage.set(key, { last: meter });
        }
      }
      update({ accounts, selected, credits: retained, usage });
      if (queued) return;
      const groups = new Map<string, Account[]>();
      for (const a of accounts.filter(a => canReadCredits(a) && !a.frozen)) {
        const key = billingKey(a);
        const list = groups.get(key);
        if (list) list.push(a);
        else groups.set(key, [a]);
      }
      const now = Date.now();
      const queue = [...groups.values()].filter(members => {
        if (forceCredits) return true;
        return members.some(a => {
          const previous = retained.get(a.auth_index);
          return !previous?.last || previous.error || now - previous.last.at >= 60_000;
        });
      });
      let attempted = 0;
      let failed = 0;
      let frozenChanged = false;
      for (const members of queue) {
        if (queued) return;
        const primary = members[0];
        update({ message: `正在读取积分 ${++attempted} / ${queue.length}…` });
        let result: CreditReading;
        let restricted = false;
        try {
          const credits = await readBilling('credits', primary);
          result = { last: { data: credits, at: Date.now() } };
          restricted = credits.restricted === true;
        }
        catch (e) {
          failed++;
          const errorMessage = e instanceof Error ? e.message : '积分读取失败';
          const last = members.map(a => retained.get(a.auth_index)?.last).find(Boolean);
          result = { last, error: errorMessage };
          restricted = e instanceof APIError && e.status === 409 && errorMessage.includes('限制');
        }
        const nextCredits = new Map(data.credits);
        for (const member of members) nextCredits.set(member.auth_index, result);
        if (restricted) {
          frozenChanged = true;
          const affected = new Set(members.map(member => member.auth_index));
          update({
            credits: nextCredits,
            accounts: data.accounts.map(account => affected.has(account.auth_index)
              ? { ...account, frozen: true, frozen_reason: account.frozen_reason || result.error }
              : account),
          });
        } else {
          update({ credits: nextCredits });
        }
      }
      if (queued) return;
      if (frozenChanged) {
        try {
          const fresh = await api('accounts');
          if (!queued) update({ accounts: fresh.accounts });
        } catch { /* Keep the optimistic frozen flag already set above. */ }
      }
      const message = failed
        ? `积分刷新完成 · 成功 ${attempted - failed} · 失败 ${failed}`
        : attempted ? `已刷新 · ${date.format(new Date())}` : '账号已更新';
      update({ phase: 'ready', message });
    } catch (e) {
      if (queued) return;
      update({ phase: 'error', message: e instanceof Error ? e.message : '读取失败' });
    }
  }
  async function runRefresh(initialForce: boolean) {
    let force = initialForce;
    for (;;) {
      queued = false;
      queuedForce = false;
      await refresh(force);
      if (!queued) {
        refreshUsage();
        return;
      }
      force = queuedForce;
    }
  }
  const snapshot = () => data;
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  return {
    snapshot,
    refreshUsage,
    recordTodayUsage: (account: Account, day: string, credits: number | null, truncated?: boolean) => {
      const now = Date.now();
      if (day !== beijingDay.format(now)) return;
      const key = billingKey(account);
      if (!data.accounts.some(row => billingKey(row) === key)) return;
      const usage = new Map(data.usage).set(key, { last: { day, at: now, credits, truncated }, attemptedAt: now });
      update({ usage });
    },
    useSnapshot: () => useSyncExternalStore(subscribe, snapshot),
    reload: (forceCredits = false) => {
      if (inFlight) {
        queued = true;
        queuedForce = queuedForce || forceCredits;
        return inFlight;
      }
      inFlight = Promise.resolve().then(() => runRefresh(forceCredits)).finally(() => { inFlight = undefined; });
      return inFlight;
    },
    select: (keys: string[], checked: boolean) => {
      const selected = new Set(data.selected);
      for (const key of keys) {
        if (checked) selected.add(key);
        else selected.delete(key);
      }
      update({ selected });
    },
    clear: () => update({ selected: new Set() }),
  };
}
export type Accounts = ReturnType<typeof createAccounts>;
