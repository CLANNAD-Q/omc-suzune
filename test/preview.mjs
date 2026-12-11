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

export function createPreview() {
  const requests = [];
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
    const data = path.startsWith(apiRoot) && fixtures.get(path.slice(apiRoot.length));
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
        json(res, 200, { accounts: wanted.size ? accounts.filter(a => wanted.has(a.auth_index)) : accounts });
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
  const server = createPreview();
  server.listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}/`));
}
