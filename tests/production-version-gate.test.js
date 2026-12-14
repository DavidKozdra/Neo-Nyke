const fs = require('node:fs');
const path = require('node:path');
const { verifyProductionVersion, requireProductionVersion, assertAuthorityVersion } = require('../scripts/verify-production-version');
const { LOCAL_BUILD_VERSION, LOCAL_CONTENT_HASH, LOCAL_GENERATION_VERSION } = require('../js/multiplayer/LocalMultiplayerSession');
const root = path.join(__dirname, '..');
const expected = { buildVersion: LOCAL_BUILD_VERSION, contentHash: LOCAL_CONTENT_HASH, generationVersion: LOCAL_GENERATION_VERSION };
const baseUrl = 'https://deployment.invalid';

function deployment(overrides = {}) {
  return jest.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    const pathname = decodeURIComponent(new URL(url).pathname);
    const body = overrides[pathname] ?? fs.readFileSync(path.join(root, pathname === '/' ? 'index.html' : pathname.slice(1)));
    return new Response(body, { status: 200 });
  });
}

afterEach(() => jest.restoreAllMocks());

test('a different service worker stops the gate before any other asset requests', async () => {
  const fetch = deployment({ '/sw.js': 'older service worker' });
  const result = await verifyProductionVersion(baseUrl, { full: true });
  expect(result.passed).toBe(false);
  expect(result.assets).toHaveLength(1);
  expect(fetch).toHaveBeenCalledTimes(1);
});

test('a matching manifest cannot hide stale deployed application code', async () => {
  deployment({ '/js/rendering/NetworkGameView.js': 'older presentation code' });
  await expect(requireProductionVersion(baseUrl)).rejects.toThrow('Production version gate failed');
});

test('compares binary delivery assets and application sources byte for byte', async () => {
  deployment();
  const result = await verifyProductionVersion(baseUrl);
  expect(result.passed).toBe(true);
  expect(result.assets.find(asset => asset.url.endsWith('/smudge.webp'))).toMatchObject({
    matchesWorkspace: true, bytes: fs.statSync(path.join(root, 'assets/credits-images/smudge.webp')).size,
  });
});

test('full verification also catches deployed assets outside the offline manifest', async () => {
  deployment({ '/assets/credits-images/README.md': 'different deployed source asset' });
  const result = await verifyProductionVersion(baseUrl, { full: true });
  expect(result.assetCheckScope).toBe('all-public-build-inputs');
  expect(result.passed).toBe(false);
  expect(result.assets.find(asset => asset.url === '/assets/credits-images/README.md')).toMatchObject({ matchesWorkspace: false });
  expect(result.assets.find(asset => asset.url === '/assets/sprites/chars/Thorn Knight.ase')).toMatchObject({ matchesWorkspace: true });
});

test('requires matching client and authoritative handshake versions', async () => {
  const page = { evaluate: jest.fn(async () => expected) };
  await expect(assertAuthorityVersion(page, { hello: expected, failure: null })).resolves.toMatchObject({ passed: true });
  await expect(assertAuthorityVersion(page, { hello: { ...expected, buildVersion: 'old-build' } })).rejects.toThrow('Authority/client version gate failed');
  await expect(assertAuthorityVersion(page, { hello: null })).rejects.toThrow('Authority/client version gate failed');
});
