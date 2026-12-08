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
    '/usr/bin/google-chrome',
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
  t.after(() => new Promise(resolve => server.close(resolve)));

  const browser = await chromium.launch({ headless: true, executablePath: browserExecutable() });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const pageErrors = [];
  page.on('console', message => { if (message.type() === 'error') pageErrors.push(message.text()); });
  page.on('pageerror', error => pageErrors.push(error.message));

  const base = `http://127.0.0.1:${server.address().port}`;
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const plugin = page.frames().find(frame => frame.url() === base + resRoot + "ui");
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
  assert.equal(await plugin.locator('.account-body select').count(), 0);
  const range = plugin.getByRole('button', { name: '\u7528\u91cf\u65f6\u95f4\u8303\u56f4' });
  await range.click();
  const rangeMenu = plugin.getByRole('listbox', { name: '\u7528\u91cf\u65f6\u95f4\u8303\u56f4' });
  await rangeMenu.waitFor();
  assert.equal(await rangeMenu.getByRole('option').count(), 3);
  assert.equal(await rangeMenu.getByRole('option', { name: '7 \u5929' }).getAttribute('aria-selected'), 'true');
  await rangeMenu.getByRole('option', { name: '30 \u5929' }).click();
  assert.equal((await range.textContent())?.trim(), '30 \u5929');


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
  await plugin.getByRole('tab', { name: '自动活动' }).click();
  await plugin.waitForFunction(() => !document.getElementById('save-settings').disabled);
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto(base + resRoot + 'ui');
  await page.locator('html[data-theme-mode="light"]').waitFor({ state: 'attached' });
  assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
});