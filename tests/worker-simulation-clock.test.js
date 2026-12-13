const fs = require('node:fs');

// Exercise the deployed room's timer body with controlled callback times.
// Advancing Jest timers alone would hide ordinary sub-tick scheduler lateness.
function clockHarness() {
  const source = fs.readFileSync(require.resolve('../server/server.js'), 'utf8');
  const ticking = source.slice(source.indexOf('  ensureTicking() {'), source.indexOf('  disconnectIdlePlayers('));
  const stopping = source.slice(source.indexOf('  stopTicking() {'), source.indexOf('  flushTelemetry('));
  let now = 1000;
  let callback = null;
  const methods = new Function('Date', 'performance', 'setInterval', 'clearInterval', `
    const ROOM_TICK_INTERVAL_MS = 50, MAX_TICK_CATCH_UP_STEPS = 3, MAX_ACTIVE_MATCH_SECONDS = 14400;
    return { ${ticking}, ${stopping} };
  `)({ now: () => now }, { now: () => now }, fn => { callback = fn; return 1; }, () => { callback = null; });
  const steps = [];
  const state = { status: 'running', tick: 0, elapsedSeconds: 0, floorNumber: 1 };
  const room = {
    ...methods, tickTimer: null,
    authority: {
      simulation: { state }, playerIdByPeer: new Map([['peer', 'player']]), authorityPaused: false,
      step(count) { steps.push(count); state.tick += count; state.elapsedSeconds = state.tick / 20; },
    },
    tickMetrics: { ticks: 0, maxDriftMs: 0, catchUpTicks: 0, overruns: 0, tickWorkMs: 0, maxTickWorkMs: 0, tickWorkSamples: 0 },
    disconnectIdlePlayers: () => 0, persistCheckpoint() {}, flushTelemetry() {},
  };
  room.ensureTicking();
  return { room, state, steps, advance(ms) { now += ms; callback?.(); } };
}

test('small callback delays do not slow the 20 Hz authority over a sustained run', () => {
  const { state, advance } = clockHarness();
  for (let index = 0; index < 600; index += 1) advance(52.5);
  expect(state.tick).toBe(630);
  expect(state.elapsedSeconds).toBe(31.5);
});

test('early callbacks do not advance a simulation tick before its deadline', () => {
  const { state, advance } = clockHarness();
  advance(49);
  expect(state.tick).toBe(0);
  advance(1);
  expect(state.tick).toBe(1);
  advance(30);
  expect(state.tick).toBe(1);
  advance(20);
  expect(state.tick).toBe(2);
});

test('large stalls cap catch-up work while retaining the next fixed deadline', () => {
  const { room, state, steps, advance } = clockHarness();
  advance(5037);
  expect(steps).toEqual([3]);
  expect(room.nextTickAt).toBe(6050);
  advance(12);
  expect(state.tick).toBe(3);
  advance(1);
  expect(steps).toEqual([3, 1]);
  expect(room.nextTickAt).toBe(6100);
});

test('resuming starts a fresh clock without simulating paused time', () => {
  const { room, state, advance } = clockHarness();
  advance(50);
  room.authority.authorityPaused = true;
  advance(50);
  expect(room.tickTimer).toBeNull();
  advance(60000);
  room.authority.authorityPaused = false;
  room.ensureTicking();
  advance(49);
  expect(state.tick).toBe(1);
  advance(1);
  expect(state.tick).toBe(2);
});
