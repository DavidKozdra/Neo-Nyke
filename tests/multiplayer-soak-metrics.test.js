const fs = require('node:fs');

function samples() {
  const source = fs.readFileSync(require.resolve('../scripts/soak-browser-multiplayer.js'), 'utf8');
  const collection = source.slice(source.indexOf('  const samples ='), source.indexOf('  const metrics ='));
  const reporting = source.slice(source.indexOf('  const distribution ='), source.indexOf('  globalThis.__multiplayerSoak ='));
  return new Function(`${collection}\n${reporting}\nreturn { push: value => push('frames', value), report: () => distribution(samples.frames) };`)();
}

test('long browser runs retain their earliest hitch and all observations', () => {
  const timing = samples();
  timing.push(123.4);
  for (let index = 0; index < 24000; index += 1) timing.push(16.7);
  expect(timing.report()).toEqual(expect.objectContaining({ samples: 24001, p50: 16.7, p95: 16.7, max: 123.4 }));
});

test('frame percentiles and mean include both ordinary and slow frames', () => {
  const timing = samples();
  for (let index = 0; index < 90; index += 1) timing.push(10);
  for (let index = 0; index < 10; index += 1) timing.push(100);
  expect(timing.report()).toEqual(expect.objectContaining({ samples: 100, p50: 10, p95: 100, p99: 100, mean: 19, max: 100 }));
});

test('overflow frames retain their exact maximum instead of reporting a false percentile', () => {
  const timing = samples();
  for (let index = 0; index < 90; index += 1) timing.push(10);
  for (let index = 0; index < 10; index += 1) timing.push(1234.5);
  expect(timing.report()).toEqual(expect.objectContaining({ samples: 100, p50: 10, p95: null, p99: null, max: 1234.5, overflowAbove1000Ms: 10 }));
});
