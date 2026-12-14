#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { chromium } from 'playwright';

const url = process.argv[2] || 'http://127.0.0.1:5184/index.html';
const output = path.resolve(process.argv[3] || '/tmp/neonyke-startup-cpu');
await fs.mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    window.__startupLongTasks = [];
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.__startupLongTasks.push({ start: entry.startTime, duration: entry.duration });
    }).observe({ type: 'longtask', buffered: true });
  });
  const cdp = await context.newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.start');
  await cdp.send('Tracing.start', { categories: 'devtools.timeline,v8,blink.user_timing,disabled-by-default-v8.cpu_profiler', transferMode: 'ReturnAsStream' });
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => globalThis.Neo?.gameState === 'menu' && !document.querySelector('#bootLoading'), null, { timeout: 60000 });
  const readyMs = await page.evaluate(() => performance.now());
  await page.waitForTimeout(2000);
  const metrics = await page.evaluate(() => ({ longTasks: window.__startupLongTasks,
    navigation: performance.getEntriesByType('navigation')[0]?.toJSON(),
    resources: performance.getEntriesByType('resource').map(r => ({ name: r.name, duration: r.duration, bytes: r.transferSize })),
  }));
  const { profile } = await cdp.send('Profiler.stop');
  await fs.writeFile(path.join(output, 'startup.cpuprofile'), JSON.stringify(profile));
  const traceDone = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
  await cdp.send('Tracing.end');
  const { stream } = await traceDone;
  const chunks = [];
  for (;;) {
    const chunk = await cdp.send('IO.read', { handle: stream });
    chunks.push(Buffer.from(chunk.data, chunk.base64Encoded ? 'base64' : 'utf8'));
    if (chunk.eof) break;
  }
  await cdp.send('IO.close', { handle: stream });
  await fs.writeFile(path.join(output, 'trace.json.gz'), gzipSync(Buffer.concat(chunks)));
  const nodes = new Map(profile.nodes.map(n => [n.id, n]));
  const parents = new Map();
  for (const node of profile.nodes) for (const child of node.children || []) parents.set(child, node.id);
  const self = new Map(), inclusive = new Map();
  for (let i = 0; i < profile.samples.length; i++) {
    const id = profile.samples[i], ms = profile.timeDeltas[i] / 1000;
    self.set(id, (self.get(id) || 0) + ms);
    for (let current = id; current != null; current = parents.get(current)) inclusive.set(current, (inclusive.get(current) || 0) + ms);
  }
  const summarize = samples => [...samples].sort((a,b) => b[1]-a[1]).slice(0,35).map(([id,ms]) => ({
    ms: +ms.toFixed(2), name: nodes.get(id).callFrame.functionName,
    url: nodes.get(id).callFrame.url, line: nodes.get(id).callFrame.lineNumber + 1,
  }));
  const result = { url, cpuSlowdown: 4, serviceWorkers: 'blocked', networkThrottling: 'none', readyMs,
    errors, self: summarize(self), inclusive: summarize(inclusive), ...metrics };
  await fs.writeFile(path.join(output, 'summary.json'), JSON.stringify(result,null,2));
  console.log(JSON.stringify({ readyMs, longTasks: metrics.longTasks, self: result.self.slice(0,12), inclusive: result.inclusive.slice(0,18), errors }));
} finally { await browser.close(); }
