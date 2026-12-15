#!/usr/bin/env node
// Run against the source tree or a local build, e.g. npm run test:confetti -- dist
import { chromium } from 'playwright';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { output: { type: 'string' }, renderer: { type: 'string' }, frames: { type: 'boolean' } },
});
const root = path.resolve(positionals[0] || '.');
const output = path.resolve(values.output || 'coverage/confetti/latest');
const renderer = await fs.readFile(values.renderer || path.join(root, 'js/ui/unlock-banner.js'), 'utf8');
const viewport = { width: 1600, height: 960 };
const seed = 341;
const fps = 90;
await fs.mkdir(output, { recursive: true });
if (values.frames) await fs.mkdir(path.join(output, 'frames'), { recursive: true });

// Use the real HUD for the reported failure. Serve the local files through
// Playwright so the test needs neither a running server nor an existing save.
async function enterPractice(page) {
  const origin = 'http://localhost:5173';
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    const file = path.resolve(root, decodeURIComponent(url.pathname.slice(1)));
    if (url.origin !== origin || !file.startsWith(root + path.sep)) return route.abort();
    // An optional control run can swap just the renderer and keep the game identical.
    if (values.renderer && url.pathname === '/js/ui/unlock-banner.js') {
      return route.fulfill({ contentType: 'application/javascript', body: renderer });
    }
    if (!(await fs.stat(file).catch(() => null))?.isFile()) return route.fulfill({ status: 404 });
    return route.fulfill({ path: file });
  });
  await page.goto(origin + '/index.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.Neo?.gameState === 'menu' && !document.querySelector('#bootLoading'));
  await page.locator('#altModesBtn').click();
  await page.locator('.altmodes-tab[data-tab="testing"]').click();
  await page.locator('#altModePracticeBtn').click();
  await page.locator('#choose [data-char="metao"]').click();
  await page.locator('#go').click();
  await page.waitForFunction(() => Neo.gameState === 'play' && Neo.player && !Neo.isOverlayBlockingInput());
  await page.mouse.move(1090, 489);
}

// This runs inside Chromium. Only confetti receives the fixed timestamps and
// seed. Restore the browser functions before yielding to the game's own loop.
function prepareBurst({ seed, fps, record }) {
  const pending = [];
  if (record) window.overlayFrames = [];
  let frame = 0;
  window.advanceBurst = limit => {
    const schedule = window.requestAnimationFrame;
    const random = Math.random;
    try {
      window.requestAnimationFrame = callback => pending.push(callback);
      if (!frame) {
        Math.random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
        performance.now = () => 0;
        Neo.spawnConfetti({ y: innerHeight * 0.22, count: 140 });
      }
      while (pending.length && frame < limit) {
        pending.shift()(++frame * 1000 / fps);
        // Save only the transparent overlay at 30 fps, including the final frame.
        if (record && (frame % 3 === 0 || !pending.length)) {
          const png = document.getElementById('confettiCanvas').toDataURL();
          window.overlayFrames.push({ frame, data: png.split(',')[1] });
        }
      }
    } finally {
      delete performance.now;
      window.requestAnimationFrame = schedule;
      Math.random = random;
    }
    const canvas = document.getElementById('confettiCanvas');
    const { width, height } = canvas;
    const rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data;
    let pixels = 0;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i]) pixels++;
    return { frame, pixels, pending: pending.length };
  };
}

const browser = await chromium.launch();
const report = {
  chromium: browser.version(), viewport, seed, fps,
  rendererSha256: createHash('sha256').update(renderer).digest('hex'), runs: [],
};
try {
  for (const dpr of [0.75, 0.5, 0.8, 0.9, 1, 1.25, 2, 3]) {
    const page = await browser.newPage({ viewport, deviceScaleFactor: dpr, serviceWorkers: 'block' });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const inGame = dpr === 0.75;
    if (inGame) {
      await enterPractice(page);
    } else {
      await page.setContent('<div id="wrap"></div><script>window.Neo = {};</script>');
      await page.addScriptTag({ content: renderer });
    }
    const record = inGame && values.frames;
    if (record) await page.screenshot({ path: path.join(output, 'background.png') });
    await page.evaluate(prepareBurst, { seed, fps, record });
    const active = await page.evaluate(fps => window.advanceBurst(fps), fps);
    if (inGame) await page.screenshot({ path: path.join(output, 'active.png') });
    // The longest particle lifetime is 3 s. A hanging loop must also fail.
    const end = await page.evaluate(fps => window.advanceBurst(4 * fps), fps);
    if (inGame) await page.screenshot({ path: path.join(output, 'finished.png') });
    if (record) {
      for (const { frame, data } of await page.evaluate(() => window.overlayFrames)) {
        await fs.writeFile(path.join(output, 'frames', String(frame).padStart(3, '0') + '.png'), data, 'base64');
      }
    }
    const passed = active.pixels > 0 && active.pending === 1 && !end.pending && !end.pixels && !errors.length;
    report.runs.push({ dpr, inGame, active, end, errors, passed });
    console.log(passed ? 'PASS' : 'FAIL', 'DPR', dpr, '| active', active.pixels, '| remaining', end.pixels,
      '| pending frames', end.pending);
    if (!passed) process.exitCode = 1;
    await page.close();
  }
} finally {
  await browser.close();
  await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(report, null, 2) + '\n');
  console.log('Confetti evidence saved in', output);
}
