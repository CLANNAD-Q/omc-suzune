import { useSyncExternalStore } from 'react';
import { api, date, type Account } from '../api';
import type { CreditReading } from './model';

type Snapshot = { accounts: Account[]; credits: Map<string, CreditReading>; selected: Set<string>; phase: 'loading' | 'ready' | 'error'; message: string };

export function createAccounts() {
  let data: Snapshot = { accounts: [], credits: new Map(), selected: new Set(), phase: 'loading', message: '正在读取 WorkBuddy 账号…' };
  const listeners = new Set<() => void>();
  function update(patch: Partial<Snapshot>) {
    data = { ...data, ...patch };
    listeners.forEach(listener => listener());
  }
  let inFlight: Promise<void> | undefined;
  async function refresh() {
    update({ phase: 'loading', message: '正在读取 WorkBuddy 账号…' });
    try {
      const { accounts } = await api('accounts');
      const selected = new Set([...data.selected].filter(key => accounts.some(a => a.auth_index === key)));
      update({ accounts, selected, credits: new Map() });
      const queue = accounts.filter(a => a.site && !a.team && !a.disabled);
      let cursor = 0;
      const worker = async () => {
        while (cursor < queue.length) {
          const a = queue[cursor++];
          let result: CreditReading;
          try { result = await api('credits', a); }
          catch (e) { result = { error: e instanceof Error ? e.message : '积分读取失败' }; }
          const credits = new Map(data.credits).set(a.auth_index, result);
          update({ credits, message: `正在读取积分 ${credits.size} / ${queue.length}…` });
        }
      };
      await Promise.all(Array.from({ length: Math.min(8, queue.length) }, worker));
      update({ phase: 'ready', message: `已刷新 · ${date.format(new Date())}` });
    } catch (e) {
      update({ phase: 'error', message: e instanceof Error ? e.message : '读取失败' });
    }
  }
  const snapshot = () => data;
  const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
  return {
    snapshot,
    useSnapshot: () => useSyncExternalStore(subscribe, snapshot),
    reload: () => inFlight ??= Promise.resolve().then(refresh).finally(() => { inFlight = undefined; }),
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
