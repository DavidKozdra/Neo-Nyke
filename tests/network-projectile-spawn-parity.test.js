const { projectileHarness } = require('./helpers/network-projectile-outcome-harness');
const { authority, declaration, combat } = require('./helpers/network-combat-outcome-harness');
const content = require('../js/simulation/SharedMoveContent');

describe('actual campaign / authority projectile spawning and lifecycle', () => {
  test.each(['normal', 'easy', 'hard'])('%s difficulty preserves authored velocity and item modifiers', difficulty => {
    const h = projectileHarness({ difficulty, stats: { projectileSpeedMultiplier: 1.3,
      projectileLifeMultiplier: 1.2, projectilePierceBonus: 2, projectileBounces: 1 } });
    h.spawn(); h.compare();
    for (let i = 0; i < 24; i++) { h.step(); h.compare(); }
    expect(h.shots()).toHaveLength(0);
  });

  test.each(['normal', 'easy', 'hard'].flatMap(difficulty => [false, true].map(homing => [difficulty, homing])))('%s explicit homing=%s retains campaign configuration with homing relics', (difficulty, homing) => {
    const h = projectileHarness({ difficulty, stats: { projectileSpeedMultiplier: 1.3, projectileHomingStrength: 0.4 } });
    h.spawn({ homing, homingTarget: 'enemy', homingSpeed: 180, homingAccel: 2, homingTurnRate: 1.5, homingRadius: 600 });
    h.compare();
  });

  test.each([0, 100])('Heart of the Ocean preserves echo origin and payload at speed %i', speed => {
    const h = projectileHarness({ player: { items: { heart_of_the_ocean: 1 } } });
    h.spawn({ speed, color: '#aaffcc', statusEffects: [{ key: 'slow', stacks: 2, duration: 3 }] }, 0.7);
    h.spawn({ speed, color: '#aaffcc', statusEffects: [{ key: 'slow', stacks: 2, duration: 3 }] }, 0.7);
    expect(h.shots()).toHaveLength(3);
    h.compare();
  });

  test.each([0.05, 0.18, 0.2])('secondary shots at %f seconds retain spawn frame, payload, movement and lifetime', intervalSeconds => {
    const h = projectileHarness();
    h.spawn({ kind: 'disk', speed: 200, lifeTicks: 20, subSpawn: {
      intervalSeconds, count: 2, speed: 300, radius: 3, lifeSeconds: 0.6,
      kind: 'disk_shard', color: '#aaffcc', damage: 8, jitterRadians: 0,
      statusEffects: [{ key: 'slow', stacks: 2, duration: 3 }],
    } });
    for (let i = 0; i < 40; i++) { h.step(); h.compare(); }
    expect(h.shots()).toHaveLength(0);
  });

  test.each([1, 1.6])('the equipped Power Disks cast preserves beam damage scaling %f and every subsequent shard', beamDamageMultiplier => {
    const h = projectileHarness({ stats: { beamDamageMultiplier } });
    h.player.characterKey = h.Neo.player.character = 'metao';
    h.player.equippedMoves = { laser: 'power_disks' };
    h.local(`globalThis.NeoNyke.content = content;
      ${declaration(combat, 'spawnPlayerDiskBurst')}
      spawnPlayerDiskBurst();`, { content });
    const cast = authority.resolvePlayerAbility(h.state, h.player,
      { action: 'ABILITY', abilityId: 'power_disks', aimDirection: 0 }, h.emit, h.random);
    expect(cast?.projectileIds).toHaveLength(8);
    h.compare();
    for (let i = 0; i < 52; i++) { h.step(); h.compare(); }
    expect(h.shots()).toHaveLength(0);
  });

  test('returning shots preserve their full return lifetime, speed and catch healing', () => {
    const h = projectileHarness({ geometry: { width: 10000 } });
    h.player.x = h.Neo.player.x = 8000;
    h.spawn({ returning: true, lifeTicks: 3, speed: 620, lightning: true });
    h.compare();
    for (let frame = 0; frame < 3; frame++) { h.step(); h.compare(); }
    expect(h.shots()[0].returnPhase).toBe('back');
    for (let frame = 0; frame < 79; frame++) { h.step(); h.compare(); }
    expect(h.shots()).toHaveLength(1);
    h.step(); h.compare();
    expect(h.shots()).toHaveLength(0);
    expect(h.player.hp).toBe(54);
    expect(h.Neo.player.hp).toBe(h.player.hp);
  });

  test('a recycled ordinary shot does not retain return state or award another catch heal', () => {
    const h = projectileHarness();
    h.spawn({ returning: true, lifeTicks: 1, speed: 0, lightning: true });
    h.step(); h.step(); h.compare();
    expect(h.shots()).toHaveLength(0);
    expect(h.player.hp).toBe(54);
    h.spawn({ lifeTicks: 3, speed: 10 });
    h.compare();
    for (let frame = 0; frame < 3; frame++) { h.step(); h.compare(); }
    expect(h.shots()).toHaveLength(0);
    expect(h.Neo.player.hp).toBe(54);
    expect(h.player.hp).toBe(54);
  });
});
