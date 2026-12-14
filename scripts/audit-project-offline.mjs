#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import versionApi from './verify-production-version.js';

const baseUrl = process.argv[2] || 'http://127.0.0.1:5185';
const output = path.resolve(process.argv[3] || '/tmp/neonyke-project-offline');
await fs.mkdir(output, { recursive: true });
const report = { baseUrl, startedAt: new Date().toISOString(), devices: [] };
report.versionGate = await versionApi.verifyProductionVersion(baseUrl, { full: true });
assert.ok(report.versionGate.passed, report.versionGate.failure);
const browser = await chromium.launch({ headless: true });
try {
  for (const device of ['desktop', 'mobile']) {
    const context = await browser.newContext({ viewport: device === 'mobile' ? { width:390,height:844 } : { width:1440,height:1000 },
      isMobile: device === 'mobile', hasTouch: device === 'mobile' });
    const page = await context.newPage();
    page.setDefaultTimeout(30000);
    const result = { device, errors: [] };
    page.on('pageerror', error => result.errors.push(error.message));
    try {
      await page.goto(`${baseUrl}/index.html`);
      await page.waitForFunction(() => Neo.gameState === 'menu' && !document.querySelector('#bootLoading'));
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.waitForFunction(() => !!navigator.serviceWorker.controller);
      await page.waitForFunction(async () => !!(await caches.match('/assets/i18n/es.json')));
      result.caches = await page.evaluate(async () => Promise.all((await caches.keys()).map(async name => ({ name, entries:(await (await caches.open(name)).keys()).length }))));
      await context.setOffline(true);
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => Neo.gameState === 'menu' && !document.querySelector('#bootLoading'));
      result.navigatorOnline = await page.evaluate(() => navigator.onLine);
      // Prove the network is unavailable using an uncached, network-only URL.
      // navigator.onLine is not a reliable signal in every Chromium version.
      result.networkProbeFailed = await page.evaluate(async () => {
        try { await fetch('/api/__audit_offline_probe__', { cache: 'no-store' }); return false; }
        catch { return true; }
      });
      assert.equal(result.networkProbeFailed, true, 'Uncached network request must fail while offline');
      result.offlineBoot = true;
      const dismiss = page.locator('#orientationPrompt:not(.hidden) [data-orientation-action="continue"]');
      if (await dismiss.isVisible()) await dismiss.click();
      await page.locator('#settingsBtn').click();
      await page.locator('.stab[data-tab="language"]').click();
      await page.locator('#stab-language select').selectOption('es');
      await page.waitForFunction(() => document.documentElement.lang === 'es' && document.querySelector('#settingsBtn').textContent !== 'SETTINGS');
      await page.locator('#stab-language select').selectOption('en');
      await page.waitForFunction(() => document.documentElement.lang === 'en' && document.querySelector('#settingsBtn').textContent === 'SETTINGS');
      result.offlineLanguageSwitch = true;
      await page.locator('#settingsClose').click();
      await page.locator('#altModesBtn').click();
      await page.locator('.altmodes-tab[data-tab="testing"]').click();
      await page.locator('#altModePracticeBtn').click();
      if (await dismiss.isVisible()) await dismiss.click();
      await page.locator('#go').click();
      await page.waitForFunction(() => Neo.gameState === 'play' && !!Neo.player);
      const start = await page.evaluate(() => Neo.player.x);
      await page.keyboard.down('d');
      await page.waitForFunction(x => Math.abs(Neo.player.x-x)>8, start);
      await page.keyboard.up('d');
      result.offlinePlay = true;
      await page.screenshot({ path:path.join(output, `${device}-offline-play.png`) });
      assert.deepEqual(result.errors, []);
      result.passed = true;
    } catch (error) { result.passed = false; result.failure = error.stack; }
    report.devices.push(result);
    await context.close();
  }
} finally {
  await browser.close();
  report.finishedAt = new Date().toISOString();
  await fs.writeFile(path.join(output,'report.json'), JSON.stringify(report,null,2));
}
console.log(JSON.stringify(report.devices));
if (report.devices.some(result => !result.passed)) process.exitCode = 1;
