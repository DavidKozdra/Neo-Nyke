#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const { chromium } = require('playwright');
const { installNetworkProbe } = require('./e2e/multiplayer-network-probe');
const { requireProductionVersion, observeAuthorityVersion, assertAuthorityVersion } = require('./verify-production-version');
const baseUrl = String(process.argv[2] || 'http://127.0.0.1:8787').replace(/\/$/, '');
const output = process.argv[3] || '/tmp/neonyke-production-input.json';
const gpuMode = process.argv.find(arg => arg.startsWith('--gpu='))?.slice(6) || 'default';
if (!['default', 'native'].includes(gpuMode)) throw new RangeError('--gpu must be default or native');

async function main() {
  const versionGate = process.argv.includes('--require-workspace-version') ? await requireProductionVersion(baseUrl) : null;
  const browser = await chromium.launch({ headless: true, ...(gpuMode === 'native' ? {
    channel: 'chromium', args: ['--enable-gpu', '--use-gl=angle', '--use-angle=gl'],
  } : {}) });
  const report = { baseUrl, gpuMode, startedAt: new Date().toISOString(), errors: [], input: null, versionGate };
  const contexts = [];
  const pages = [];
  const authorityVersions = [];
  try {
    const browserSession = await browser.newBrowserCDPSession();
    const { gpu } = await browserSession.send('SystemInfo.getInfo');
    report.browserGraphics = { devices: gpu.devices, features: gpu.featureStatus };
    await browserSession.detach();
    for (let index = 0; index < 2; index += 1) {
      const context = await browser.newContext({ viewport: { width: 960, height: 720 }, serviceWorkers: 'block' });
      contexts.push(context);
      await context.addInitScript(apiBase => {
        globalThis.NEO_MULTIPLAYER_API_BASE = apiBase;
        localStorage.setItem('neonyke:settings', JSON.stringify({ gameplay: { pauseOnBlur: false } }));
      }, `${baseUrl}/api/multiplayer`);
      const page = await context.newPage(); pages.push(page);
      if (versionGate) authorityVersions.push(observeAuthorityVersion(page));
      page.on('pageerror', error => report.errors.push({ index, message: error.message }));
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.locator('#altModesBtn').click();
      await page.locator('.altmodes-tab[data-tab="online"]').click();
      await page.locator('#multiplayerBtn').click();
      await page.waitForFunction(() => !document.querySelector('#multiplayerCreateRoom').disabled);
    }
    const [host, guest] = pages;
    if (await host.locator('#multiplayerVisibilityToggle').getAttribute('data-visibility') !== 'private') {
      await host.locator('#multiplayerVisibilityToggle').click();
    }
    await host.locator('#multiplayerCreateRoom').click();
    await host.waitForFunction(() => Neo.gameSession?.status === 'waiting');
    report.roomCode = await host.evaluate(() => Neo.gameSession.roomCode);
    await guest.locator('#multiplayerRoomCode').fill(report.roomCode);
    await guest.locator('#multiplayerJoinRoom').click();
    await guest.waitForFunction(() => Neo.gameSession?.status === 'waiting');
    if (versionGate) versionGate.authorities = await Promise.all(pages.map((page, index) => assertAuthorityVersion(page, authorityVersions[index])));
    await host.locator('#coopLobbyPicker [data-char="princess"]').click();
    await guest.locator('#coopLobbyPicker [data-char="thorn_knight"]').click();
    await Promise.all(pages.map(page => page.locator('#coopLobbyReady').click()));
    await Promise.all(pages.map(page => page.waitForFunction(() => Neo.gameSession?.status === 'running' && Neo.multiplayerGameView?.active)));
    // A second peer remains connected/projected. Only the foreground user's
    // canvas paints, avoiding four software rasterizers in an input sample.
    await guest.evaluate(() => { document.body.style.visibility = 'hidden'; Neo.draw = () => Neo.multiplayerGameView.syncPresentation(); });
    await host.bringToFront();
    await host.evaluate(() => {
      globalThis.__multiplayerSoak = { metrics: { phase: 'steady' }, setPhase(phase) { this.metrics.phase = phase; } };
    });
    await host.evaluate(installNetworkProbe, { index: 0 });
    await host.evaluate(() => {
      const view = Neo.multiplayerGameView;
      const probe = globalThis.__humanInputProbe = { movement: [], predictions: [], frames: [], pending: null, pointerAt: null, stopped: false };
      let previousFrame;
      window.addEventListener('keydown', event => {
        if (!['KeyW', 'KeyA', 'KeyS', 'KeyD'].includes(event.code) || event.repeat || !Neo.player || Neo.player.downed) return;
        probe.pending = { code: event.code, at: performance.now(), x: Neo.player.x, y: Neo.player.y };
      }, true);
      window.addEventListener('pointerdown', event => { if (event.button === 0) probe.pointerAt = performance.now(); }, true);
      const original = view._predictCombatEvent;
      view._predictCombatEvent = function(...args) {
        const started = performance.now();
        const result = original.apply(this, args);
        if (probe.pointerAt != null) {
          probe.predictions.push({ eventType: args[0], handlerDelayMs: started - probe.pointerAt,
            completedMs: performance.now() - probe.pointerAt });
          probe.pointerAt = null;
        }
        return result;
      };
      function frame(now) {
        if (probe.stopped) return;
        if (previousFrame != null) probe.frames.push(now - previousFrame);
        previousFrame = now;
        const pending = probe.pending;
        if (pending && Math.hypot(Neo.player.x - pending.x, Neo.player.y - pending.y) > 0.5) {
          probe.movement.push({ code: pending.code, projectedMovementDelayMs: performance.now() - pending.at });
          probe.pending = null;
        }
        requestAnimationFrame(frame);
      }
      requestAnimationFrame(frame);
    });
    for (let index = 0; index < 32; index += 1) {
      const running = await host.evaluate(() => Neo.gameSession.status === 'running' && !Neo.player?.downed);
      if (!running) { report.interruptedByGameplay = true; break; }
      const target = await host.evaluate(() => {
        const view = Neo.multiplayerGameView;
        const player = Neo.player;
        const enemies = Object.values(Neo.gameSession.readState().enemies || {})
          .filter(enemy => !enemy.dead && enemy.roomId === player.roomId);
        enemies.sort((a, b) => Math.hypot(a.x - player.x, a.y - player.y) - Math.hypot(b.x - player.x, b.y - player.y));
        const target = enemies[0] || { x: player.x + 120, y: player.y };
        const rect = view.canvas.getBoundingClientRect();
        return { x: rect.left + (target.x - view.camera.x) * rect.width / view.canvas.width,
          y: rect.top + (target.y - view.camera.y) * rect.height / view.canvas.height };
      });
      await host.mouse.click(Math.max(10, Math.min(950, target.x)), Math.max(60, Math.min(580, target.y)));
      const key = ['KeyW', 'KeyD', 'KeyS', 'KeyA'][index % 4];
      await host.keyboard.down(key); await host.waitForTimeout(140);
      await host.keyboard.up(key); await host.waitForTimeout(410);
    }
    report.input = await host.evaluate(() => {
      const p = globalThis.__humanInputProbe; p.stopped = true;
      return { movement: p.movement, predictions: p.predictions, frames: p.frames,
        finalStatus: Neo.gameSession.status, downed: !!Neo.player?.downed, network: globalThis.__multiplayerNetworkProbe.report() };
    });
    await host.screenshot({ path: output.replace(/\.json$/, '.png') });
  } catch (error) {
    report.failure = error.stack || String(error); process.exitCode = 1;
  } finally {
    report.finishedAt = new Date().toISOString();
    fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
    await Promise.all(contexts.map(context => context.close()));
    await browser.close();
    console.log(JSON.stringify({ output, failure: report.failure, errors: report.errors,
      movementSamples: report.input?.movement.length, predictionSamples: report.input?.predictions.length }));
  }
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
