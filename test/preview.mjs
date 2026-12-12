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
const defaultSettings = { auto_checkin: false, auto_tasks: false, auto_travel: false, checkin_at: '09:05', tasks_at: '09:10', travel_minutes: 30 };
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
  ['usage', { requests: 3, credits: 2, days: [{ name: '2026-12-08', requests: 3, credits: 2 }], models: [{ name: 'model-example', requests: 3, credits: 2 }] }],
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

export function createPreview({ demo = false } = {}) {
  const requests = [];
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const day = offset => new Date(Date.parse(today) - offset * 86_400_000).toISOString().slice(0, 10);
  const at = new Date().toISOString();
  const usageAt = Date.now();
  const usageByAccount = new Map([['example-1', 18.4], ['example-2', 0], ['example-org', 21.75]]);
  const grants = [
    { name: '每日奖励', at, amount: 10, source: '每日签到', expires: new Date(Date.now() + 86_400_000).toISOString() },
    { name: '成长积分', at: day(1) + 'T02:00:00Z', amount: 25, source: '成长奖励' },
  ];
  const ledger = { days: [{ name: day(1), requests: 23, credits: 16.4 }, { name: day(2), requests: 18, credits: 12.3 }] };
  const demoCredits = { ...fixtures.get('credits'), grants };
  const demoAccounts = [
    ...accounts.map(account => ({ ...account, balance_snapshot: { data: demoCredits, at: Date.now() - 180_000 } })),
    { auth_index: 'example-org', label: '示例企业账号', status: 'active', site: 'workbuddy', team: true },
  ];
  const listedAccounts = demo ? demoAccounts : accounts;
  const demoRoutes = new Map([
    ['accounts', { accounts: listedAccounts }],
    ['credits', demoCredits],
    ['grants', { grants }],
    ['usage-history', ledger],
    ['organization', { total: 2000, used: 487.5, left: 1512.5, resets_at: '2030-01-01T00:00:00Z', days: ledger.days }],
    ['checkin-status', { status: 'checked', credit: 10, streak: 6, at }],
    ['catalog', { plan: { name: 'Free', paid: false }, models: [
      { id: 'model-example', name: '示例模型', context: 128000, rate: 1, reasoning: { supportedEfforts: ['low', 'high'], defaultEffort: 'high' }, offers: [{ label: '限时优惠', rate: 0, windows: ['23:00–08:00'] }] },
      { id: 'model-pro', name: '示例订阅模型', context: 256000, rate: 1.5, tier: 'Pro Only', paid_only: true },
    ] }],
    ['settings', { settings: { ...defaultSettings, auto_checkin: true }, history: [
      { at, auth_index: 'example-1', kind: 'checkin', outcome: 'done', message: '今日已签到', auto: true },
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
    let data = demo ? demoRoutes.get(endpoint) ?? fixtures.get(endpoint) : fixtures.get(endpoint);
    if (req.method === 'GET' && endpoint === 'today-usage') {
      const index = new URL(req.url, 'http://127.0.0.1').searchParams.get('auth_index');
      data = { day: today, at: usageAt, credits: usageByAccount.get(index) ?? null };
      requests.push({ method: 'GET', path: endpoint, index });
    }
    if (demo && endpoint === 'checkin-status' && new URL(req.url, 'http://127.0.0.1').searchParams.get('auth_index') === 'example-2') {
      data = { status: 'closed', at };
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
        json(res, 200, { settings: { ...defaultSettings, ...body }, history: [], persistence: { ok: true } });
        return;
      }
      if (endpoint === 'settings/reset') {
        json(res, 200, { settings: defaultSettings, history: [], persistence: { ok: true } });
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
