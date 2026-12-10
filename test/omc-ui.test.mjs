import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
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
  page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()); });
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
  await plugin.waitForSelector('details.account');
  await plugin.waitForFunction(() => document.body.textContent.includes('已刷新'));

  assert.equal(await plugin.locator('details.account').count(), 2);
  assert.match(await plugin.locator('details.account').first().innerText(), /39\.75/);
  assert.equal(await plugin.getByRole('heading', { level: 1 }).innerText(), '铃音');

  await plugin.getByRole('button', { name: '国内版 1' }).click();
  assert.equal(await plugin.locator('details.account').count(), 1);
  assert.equal(await plugin.locator('.reading-value').innerText(), '39.75');
  await plugin.getByRole('radio', { name: '紧凑' }).click();
  await plugin.waitForSelector('.accounts.compact');
  await plugin.locator('details.account summary').click();
  await plugin.getByRole('checkbox', { name: /选中 示例国内账号/ }).click();
  await plugin.getByRole('button', { name: '路由模型' }).click();
  await plugin.getByText('model-example', { exact: true }).waitFor();
  const range = plugin.getByRole('combobox', { name: /用量时间范围/ });
  assert.equal(await range.count(), 1);
  await range.selectOption('30');
  assert.equal(await range.inputValue(), '30');

  await plugin.getByRole('button', { name: '手动签到' }).click();
  const confirm = plugin.getByRole('alertdialog');
  await confirm.waitFor();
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
  await plugin.getByText('model-example', { exact: true }).waitFor();
  await page.locator('html').evaluate(el => { el.style.setProperty('--accent', '#8453de'); el.style.setProperty('--font-ui', 'serif'); });
  await plugin.waitForFunction(() => getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() === '#8453de');
  assert.equal(await plugin.locator('body').evaluate(el => getComputedStyle(el).fontFamily), 'serif');
  const layout = await plugin.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    accountVisible: Boolean(document.querySelector('details.account')?.getBoundingClientRect().width),
  }));
  assert.equal(layout.accountVisible, true);
  assert.ok(layout.scrollWidth <= layout.innerWidth + 1, `horizontal overflow: ${JSON.stringify(layout)}`);

  await plugin.getByRole('tab', { name: '账号池' }).click();
  await plugin.getByRole('tabpanel', { name: '账号池' }).waitFor({ state: 'visible' });
  await plugin.getByRole('button', { name: '批量探活' }).click();
  await plugin.getByText('登录有效 · Example').waitFor();
  const filePicker = plugin.locator('[data-file-picker]');
  assert.equal(await filePicker.locator('input[type="file"]').isHidden(), true);
  await filePicker.getByRole('button', { name: '选择 JSON 文件' }).waitFor();

  const fileInput = filePicker.locator('input[type="file"]');
  await fileInput.setInputFiles({ name: 'accounts.json', mimeType: 'application/json', buffer: Buffer.from('[]') });
  await filePicker.getByText('accounts.json').waitFor();
  await plugin.getByRole('button', { name: '增量导入' }).click();
  const importConfirm = plugin.getByRole('alertdialog');
  await importConfirm.waitFor();
  await importConfirm.getByRole('button', { name: '继续' }).click();
  await importConfirm.waitFor({ state: 'detached' });
  await plugin.getByText(/新增 1/).waitFor();
  assert.equal(await fileInput.inputValue(), '');
  await filePicker.getByText('未选择文件').waitFor();
  assert.equal(await plugin.evaluate(() => document.activeElement?.textContent?.trim()), '增量导入');
  const importRequest = server.requests.find(request => request.path === 'import');
  assert.ok(importRequest);
  assert.deepEqual(importRequest.body.data, []);

  await plugin.getByRole('tab', { name: '自动活动' }).click();
  await plugin.waitForFunction(() => !document.getElementById('save-settings').disabled);
  await plugin.getByText('自动活动记录无法持久化：状态目录不可写').waitFor();
  assert.equal(await plugin.locator('input[type="time"]').count(), 0);
  assert.equal(await plugin.locator('input[type="number"]').count(), 0);
  const checkin = plugin.getByRole('textbox', { name: '签到时间' });
  await checkin.fill('0905');
  await checkin.blur();
  assert.equal(await checkin.inputValue(), '09:05');
  const minutes = plugin.getByRole('spinbutton', { name: '旅行间隔（分钟）' });
  const beforeMinutes = Number(await minutes.inputValue());
  await plugin.getByRole('button', { name: '增加旅行间隔' }).click();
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

  await plugin.getByRole('tab', { name: '账号', exact: true }).click();
  if (await plugin.getByRole('button', { name: '清除' }).count()) await plugin.getByRole('button', { name: '清除' }).click();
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

  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(base + resRoot + 'ui');
  await page.locator('html[data-theme-mode="light"]').waitFor({ state: 'attached' });
  assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
});
