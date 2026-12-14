#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import lighthouse from 'lighthouse';
import * as chromeLauncher from 'chrome-launcher';
import { chromium } from 'playwright';
import desktopConfig from 'lighthouse/core/config/desktop-config.js';
import versionApi from './verify-production-version.js';

const args = process.argv.slice(2);
const baseUrl = (args[0] || 'http://127.0.0.1:5184').replace(/\/$/, '');
const outputDir = path.resolve(args[1] || '/tmp/neonyke-project-lighthouse');
const option = name => args.find(arg => arg.startsWith(`--${name}=`))?.split('=')[1];
const selected = option('pages')?.split(',');
const devices = option('device') ? [option('device')] : ['desktop', 'mobile'];
const gpuMode = option('gpu') || 'default';
if (!['default', 'native'].includes(gpuMode)) throw new Error('Unknown GPU mode');
const pages = {
  home: '/index.html', redirect: '/game.html',
  sprites: '/tools/editor.html', portraits: '/tools/portraitEditor.html',
  particles: '/tools/particleLab.html', cover: '/tools/coverEditor.html', artwork: '/tools/itchEditor.html',
};
if (devices.some(device => !['desktop', 'mobile'].includes(device))) throw new Error('Unknown device');
if (selected?.some(page => !(page in pages))) throw new Error('Unknown page');
await fs.mkdir(outputDir, { recursive: true });
const summary = { baseUrl, requestedGpuMode: gpuMode, browserIsolation: 'fresh-profile-per-navigation',
  startedAt: new Date().toISOString(), results: [] };
if (args.includes('--require-workspace-version')) summary.versionGate = await versionApi.requireProductionVersion(baseUrl);
const launchChrome = () => chromeLauncher.launch({
  chromePath: chromium.executablePath(),
  chromeFlags: ['--headless', '--no-sandbox', '--disable-dev-shm-usage', '--mute-audio',
    ...(gpuMode === 'native' ? ['--enable-gpu', '--use-gl=angle', '--use-angle=gl'] : [])],
});
try {
  for (const [name, route] of Object.entries(pages)) {
    if (selected && !selected.includes(name)) continue;
    for (const device of devices) {
      const id = `${name}-${device}`;
      console.log(`Auditing ${id}: ${baseUrl}${route}`);
      // IndexedDB created by the previous navigation survives Lighthouse's reset.
      // A fresh temporary profile keeps each device/page measurement independent.
      const chrome = await launchChrome();
      let result;
      try {
        result = await lighthouse(`${baseUrl}${route}`, {
          port: chrome.port, logLevel: 'error', output: ['json', 'html'],
          onlyCategories: ['performance', 'accessibility', 'best-practices', 'seo'],
        }, device === 'desktop' ? desktopConfig : undefined);
      } finally {
        await chrome.kill();
      }
      if (!result) throw new Error(`Lighthouse returned no result for ${id}`);
      await fs.writeFile(path.join(outputDir, `${id}.json`), result.report[0]);
      await fs.writeFile(path.join(outputDir, `${id}.html`), result.report[1]);
      const { lhr } = result;
      const entry = { id, requestedUrl: lhr.requestedUrl, finalUrl: lhr.finalDisplayedUrl,
        lighthouseVersion: lhr.lighthouseVersion, runtimeError: lhr.runtimeError,
        fetchTime: lhr.fetchTime, environment: lhr.environment,
        throttlingMethod: lhr.configSettings.throttlingMethod, throttling: lhr.configSettings.throttling,
        runWarnings: lhr.runWarnings,
        scores: Object.fromEntries(Object.entries(lhr.categories).map(([key, value]) => [key, value.score])),
        metrics: Object.fromEntries(['first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time',
          'cumulative-layout-shift', 'speed-index'].map(key => [key, lhr.audits[key]?.numericValue])),
        failures: Object.values(lhr.audits).filter(a => a.score !== null && a.score < 1)
          .map(a => ({ id: a.id, title: a.title, score: a.score, displayValue: a.displayValue,
            description: a.description, details: a.details })),
      };
      summary.results.push(entry);
      await fs.writeFile(path.join(outputDir, 'summary.json'), JSON.stringify(summary, null, 2));
      console.log(JSON.stringify({ id, scores: entry.scores, metrics: entry.metrics, failureIds: entry.failures.map(a => a.id), runtimeError: entry.runtimeError }));
    }
  }
} finally {
  summary.finishedAt = new Date().toISOString();
  await fs.writeFile(path.join(outputDir, 'summary.json'), JSON.stringify(summary, null, 2));
}
if (summary.results.some(result => result.runtimeError)) process.exitCode = 1;
