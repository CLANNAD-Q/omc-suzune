import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createPreview } from './preview.mjs';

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
  page.on('pageerror', error => pageErrors.push(error.message));

  const base = `http://127.0.0.1:${server.address().port}`;
  await page.goto(base + '/', { waitUntil: 'networkidle' });
  const plugin = page.frames().find(frame => frame.url().includes('/resource/plugins/omc-suzune/ui'));
  assert.ok(plugin, 'plugin frame should be mounted');
  await plugin.waitForSelector('details.account');
  await plugin.waitForFunction(() => document.body.textContent.includes('已刷新'));

  assert.equal(await plugin.locator('details.account').count(), 2);
  assert.match(await plugin.locator('details.account').first().innerText(), /39\.75/);
  assert.equal(await plugin.getByRole('heading', { level: 1 }).innerText(), '铃音');

  const hostPrimary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
  assert.equal(await plugin.evaluate(() => document.documentElement.dataset.themeMode), 'dark');
  assert.equal(await plugin.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim()), hostPrimary);

  await page.getByRole('button', { name: '浅色' }).click();
  const lightPrimary = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--primary').trim());
  await plugin.waitForFunction(expected => document.documentElement.dataset.themeMode === 'light' && getComputedStyle(document.documentElement).getPropertyValue('--primary').trim() === expected, lightPrimary);
  assert.equal(await plugin.evaluate(() => document.documentElement.dataset.theme), 'light');

  await page.setViewportSize({ width: 480, height: 900 });
  await plugin.waitForTimeout(250);
  const layout = await plugin.evaluate(() => ({
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    accountVisible: Boolean(document.querySelector('details.account')?.getBoundingClientRect().width),
  }));
  assert.equal(layout.accountVisible, true);
  assert.ok(layout.scrollWidth <= layout.innerWidth + 1, `horizontal overflow: ${JSON.stringify(layout)}`);

  await plugin.getByRole('tab', { name: '账号池' }).click();
  await plugin.getByRole('tabpanel', { name: '账号池' }).waitFor({ state: 'visible' });
  assert.equal(pageErrors.length, 0, pageErrors.join('\n'));
});