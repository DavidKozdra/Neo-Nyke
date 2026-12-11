const fs = require('node:fs');
const { performance } = require('node:perf_hooks');
const { createRoom, prepareCombatWorkload, prepareBeamWorkload, sendRoomInputs } = require('../scripts/profile-multiplayer-bottlenecks');

// Execute the actual Worker timer and persistence methods with an in-memory
// Durable Object storage adapter. The real authority supplies combat events,
// save revisions, complete serialized state and runtime checkpoints.
function checkpointHarness(authority) {
  const source = fs.readFileSync(require.resolve('../server/server.js'), 'utf8');
  const persist = source.slice(source.indexOf('  persistCheckpoint(options'), source.indexOf('  restoreAcceptedSockets()'));
  const ticking = source.slice(source.indexOf('  ensureTicking() {'), source.indexOf('  disconnectIdlePlayers('));
  let callback;
  let now = 1000;
  const writes = [];
  const methods = new Function('Date', 'performance', 'setInterval', `
    const CHECKPOINT_INTERVAL_TICKS = 300, ROOM_TICK_INTERVAL_MS = 50;
    const MAX_ACTIVE_MATCH_SECONDS = 14400, MAX_TICK_CATCH_UP_STEPS = 3;
    const telemetryIndex = () => 0;
    return { ${persist}, ${ticking} };
  `)({ now: () => now }, performance, fn => { callback = fn; return 1; });
  const room = {
    ...methods, authority, tickTimer: null, lastCheckpointTick: authority.simulation.state.tick,
    lastCheckpointRevision: authority.persistenceRevision, checkpointWrite: null, checkpointQueued: false,
    tickMetrics: { ticks: 0, maxDriftMs: 0, tickWorkMs: 0, maxTickWorkMs: 0, tickWorkSamples: 0 },
    ctx: { storage: { put: async (key, value) => writes.push({ key, value }) }, waitUntil() {} },
    disconnectIdlePlayers: () => 0, flushTelemetry() {}, stopTicking() {},
  };
  room.ensureTicking();
  return { room, writes, tick: async () => { now += 50; callback(); if (room.checkpointWrite) await room.checkpointWrite; } };
}

describe('combat checkpoint cadence in the actual Worker timer', () => {
  test.each([false, true])('sustained combat uses periodic saves, beams=%s', async beams => {
    const load = await createRoom(0, 4);
    if (beams) prepareBeamWorkload(load); else prepareCombatWorkload(load);
    const { writes, tick } = checkpointHarness(load.authority);
    for (let index = 0; index < 600; index++) {
      sendRoomInputs(load, index); load.clock.runAll();
      await tick(); load.clock.runAll();
    }
    expect(beams ? load.combat.beamHits : load.combat.attacks).toBeGreaterThan(100);
    expect(writes.map(write => write.value.tick)).toEqual([301, 601]);
    expect(JSON.parse(writes[1].value.serialized).tick).toBe(601);
    expect(writes[1].value.runtime).toBeTruthy();

    // A real item acquisition still forces a complete checkpoint immediately.
    const step = load.authority.step.bind(load.authority);
    const owner = Object.values(load.authority.simulation.state.players)[0];
    load.authority.step = count => {
      step(count);
      owner.items.neo_knife = Number(owner.items.neo_knife || 0) + 1;
      load.authority._queueGameplayEvent('PICKUP_COLLECTED', { playerId: owner.id, itemKey: 'neo_knife', amount: 1 });
    };
    await tick();
    expect(writes.map(write => write.value.tick)).toEqual([301, 601, 602]);
    expect(JSON.parse(writes[2].value.serialized).players[owner.id].items.neo_knife).toBe(owner.items.neo_knife);
  }, 30000);
});
