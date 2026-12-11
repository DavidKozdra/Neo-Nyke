const { percentile, summarize, createRoom, prepareCombatWorkload, driveTick, verifyRoom } = require('../scripts/profile-multiplayer-bottlenecks');

describe('multiplayer bottleneck profiler summaries', () => {
  test('uses a stable lower-rank percentile for small deterministic samples', () => {
    expect(percentile([4, 1, 3, 2], 0.5)).toBe(2);
    expect(percentile([4, 1, 3, 2], 0.95)).toBe(3);
  });

  test('reports usable zero-value statistics for no samples', () => {
    expect(summarize([])).toEqual({
      count: 0,
      meanMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      p99Ms: 0,
      maxMs: 0,
    });
  });

  test('combat workload executes real attacks and projectiles and converges all peers', async () => {
    const room = await createRoom(0, 4);
    prepareCombatWorkload(room);
    const samples = { input: [], inboundDelivery: [], authority: [], outboundDelivery: [] };
    for (let tick = 0; tick < 40; tick += 1) driveTick(room, tick, samples);
    verifyRoom(room, 41);
    expect(room.combat.attacks).toBeGreaterThanOrEqual(4);
    expect(room.combat.peakProjectiles).toBeGreaterThanOrEqual(4);
    expect(room.combat.peakEnemies).toBeGreaterThanOrEqual(24);
    expect(samples.authority).toHaveLength(40);
  });
});
