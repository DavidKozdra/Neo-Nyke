#!/usr/bin/env node
'use strict';

// Real Chromium scenarios for the item regression sweep. Fixtures establish
// inventory/enemy state; gameplay, UI handlers, transport and authority stay real.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
  const category = process.argv[2] || 'all';
  const output = process.env.NEONYKE_E2E_OUTPUT || '/tmp/neonyke-item-e2e';
  await fs.mkdir(output, { recursive: true });
  const report = { startedAt: new Date().toISOString(), category, scenarios: [], browserErrors: [] };
  const browser = await chromium.launch({ headless: true });
  let server;
  const contexts = [];
  const pages = [];
  async function makePage(baseUrl, name) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, serviceWorkers: 'block' });
    contexts.push(context);
    await context.addInitScript(apiBase => {
      globalThis.NEO_MULTIPLAYER_API_BASE = apiBase;
      localStorage.setItem('neonyke:settings', JSON.stringify({ gameplay: { pauseOnBlur: false } }));
    }, `${baseUrl}/api/multiplayer`);
    const page = await context.newPage();
    pages.push(page);
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => report.browserErrors.push({ page: name, kind: 'pageerror', message: error.message, stack: error.stack }));
    page.on('console', message => {
      if (message.type() === 'error') report.browserErrors.push({ page: name, kind: 'console', message: message.text() });
    });
    await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
    // The public methods exist before async boot finishes loading assets/state.
    // Start fixtures only after the same boot gate that admits normal UI input.
    await page.waitForFunction(() => typeof globalThis.Neo?.startPractice === 'function'
      && globalThis.Neo?.gameState === 'menu'
      && !document.querySelector('#bootLoading:not(.boot-loading--done)'));
    return page;
  }
  async function check(name, run) {
    const started = Date.now();
    try {
      const evidence = await run();
      report.scenarios.push({ name, passed: true, durationMs: Date.now() - started, ...(evidence ? { evidence } : {}) });
      console.log(`PASS ${name}`);
    } catch (error) {
      const failure = { name, passed: false, durationMs: Date.now() - started, error: error.stack || String(error) };
      report.scenarios.push(failure);
      console.error(`FAIL ${name}: ${error.message}`);
      for (let index = 0; index < pages.length; index++) {
        await pages[index].screenshot({ path: path.join(output, `failure-${report.scenarios.length}-${index}.png`) }).catch(() => {});
      }
    }
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
  }
  try {
    const { startItemAuthorityServer } = require('./item-authority-server');
    server = await startItemAuthorityServer({ port: 0 });
    report.baseUrl = server.baseUrl;
    console.log(`Item E2E: ${category} at ${server.baseUrl}`);
    if (['all', 'combat', 'acquisition'].includes(category)) {
      const page = await makePage(server.baseUrl, 'local');
      if (category !== 'acquisition') {
        await require('./item-combat-scenarios').runCombatScenarios({ page, check });
      }
      if (category !== 'combat') {
        await require('./item-acquisition-scenarios').runAcquisitionScenarios({ page, check });
      }
      await page.screenshot({ path: path.join(output, 'local-final.png') });
    }
    if (['all', 'multiplayer'].includes(category)) {
      const host = await makePage(server.baseUrl, 'host');
      const guest = await makePage(server.baseUrl, 'guest');
      await require('./item-network-scenarios').runNetworkScenarios({ host, guest, server, check });
      await host.screenshot({ path: path.join(output, 'multiplayer-final.png') });
    }
    await check('No browser JavaScript or console errors', async () => assert.deepEqual(report.browserErrors, []));
  } catch (error) {
    report.fatalError = error.stack || String(error);
    console.error(report.fatalError);
  } finally {
    report.finishedAt = new Date().toISOString();
    report.passed = report.scenarios.filter(item => item.passed).length;
    report.failed = report.scenarios.filter(item => !item.passed).length;
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2));
    await Promise.all(contexts.map(context => context.close().catch(() => {})));
    await browser.close();
    await server?.close();
    console.log(JSON.stringify({ passed: report.passed, failed: report.failed, fatalError: report.fatalError, report: path.join(output, 'report.json') }));
    if (report.failed || report.fatalError) process.exitCode = 1;
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
