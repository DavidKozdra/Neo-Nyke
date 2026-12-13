#!/usr/bin/env node
'use strict';

// Public production assets only. First visit installs the real service worker;
// the second navigation measures the same browser after it takes control.
const fs = require('node:fs');
const { chromium } = require('playwright');
const baseUrl = String(process.argv[2] || 'https://neonyke.davidkozdra.workers.dev').replace(/\/$/, '');
const output = process.argv[3] || '/tmp/neonyke-production-startup.json';

async function main() {
  const browser = await chromium.launch({ headless: true });
  const report = { baseUrl, startedAt: new Date().toISOString(), errors: [], visits: [] };
  try {
    const context = await browser.newContext({ viewport: { width: 960, height: 720 }, serviceWorkers: 'allow' });
    await context.addInitScript(() => {
      performance.setResourceTimingBufferSize(2000);
      globalThis.__startup = { bootReadyMs: null, lcp: null, cls: 0 };
      const observer = new MutationObserver(() => {
        const boot = document.getElementById('bootLoading');
        if (__startup.bootReadyMs == null && boot?.classList.contains('boot-loading--done')) {
          __startup.bootReadyMs = performance.now();
          observer.disconnect();
        }
      });
      observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) __startup.lcp = { timeMs: entry.startTime,
          element: entry.element?.className || entry.element?.tagName || null, url: entry.url || null };
      }).observe({ type: 'largest-contentful-paint', buffered: true });
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) if (!entry.hadRecentInput) __startup.cls += entry.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const page = await context.newPage();
    page.on('pageerror', error => report.errors.push(error.message));
    for (const kind of ['cold-browser', 'service-worker-warm']) {
      await page.goto(baseUrl, { waitUntil: 'load', timeout: 60000 });
      await page.waitForFunction(() => __startup.bootReadyMs != null, undefined, { timeout: 30000 });
      await page.locator('#altModesBtn').waitFor({ state: 'visible' });
      const visit = await page.evaluate(() => {
        const nav = performance.getEntriesByType('navigation')[0];
        const resources = performance.getEntriesByType('resource');
        return { ...__startup, ttfbMs: nav.responseStart - nav.startTime,
          domContentLoadedMs: nav.domContentLoadedEventEnd, loadMs: nav.loadEventEnd,
          fcpMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
          controlled: !!navigator.serviceWorker.controller,
          pageResources: resources.length, pageTransferBytes: resources.reduce((n, r) => n + r.transferSize, 0),
          largestResources: resources.sort((a, b) => b.transferSize - a.transferSize).slice(0, 8)
            .map(r => ({ url: r.name, transferBytes: r.transferSize, decodedBytes: r.decodedBodySize })) };
      });
      report.visits.push({ kind, ...visit });
      if (kind === 'cold-browser') {
        await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 60000 });
        report.serviceWorkerControlledMs = await page.evaluate(() => performance.now());
        report.caches = await page.evaluate(async () => {
          const names = await caches.keys();
          return Promise.all(names.map(async name => ({ name, entries: (await (await caches.open(name)).keys()).length })));
        });
      }
    }
    await context.close();
  } catch (error) { report.failure = error.stack || String(error); process.exitCode = 1; }
  finally {
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
    await browser.close();
    console.log(JSON.stringify(report));
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
