#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { readCurrentConfig, createGeneratedConfig } = require('./generate-precache');
const { LOCAL_BUILD_VERSION, LOCAL_CONTENT_HASH, LOCAL_GENERATION_VERSION } = require('../js/multiplayer/LocalMultiplayerSession');
const { decodeMultiplayerMessage } = require('../js/protocol/WireCodec');
const root = path.join(__dirname, '..');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const expectedProtocol = { buildVersion: LOCAL_BUILD_VERSION, contentHash: LOCAL_CONTENT_HASH, generationVersion: LOCAL_GENERATION_VERSION };

function publicBuildUrls(current) {
  // Match the public roots copied by npm run build, including source assets
  // which are deployed but deliberately excluded from the offline manifest.
  const urls = new Set([...current.critical, ...current.optional].map(entry => entry.url));
  for (const file of ['index.html', 'game.html', 'manifest.json']) urls.add(`/${file}`);
  function visit(relative) {
    for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
      const file = `${relative}/${entry.name}`;
      if (entry.isDirectory()) visit(file);
      else if (entry.isFile()) urls.add(`/${file}`);
    }
  }
  for (const directory of ['css', 'js', 'assets']) visit(directory);
  urls.delete('/sw.js'); // Already checked before any other network request.
  return [...urls];
}

async function verifyProductionVersion(baseUrl, { full = false } = {}) {
  const current = readCurrentConfig();
  const report = { baseUrl, startedAt: new Date().toISOString(), expected: { ...expectedProtocol, manifestVersion: current?.version },
    fullAssetCheck: full, assetCheckScope: full ? 'all-public-build-inputs' : 'runtime-critical',
    localManifestFresh: JSON.stringify(current) === JSON.stringify(createGeneratedConfig()), assets: [], passed: false };
  if (!report.localManifestFresh) { report.failure = 'Workspace service worker is stale; rebuild before comparing deployments.'; return report; }
  async function check(url) {
    const file = path.join(root, url === '/' ? 'index.html' : url.slice(1));
    const localSha256 = hash(fs.readFileSync(file));
    try {
      // Verify the ordinary public URL, not a cache-busting alternate route.
      const response = await fetch(new URL(url, baseUrl), { signal: AbortSignal.timeout(30000) });
      const bytes = Buffer.from(await response.arrayBuffer());
      const remoteSha256 = hash(bytes);
      const result = { url, status: response.status, bytes: bytes.length, localSha256, remoteSha256,
        matchesWorkspace: response.ok && localSha256 === remoteSha256, edge: response.headers.get('cf-ray')?.split('-').pop() };
      if (url === '/sw.js') result.remoteManifestVersion = bytes.toString().match(/"version":\s*"([a-f0-9]+)"/)?.[1];
      report.assets.push(result);
      return result;
    } catch (error) {
      const result = { url, localSha256, matchesWorkspace: false, error: error.message };
      report.assets.push(result); return result;
    }
  }
  // Fail before fetching the full asset set or starting any performance work.
  const sw = await check('/sw.js');
  if (!sw.matchesWorkspace) {
    report.failure = 'Deployed service worker differs from the workspace. Performance tests must not run.';
  } else {
    const urls = full ? publicBuildUrls(current) : [
      '/', '/js/multiplayer/LocalMultiplayerSession.js', '/js/rendering/NetworkGameView.js',
      '/js/simulation/NetworkCombatSystem.js', '/js/protocol/ProtocolV1.js', '/js/ui/credits.js', '/assets/credits-images/smudge.webp',
    ];
    let cursor = 0;
    await Promise.all(Array.from({ length: 4 }, async () => {
      while (cursor < urls.length) { const url = urls[cursor++]; await check(url); }
    }));
    report.passed = report.assets.every(asset => asset.matchesWorkspace);
    if (!report.passed) report.failure = 'One or more deployed assets differ from the workspace. Performance tests must not run.';
  }
  report.finishedAt = new Date().toISOString();
  return report;
}

async function requireProductionVersion(baseUrl) {
  const report = await verifyProductionVersion(baseUrl);
  if (!report.passed) throw new Error(`Production version gate failed: ${JSON.stringify(report)}`);
  return report;
}

function observeAuthorityVersion(page) {
  const record = { hello: null, failure: null };
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => {
    if (record.hello || record.failure || payload === '__neo_pong__') return;
    try {
      const message = decodeMultiplayerMessage(payload);
      if (message.type === 'SERVER_HELLO') record.hello = message.payload;
      if (message.type === 'JOIN_REJECTED') record.failure = message.payload;
    } catch { /* Heartbeats and non-protocol frames are handled by the real client. */ }
  }));
  return record;
}

async function assertAuthorityVersion(page, record) {
  const client = await page.evaluate(() => {
    const client = globalThis.Neo?.gameSession?.client;
    return { buildVersion: client?.buildVersion, contentHash: client?.contentHash, generationVersion: client?.generationVersion };
  });
  for (const [key, value] of Object.entries(expectedProtocol)) {
    if (record.failure || client[key] !== value || record.hello?.[key] !== value) {
      throw new Error(`Authority/client version gate failed: ${JSON.stringify({ expected: expectedProtocol, client, ...record })}`);
    }
  }
  return { passed: true, client, authority: record.hello };
}

if (require.main === module) {
  const baseUrl = process.argv[2] || 'https://neonyke.davidkozdra.workers.dev';
  const output = process.argv[3] || '/tmp/neonyke-production-version-gate.json';
  verifyProductionVersion(baseUrl, { full: !process.argv.includes('--quick') }).then(report => {
    fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
    console.log(JSON.stringify({ output, passed: report.passed, expected: report.expected, checked: report.assets.length,
      mismatches: report.assets.filter(asset => !asset.matchesWorkspace), failure: report.failure }));
    if (!report.passed) process.exitCode = 1;
  }).catch(error => { console.error(error); process.exitCode = 1; });
}

module.exports = { verifyProductionVersion, requireProductionVersion, observeAuthorityVersion, assertAuthorityVersion };
