export type Account = { auth_index: string; label: string; site?: string; status: string; disabled?: boolean; unavailable?: boolean; team?: boolean; frozen?: boolean; frozen_reason?: string };
export type Credits = { balance: number; packages: { name: string; left: number; total: number; expires?: string }[]; truncated?: boolean };
type Action = { message: string; history_warning?: string };
type Plan = { name: string };
type Bucket = { name: string; requests: number; credits: number };
type Task = { code: string; title?: string; current: number; target: number; status: string; locked?: boolean; unlock_at?: string; task_type?: string; can_claim?: boolean; can_accept?: boolean; can_run?: boolean; supported?: boolean; reason?: string };
export type Schedule = { auto_checkin: boolean; auto_tasks: boolean; auto_travel: boolean; checkin_at: string; tasks_at: string; travel_minutes: number };
export type ActivityEvent = { at: string; auth_index: string; kind: string; outcome?: string; message: string; auto?: boolean };
export type Persistence = { ok: boolean; error?: string; recovered?: string };
type Routes = {
  accounts: { accounts: Account[] }; credits: Credits; models: { models: string[] };
  catalog: { plan?: Plan; plan_error?: string; models: { id: string; name: string; context: number; rate: number | null; tier?: string; promo?: string }[] };
  probe: { plan: Plan };
  usage: { requests: number; credits: number; truncated?: boolean; days: Bucket[]; models: Bucket[]; details?: { time: string; model: string; credits: number; client?: string }[] };
  growth: { tasks: Task[]; tasks_error?: string; travel?: { state: string; daily_limit_reached?: boolean }; travel_error?: string };
  tasks: Action; checkin: Action; travel: Action; adopt: Action; 'task-sync': Action;
  export: { accounts: unknown[] };
  unfreeze: { unfrozen: number };
  import: { added: number; disabled: number; duplicate: number; invalid: number; failed: number };
  settings: { settings: Schedule; history: ActivityEvent[]; persistence?: Persistence };
  'settings/reset': { settings: Schedule; history: ActivityEvent[]; persistence?: Persistence };
};
type Options = { method?: 'GET' | 'POST'; days?: string; detail?: number; body?: object };
// OMC rebases its plugin-owned management literal to the authenticated host mount.
const base = '/v0/management/plugins/omc-suzune/';
export const num = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
export const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' });

export async function api<K extends keyof Routes>(path: K, account?: Account | null, options: Options = {}): Promise<Routes[K]> {
  const url = new URL(base + path, location.origin);
  const headers: Record<string, string> = { Accept: 'application/json' };
  const post = options.method === 'POST';
  if (post) headers['Content-Type'] = 'application/json';
  if (account && !post) url.searchParams.set('auth_index', account.auth_index);
  if (options.days) url.searchParams.set('days', options.days);
  if (options.detail) url.searchParams.set('detail', String(options.detail));
  const res = await fetch(url, {
    method: post ? 'POST' : 'GET', headers, credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    body: post ? JSON.stringify(options.body ?? { auth_index: account?.auth_index }) : undefined,
    signal: AbortSignal.timeout(path === 'usage' ? 50_000 : path === 'task-sync' ? 180_000 : path === 'tasks' ? 60_000 : 30_000),
  });
  if (res.status === 401 || res.status === 403) throw new Error('请先登录 Oh My CPA，再从侧栏打开铃音。');
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new Error(data?.error || `请求失败（HTTP ${res.status}）`);
  if (res.headers.get('X-Suzune-History') === 'not-saved' && typeof data === 'object') {
    data.history_warning = '操作已完成，但活动记录未能保存';
  }
  return data;
}
