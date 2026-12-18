import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createPreview, resRoot } from './preview.mjs';

const require = createRequire(new URL('../web/package.json', import.meta.url));
const { chromium } = require('playwright-core');

function browserExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/opt/google/chrome/chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/microsoft-edge',
    '/usr/bin/microsoft-edge-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  const found = candidates.find(existsSync);
  assert.ok(found, 'Chrome or Edge is required for the browser test');
  return found;
}

test('overview follows host appearance and remains usable on narrow screens', { timeout: 60_000 }, async t => {
  const server = createPreview();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  // Close the browser first: an idle keep-alive socket otherwise keeps
  // server.close() pending and makes the run look hung.
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const pageErrors = [];
  const failingCredits = /\/management\/plugins\/omc-suzune\/credits\?auth_index=example-1$/;
  let simulatingCreditFailure = false;
  page.on('console', message => {
    if (message.type() !== 'error') return;
    if (simulatingCreditFailure && failingCredits.test(message.location().url) && (message.text().includes('502') || message.text().includes('409'))) return;
    pageErrors.push(message.text());
  });
  page.on('pageerror', error => pageErrors.push(error.message));

  const base = `http://127.0.0.1:${server.address().port}`;
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  // The plugin frame is attached asynchronously by the shell; poll briefly so a
  // slow first paint does not fail the run.
  let plugin = page.frames().find(frame => frame.url() === base + resRoot + 'ui');
  for (let attempt = 0; !plugin && attempt < 50; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 100));
    plugin = page.frames().find(frame => frame.url() === base + resRoot + 'ui');
  }
  assert.ok(plugin, 'plugin frame should be mounted');
  const cards = plugin.locator('[data-slot="account-card"]');
  await cards.first().waitFor();
  await plugin.waitForFunction(() => document.body.textContent.includes('已刷新'));

  assert.equal(await cards.count(), 2);
  const compactView = plugin.getByRole('radio', { name: '紧凑' });
  const cardView = plugin.getByRole('radio', { name: '卡片' });
  assert.equal(await compactView.getAttribute('aria-checked'), 'true');
  assert.equal(await plugin.locator('.accounts.compact').count(), 1);
  const marks = cards.getByRole('img', { name: 'WorkBuddy', exact: true });
  assert.deepEqual(await marks.evaluateAll(images => images.map(image => image.complete && image.naturalWidth > 0)), [true, true]);
  assert.match(await cards.first().innerText(), /39\.75/);
  assert.equal(await plugin.getByRole('heading', { level: 1 }).innerText(), '仪表盘');

  const accountsTab = plugin.getByRole('tab', { name: '账号', exact: true });
  const accountsPanel = plugin.getByRole('tabpanel', { name: '账号', exact: true });
  assert.equal(await accountsTab.getAttribute('data-slot'), 'tabs-trigger');
  await accountsTab.press('ArrowRight');
  // Both panels stay mounted. Let usage render its copy of the model name first.
  await plugin.getByRole('tabpanel', { name: '用量' }).getByRole('cell', { name: 'model-example' }).waitFor();
  await plugin.getByRole('tab', { name: '用量' }).press('ArrowLeft');
  await accountsPanel.waitFor({ state: 'visible' });

  await plugin.getByRole('button', { name: '国内版 1' }).click();
  assert.equal(await cards.count(), 1);
  assert.equal(await plugin.locator('.reading-value').innerText(), '39.75');
  await cardView.click();
  assert.equal(await cardView.getAttribute('aria-checked'), 'true');
  await plugin.waitForSelector('.accounts:not(.compact)');
  await compactView.click();
  await plugin.waitForSelector('.accounts.compact');
  assert.equal(await marks.first().evaluate(image => image.getBoundingClientRect().width), 28);
  await plugin.getByRole('button', { name: '示例国内账号 详情' }).click();
  await plugin.getByRole('checkbox', { name: /选中 示例国内账号/ }).click();
  await plugin.getByRole('button', { name: '路由模型' }).click();
  await accountsPanel.getByText('model-example', { exact: true }).waitFor();
  const range = plugin.getByRole('combobox', { name: /用量时间范围/ });
  assert.equal(await range.count(), 1);
  assert.equal(await range.getAttribute('data-slot'), 'select-trigger');
  await range.click();
  const rangeMenu = plugin.getByRole('listbox');
  await rangeMenu.getByRole('option', { name: '30 天' }).click();
  assert.match(await range.innerText(), /30 天/);

  await plugin.getByRole('button', { name: '手动签到' }).click();
  const confirm = plugin.getByRole('alertdialog');
  await confirm.waitFor();
  assert.equal(await confirm.getAttribute('data-slot'), 'alert-dialog-content');
  assert.match(await confirm.innerText(), /确认手动签到/);
  await confirm.getByRole('button', { name: '取消' }).click();
  await confirm.waitFor({ state: 'detached' });
  assert.equal(await plugin.evaluate(() => document.activeElement?.textContent?.trim()), '手动签到');

  await plugin.getByRole('button', { name: '手动签到' }).click();
  const acceptConfirm = plugin.getByRole('alertdialog');
  await acceptConfirm.waitFor();
  await acceptConfirm.getByRole('button', { name: '继续' }).click();
  await acceptConfirm.waitFor({ state: 'detached' });
  await plugin.getByText('签到成功').waitFor();
  await plugin.getByText('操作已完成，但活动记录未能保存').waitFor();
  assert.ok(server.requests.some(request => request.method === 'POST' && request.path === 'checkin'));

  const hostPrimary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
  assert.equal(await plugin.evaluate(() => document.documentElement.dataset.themeMode), 'dark');
  assert.equal(await plugin.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()), hostPrimary);

  await page.getByRole('button', { name: '浅色' }).click();
  const lightPrimary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
  await plugin.waitForFunction(expected => document.documentElement.dataset.themeMode === 'light' && getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() === expected, lightPrimary);
  assert.equal(await plugin.evaluate(() => document.documentElement.dataset.theme), 'light');

  await page.setViewportSize({ width: 390, height: 900 });
  await plugin.waitForFunction(() => window.innerWidth <= 390);
  assert.equal(await plugin.getByRole('checkbox', { name: /选中 示例国内账号/ }).getAttribute('aria-checked'), 'true');
  await plugin.getByRole('button', { name: '路由模型' }).click();
  await accountsPanel.getByText('model-example', { exact: true }).waitFor();
  await page.locator('html').evaluate(el => { el.style.setProperty('--accent', '#8453de'); el.style.setProperty('--font-ui', 'serif'); });
  await plugin.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#8453de');
  assert.equal(await plugin.locator('body').evaluate(el => getComputedStyle(el).fontFamily), 'serif');
  const search = plugin.getByRole('searchbox', { name: '搜索账号' });
  assert.equal(await search.getAttribute('data-slot'), 'input');
  assert.equal(await search.evaluate(el => getComputedStyle(el).fontFamily), 'serif');
  const layout = await plugin.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    accountVisible: Boolean(document.querySelector('[data-slot="account-card"]')?.getBoundingClientRect().width),
  }));
  assert.equal(layout.accountVisible, true);
  assert.ok(layout.scrollWidth <= layout.innerWidth + 1, `horizontal overflow: ${JSON.stringify(layout)}`);

  await plugin.getByRole('tab', { name: '账号池' }).click();
  await plugin.getByRole('tabpanel', { name: '账号池' }).waitFor({ state: 'visible' });
  await plugin.getByRole('button', { name: '批量探活' }).click();
  await plugin.getByText('登录有效 · Example').waitFor();
  const filePicker = plugin.getByRole('tabpanel', { name: '账号池' });
  const fileInput = filePicker.locator('input[aria-label="账号备份 JSON"]');
  assert.equal(await fileInput.isHidden(), true);
  await filePicker.getByRole('button', { name: '选择 JSON 文件' }).waitFor();

  const backup = Array.from({ length: 101 }, (_, i) => ({ uid: `fixture-${i}`, access_token: 'fixture-token' }));
  await fileInput.setInputFiles({ name: 'accounts.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ accounts: backup })) });
  await filePicker.getByText('accounts.json').waitFor();
  await plugin.getByRole('button', { name: '增量导入' }).click();
  const importConfirm = plugin.getByRole('alertdialog');
  await importConfirm.waitFor();
  await importConfirm.getByRole('button', { name: '继续' }).click();
  await importConfirm.waitFor({ state: 'detached' });
  await plugin.getByText(/新增 101（停用 101）/).waitFor();
  assert.equal(await fileInput.inputValue(), '');
  await filePicker.getByText('未选择文件').waitFor();
  await plugin.waitForFunction(() => document.activeElement?.textContent?.trim() === '选择 JSON 文件');
  const imports = server.requests.filter(request => request.path === 'import');
  assert.deepEqual(imports.map(request => request.body.data.length), [100, 1]);
  assert.deepEqual(imports.flatMap(request => request.body.data), backup);
  assert.ok(imports.every(request => request.body.enable === false));

  await plugin.getByRole('tab', { name: '自动活动' }).click();
  await plugin.waitForFunction(() => !document.getElementById('save-settings').disabled);
  await plugin.getByText('自动活动记录无法持久化：状态目录不可写').waitFor();
  const cnBox = plugin.getByRole('checkbox', { name: '示例国内账号 自动签到' });
  const intlBox = plugin.getByRole('checkbox', { name: '示例国际账号 自动签到' });
  assert.equal(await cnBox.getAttribute('aria-checked'), 'false');
  assert.equal(await intlBox.getAttribute('aria-checked'), 'false');
  await intlBox.click();
  assert.equal(await intlBox.getAttribute('aria-checked'), 'true');
  assert.equal(await cnBox.getAttribute('aria-checked'), 'false');
  assert.equal(await plugin.locator('input[type="time"]').count(), 0);
  assert.equal(await plugin.locator('input[type="number"]').count(), 0);
  const checkin = plugin.getByRole('textbox', { name: '签到时间' });
  await checkin.fill('');
  await checkin.pressSequentially('0905');
  await checkin.blur();
  assert.equal(await checkin.inputValue(), '09:05');
  const minutes = plugin.getByRole('spinbutton', { name: '旅行间隔（分钟）' });
  const beforeMinutes = Number(await minutes.inputValue());
  assert.equal(await minutes.locator('..').getAttribute('data-slot'), 'number-input');
  await minutes.press('ArrowUp');
  assert.equal(Number(await minutes.inputValue()), beforeMinutes + 5);
  await minutes.fill('30');
  await minutes.blur();
  assert.equal(await minutes.inputValue(), '30');

  await checkin.fill('1765');
  await checkin.blur();
  assert.equal(await checkin.inputValue(), '17:65');
  assert.equal(await checkin.getAttribute('aria-invalid'), 'true');
  await plugin.getByText('请输入有效时间（HH:MM）').waitFor();
  const settingsPostsBeforeInvalid = server.requests.filter(request => request.path === 'settings').length;
  await plugin.getByRole('button', { name: '保存计划' }).click();
  await plugin.getByText('请先修正标红的计划输入').waitFor();
  assert.equal(server.requests.filter(request => request.path === 'settings').length, settingsPostsBeforeInvalid);

  await checkin.fill('17:06');
  await checkin.blur();
  assert.equal(await checkin.inputValue(), '17:06');
  assert.equal(await checkin.getAttribute('aria-invalid'), null);
  await plugin.getByRole('button', { name: '保存计划' }).click();
  await plugin.getByText('计划已保存').waitFor();
  const settingsPost = server.requests.filter(request => request.path === 'settings').at(-1);
  assert.ok(settingsPost);
  assert.equal(settingsPost.body.checkin_by_account, true);
  assert.deepEqual(settingsPost.body.checkin_accounts, { 'example-2': true });
  assert.equal(settingsPost.body.checkin_at, '17:06');
  assert.equal(settingsPost.body.travel_minutes, 30);

  await plugin.getByRole('button', { name: '清空记录' }).click();
  const resetConfirm = plugin.getByRole('alertdialog');
  await resetConfirm.waitFor();
  await resetConfirm.getByRole('button', { name: '清空' }).click();
  await resetConfirm.waitFor({ state: 'detached' });
  await plugin.getByText('记录已清空').waitFor();
  const resetRequest = server.requests.filter(request => request.path === 'settings/reset').at(-1);
  assert.ok(resetRequest);
  assert.deepEqual(resetRequest.body, { confirm: true });
  assert.equal(await plugin.getByRole('textbox', { name: '签到时间' }).inputValue(), '09:05');
  assert.equal(await cnBox.getAttribute('aria-checked'), 'false');
  assert.equal(await intlBox.getAttribute('aria-checked'), 'false');

  await cnBox.click();
  await checkin.fill('10:15');
  await checkin.blur();
  await plugin.getByRole('button', { name: '刷新记录' }).click();
  await plugin.waitForFunction(() => !document.getElementById('refresh-settings').disabled);
  assert.equal(await cnBox.getAttribute('aria-checked'), 'true');
  assert.equal(await checkin.inputValue(), '10:15');

  await plugin.getByRole('tab', { name: '账号', exact: true }).click();
  if (await plugin.getByRole('button', { name: '清除' }).count()) await plugin.getByRole('button', { name: '清除' }).click();
  await plugin.locator('.selection-bar').waitFor({ state: 'detached' });
  await plugin.getByRole('button', { name: '全选可见' }).click();
  await plugin.locator('.selection-bar').waitFor({ state: 'visible' });
  await plugin.getByRole('button', { name: '清除' }).click();
  await plugin.locator('.selection-bar').waitFor({ state: 'detached' });
  await plugin.getByRole('button', { name: '导出全部' }).click();
  const exportConfirm = plugin.getByRole('alertdialog');
  await exportConfirm.waitFor();
  await exportConfirm.getByRole('button', { name: '导出' }).click();
  await exportConfirm.waitFor({ state: 'detached' });
  await plugin.getByText('已导出 2 个账号').waitFor();
  const exportRequest = server.requests.filter(request => request.path === 'export').at(-1);
  assert.ok(exportRequest);
  assert.deepEqual(exportRequest.body, { confirm: true });

  await plugin.getByText('7 天内到期 10 积分', { exact: true }).waitFor();
  const csvReady = page.waitForEvent('download');
  await plugin.getByRole('button', { name: '导出积分报表' }).click();
  const csv = await csvReady;
  assert.equal(csv.suggestedFilename(), 'suzune-credit-report.csv');
  assert.match(await readFile(await csv.path(), 'utf8'), /示例国内账号.*39\.75.*10/);

  const creditRefreshRoutes = /\/management\/plugins\/omc-suzune\/credits\?auth_index=example-[12]$/;
  let concurrentCreditReads = 0;
  let maxConcurrentCreditReads = 0;
  simulatingCreditFailure = true;
  await page.route(creditRefreshRoutes, async route => {
    concurrentCreditReads++;
    maxConcurrentCreditReads = Math.max(maxConcurrentCreditReads, concurrentCreditReads);
    try {
      if (failingCredits.test(route.request().url())) {
        await new Promise(resolve => setTimeout(resolve, 50));
        await route.fulfill({ status: 502, json: { error: '示例读取失败' } });
      } else {
        const response = await route.fetch();
        await route.fulfill({ response });
      }
    } finally {
      concurrentCreditReads--;
    }
  });
  await plugin.getByRole('button', { name: '刷新总览' }).click();
  await plugin.getByText('积分刷新完成 · 成功 1 · 失败 1').waitFor();
  assert.equal(maxConcurrentCreditReads, 1);
  assert.equal(await plugin.locator('.reading-value').innerText(), '39.75');
  await cards.filter({ hasText: '上次余额' }).waitFor();
  const health = plugin.getByRole('combobox', { name: '账号健康' });
  await health.click();
  await plugin.getByRole('option', { name: /积分读取失败（1）/ }).click();
  assert.equal(await cards.count(), 1);
  await health.click();
  await plugin.getByRole('option', { name: /全部状态/ }).click();
  await page.unroute(creditRefreshRoutes);

  await page.route(creditRefreshRoutes, async route => {
    if (failingCredits.test(route.request().url())) {
      await route.fulfill({ status: 200, json: { balance: 0, packages: [], truncated: true, unknown: true } });
    } else {
      const response = await route.fetch();
      await route.fulfill({ response });
    }
  });
  await plugin.getByRole('button', { name: '刷新总览' }).click();
  await cards.filter({ hasText: '余额未知' }).waitFor();
  await page.unroute(creditRefreshRoutes);

  let mockFrozen = false;
  await page.route(/\/management\/plugins\/omc-suzune\/accounts$/, async route => {
    const response = await route.fetch();
    if (!mockFrozen) {
      await route.fulfill({ response });
      return;
    }
    const data = await response.json();
    data.accounts = data.accounts.map(acc => acc.auth_index === 'example-1' ? { ...acc, frozen: true, frozen_reason: '账号异常' } : acc);
    await route.fulfill({ response, json: data });
  });
  await page.route(creditRefreshRoutes, async route => {
    if (failingCredits.test(route.request().url())) {
      mockFrozen = true;
      await route.fulfill({ status: 409, json: { error: 'WorkBuddy 已限制此账号，自动任务已停止；请在官方客户端确认后点「恢复」' } });
    } else {
      const response = await route.fetch();
      await route.fulfill({ response });
    }
  });
  await plugin.getByRole('button', { name: '刷新总览' }).click();
  await cards.filter({ hasText: '已限制' }).waitFor();
  assert.equal(await cards.filter({ hasText: '示例国内账号' }).getByRole('button', { name: '恢复' }).count(), 1);
  assert.equal(await cards.filter({ hasText: '示例国内账号' }).getByRole('button', { name: '手动签到' }).count(), 0);
  await plugin.getByText('积分刷新完成 · 成功 1 · 失败 1').waitFor();
  await page.unroute(creditRefreshRoutes);
  simulatingCreditFailure = false;

  mockFrozen = false;
  await page.route(failingCredits, async route => {
    mockFrozen = true;
    await route.fulfill({
      json: { balance: 12.5, packages: [{ name: '示例积分包', left: 12.5, total: 20 }], truncated: true, restricted: true },
    });
  });
  await plugin.getByRole('button', { name: '刷新总览' }).click();
  const restrictedCard = cards.filter({ hasText: '示例国内账号' });
  await restrictedCard.getByText('积分 · 部分', { exact: true }).waitFor();
  assert.match(await restrictedCard.innerText(), /12\.5/);
  await restrictedCard.getByText('已限制', { exact: true }).waitFor();
  assert.equal(await restrictedCard.getByRole('button', { name: '恢复' }).count(), 1);
  await page.unroute(failingCredits);
  const frozenCreditRequests = [];
  await page.route(creditRefreshRoutes, async route => {
    frozenCreditRequests.push(route.request().url());
    const response = await route.fetch();
    await route.fulfill({ response });
  });
  await plugin.getByRole('button', { name: '刷新总览' }).click();
  await plugin.getByText(/已刷新/).waitFor();
  assert.ok(!frozenCreditRequests.some(url => failingCredits.test(url)), 'frozen account must not be fetched during credits refresh');
  await page.unroute(creditRefreshRoutes);
  await page.unroute(/\/management\/plugins\/omc-suzune\/accounts$/);
  await plugin.getByRole('button', { name: '刷新总览' }).click();
  await restrictedCard.getByText('在线', { exact: true }).waitFor();

  await plugin.getByRole('tab', { name: '用量' }).click();
  const usagePanel = plugin.getByRole('tabpanel', { name: '用量' });
  assert.equal(await usagePanel.getByRole('combobox', { name: '查询范围' }).getAttribute('data-slot'), 'select-trigger');
  await usagePanel.getByText(/查询完成 · 已读取 2 \/ 2/).waitFor();
  await usagePanel.locator('.usage-kpi-card').filter({ hasText: '总请求数' }).getByText('6', { exact: true }).waitFor();
  await usagePanel.locator('.usage-kpi-card').filter({ hasText: '消耗积分' }).getByText('4', { exact: true }).waitFor();
  assert.equal(await usagePanel.getByRole('table').count(), 2);
  await usagePanel.getByRole('heading', { name: /按模型/ }).waitFor();
  await usagePanel.getByRole('radio', { name: '按日期' }).click();
  await usagePanel.getByRole('heading', { name: /按日期/ }).waitFor();
  const usageRequests = server.requests.filter(request => request.path === 'usage');
  assert.deepEqual(usageRequests.map(request => request.query.auth_index), ['example-1', 'example-2']);
  assert.equal(usageRequests[0].query.end_day, usageRequests[1].query.end_day);
  assert.match(usageRequests[0].query.end_day, /^\d{4}-\d{2}-\d{2}$/);
  assert.ok(await usagePanel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'usage panel overflows on a narrow screen');

  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(base + resRoot + 'ui');
  await page.locator('html[data-theme-mode="light"]').waitFor({ state: 'attached' });
  assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
});

test('reloading the OMC shell restores view preferences before the first usage query', { timeout: 25_000 }, async t => {
  const server = createPreview({ demo: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage();
  const plugin = page.frameLocator('iframe[title="模拟宿主面板"]').frameLocator('iframe[title="铃音插件"]');
  const period = plugin.getByRole('button', { name: '统计周期' });
  const detailPeriod = plugin.getByRole('combobox', { name: '用量时间范围' });
  const details = plugin.getByRole('button', { name: '示例国内账号 详情' });
  const selected = plugin.getByRole('checkbox', { name: '选中 示例国内账号' });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await plugin.getByRole('radio', { name: '卡片' }).click();
  await details.click();
  await selected.click();
  await detailPeriod.click();
  await plugin.getByRole('option', { name: '30 天' }).click();
  await plugin.getByRole('listbox').waitFor({ state: 'hidden' });
  await plugin.getByRole('tab', { name: '用量' }).click();
  assert.equal(await period.innerText(), '7 天');
  await period.click();
  await plugin.getByRole('option', { name: '1 天', exact: true }).click();
  await plugin.getByText('1 天内请求', { exact: true }).waitFor();
  await plugin.getByText(/查询完成 · 已读取 3 \/ 3/).waitFor();
  await plugin.getByRole('radio', { name: '按请求' }).click();
  await plugin.getByRole('radio', { name: '按日期' }).click();

  const before = server.requests.length;
  await page.reload();
  assert.equal(await plugin.getByRole('tab', { selected: true }).innerText(), '用量');
  assert.equal(await period.innerText(), '1 天');
  await plugin.getByText(/查询完成 · 已读取 3 \/ 3/).waitFor();
  const queries = server.requests.slice(before).filter(r => r.path === 'usage');
  assert.deepEqual(queries.map(r => r.query.days), ['1', '1', '1']);
  await plugin.getByText('请求趋势', { exact: true }).waitFor();
  await plugin.getByRole('heading', { name: /按日期/ }).waitFor();
  await plugin.getByRole('tab', { name: '账号', exact: true }).click();
  assert.equal(await plugin.getByRole('radio', { name: '卡片' }).getAttribute('aria-checked'), 'true');
  await details.click();
  assert.equal(await detailPeriod.innerText(), '30 天');
  assert.equal(await selected.getAttribute('aria-checked'), 'false');
  await plugin.getByRole('button', { name: '查用量', exact: true }).click();
  await plugin.getByText(/30 天 · .* 次请求 ·/).waitFor();
  assert.equal(server.requests.filter(r => r.path === 'usage').at(-1).query.days, '30');

  await selected.click();
  await plugin.getByRole('button', { name: '查所选用量' }).click();
  await plugin.getByText(/查询完成 · 已读取 1 \/ 1/).waitFor();
  const afterSelection = server.requests.length;
  await page.reload();
  await plugin.getByText('未勾选账号', { exact: true }).waitFor();
  assert.ok(!server.requests.slice(afterSelection).some(r => r.path === 'usage'), 'reload must not widen the selection to all accounts');
});

test('invalid or unavailable browser storage leaves the usage controls usable', { timeout: 20_000 }, async t => {
  const server = createPreview({ demo: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  await page.evaluate(() => {
    localStorage.setItem('omc-suzune:ui:usage.days', '365');
    sessionStorage.setItem('omc-suzune:ui:tab', 'invalid');
  });
  await page.reload();
  assert.equal(await page.getByRole('tab', { selected: true }).innerText(), '账号');
  await page.getByRole('tab', { name: '用量' }).click();
  await page.getByText(/查询完成 · 已读取 3 \/ 3/).waitFor();
  assert.deepEqual(server.requests.filter(r => r.path === 'usage').map(r => r.query.days), ['7', '7', '7']);

  await page.addInitScript(() => {
    for (const key of ['localStorage', 'sessionStorage']) {
      Object.defineProperty(window, key, { get() { throw new DOMException('Blocked', 'SecurityError'); } });
    }
  });
  await page.reload();
  await page.getByRole('tab', { name: '用量' }).click();
  await page.getByRole('button', { name: '统计周期' }).click();
  await page.getByRole('option', { name: '1 天', exact: true }).click();
  await page.getByText('1 天内请求', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('large pools pause, read usage in batches and mark incomplete grants', { timeout: 30_000 }, async t => {
  const server = createPreview();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage();
  page.setDefaultTimeout(12_000);
  const accounts = Array.from({ length: 100 }, (_, i) => ({
    auth_index: 'pool-' + i, label: '账号 ' + i, site: 'workbuddy', status: 'active',
  }));
  await page.route('**/omc-suzune/accounts', route => route.fulfill({ json: { accounts } }));
  const paths = [];
  const at = new Date().toISOString();
  let start;
  const release = new Promise(resolve => { start = resolve; });
  await page.route('**/omc-suzune/credits?*', async route => {
    const index = new URL(route.request().url()).searchParams.get('auth_index');
    paths.push(index);
    if (index === 'pool-0') await release;
    await route.fulfill({ json: {
      balance: 10, packages: [], grants: [{ name: '示例', amount: 2, at }], grants_partial: index === 'pool-99',
    } });
  });
  page.on('request', req => { if (req.url().includes('/today-usage?')) paths.push('today'); });
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  await page.getByRole('button', { name: '暂停自动读取' }).click();
  start();
  const grant = page.locator('.balance-pill').filter({ hasText: '今日入账' });
  await grant.getByText('2', { exact: true }).waitFor();
  assert.match(await grant.innerText(), /部分数据/);
  assert.deepEqual(paths, ['pool-0']);
  await page.getByRole('button', { name: '继续自动读取' }).click();
  await page.getByText(/已刷新 ·/).waitFor();
  assert.equal(paths.indexOf('today'), 10);
  assert.equal(paths.filter(item => item === 'pool-0').length, 1);
  assert.equal(paths.filter(item => item.startsWith('pool-')).length, 100);
  assert.match(await grant.innerText(), /今日入账\s*200\s*积分（部分数据）/);
});

test('encrypted account backup stays local and validates before importing', { timeout: 25_000 }, async t => {
  const server = createPreview();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(5000);
  const password = '密码-test-fixture!';
  const requests = [];
  page.on('request', req => requests.push([req.url(), req.postData()]));
  const accounts = [{ uid: 'example-user', access_token: 'example-secret' }];
  await page.route('**/omc-suzune/export', route => route.fulfill({ json: { accounts } }));
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  const dialog = page.getByRole('alertdialog');
  await page.getByRole('button', { name: '导出全部' }).click();
  await dialog.getByRole('switch', { name: '使用密码加密' }).click();
  await dialog.getByLabel('备份密码').fill(password);
  await dialog.getByLabel('确认密码').fill('mismatch');
  assert.equal(await dialog.getByRole('button', { name: '加密导出' }).isEnabled(), false);
  await dialog.getByLabel('确认密码').fill(password);
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '加密导出' }).click();
  const file = await download;
  const content = await readFile(await file.path(), 'utf8');
  assert.equal(file.suggestedFilename(), 'suzune-accounts.encrypted.json');
  assert.doesNotMatch(content, /example-secret|example-user|密码-test-fixture/);
  const encrypted = JSON.parse(content);
  assert.equal(encrypted.format, 'omc-suzune-encrypted');
  await page.getByRole('tab', { name: '账号池' }).click();
  const imports = () => server.requests.filter(r => r.path === 'import');
  const attempt = async (backup, pass) => {
    await page.locator('input[aria-label="账号备份 JSON"]').setInputFiles({
      name: 'accounts.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
    });
    await page.getByRole('button', { name: '增量导入' }).click();
    assert.equal(await dialog.getByLabel('备份密码').inputValue(), '');
    await dialog.getByLabel('备份密码').fill(pass);
    await dialog.getByRole('button', { name: '解密' }).click();
  };
  await attempt(encrypted, 'wrong-password');
  await page.getByText(/密码错误或文件已损坏/).waitFor();
  await attempt({ ...encrypted, iterations: 1 }, password);
  await page.getByText(/加密备份格式或版本不受支持/).waitFor();
  const bytes = Buffer.from(encrypted.ciphertext, 'base64');
  bytes[0] ^= 1;
  await attempt({ ...encrypted, ciphertext: bytes.toString('base64') }, password);
  await page.getByText(/密码错误或文件已损坏/).waitFor();
  assert.equal(imports().length, 0);
  await attempt(encrypted, password);
  await dialog.getByRole('button', { name: '继续' }).click();
  await page.getByText(/新增 1（停用 1）/).waitFor();
  assert.deepEqual(imports().map(r => r.body), [{ data: accounts, enable: false }]);
  assert.ok(!JSON.stringify(requests).includes(password));
  assert.ok(!await page.evaluate(p => JSON.stringify([localStorage, sessionStorage]).includes(p), password));
});

test('host settings control automatic reads, manual refresh, caching and history', { timeout: 30_000 }, async t => {
  const options = {
    auto_credits: false, auto_today_usage: false, usage_refresh_minutes: 2,
    credit_cache_seconds: 600, upstream_gap_seconds: 3, history_days: 2,
  };
  const now = Date.parse('2026-12-16T12:00:00+08:00');
  const server = createPreview({ demo: true, options, now });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage();
  const reads = [];
  page.on('request', req => {
    const url = new URL(req.url());
    const path = url.pathname.split('/').at(-1);
    if (['credits', 'today-usage'].includes(path)) reads.push([path, url.searchParams.get('auto')]);
  });
  await page.clock.install({ time: now });
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  await page.getByText(/已关闭积分自动读取/).waitFor();
  assert.deepEqual(reads, []);
  assert.equal(await page.getByText('今日用量待更新').count(), 0);
  await page.getByRole('button', { name: '刷新总览' }).click();
  await page.getByText(/已刷新/).waitFor();
  assert.deepEqual(reads, [['credits', null], ['credits', null]]);
  await page.getByRole('tab', { name: '用量' }).click();
  await page.getByText('自动查询已关闭').waitFor();
  await page.getByRole('button', { name: '统计周期' }).click();
  await page.getByRole('option', { name: '1 天', exact: true }).click();
  await page.reload();
  await page.getByText('自动查询已关闭').waitFor();
  await page.clock.fastForward(500);
  assert.equal(server.requests.filter(r => r.path === 'usage').length, 0);
  assert.equal(reads.length, 2);
  await page.getByRole('button', { name: '刷新用量' }).click();
  await page.getByText(/查询完成 · 已读取 3 \/ 3/).waitFor();
  assert.deepEqual(server.requests.filter(r => r.path === 'usage').map(r => [r.query.days, r.query.auto]), Array(3).fill(['1', undefined]));
  await page.getByRole('radio', { name: '历史账本' }).click();
  await page.getByText(/近 2 天已保存的日报/).waitFor();
  await page.getByText('近 2 天累计').waitFor();
  options.history_days = 180;
  await page.getByRole('button', { name: '刷新账本' }).click();
  await page.getByText('近 180 天累计').waitFor();
  await page.getByRole('button', { name: '生效配置' }).click();
  await page.locator('.config-grid').getByText('180 天', { exact: true }).waitFor();
  options.history_days = 2;
  await page.clock.fastForward(16_000);
  await page.locator('.config-grid').getByText('2 天', { exact: true }).waitFor();
  await page.getByText('近 2 天累计').waitFor();
  await page.getByRole('radio', { name: '实时用量' }).click();
  await page.getByText('自动查询已关闭').waitFor();
  await page.getByRole('tab', { name: '账号', exact: true }).click();
  await page.getByRole('button', { name: '示例国内账号 详情' }).click();
  await page.getByRole('checkbox', { name: '选中 示例国内账号' }).click();
  await page.getByRole('button', { name: '查所选用量' }).click();
  await page.getByText(/查询完成 · 已读取 1 \/ 1/).waitFor();
  const selected = server.requests.filter(r => r.path === 'usage');
  assert.equal(selected.length, 4);
  assert.equal(selected.at(-1).query.auth_index, 'example-1');
  assert.equal(selected.at(-1).query.auto, undefined);
  await page.getByRole('tab', { name: '账号', exact: true }).click();

  // Both credit snapshots are three minutes old. Today's usage is separate.
  reads.length = 0;
  options.auto_credits = true;
  options.auto_today_usage = true;
  await page.reload();
  await page.getByText('账号已更新', { exact: true }).waitFor();
  await page.getByText(/本登录今日已用 21\.75 积分/).waitFor();
  assert.deepEqual(reads, Array(3).fill(['today-usage', '1']));
  await page.clock.fastForward(65_000);
  assert.equal(reads.length, 3);
  const updated = page.waitForRequest(/today-usage\?auth_index=example-org/);
  await page.clock.fastForward(60_000);
  await updated;
  assert.equal(reads.length, 6);

  reads.length = 0;
  options.auto_today_usage = false;
  options.credit_cache_seconds = 0;
  await page.reload();
  await page.getByText(/已刷新/).waitFor();
  assert.deepEqual(reads, [['credits', '1'], ['credits', '1']]);
});

test('usage distinguishes stopped, complete and empty accounts and includes negative credits', { timeout: 25_000 }, async t => {
  const server = createPreview();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage({ viewport: { width: 320, height: 844 }, reducedMotion: 'reduce' });
  const today = '2026-12-02';
  const yesterday = '2026-12-01';
  await page.clock.setFixedTime(new Date(`${today}T12:00:00+08:00`));
  const models = [{ name: 'charge', requests: 2, credits: 13 }, { name: 'adjustment', requests: 2, credits: -3.01 }];
  const bill = {
    requests: 4, credits: 9.99, granularity: 'day', models,
    days: [{ name: yesterday, requests: 2, credits: 2.99 }, { name: today, requests: 2, credits: 7 }],
    series: [
      { model: 'charge', bucket: yesterday, requests: 1, credits: 3 },
      { model: 'adjustment', bucket: yesterday, requests: 1, credits: -0.01 },
      { model: 'charge', bucket: today, requests: 1, credits: 10 },
      { model: 'adjustment', bucket: today, requests: 1, credits: -3 },
    ],
  };
  let pending;
  const secondRequest = new Promise(resolve => { pending = resolve; });
  await page.route('**/omc-suzune/usage?*', route => route.fulfill({ json: bill }));
  await page.route('**/omc-suzune/usage?auth_index=example-2&*', route => pending(route), { times: 1 });
  await page.route('**/omc-suzune/usage-history?*', route => route.fulfill({ json: {
    days: route.request().url().includes('example-1') ? [{ name: yesterday, requests: 1, credits: -3 }] : [],
  } }));
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  await page.getByRole('tab', { name: '用量' }).click();
  const panel = page.getByRole('tabpanel', { name: '用量' });
  const query = panel.getByRole('button', { name: '刷新用量' });
  const card = panel.locator('.usage-kpi-card').filter({ hasText: '已读取账号' });
  const held = await secondRequest;
  await card.getByText('1 / 2').waitFor();
  assert.match(await card.innerText(), /查询中/);
  await panel.getByRole('button', { name: '停止查询' }).click();
  await held.abort();
  await panel.getByText(/已停止 · 已读取 1 \/ 2/).waitFor();
  assert.match(await card.innerText(), /已停止/);
  assert.doesNotMatch(await card.innerText(), /全部读取成功/);

  await query.click();
  await panel.getByText(/查询完成 · 已读取 2 \/ 2/).waitFor();
  assert.match(await card.innerText(), /全部读取成功/);
  const plot = panel.getByRole('img', { name: '积分趋势柱状图' });
  await plot.press('End');
  assert.match(await plot.innerText(), /adjustment\s*-6 积分/);
  assert.match(await plot.innerText(), /合计\s*14 积分/);
  await plot.press('ArrowLeft');
  await plot.press('ArrowUp');
  await plot.press('Enter');
  assert.equal(await panel.getByRole('button', { name: 'adjustment' }).getAttribute('aria-pressed'), 'true');
  const negative = await plot.locator('[data-picked]').evaluate(el => {
    const zero = el.closest('[role="img"]').querySelector('[data-signed]').getBoundingClientRect().bottom;
    const bar = el.getBoundingClientRect();
    return { top: bar.top, zero, height: bar.height };
  });
  assert.ok(negative.height >= 1.9 && negative.top >= negative.zero - 0.1, 'small adjustments must stay below zero');
  const fits = () => panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1);
  assert.ok(await fits(), 'usage content should fit at 320px');
  await panel.getByRole('radio', { name: '历史账本' }).click();
  await panel.getByText(/查询完成 · 已读取 1 \/ 2/).waitFor();
  assert.match(await card.innerText(), /1 个无记录/);
  await plot.press('End');
  assert.match(await plot.innerText(), /已保存日报\s*-3 积分/);
  assert.ok(await fits(), 'archive content should fit at 320px');
});

test('settings refresh loads saved options after the initial request fails', { timeout: 20_000 }, async t => {
  const server = createPreview();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage();
  const saved = { auto_checkin: true, checkin_at: '07:15', auto_tasks: false, tasks_at: '09:10', auto_travel: false, travel_minutes: 30 };
  let reads = 0;
  await page.route('**/omc-suzune/settings', async route => {
    if (route.request().method() !== 'GET') {
      await route.continue();
    } else if (++reads === 1) {
      await route.fulfill({ status: 503, json: { error: '计划暂时无法读取' } });
    } else {
      await route.fulfill({ json: { settings: saved, history: [], persistence: { ok: true } } });
    }
  });
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  await page.getByRole('tab', { name: '自动活动' }).click();
  await page.getByText('计划暂时无法读取').waitFor();
  const save = page.getByRole('button', { name: '保存计划' });
  assert.equal(await save.isEnabled(), false);
  await page.getByRole('button', { name: '刷新记录' }).click();
  await save.click();
  await page.getByText('计划已保存').waitFor();
  assert.deepEqual(server.requests.find(request => request.path === 'settings')?.body, {
    ...saved, auto_checkin: false, auto_checkin_intl: false, checkin_by_account: true, checkin_accounts: { 'example-1': true }, checkin_random_minutes: 5,
  });
});

test('demo renders billing history, organization usage, model offers and check-in diagnostics', { timeout: 25_000 }, async t => {
  const server = createPreview({ demo: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage();
  await page.route('**/omc-suzune/credits?*', async route => {
    await new Promise(resolve => setTimeout(resolve, 250));
    await route.continue();
  });
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  await page.getByText(/今日入账/).waitFor();
  await page.locator('[data-slot="account-card"]').filter({ hasText: '示例国内账号' }).getByText(/今日已用 18\.4 积分/).waitFor();
  await page.locator('[data-slot="account-card"]').filter({ hasText: '示例国际账号' }).getByText(/今日已用 0 积分/).waitFor();
  await page.locator('[data-slot="account-card"]').filter({ hasText: '示例企业账号' }).getByText(/本登录今日已用 21\.75 积分/).waitFor();
  assert.equal(server.requests.filter(request => request.path === 'today-usage').length, 3);
  await page.getByRole('button', { name: '示例国内账号 详情' }).click();
  await page.getByRole('button', { name: '入账流水' }).click();
  await page.getByRole('cell', { name: '每日签到', exact: true }).waitFor();
  await page.getByRole('button', { name: '官方模型／套餐' }).click();
  await page.getByRole('cell', { name: 'low / high（默认）' }).waitFor();
  await page.getByRole('cell', { name: /限时优惠 免费/ }).waitFor();
  await page.getByRole('cell', { name: '当前套餐不可用' }).waitFor();
  await page.getByRole('button', { name: '签到状态' }).click();
  await page.getByText(/今日已签到.*连签 6 天/).waitFor();
  const intlCard = page.locator('.account-entry').filter({ has: page.getByRole('button', { name: '示例国际账号 详情' }) });
  await intlCard.getByRole('button', { name: '示例国际账号 详情' }).click();
  assert.equal(await intlCard.getByRole('button', { name: '成长与旅行' }).count(), 0);
  await intlCard.getByRole('button', { name: '签到状态' }).click();
  await intlCard.getByText('今日待签到').waitFor();
  await intlCard.getByRole('button', { name: '手动签到' }).click();
  const intlConfirm = page.getByRole('alertdialog');
  assert.match(await intlConfirm.innerText(), /示例国际账号/);
  await intlConfirm.getByRole('button', { name: '继续' }).click();
  await page.getByText('签到成功').waitFor();
  assert.ok(server.requests.some(request => request.path === 'checkin' && request.body?.auth_index === 'example-2'));
  await page.getByRole('button', { name: '示例国际账号 详情' }).click();
  await page.getByRole('button', { name: '示例企业账号 详情' }).click();
  await page.getByRole('button', { name: '组织额度' }).click();
  await page.getByText(/月额度 2,000 · 已用 487\.5 · 剩余 1,512\.5/).waitFor();
  await page.getByRole('tab', { name: '用量' }).click();
  await page.locator('[data-slot="stacked-columns"]').waitFor();
  await page.getByText('积分趋势').waitFor();
  const deepseekLegend = page.getByRole('button', { name: 'deepseek-v4.1-flash' });
  await deepseekLegend.click();
  assert.equal(await deepseekLegend.getAttribute('aria-pressed'), 'true');
  await page.getByRole('radio', { name: '按请求' }).click();
  await page.getByText('请求趋势').waitFor();
  await page.getByRole('button', { name: '统计周期' }).click();
  await page.getByRole('option', { name: '1 天', exact: true }).click();
  await page.locator('.usage-kpi-card').filter({ hasText: '总请求数' }).getByText('54', { exact: true }).waitFor();
  await page.locator('.usage-kpi-card').filter({ hasText: '消耗积分' }).getByText('40.15', { exact: true }).waitFor();
  const domesticUsage = page.getByRole('row').filter({ hasText: '示例国内账号' });
  const enterpriseUsage = page.getByRole('row').filter({ hasText: '示例企业账号' });
  await domesticUsage.getByRole('cell', { name: '18.4', exact: true }).waitFor();
  await enterpriseUsage.getByRole('cell', { name: '21.75', exact: true }).waitFor();
  await page.getByRole('radio', { name: '历史账本' }).click();
  await page.getByText(/近 180 天已保存的日报/).waitFor();
  await page.getByRole('cell', { name: '69', exact: true }).waitFor();
  await page.getByRole('tab', { name: '自动活动' }).click();
  await page.getByRole('heading', { name: '执行历史' }).waitFor();
  await page.getByRole('cell', { name: '今日已签到' }).waitFor();
  const intlBox = page.getByRole('checkbox', { name: '示例国际账号 自动签到' });
  assert.equal(await intlBox.getAttribute('aria-checked'), 'false');
  await intlBox.click();
  const checkinTime = page.getByRole('textbox', { name: '签到时间' });
  await checkinTime.fill('10:20');
  await page.getByRole('button', { name: '保存计划' }).click();
  await page.getByText('计划已保存').waitFor();
  await page.getByRole('radio', { name: '成长', exact: true }).click();
  await page.reload();
  await page.waitForFunction(() => !document.getElementById('save-settings').disabled);
  assert.equal(await intlBox.getAttribute('aria-checked'), 'true');
  assert.equal(await checkinTime.inputValue(), '10:20');
  assert.equal(await page.getByRole('radio', { name: '成长', exact: true }).getAttribute('aria-checked'), 'true');
  await page.getByRole('tab', { name: '用量' }).click();
  await page.getByText(/近 180 天已保存的日报/).waitFor();
});

test('independent activity toggle enables check-in for disabled accounts without enabling model routing', { timeout: 25_000 }, async t => {
  const server = createPreview();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage();
  await page.route('**/omc-suzune/accounts', route => route.fulfill({
    json: {
      accounts: [
        { auth_index: 'example-disabled', label: '示例停用国际', status: 'disabled', disabled: true, site: 'workbuddy-ai' },
      ],
    },
  }));
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  const card = page.locator('[data-slot="account-card"]').filter({ hasText: '示例停用国际' });
  await card.getByText('已停用', { exact: true }).waitFor();
  await card.getByRole('button', { name: '示例停用国际 详情' }).click();
  assert.equal(await card.getByRole('button', { name: '手动签到' }).count(), 0);

  await page.getByRole('tab', { name: '自动活动' }).click();
  const randomInput = page.getByRole('spinbutton', { name: '签到随机延迟（分钟）' });
  await randomInput.fill('30');
  await randomInput.blur();
  const toggle = page.getByRole('checkbox', { name: '示例停用国际 自动签到' });
  assert.equal(await toggle.getAttribute('aria-checked'), 'false');
  await toggle.click();
  await page.getByRole('button', { name: '保存计划' }).click();
  await page.getByText('计划已保存').waitFor();

  const saved = server.requests.filter(request => request.path === 'settings').at(-1);
  assert.equal(saved?.body?.checkin_by_account, true);
  assert.equal(saved?.body?.checkin_random_minutes, 30);
  assert.deepEqual(saved?.body?.checkin_accounts, { 'example-disabled': true });

  await page.getByRole('tab', { name: '账号', exact: true }).click();
  await card.getByText('已停用', { exact: true }).waitFor();
  await card.getByRole('button', { name: '手动签到' }).click();
  const confirm = page.getByRole('alertdialog');
  await confirm.waitFor();
  await confirm.getByRole('button', { name: '继续' }).click();
  await confirm.waitFor({ state: 'detached' });
  await card.getByText('签到成功').waitFor();
});

test('daily check-ins and growth rewards stay independent for disabled accounts', { timeout: 25_000 }, async t => {
  const server = createPreview({ demo: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } });
  const accounts = [
    { auth_index: 'off', label: '停用国内', disabled: true, status: 'disabled', site: 'workbuddy' },
    { auth_index: 'other', label: '启用国际', status: 'active', site: 'workbuddy-ai' },
    { auth_index: 'cn', label: '启用国内', status: 'active', site: 'workbuddy' },
    { auth_index: 'team', label: '企业账号', status: 'active', site: 'workbuddy', team: true },
  ];
  await page.route('**/omc-suzune/accounts', route => route.fulfill({ json: { accounts } }));
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  await page.getByRole('tab', { name: '自动活动' }).click();
  const box = name => page.getByRole('checkbox', { name, exact: true });
  const save = page.getByRole('button', { name: '保存计划' });
  const lastPlan = () => server.requests.filter(r => r.path === 'settings').at(-1).body;
  await box('停用国内 自动领奖').waitFor();
  assert.equal(await box('启用国际 自动领奖').count(), 0);
  assert.equal(await box('企业账号 自动签到').count(), 0);
  assert.equal(await page.locator('.activity-list').evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await page.getByRole('button', { name: '清空全部选择' }).click();
  await box('停用国内 自动领奖').click();
  await box('全选当前已启用账号的签到').click();
  assert.equal(await box('停用国内 自动签到').getAttribute('aria-checked'), 'false');
  await page.getByRole('textbox', { name: '领奖时间' }).fill('21:35');
  await save.click();
  await page.getByText('计划已保存').waitFor();
  assert.deepEqual(lastPlan().claim_accounts, { off: true });
  assert.deepEqual(lastPlan().checkin_accounts, { cn: true, other: true });
  assert.equal(lastPlan().auto_tasks, false);
  assert.equal(lastPlan().tasks_at, '21:35');
  await page.reload();
  await page.waitForFunction(() => !document.getElementById('save-settings').disabled);
  assert.equal(await box('停用国内 自动领奖').getAttribute('aria-checked'), 'true');
  assert.equal(await box('停用国内 自动签到').getAttribute('aria-checked'), 'false');
  await box('停用国内 自动签到').click();
  await box('停用国内 自动领奖').click();
  await save.click();
  await page.getByText('计划已保存').waitFor();
  assert.equal(lastPlan().claim_accounts, undefined);
  assert.equal(lastPlan().checkin_accounts.off, true);
  await page.getByRole('tab', { name: '账号', exact: true }).click();
  const card = page.locator('[data-slot="account-card"]').filter({ hasText: '停用国内' });
  await card.getByRole('button', { name: '停用国内 详情' }).click();
  await card.getByText('已停用', { exact: true }).waitFor();
  await card.getByRole('button', { name: '手动签到' }).waitFor();
  assert.equal(await card.getByRole('button', { name: /成长|旅行|领养|探活/ }).count(), 0);
  assert.ok(server.requests.every(r => r.method !== 'POST' || r.path === 'settings'));
});

test('usage skips frozen accounts, syncs restriction, and allows archived history for expired accounts', { timeout: 25_000 }, async t => {
  const server = createPreview();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage();
  let frozen1 = false;
  await page.route('**/omc-suzune/accounts', route => route.fulfill({
    json: {
      accounts: [
        { auth_index: 'example-1', label: '示例国内账号', status: 'active', site: 'workbuddy', frozen: frozen1, frozen_reason: frozen1 ? '账号异常' : undefined },
        { auth_index: 'example-expired', label: '已过期账号', status: 'active', site: 'workbuddy', expired: true },
      ],
    },
  }));
  const usageCalls = [];
  await page.route('**/omc-suzune/usage?*', route => {
    usageCalls.push(route.request().url());
    frozen1 = true;
    return route.fulfill({
      json: {
        requests: 2, credits: 5, truncated: true, restricted: true, granularity: 'day',
        days: [{ name: '2026-12-01', requests: 2, credits: 5 }],
        models: [{ name: 'model-example', requests: 2, credits: 5 }],
        series: [{ bucket: '2026-12-01', model: 'model-example', requests: 2, credits: 5 }],
      },
    });
  });
  const historyCalls = [];
  await page.route('**/omc-suzune/usage-history?*', route => {
    historyCalls.push(route.request().url());
    return route.fulfill({
      json: {
        days: route.request().url().includes('example-expired') ? [{ name: '2026-12-01', requests: 3, credits: 9 }] : [],
      },
    });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  await page.getByRole('tab', { name: '用量' }).click();
  const panel = page.getByRole('tabpanel', { name: '用量' });
  await panel.getByText('查询完成 · 已读取 1 / 1 个账号 · 1 个账号数据不完整').waitFor();
  assert.equal(usageCalls.length, 1);
  await panel.getByText(/历史账本可查 2 个/).waitFor();
  await panel.getByRole('radio', { name: '历史账本' }).click();
  await panel.getByText('查询完成 · 已读取 1 / 2 个账号 · 1 个无记录').waitFor();
  assert.ok(historyCalls.some(url => url.includes('example-expired')), 'expired account must be included in usage history');
  await page.getByRole('tab', { name: '账号', exact: true }).click();
  const card1 = page.locator('[data-slot="account-card"]').filter({ hasText: '示例国内账号' });
  await card1.getByText('已限制', { exact: true }).waitFor();
  await card1.getByRole('button', { name: '示例国内账号 详情' }).click();
  assert.equal(await card1.getByRole('button', { name: '恢复' }).count(), 1);
  await page.getByRole('tab', { name: '用量' }).click();
  await panel.getByText(/可查 0 个账号 · 历史账本可查 2 个/).waitFor();
});

test('usage supports custom date-time range selection with OMC TimeRangePicker', { timeout: 25_000 }, async t => {
  const server = createPreview({ demo: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}${resRoot}ui`);
  await page.getByRole('tab', { name: '用量' }).click();
  await page.getByText('积分趋势').waitFor();

  await page.getByRole('button', { name: '统计周期' }).click();
  await page.getByRole('button', { name: '自定义范围' }).click();
  await page.locator('.time-range-calendar').waitFor();
  const todayBtn = page.locator('.time-range-day.is-today');
  await todayBtn.click();
  await page.getByRole('textbox', { name: '开始时间' }).fill('0000');
  await page.getByRole('checkbox', { name: '至今' }).click();
  await page.getByTestId('time-range-apply').click();
  await page.getByText('每柱 1 小时（北京时间）').waitFor();
  assert.ok(server.requests.some(request => request.path === 'usage' && request.query?.start_at?.endsWith('00:00:00') && Boolean(request.query?.end_at)));
});
