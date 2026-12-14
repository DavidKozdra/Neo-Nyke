#!/usr/bin/env node
'use strict';

// Small, read-only HTTP sample alongside the separate gameplay/WebSocket audit.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { requireProductionVersion } = require('./verify-production-version');
const baseUrl = String(process.argv[2] || 'https://neonyke.davidkozdra.workers.dev').replace(/\/$/, '');
const output = process.argv[3] || '/tmp/neonyke-production-http.json';
const sha256 = value => createHash('sha256').update(value).digest('hex');

async function request(pathname) {
  const started = performance.now();
  const response = await fetch(`${baseUrl}${pathname}`, { signal: AbortSignal.timeout(20000) });
  const headersMs = performance.now() - started;
  const body = await response.text();
  return { status: response.status, headersMs, bodyMs: performance.now() - started,
    headers: Object.fromEntries(['cf-ray', 'cf-cache-status', 'cache-control', 'content-encoding', 'server-timing', 'etag']
      .map(key => [key, response.headers.get(key)])), body };
}

async function main() {
  const versionGate = process.argv.includes('--require-workspace-version') ? await requireProductionVersion(baseUrl) : null;
  const report = { startedAt: new Date().toISOString(), baseUrl, samples: {}, fingerprints: [], versionGate };
  const trace = await request('/cdn-cgi/trace');
  // Retain routing/protocol evidence; do not record the caller's IP address.
  report.edge = Object.fromEntries(trace.body.split('\n').filter(line => /^(colo|loc|http|tls)=/.test(line))
    .map(line => line.split('=')));
  for (const pathname of ['/', '/api/multiplayer/health']) {
    report.samples[pathname] = [];
    for (let index = 0; index < 10; index += 1) {
      const { body, ...result } = await request(pathname);
      report.samples[pathname].push({ ...result, decodedBytes: Buffer.byteLength(body) });
    }
  }
  for (const pathname of ['/sw.js', '/js/multiplayer/LocalMultiplayerSession.js', '/js/rendering/NetworkGameView.js', '/js/draw/environment.js']) {
    const { body, ...result } = await request(pathname);
    const localPath = path.join(__dirname, '..', pathname.slice(1));
    const remoteSha256 = sha256(body);
    const localSha256 = fs.existsSync(localPath) ? sha256(fs.readFileSync(localPath)) : null;
    report.fingerprints.push({ pathname, ...result, remoteSha256, localSha256, matchesWorkspace: remoteSha256 === localSha256,
      buildVersion: body.match(/LOCAL_BUILD_VERSION\s*=\s*['"]([^'"]+)/)?.[1],
      cacheVersion: body.match(/(?:CACHE_VERSION|PRECACHE_VERSION)\s*=\s*['"]([^'"]+)/)?.[1] });
  }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ output, edge: report.edge, fingerprints: report.fingerprints.map(({ pathname, buildVersion, matchesWorkspace }) => ({ pathname, buildVersion, matchesWorkspace })) }));
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
