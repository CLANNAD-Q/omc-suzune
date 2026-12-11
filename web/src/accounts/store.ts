import { useSyncExternalStore } from 'react';
import { api, date, readBilling, type Account } from '../api';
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
  async function refresh(forceCredits: boolean) {
    update({ phase: 'loading', message: '正在读取 WorkBuddy 账号…' });
    try {
      const { accounts } = await api('accounts');
      const liveKeys = new Set(accounts.map(a => a.auth_index));
      const selected = new Set([...data.selected].filter(key => liveKeys.has(key)));
      const retained = new Map([...data.credits].filter(([key]) => liveKeys.has(key)));
      update({ accounts, selected, credits: retained });
      const candidates = accounts.filter(canReadCredits);
      const now = Date.now();
      const queue = candidates.filter(a => {
        const previous = retained.get(a.auth_index);
        return forceCredits || !previous?.last || previous.error || now - previous.last.at >= 60_000;
      });
      let attempted = 0;
      let failed = 0;
      for (const a of queue) {
        update({ message: `正在读取积分 ${++attempted} / ${queue.length}…` });
        let result: CreditReading;
        try { result = { last: { data: await readBilling('credits', a), at: Date.now() } }; }
        catch (e) {
          failed++;
          result = { last: retained.get(a.auth_index)?.last, error: e instanceof Error ? e.message : '积分读取失败' };
        }
        update({ credits: new Map(data.credits).set(a.auth_index, result) });
      }
      const message = failed
        ? `积分刷新完成 · 成功 ${attempted - failed} · 失败 ${failed}`
        : attempted ? `已刷新 · ${date.format(new Date())}` : '账号已更新';
      update({ phase: 'ready', message });
    } catch (e) {
      update({ phase: 'error', message: e instanceof Error ? e.message : '读取失败' });
    }
  }
  const snapshot = () => data;
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  return {
    snapshot,
    useSnapshot: () => useSyncExternalStore(subscribe, snapshot),
    reload: (forceCredits = false) => inFlight ??= Promise.resolve().then(() => refresh(forceCredits)).finally(() => { inFlight = undefined; }),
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
