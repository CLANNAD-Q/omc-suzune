import { useSyncExternalStore } from 'react';
import { api, APIError, date, readBilling, type Account } from '../api';
import { canReadCredits, type CreditReading } from './model';

type Snapshot = { accounts: Account[]; credits: Map<string, CreditReading>; selected: Set<string>; phase: 'loading' | 'ready' | 'error'; message: string };

export function createAccounts() {
  let data: Snapshot = { accounts: [], credits: new Map(), selected: new Set(), phase: 'loading', message: '正在读取 WorkBuddy 账号…' };
  const listeners = new Set<() => void>();
  function update(patch: Partial<Snapshot>) {
    data = { ...data, ...patch };
    listeners.forEach(listener => listener());
  }
  let inFlight: Promise<void> | undefined;
  let queued = false;
  let queuedForce = false;
  async function refresh(forceCredits: boolean) {
    update({ phase: 'loading', message: '正在读取 WorkBuddy 账号…' });
    try {
      const { accounts } = await api('accounts');
      const liveKeys = new Set(accounts.map(a => a.auth_index));
      const selected = new Set([...data.selected].filter(key => liveKeys.has(key)));
      const retained = new Map([...data.credits].filter(([key]) => liveKeys.has(key)));
      update({ accounts, selected, credits: retained });
      if (queued) return;
      const groups = new Map<string, Account[]>();
      for (const a of accounts.filter(canReadCredits)) {
        const key = a.usage_key || a.auth_index;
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
        try { result = { last: { data: await readBilling('credits', primary), at: Date.now() } }; }
        catch (e) {
          failed++;
          const errorMessage = e instanceof Error ? e.message : '积分读取失败';
          const last = members.map(a => retained.get(a.auth_index)?.last).find(Boolean);
          result = { last, error: errorMessage };
          if (e instanceof APIError && e.status === 409 && errorMessage.includes('限制')) {
            frozenChanged = true;
            const affected = new Set(members.map(member => member.auth_index));
            update({
              accounts: data.accounts.map(account => affected.has(account.auth_index)
                ? { ...account, frozen: true, frozen_reason: account.frozen_reason || errorMessage }
                : account),
            });
          }
        }
        const nextCredits = new Map(data.credits);
        for (const member of members) nextCredits.set(member.auth_index, result);
        update({ credits: nextCredits });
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
      if (!queued) return;
      force = queuedForce;
    }
  }
  const snapshot = () => data;
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  return {
    snapshot,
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
