// Local UI preview with synthetic data; never connects to CPA or WorkBuddy.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

export const mount = '/api/v1/plugin-host';
export const resRoot = mount + '/v0/resource/plugins/omc-suzune/';
const apiRoot = mount + '/v0/management/plugins/omc-suzune/';
const assets = new Map([
  ['ui', ['index.html', 'text/html']], ['style.css', ['style.css', 'text/css']], ['app.js', ['app.js', 'text/javascript']],
  ['mark.svg', ['mark.svg', 'image/svg+xml']], ['workbuddy.svg', ['workbuddy.svg', 'image/svg+xml']],
]);
const accounts = [
  { auth_index: 'example-1', label: '示例国内账号', status: 'active', site: 'workbuddy' },
  { auth_index: 'example-2', label: '示例国际账号', status: 'active', site: 'workbuddy-ai' },
];
const defaultSettings = { auto_checkin: false, auto_checkin_intl: false, auto_tasks: false, auto_travel: false, checkin_at: '09:05', checkin_random_minutes: 5, tasks_at: '09:10', travel_minutes: 30 };
const fixtures = new Map([
  ['accounts', { accounts }],
  ['credits', { balance: 39.75, packages: [
    { name: '示例积分包', total: 10, left: 10, expires: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() },
    { name: '示例积分包', total: 40, left: 29.75, expires: '2030-01-01T00:00:00Z' },
  ] }],
  ['models', { models: ['model-example'] }],
  ['catalog', { plan: { name: 'Example' }, models: [{ id: 'model-example', name: '示例模型', context: 16384, rate: 0.25 }] }],
  ['probe', { plan: { name: 'Example' } }],
  ['settings', { settings: defaultSettings, history: [], persistence: { ok: false, error: '状态目录不可写' } }],
  ['usage', { requests: 3, credits: 2, granularity: 'day', days: [{ name: '2026-12-08', requests: 3, credits: 2 }], models: [{ name: 'model-example', requests: 3, credits: 2 }], series: [{ bucket: '2026-12-08', model: 'model-example', requests: 3, credits: 2 }] }],
  ['growth', { tasks: [{ code: 'example-task', status: 'accepted', current: 3, target: 3, can_claim: true }], travel: { state: 'traveling' } }],
]);
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'";

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  if (!raw) return {};
  return JSON.parse(raw);
}

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
}

export function createPreview({ demo = false, options, now = Date.now() } = {}) {
  const requests = [];
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(now);
  const day = offset => new Date(Date.parse(today) - offset * 86_400_000).toISOString().slice(0, 10);
  const at = new Date(now).toISOString();
  const usageAt = now;
  const usageByAccount = new Map([['example-1', 18.4], ['example-2', 0], ['example-org', 21.75]]);
  const grants = [
    { name: '每日奖励', at, amount: 10, source: '每日签到', expires: new Date(now + 86_400_000).toISOString() },
    { name: '成长积分', at: day(1) + 'T02:00:00Z', amount: 25, source: '成长奖励' },
  ];
  const currentHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Shanghai', hour: '2-digit', hourCycle: 'h23' }).format(usageAt));
  const demoRows = [
    ['example-1', 0, 1, 'gpt-6.2-sol', 2, 65],
    ['example-1', 0, 4, 'gpt-6.2-sol', 18, 1675],
    ['example-1', 0, 4, 'gpt-6.3-astra', 2, 100],
    ['example-org', 0, 3, 'gpt-6.2-sol', 1, 50],
    ['example-org', 0, 4, 'gpt-6.2-sol', 25, 1830],
    ['example-org', 0, 4, 'gpt-6.3-astra', 1, 110],
    ['example-org', 0, 5, 'deepseek-v4.1-flash', 3, 115],
    ['example-org', 0, 9, 'gpt-6.2-astra', 2, 70],
    ['example-1', 1, 11, 'deepseek-v4.1-flash', 14, 940],
    ['example-1', 1, 11, 'gpt-6.2-sol', 9, 700],
    ['example-2', 1, 6, 'deepseek-v4.1-flash', 8, 310],
    ['example-org', 1, 10, 'gpt-6.3-astra', 38, 2970],
    ['example-1', 2, 16, 'deepseek-v4.1-flash', 18, 1230],
    ['example-org', 3, 18, 'gpt-6.2-astra', 12, 880],
  ].map(([account, offset, hour, model, requests, cents]) => ({
    account, offset, date: day(offset), hour: offset === 0 ? Math.min(hour, currentHour) : hour, model, requests, cents,
  }));
  function demoUsage(account, days, endDay, archived = false, startAt = '', endAt = '') {
    const startMs = startAt ? Date.parse(startAt.slice(0, 10) + 'T00:00:00Z') : Date.parse(endDay + 'T00:00:00Z') - (days - 1) * 86_400_000;
    const endMs = endAt ? Date.parse(endAt.slice(0, 10) + 'T00:00:00Z') : Date.parse(endDay + 'T00:00:00Z');
    const spanDays = Math.max(1, Math.floor((endMs - startMs) / 86_400_000) + 1);
    const hourly = (startAt && endAt ? startAt.slice(0, 10) === endAt.slice(0, 10) : spanDays === 1) && !archived;
    const dates = new Map();
    const models = new Map();
    const series = new Map();
    const total = { requests: 0, cents: 0 };
    const add = (groups, key, row) => {
      const sum = groups.get(key) ?? { requests: 0, cents: 0 };
      sum.requests += row.requests;
      sum.cents += row.cents;
      groups.set(key, sum);
    };
    const startStamp = startAt ? startAt.replace('T', ' ').slice(0, 16) : '';
    const endStamp = endAt ? endAt.replace('T', ' ').slice(0, 16) : '';
    for (const row of demoRows) {
      if (row.account !== account) continue;
      const rowMs = Date.parse(row.date + 'T00:00:00Z');
      if (rowMs < startMs || rowMs > endMs) continue;
      const rowStamp = `${row.date} ${String(row.hour).padStart(2, '0')}:00`;
      if (startStamp && rowStamp < startStamp) continue;
      if (endStamp && rowStamp > endStamp) continue;
      const bucket = hourly ? String(row.hour).padStart(2, '0') + ':00' : row.date;
      total.requests += row.requests;
      total.cents += row.cents;
      add(dates, row.date, row);
      add(models, row.model, row);
      add(series, bucket + '|' + row.model, row);
    }
    const meter = ({ requests, cents }) => ({ requests, credits: cents / 100 });
    const buckets = groups => [...groups].sort(([first], [second]) => first.localeCompare(second))
      .map(([name, sum]) => ({ name, ...meter(sum) }));
    return {
      ...meter(total), granularity: hourly ? 'hour' : 'day', days: buckets(dates), models: buckets(models),
      series: buckets(series).map(({ name, ...sum }) => {
        const [bucket, model] = name.split('|');
        return { bucket, model, ...sum };
      }),
    };
  }
  const scheduledCheckin = Date.parse(today + 'T' + defaultSettings.checkin_at + ':00+08:00');
  const demoCheckinAt = new Date(Math.min(usageAt, scheduledCheckin)).toISOString();
  const demoCredits = { ...fixtures.get('credits'), grants };
  const demoAccounts = [
    ...accounts.map(account => ({ ...account, balance_snapshot: { data: demoCredits, at: now - 180_000 } })),
    { auth_index: 'example-org', label: '示例企业账号', status: 'active', site: 'workbuddy', team: true },
  ];
  const listedAccounts = demo ? demoAccounts : accounts;
  const demoRoutes = new Map([
    ['accounts', { accounts: listedAccounts }],
    ['credits', demoCredits],
    ['grants', { grants }],
    ['organization', { total: 2000, used: 487.5, left: 1512.5, resets_at: '2030-01-01T00:00:00Z', days: demoUsage('example-org', 7, today).days }],
    ['checkin-status', { status: 'checked', credit: 10, streak: 6, at: demoCheckinAt }],
    ['catalog', { plan: { name: 'Free', paid: false }, models: [
      { id: 'model-example', name: '示例模型', context: 128000, rate: 1, reasoning: { supportedEfforts: ['low', 'high'], defaultEffort: 'high' }, offers: [{ label: '限时优惠', rate: 0, windows: ['23:00–08:00'] }] },
      { id: 'model-pro', name: '示例订阅模型', context: 256000, rate: 1.5, tier: 'Pro Only', paid_only: true },
    ] }],
    ['settings', { settings: { ...defaultSettings, auto_checkin: true }, history: [
      { at: demoCheckinAt, auth_index: 'example-1', kind: 'checkin', outcome: 'done', message: '今日已签到', auto: scheduledCheckin <= usageAt },
    ], persistence: { ok: true } }],
  ]);
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.method === 'GET' && (path === '/' || path === '/fixture-shell')) {
      // Same-origin nested frames match the OMC console → shell → plugin layout.
      if (path === '/fixture-shell') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><html data-theme="dark" lang="zh-CN"><meta charset="utf-8"><style>body{margin:0}iframe{width:100%;height:100dvh;border:0;display:block}</style><iframe title="铃音插件" src="${resRoot}ui"></iframe></html>`);
      } else {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html><html data-theme-mode="dark" lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>铃音 · 宿主主题预览</title><link rel="icon" href="${resRoot}mark.svg"><link rel="stylesheet" href="${resRoot}style.css"><style>body{display:grid;grid-template-rows:auto minmax(0,1fr);height:100dvh;margin:0}.fixture-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:8px 16px;border-bottom:1px solid var(--border)}iframe{width:100%;height:100%;border:0}</style><div class="fixture-toolbar"><strong>宿主主题预览 · 合成数据</strong><button class="btn btn-sm" type="button" onclick="document.documentElement.dataset.themeMode='light'">浅色</button><button class="btn btn-sm" type="button" onclick="document.documentElement.dataset.themeMode='dark'">深色</button><a href="${resRoot}ui">单独打开</a></div><iframe title="模拟宿主面板" src="/fixture-shell"></iframe></html>`);
      }
      return;
    }
    const asset = path.startsWith(resRoot) && assets.get(path.slice(resRoot.length));
    if (asset && req.method === 'GET') {
      const [file, mime] = asset;
      try {
        let body = await readFile(new URL('../web/' + file, import.meta.url), 'utf8');
        if (file === 'app.js') body = body.replace(/(["'`])\/v0\/management\//g, '$1' + mount + '/v0/management/');
        if (file === 'index.html') res.setHeader('Content-Security-Policy', csp);
        res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' }).end(body);
      } catch (error) {
        console.error(error.message);
        res.writeHead(500).end();
      }
      return;
    }
    const endpoint = path.startsWith(apiRoot) ? path.slice(apiRoot.length) : '';
    const query = new URL(req.url, 'http://127.0.0.1').searchParams;
    const index = query.get('auth_index');
    let data = demo ? demoRoutes.get(endpoint) ?? fixtures.get(endpoint) : fixtures.get(endpoint);
    if (endpoint === 'accounts' && options) data = { ...data, options };
    if (endpoint === 'options') data = { options, debug: false };
    if (demo && req.method === 'GET' && endpoint === 'usage') {
      const startAt = query.get('start_at') ?? '';
      const endAt = query.get('end_at') ?? '';
      const customDays = Number(query.get('custom_days'));
      const days = Number(query.get('days'));
      const resolvedDays = Number.isInteger(customDays) && customDays >= 1 && customDays <= 90
        ? customDays
        : ([1, 7, 30].includes(days) ? days : 7);
      data = demoUsage(index, resolvedDays, endAt ? endAt.slice(0, 10) : (query.get('end_day') ?? today), false, startAt, endAt);
    }
    if (demo && req.method === 'GET' && endpoint === 'usage-history') {
      data = { days: demoUsage(index, options?.history_days ?? 180, day(1), true).days };
    }
    if (req.method === 'GET' && endpoint === 'today-usage') {
      const credits = demo && usageByAccount.has(index) ? demoUsage(index, 1, today).credits : usageByAccount.get(index) ?? null;
      data = { day: today, at: usageAt, credits };
      requests.push({ method: 'GET', path: endpoint, index });
    }
    if (demo && endpoint === 'checkin-status' && index === 'example-2') {
      data = { status: 'available', at };
    }
    if (data && req.method === 'GET') {
      if (path === apiRoot + 'usage') requests.push({ method: 'GET', path: 'usage', query: Object.fromEntries(new URL(req.url, 'http://127.0.0.1').searchParams) });
      json(res, 200, data);
      return;
    }
    if (req.method === 'POST' && path.startsWith(apiRoot)) {
      const endpoint = path.slice(apiRoot.length);
      let body;
      try { body = await readJson(req); }
      catch { json(res, 400, { error: '无效 JSON' }); return; }
      requests.push({ method: 'POST', path: endpoint, body });
      if (endpoint === 'settings') {
        const previous = demo ? demoRoutes.get('settings') : { settings: defaultSettings, history: [] };
        const saved = { ...previous, settings: { ...defaultSettings, ...body }, persistence: { ok: true } };
        if (demo) demoRoutes.set('settings', saved);
        json(res, 200, saved);
        return;
      }
      if (endpoint === 'settings/reset') {
        const reset = { settings: defaultSettings, history: [], persistence: { ok: true } };
        if (demo) demoRoutes.set('settings', reset);
        json(res, 200, reset);
        return;
      }
      if (endpoint === 'import') {
        const added = Array.isArray(body.data) ? body.data.length : 1;
        if (added < 1 || added > 100) {
          json(res, 400, { error: '每次导入 1–100 个账号' });
          return;
        }
        json(res, 200, { added, disabled: body.enable ? 0 : added, duplicate: 0, invalid: 0, failed: 0 });
        return;
      }
      if (endpoint === 'export') {
        const wanted = new Set(body.auth_indexes ?? []);
        json(res, 200, { accounts: wanted.size ? listedAccounts.filter(a => wanted.has(a.auth_index)).map(a => ({ auth_index: a.auth_index, label: a.label })) : listedAccounts.map(a => ({ auth_index: a.auth_index, label: a.label })) });
        return;
      }
      if (endpoint === 'checkin') {
        res.setHeader('X-Suzune-History', 'not-saved');
        json(res, 200, { message: '签到成功' });
        return;
      }
      if (['task-sync', 'travel', 'adopt', 'tasks'].includes(endpoint)) {
        json(res, 200, { message: '操作成功' });
        return;
      }
      json(res, 404, { error: '预览不执行该写入' });
      return;
    }
    json(res, 404, { error: '预览不执行写入' });
  });
  server.requests = requests;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.SUZUNE_PREVIEW_PORT ?? 4187);
  const server = createPreview({ demo: true });
  server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
}
