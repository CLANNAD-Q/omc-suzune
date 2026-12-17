import { useSyncExternalStore } from 'react';
import { api, APIError, beijingDay, date, readBilling, SkippedRead, type Account, type DashboardOptions, type TodayUsage } from '../api';
import { canReadCredits, canReadUsage, uniqueAccounts, type CreditReading } from './model';

export type TodayUsageReading = { last?: TodayUsage; error?: string; attemptedAt?: number };
type Snapshot = { accounts: Account[]; options: DashboardOptions; debug?: boolean; warning?: string; paused?: boolean; syncingFailed?: boolean; credits: Map<string, CreditReading>; usage: Map<string, TodayUsageReading>; selected: Set<string>; phase: 'loading' | 'ready' | 'error'; message: string };
const defaults: DashboardOptions = {
  auto_credits: true, auto_today_usage: true, usage_refresh_minutes: 5,
  credit_cache_seconds: 60, upstream_gap_seconds: 1, history_days: 180,
};
export const billingKey = (account: Account) => account.usage_key || account.auth_index;

export function createAccounts() {
  let data: Snapshot = { accounts: [], options: defaults, credits: new Map(), usage: new Map(), selected: new Set(), phase: 'loading', message: '正在读取 WorkBuddy 账号…' };
  const listeners = new Set<() => void>();
  function update(patch: Partial<Snapshot>) {
    data = { ...data, ...patch };
    listeners.forEach(listener => listener());
  }
  let inFlight: Promise<void> | undefined;
  let queued = false;
  let queuedForce = false;
  let usageInFlight: Promise<void> | undefined;
  let usageTimer: number | undefined;
  let syncing: Promise<DashboardOptions | undefined> | undefined;
  let revision = 0;
  let resumeCredits: (() => void) | undefined;

  function syncOptions() {
    if (syncing) return syncing;
    syncing = api('options').then(reply => {
      const options = { ...defaults, ...reply.options };
      const previous = data.options;
      const warning = [reply.warning, reply.ledger_warning && '账本读写异常，请检查状态目录及文件权限。'].filter(Boolean).join(' ');
      revision++;
      if (JSON.stringify(previous) !== JSON.stringify(options) || data.debug !== reply.debug || data.warning !== warning || data.syncingFailed) {
        update({ options, debug: reply.debug, warning, syncingFailed: false });
        resumeCredits?.();
        if (!previous.auto_credits && options.auto_credits && data.phase === 'ready') void reload();
        if (previous.auto_today_usage !== options.auto_today_usage || previous.usage_refresh_minutes !== options.usage_refresh_minutes) refreshUsage();
      }
      return options;
    }).catch(() => {
      if (!data.syncingFailed) update({ syncingFailed: true });
      return undefined;
    }).finally(() => { syncing = undefined; });
    return syncing;
  }

  function visibilityChanged() {
    if (!document.hidden) {
      void syncOptions().then(() => {
        resumeCredits?.();
        refreshUsage();
      });
    } else {
      window.clearTimeout(usageTimer);
    }
  }

  function refreshUsage() {
    window.clearTimeout(usageTimer);
    if (usageInFlight || data.phase !== 'ready' || !data.options.auto_today_usage || document.hidden || data.paused) return;
    usageInFlight = loadUsage().finally(() => {
      usageInFlight = undefined;
      if (data.phase !== 'ready' || !data.options.auto_today_usage || document.hidden || data.paused) return;
      // Wake at the earliest expiry or Beijing midnight, even for a 24-hour interval.
      const now = Date.now();
      const ttl = data.options.usage_refresh_minutes * 60_000;
      let next = Date.parse(beijingDay.format(now) + 'T00:00:00+08:00') + 86_400_000;
      for (const account of data.accounts) {
        if (!canReadUsage(account) || account.frozen) continue;
        const row = data.usage.get(billingKey(account));
        next = Math.min(next, (row?.attemptedAt ?? row?.last?.at ?? now) + ttl);
      }
      usageTimer = window.setTimeout(refreshUsage, Math.max(1000, next - now));
    });
  }

  async function loadUsage(batch?: Account[]) {
    const now = Date.now();
    const today = beijingDay.format(now);
    const targets = uniqueAccounts((batch ?? data.accounts).filter(account => canReadUsage(account) && !account.frozen));
    const canStart = () => !document.hidden && !data.paused && !queued && (batch !== undefined || data.phase === 'ready')
      && data.options.auto_today_usage && beijingDay.format(Date.now()) === today;
    for (const account of targets) {
      if (!canStart()) break;
      const key = billingKey(account);
      const previous = data.usage.get(key);
      const previousAt = previous?.attemptedAt ?? previous?.last?.at ?? 0;
      if (beijingDay.format(previousAt) === today && now - previousAt < data.options.usage_refresh_minutes * 60_000) continue;
      let reading: TodayUsageReading;
      let restricted = false;
      try {
        const usage = await readBilling('today-usage', account, { auto: true, canStart: () => canStart() && previous === data.usage.get(key) });
        if (usage.day !== beijingDay.format(Date.now())) continue;
        reading = { last: usage };
      } catch (e) {
        if (e instanceof SkippedRead) continue;
        if (e instanceof APIError && e.data?.auto_disabled) {
          update({ options: { ...data.options, auto_today_usage: false } });
          break;
        }
        const error = e instanceof Error ? e.message : '用量读取失败';
        reading = { last: previous?.last, error, attemptedAt: Date.now() };
        restricted = e instanceof APIError && e.status === 409 && error.includes('限制');
      }
      if (queued || (!batch && data.phase !== 'ready')) break;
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
      const before = revision;
      const response = await api('accounts');
      const { accounts } = response;
      const options = before === revision ? { ...defaults, ...response.options } : data.options;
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
      update({ accounts, selected, credits: retained, usage, options });
      void syncOptions();
      if (queued) return;
      if (!options.auto_credits && !forceCredits) {
        update({ phase: 'ready', message: '已关闭积分自动读取，可点「刷新总览」手动读取' });
        return;
      }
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
          return !previous?.last || previous.error || beijingDay.format(previous.last.at) !== beijingDay.format(now)
            || now - previous.last.at >= options.credit_cache_seconds * 1000;
        });
      });
      let attempted = 0;
      let failed = 0;
      let frozenChanged = false;
      let batch: Account[] = [];
      while (attempted < queue.length) {
        const members = queue[attempted];
        while (!forceCredits && !queued && data.options.auto_credits && (document.hidden || data.paused)) {
          await new Promise<void>(resolve => { resumeCredits = resolve; });
          resumeCredits = undefined;
        }
        if (queued) return;
        if (!forceCredits && !data.options.auto_credits) {
          update({ phase: 'ready', message: '积分自动读取已关闭' });
          return;
        }
        const primary = members[0];
        update({ message: `正在读取积分 ${++attempted} / ${queue.length}…` });
        let result: CreditReading;
        let restricted = false;
        try {
          const credits = await readBilling('credits', primary, {
            auto: !forceCredits,
            canStart: () => forceCredits || (!document.hidden && !data.paused && !queued && data.options.auto_credits),
          });
          result = { last: { data: credits, at: credits.read_at ?? Date.now() } };
          restricted = credits.restricted === true;
        }
        catch (e) {
          if (e instanceof SkippedRead) {
            attempted--;
            continue;
          }
          if (e instanceof APIError && e.data?.auto_disabled) {
            update({ options: { ...data.options, auto_credits: false }, phase: 'ready', message: '积分自动读取已关闭' });
            return;
          }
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
          batch.push(primary);
        }
        // Let the first cards show both counters before a large pool finishes.
        if (!forceCredits && batch.length === 10 && attempted < queue.length && data.options.auto_today_usage) {
          update({ message: `正在读取今日用量 · 已读取积分 ${attempted} / ${queue.length}` });
          await loadUsage(batch);
          batch = [];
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
  function reload(forceCredits = false) {
    if (inFlight) {
      queued = true;
      queuedForce = queuedForce || forceCredits;
      resumeCredits?.();
      return inFlight;
    }
    inFlight = Promise.resolve().then(() => runRefresh(forceCredits)).finally(() => { inFlight = undefined; });
    return inFlight;
  }
  return {
    snapshot,
    syncOptions,
    visibilityChanged,
    pause: (paused: boolean) => {
      update({ paused });
      resumeCredits?.();
      refreshUsage();
    },
    recordTodayUsage: (account: Account, day: string, credits: number | null, truncated?: boolean) => {
      const now = Date.now();
      if (day !== beijingDay.format(now)) return;
      const key = billingKey(account);
      if (!data.accounts.some(row => billingKey(row) === key)) return;
      const usage = new Map(data.usage).set(key, { last: { day, at: now, credits, truncated }, attemptedAt: now });
      update({ usage });
    },
    useSnapshot: () => useSyncExternalStore(subscribe, snapshot),
    reload,
    refreshAccounts: async (independentAccounts?: Record<string, boolean>) => {
      try {
        const fresh = await api('accounts');
        const accounts = independentAccounts
          ? fresh.accounts.map(account => {
              const independent = independentAccounts[account.auth_index] === true;
              return { ...account, independent_activity: independent || undefined };
            })
          : fresh.accounts;
        update({ accounts });
      } catch { /* Keep current account list if background refresh fails. */ }
    },
    setIndependentAccounts: (independentAccounts: Record<string, boolean>) => {
      let changed = false;
      const accounts = data.accounts.map(account => {
        const next = independentAccounts[account.auth_index] === true;
        if (Boolean(account.independent_activity) === next) return account;
        changed = true;
        return { ...account, independent_activity: next || undefined };
      });
      if (changed) update({ accounts });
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
