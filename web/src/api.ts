export type Account = { auth_index: string; label: string; site?: string; status: string; disabled?: boolean; independent_activity?: boolean; checkin_target?: string; unavailable?: boolean; team?: boolean; frozen?: boolean; frozen_reason?: string; expired?: boolean; login_expires_at?: string; usage_key?: string; balance_snapshot?: { data: Credits; at: number }; today_usage?: TodayUsage };
export type CreditGrant = { name: string; at: string; amount: number; source?: string; expires?: string };
export type Credits = { balance: number; packages: { name: string; left: number; total: number; expires?: string }[]; grants?: CreditGrant[] | null; grants_partial?: boolean; read_at?: number; truncated?: boolean; unknown?: boolean; restricted?: boolean };
type Action = { message: string; history_warning?: string };
type Plan = { name: string; paid?: boolean };
export type Bucket = { name: string; requests: number; credits: number };
export type UsageSeriesPoint = { bucket: string; model: string; requests: number; credits: number };
export type Usage = { requests: number; credits: number; truncated?: boolean; restricted?: boolean; granularity?: 'hour' | 'day'; series?: UsageSeriesPoint[]; days: Bucket[]; models: Bucket[]; details?: { time: string; model: string; credits: number; client?: string; unknown?: boolean }[] };
export type TodayUsage = { day: string; at: number; credits: number | null; truncated?: boolean };
export type DashboardOptions = {
  auto_credits: boolean;
  auto_today_usage: boolean;
  usage_refresh_minutes: number;
  credit_cache_seconds: number;
  upstream_gap_seconds: number;
  history_days: number;
};
type Task = { code: string; title?: string; current: number; target: number; status: string; locked?: boolean; unlock_at?: string; task_type?: string; can_claim?: boolean; can_accept?: boolean; can_run?: boolean; supported?: boolean; reason?: string };
export type Schedule = {
  auto_checkin: boolean; auto_checkin_intl: boolean; checkin_by_account?: boolean;
  auto_tasks: boolean; auto_travel: boolean;
  checkin_at: string; checkin_random_minutes?: number; tasks_at: string; travel_minutes: number;
  checkin_accounts?: Record<string, boolean>; claim_accounts?: Record<string, boolean>;
  independent_accounts?: Record<string, boolean>;
};
export type ActivityEvent = { at: string; auth_index: string; kind: string; outcome?: string; message: string; auto?: boolean };
export type Persistence = { ok: boolean; error?: string; recovered?: string };
type Routes = {
  options: { options: DashboardOptions; debug: boolean; warning?: string; ledger_warning?: boolean };
  accounts: { accounts: Account[]; options?: DashboardOptions }; credits: Credits; models: { models: string[] };
  catalog: { plan?: Plan; plan_error?: string; models: { id: string; name: string; context: number; rate: number | null; tier?: string; promo?: string; paid_only?: boolean; offers?: { label: string; windows?: string[]; rate?: number }[]; reasoning?: { supportedEfforts?: string[]; defaultEffort?: string; effort?: string } }[] };
  probe: { plan: Plan };
  usage: Usage;
  'today-usage': TodayUsage;
  'usage-history': { days: Bucket[] };
  grants: { grants: CreditGrant[] | null; truncated?: boolean };
  organization: { total: number; left: number; used: number; resets_at?: string; days?: Bucket[]; usage_error?: string; usage_partial?: boolean };
  'checkin-status': { at: string; status: 'available' | 'checked' | 'closed' | 'unknown'; credit?: number; streak?: number };
  growth: { tasks: Task[]; tasks_error?: string; travel?: { state: string; daily_limit_reached?: boolean }; travel_error?: string };
  tasks: Action; checkin: Action; travel: Action; adopt: Action; 'task-sync': Action;
  export: { accounts: unknown[]; missing?: number };
  unfreeze: { unfrozen: number };
  import: { added: number; disabled: number; duplicate: number; invalid: number; failed: number };
  settings: { settings: Schedule; history: ActivityEvent[]; persistence?: Persistence; checkin_paused?: boolean };
  'settings/reset': { settings: Schedule; history: ActivityEvent[]; persistence?: Persistence; checkin_paused?: boolean };
};
type Options = { method?: 'GET' | 'POST'; days?: string; customDays?: number; startAt?: string; endAt?: string; detail?: number; body?: object; signal?: AbortSignal; endDay?: string; auto?: boolean };
// OMC rebases its plugin-owned management literal to the authenticated host mount.
const base = '/v0/management/plugins/omc-suzune/';
export const num = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 });
export const date = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' });
export const beijingDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

export class APIError extends Error {
  constructor(message: string, readonly status: number, readonly data: { missing?: number; available?: number; auto_disabled?: boolean } | null) {
    super(message);
  }
}

// Allow for the additional pacing of paginated and multi-step requests.
let extraGapMs = 0;
const callsPerRequest: Partial<Record<keyof Routes, number>> = {
  credits: 5, grants: 5, usage: 12, 'today-usage': 2, 'task-sync': 20, tasks: 4,
  organization: 13, checkin: 4, 'checkin-status': 2, travel: 5, adopt: 3, growth: 3, catalog: 2, probe: 1,
};

export async function api<K extends keyof Routes>(path: K, account?: Account | null, options: Options = {}): Promise<Routes[K]> {
  const url = new URL(base + path, location.origin);
  const headers: Record<string, string> = { Accept: 'application/json' };
  const post = options.method === 'POST';
  if (post) headers['Content-Type'] = 'application/json';
  if (account && !post) url.searchParams.set('auth_index', account.auth_index);
  if (options.days) url.searchParams.set('days', options.days);
  if (options.customDays) url.searchParams.set('custom_days', String(options.customDays));
  if (options.startAt) url.searchParams.set('start_at', options.startAt);
  if (options.endAt) url.searchParams.set('end_at', options.endAt);
  if (options.detail) url.searchParams.set('detail', String(options.detail));
  if (options.endDay) url.searchParams.set('end_day', options.endDay);
  if (options.auto) url.searchParams.set('auto', '1');
  const baseTimeout = path === 'usage' ? 50_000 : path === 'task-sync' ? 180_000 : path === 'tasks' ? 60_000 : 30_000;
  const timeout = AbortSignal.timeout(baseTimeout + extraGapMs * (callsPerRequest[path] ?? 0));
  const res = await fetch(url, {
    method: post ? 'POST' : 'GET', headers, credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    body: post ? JSON.stringify(options.body ?? { auth_index: account?.auth_index }) : undefined,
    signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
  }).catch((err: unknown) => {
    if (timeout.aborted && !options.signal?.aborted) throw new Error('请求超时，请稍后重试');
    throw err;
  });
  if (res.status === 401 || res.status === 403) throw new Error('请先登录 Oh My CPA，再从侧栏打开铃音。');
  const data = await res.json().catch(() => null);
  if (!res.ok || !data) throw new APIError(data?.error || `请求失败（HTTP ${res.status}）`, res.status, data);
  if (path === 'options' || path === 'accounts') extraGapMs = ((data.options?.upstream_gap_seconds ?? 1) - 1) * 1000;
  if (res.headers.get('X-Suzune-History') === 'not-saved' && typeof data === 'object') {
    data.history_warning = '操作已完成，但活动记录未能保存';
  }
  return data;
}

type BillingJob = () => Promise<void>;
export class SkippedRead extends Error {}
const manualReads: BillingJob[] = [];
const automaticReads: BillingJob[] = [];
let reading = false;

async function drainBilling() {
  if (reading) return;
  reading = true;
  try {
    while (manualReads.length || automaticReads.length) {
      const job = manualReads.shift() ?? automaticReads.shift();
      await job?.();
    }
  } finally {
    reading = false;
  }
}

// The plugin serializes upstream calls. Queue reads here so that an account's
// browser timeout starts when its request is sent, rather than while it waits.
export function readBilling<K extends 'credits' | 'usage' | 'today-usage'>(path: K, account: Account, options: Options & { canStart?: () => boolean } = {}) {
  const { signal } = options;
  return new Promise<Routes[K]>((resolve, reject) => {
    const abort = () => reject(signal?.reason);
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort, { once: true });
    const queue = options.auto ? automaticReads : manualReads;
    queue.push(async () => {
      try {
        signal?.throwIfAborted();
        if (options.canStart && !options.canStart()) throw new SkippedRead();
        resolve(await api(path, account, options));
      } catch (error) {
        reject(error);
      } finally {
        signal?.removeEventListener('abort', abort);
      }
    });
    void drainBilling();
  });
}
