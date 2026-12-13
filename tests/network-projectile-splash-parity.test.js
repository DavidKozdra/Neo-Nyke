const { harness, authority, shared, declaration, world, read } = require('./helpers/network-combat-outcome-harness');
const interior = require('../js/simulation/SharedRoomInteriorSystem');

function splashFixture(ending, options = {}) {
  const h = harness('bleed', { stats: { statusDurationMultiplier: 3, aoeStatusDurationMultiplier: 0.5, ...options.stats } });
  h.state.matchRules.difficulty.statusResistScale = 0;
  const room = h.state.floorState.layout.rooms.find(candidate => candidate.id === h.player.roomId);
  room.doors = {};
  room.structures = []; room.destructibles = [];
  const geometry = h.state.floorState;
  const shot = {
    id: 'cold-shot', ownerId: h.player.id, roomId: room.id, kind: 'cold_ball', attackKind: 'antony_freeze_ball',
    x: 400, y: 350, vx: 0, vy: 0, radius: 8, damage: 10, knockback: 90,
    splash: 48, splashDamage: 14, splashStatusKey: 'slow', splashStatusStacks: 2, splashStatusDuration: 4,
    expiresTick: h.state.tick + 20, lifeTicks: 20, spawnTick: h.state.tick,
    hitOptions: { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true },
    ...options.projectile,
  };
  let localLife = 1;
  let burstX = shot.x;
  if (ending === 'expiry') { shot.expiresTick = h.state.tick; localLife = 0.05; }
  if (ending === 'moving-expiry') {
    shot.lifeTicks = options.lifeTicks || 3;
    shot.expiresTick = h.state.tick + shot.lifeTicks; shot.vx = 200;
    localLife = options.lifeSeconds || 0.15; burstX = 400 + 10 * shot.lifeTicks;
  }
  if (ending === 'wall') { shot.x = 60; shot.vx = -800; burstX = 36; }
  if (ending === 'structure') {
    shot.x = 450; shot.vx = 600; burstX = 460;
    room.structures.push({ kind: 'block', x: 480, y: 350, w: 24, h: 100 });
  }
  if (ending === 'pillar-clear') {
    shot.x = 450; shot.y = 270; shot.vx = 600;
    room.structures.push({ kind: 'pillar', x: 480, y: 286, w: 32, h: 32 });
  }
  if (ending === 'pillar-base') {
    shot.x = 340; shot.y = 362; shot.radius = 6;
    room.structures.push({ kind: 'pillar', x: 340, y: 350, w: 34, h: 34 });
  }
  if (ending === 'wall-overlap') { shot.x = 300; shot.y = 40; shot.radius = 18; }
  if (ending === 'prop') {
    shot.vx = 600; burstX = 430;
    room.destructibles.push({ id: 'impact-prop', kind: 'pot', x: 420, y: 350, r: 8, hp: 100, maxHp: 100 });
  }
  if (ending === 'enemy') { shot.vx = 200; burstX = 410; }
  room.destructibles.push({ id: 'nearby-prop', kind: 'pot', x: burstX + 20, y: 385, r: 6, hp: 100, maxHp: 100 });
  const localProps = structuredClone(room.destructibles);
  h.enemy.x = burstX + 22;
  h.localEnemy.x = h.enemy.x;
  for (const [id, offset, roomId] of [['edge', 62, room.id], ['outside', 63, room.id], ['other-room', 22, 'another-room']]) {
    const enemy = h.state.enemies[id] = { ...structuredClone(h.enemy), id, x: burstX + offset, roomId, statuses: {} };
    if (roomId === room.id) h.Neo.enemies.push({ ...structuredClone(enemy), hp: enemy.health, max: enemy.maxHealth, r: enemy.radius });
  }
  const walls = interior.getCampaignRoomWallRects(geometry, room.doors);
  Object.assign(h.Neo, {
    projectiles: [], structures: structuredClone(room.structures), destructibles: localProps, walls,
    BEAM_RICOCHET_EPSILON: 0.001,
    getStructureCollisionRect: interior.getCampaignStructureCollisionRect,
    getActiveSandboxSettings: () => null, getEnemyProgressionLevel: () => 1,
    applyImpulse: (target, angle, force) => { target.vx += Math.cos(angle) * force; target.vy += Math.sin(angle) * force; },
    dist: (x, y, a, b) => Math.hypot(x - a, y - b), playSfx() {},
    applyStatus: (target, status, stacks, duration) => shared.applyCampaignStatus(target, status, stacks, duration),
    forEachEnemyNearCircle: (_x, _y, _radius, visit, opts = {}) => h.Neo.enemies.forEach(target => {
      if (!target.dead && target !== opts.excludeEnemy) visit(target);
    }),
    isBlocked: (x, y, radius) => [...walls.map(wall => ({ ...wall, x: wall.x + wall.w / 2, y: wall.y + wall.h / 2 })),
      ...h.Neo.structures, ...localProps.filter(prop => !prop.broken && !prop.hidden)]
      .some(obstacle => interior.circleIntersectsRoomObstacle(x, y, radius, obstacle)),
  });
  const functions = ['blastRadius', 'getStaticBlockerRects', 'getProjectileBlockerRects', 'findProjectileSweepBlockHit',
    'tryBounceProjectileAtSweepHit', 'tryBounceProjectile', 'detonatePlayerStatusSplash', 'detonateEnemyProjectileBlast', 'updateProjectiles'];
  h.local(`let _staticBlockerRects = [], _staticBlockerRectsFrame = -1; const _blockerRectScratch = [];
    ${declaration(read('core/math-utils.js'), 'rayRectHit')}
    ${functions.map(name => declaration(world, name)).join('\n')}
    Neo.rayRectHit = rayRectHit; Neo.blastRadius = blastRadius; Neo.applyStatusInRadius = applyStatusInRadius;`, {
    PRIMARY_AOE_HIT_OPTIONS: { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true },
    SECONDARY_AOE_HIT_OPTIONS: { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true },
    CULLED_AOE_HIT_OPTIONS: { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true },
    rebuildEnemySpatialIndex() {}, ensureDestructibleSpatialIndex() {}, recordProjectileTrail() {},
    spawnAoeShockwave() {}, spawnProjectileImpact() {}, hitPvpPlayer2InRadius() {}, getLocalCoopSlots: () => [],
    forEachEnemyNearCircle: h.Neo.forEachEnemyNearCircle,
    forEachDestructibleNearCircle: (_x, _y, _radius, visit) => localProps.forEach(visit),
    // Record the campaign's actual prop-damage requests without loot/FX setup.
    damageDestructible: (prop, damage) => { prop.hp -= damage; if (prop.hp <= 0) prop.broken = true; },
    removeProjectileAt: index => h.Neo.projectiles.splice(index, 1),
  });
  h.state.projectiles[shot.id] = shot;
  const localShot = { ...structuredClone(shot), enemy: !!shot.hostile, r: shot.radius, life: localLife };
  h.Neo.projectiles.push(localShot);
  const step = () => {
    h.local('updateProjectiles(0.05)');
    authority.updateProjectiles(h.state, 0.05, h.emit, h.random);
    h.state.tick++; h.Neo.simulationTick = h.state.tick;
  };
  const compare = () => {
    expect(!!h.state.projectiles[shot.id]).toBe(h.Neo.projectiles.length > 0);
    if (h.state.projectiles[shot.id]) for (const key of ['x', 'y', 'vx', 'vy']) expect(shot[key]).toBeCloseTo(localShot[key], 7);
    for (const local of h.Neo.enemies) {
      const enemy = h.state.enemies[local.id];
      expect(Math.max(0, enemy.health)).toBeCloseTo(Math.max(0, local.hp), 7);
      expect(enemy.vx).toBeCloseTo(local.vx, 7);
      expect(enemy.vy).toBeCloseTo(local.vy, 7);
      for (const key of shared.STATUS_EFFECT_KEYS) {
        expect(enemy.statuses[key]?.stacks || 0).toBe(local.statuses[key]?.stacks || 0);
        expect(enemy.statuses[key]?.duration || 0).toBeCloseTo(local.statuses[key]?.duration || 0, 7);
      }
    }
    localProps.forEach((prop, index) => expect(room.destructibles[index].hp).toBeCloseTo(prop.hp, 7));
    expect(h.state.enemies['other-room'].health).toBe(10000);
    expect(h.state.enemies['other-room'].statuses).toEqual({});
  };
  return { ...h, shot, localShot, room, localProps, step, compare };
}

describe('actual campaign / authority friendly projectile splash endings', () => {
  test.each(['expiry', 'wall', 'structure', 'prop', 'enemy'])('%s preserves splash damage, statuses, impulses, props and radius edges', ending => {
    const h = splashFixture(ending);
    h.step(); h.compare();
    expect(h.state.enemies.edge.statuses.slow.stacks).toBe(2);
    expect(h.state.enemies.edge.statuses.slow.duration).toBe(2);
    expect(h.state.enemies.outside.statuses.slow?.stacks || 0).toBe(0);
    expect(h.events.filter(event => event.eventType === 'PLAYER_PROJECTILE_SPLASH')).toHaveLength(1);
  });

  test.each([[3, 0.15], [12, 0.6], [36, 1.8]])('moving expiry at %i frames / %f seconds matches campaign', (lifeTicks, lifeSeconds) => {
    const h = splashFixture('moving-expiry', { lifeTicks, lifeSeconds });
    for (let frame = 0; frame < lifeTicks; frame++) { h.step(); h.compare(); }
    expect(h.state.projectiles[h.shot.id]).toBeUndefined();
    expect(h.state.enemies.edge.statuses.slow.stacks).toBe(2);
  });

  test('a zero-damage status splash still applies its area status', () => {
    const h = splashFixture('expiry', { projectile: { splashDamage: 0 } });
    h.step(); h.compare();
    expect(h.enemy.health).toBe(10000);
    expect(h.enemy.statuses.slow.stacks).toBe(2);
  });

  test.each([{ splashStatusKey: '' }, { hostile: true }])('ineligible payload %j does not cause a friendly splash', projectile => {
    const h = splashFixture('expiry', { projectile });
    h.step(); h.compare();
    expect(h.enemy.health).toBe(10000);
    expect(h.enemy.statuses.slow?.stacks || 0).toBe(0);
    expect(h.events.some(event => event.eventType === 'PLAYER_PROJECTILE_SPLASH')).toBe(false);
  });

  test('ricochet does not trigger a terminal splash', () => {
    const h = splashFixture('wall', { projectile: { bouncesRemaining: 1 } });
    h.step(); h.compare();
    expect(h.shot.vx).toBeGreaterThan(0);
    expect(h.enemy.health).toBe(10000);
    expect(h.events.some(event => event.eventType === 'PLAYER_PROJECTILE_SPLASH')).toBe(false);
  });

  test('the non-solid pillar shaft does not prematurely detonate a shot', () => {
    const h = splashFixture('pillar-clear');
    h.step(); h.compare();
    expect(h.state.projectiles[h.shot.id]).toBeTruthy();
    expect(h.enemy.health).toBe(10000);
  });

  test.each(['pillar-base', 'wall-overlap'])('a stationary shot overlapping %s is blocked in both runtimes', ending => {
    const h = splashFixture(ending);
    h.step(); h.compare();
    expect(h.state.projectiles[h.shot.id]).toBeUndefined();
    expect(h.events.filter(event => event.eventType === 'PLAYER_PROJECTILE_SPLASH')).toHaveLength(1);
  });

  test.each(['native', 'lightning'])('%s projectile hits retain their damage flags through the actual update loop', kind => {
    const h = splashFixture('enemy', { projectile: { splash: 0, splashStatusKey: '',
      nativeEnemyAttack: kind === 'native', lightning: kind === 'lightning' },
    stats: { globalDamageMultiplier: 3, critChance: 1 } });
    h.player.items.copper_penny = 2;
    h.step(); h.compare();
  });
});
