#!/usr/bin/env node
'use strict';

// Public production assets only. First visit installs the real service worker;
// the second navigation measures the same browser after it takes control.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { chromium } = require('playwright');
const { requireProductionVersion } = require('./verify-production-version');
const baseUrl = String(process.argv[2] || 'https://neonyke.davidkozdra.workers.dev').replace(/\/$/, '');
const output = process.argv[3] || '/tmp/neonyke-production-startup.json';

async function main() {
  const versionGate = process.argv.includes('--require-workspace-version') ? await requireProductionVersion(baseUrl) : null;
  const browser = await chromium.launch({ headless: true });
  const report = { baseUrl, startedAt: new Date().toISOString(), errors: [], visits: [], versionGate };
  try {
    const context = await browser.newContext({ viewport: { width: 960, height: 720 }, serviceWorkers: 'allow' });
    const creditsRequests = [];
    context.on('request', request => {
      if (new URL(request.url()).pathname.startsWith('/assets/credits-images/')) creditsRequests.push(request.url());
    });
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
          buildVersion: globalThis.NeoNyke?.multiplayer?.LOCAL_BUILD_VERSION,
          pageResources: resources.length, pageTransferBytes: resources.reduce((n, r) => n + r.transferSize, 0),
          creditsResources: resources.filter(r => r.name.includes('/assets/credits-images/')).map(r => r.name),
          largestResources: resources.sort((a, b) => b.transferSize - a.transferSize).slice(0, 8)
            .map(r => ({ url: r.name, transferBytes: r.transferSize, decodedBytes: r.decodedBodySize })) };
      });
      report.visits.push({ kind, ...visit });
      if (versionGate && visit.buildVersion !== versionGate.expected.buildVersion) throw new Error(`Browser build differs from gate: ${visit.buildVersion}`);
      if (kind === 'cold-browser') {
        await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 60000 });
        report.serviceWorkerControlledMs = await page.evaluate(() => performance.now());
        report.caches = await page.evaluate(async () => {
          const names = await caches.keys();
          return Promise.all(names.map(async name => ({ name, entries: (await (await caches.open(name)).keys()).length })));
        });
      }
    }
    if (process.argv.includes('--check-credits')) {
      report.credits = { requestsBeforeOpening: [...creditsRequests] };
      if (creditsRequests.length) throw new Error('Credits media downloaded before opening the credits panel');
      const responsePromise = page.waitForResponse(response => new URL(response.url()).pathname === '/assets/credits-images/smudge.webp');
      await page.locator('#creditsBtn').click();
      await page.waitForFunction(() => {
        const images = [...document.querySelectorAll('#creditsPanel img.credits-image')];
        return images.length === 6 && images.every(image => image.complete && image.naturalWidth > 0);
      });
      const response = await responsePromise;
      const bytes = await response.body();
      report.credits.loaded = await page.locator('#creditsPanel img.credits-image').evaluateAll(images => images.map(image => ({
        url: new URL(image.src).pathname, width: image.naturalWidth, height: image.naturalHeight,
      })));
      report.credits.smudgeBytes = bytes.length;
      report.credits.smudgeSha256 = createHash('sha256').update(bytes).digest('hex');
      report.credits.originalJpegRequested = creditsRequests.some(url => new URL(url).pathname.endsWith('/smudge.jpg'));
      if (!response.ok() || report.credits.originalJpegRequested) throw new Error('Credits delivery asset check failed');
      if (versionGate && report.credits.smudgeSha256 !== versionGate.assets.find(asset => asset.url.endsWith('/smudge.webp')).localSha256) {
        throw new Error('Browser received a different credits asset than the verified workspace image');
      }
      await page.waitForFunction(async () => {
        for (const name of await caches.keys()) {
          const requests = await (await caches.open(name)).keys();
          if (requests.some(request => new URL(request.url).pathname.endsWith('/smudge.webp'))) return true;
        }
        return false;
      });
      await context.setOffline(true);
      await page.reload({ waitUntil: 'load' });
      await page.waitForFunction(() => __startup.bootReadyMs != null);
      await page.locator('#creditsBtn').click();
      await page.waitForFunction(() => {
        const image = document.querySelector('#creditsPanel img[src$="smudge.webp"]');
        return image?.complete && image.naturalWidth === 216;
      });
      report.credits.offlineReloadPassed = true;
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
