const { harness, authority, shared, declaration, world, read } = require('./network-combat-outcome-harness');
const interior = require('../../js/simulation/SharedRoomInteriorSystem');

// Execute both production spawn/update adapters, including projectile pooling.
// Presentation and spatial-index maintenance are substituted in an empty room.
function projectileHarness(options = {}) {
  const h = harness('bleed', options);
  h.state.enemies = {}; h.Neo.enemies = [];
  const room = h.state.floorState.layout.rooms.find(candidate => candidate.id === h.player.roomId);
  room.doors = {}; room.structures = []; room.destructibles = [];
  Object.assign(h.state.floorState, { width: 5000, height: 5000, ...options.geometry });
  Object.assign(h.player, { x: 2500, y: 2500, radius: 14 });
  Object.assign(h.Neo.player, { x: 2500, y: 2500, r: 14 });
  h.state.matchRules.difficultyKey = options.difficulty || 'normal';
  h.Neo.selectedDifficulty = h.state.matchRules.difficultyKey;
  const walls = interior.getCampaignRoomWallRects(h.state.floorState, {});
  Object.assign(h.Neo, {
    projectiles: [], walls, structures: [], destructibles: [], pickups: [], playSfx() {},
    getStructureCollisionRect: interior.getCampaignStructureCollisionRect,
    rollRicoceteBounces: stacks => shared.rollCampaignProjectileBounces(stacks, () => h.Neo.nextRandom('encounter')),
    isBlocked: (x, y, radius) => walls.some(rect => interior.circleIntersectsRoomObstacle(x, y, radius,
      { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, w: rect.w, h: rect.h })),
    getClosedDoorBlockerRects: () => [],
    getActiveSandboxSettings: () => null,
  });
  const functions = ['_acquireProjectile', 'getProjectileSpeedMultiplier', 'spawnProjectile', 'removeProjectileAt', 'capProjectiles',
    'getStaticBlockerRects', 'getProjectileBlockerRects', 'findProjectileSweepBlockHit',
    'tryBounceProjectileAtSweepHit', 'tryBounceProjectile', 'emitProjectileSubSpawn',
    'detonatePlayerStatusSplash', 'detonateEnemyProjectileBlast', 'startBoomerangReturn', 'resolveBoomerangCatch', 'updateProjectiles'];
  h.local(`const MAX_PROJECTILES = 320; const _projectilePool = [];
    let _staticBlockerRects = [], _staticBlockerRectsFrame = -1; const _blockerRectScratch = [];
    ${declaration(read('core/math-utils.js'), 'unorderedRemoveAt')}
    ${functions.map(name => declaration(world, name)).join('\n')}
    Neo.unorderedRemoveAt = unorderedRemoveAt; Neo.spawnProjectile = spawnProjectile;`, {
    rebuildEnemySpatialIndex() {}, ensureDestructibleSpatialIndex() {}, recordProjectileTrail() {},
    spawnProjectileImpact() {}, hitPvpPlayer2InRadius() {}, getLocalCoopSlots: () => [],
    forEachEnemyNearCircle() {}, getProjectileHomingTarget: () => null,
  });
  function spawn(definition = {}, angle = 0) {
    const def = { kind: 'test_shot', damage: 10, speed: 100, radius: 4, lifeTicks: 20,
      spawnDistance: 0, originX: 2500, originY: 2500, ...definition };
    const props = { ...def, x: def.originX, y: def.originY,
      vx: Math.cos(angle) * def.speed, vy: Math.sin(angle) * def.speed,
      r: def.radius, life: def.lifeTicks / 20, pierceCount: def.pierce || 0,
      boomerang: !!def.returning, boomerangPhase: def.returning ? 'out' : '',
      source: def.attackKind || def.kind, animSeed: 0,
      subSpawn: def.subSpawn ? { ...def.subSpawn,
        interval: def.subSpawn.intervalSeconds, timer: def.subSpawn.intervalSeconds } : null };
    h.local('spawnProjectile(props)', { props });
    return authority.createPlayerProjectile(h.state, h.player, def, angle);
  }
  function step() {
    h.local('updateProjectiles(0.05)');
    authority.updateProjectiles(h.state, 0.05, h.emit, h.random);
    h.state.tick++; h.Neo.simulationTick = h.state.tick;
  }
  const shots = () => Object.values(h.state.projectiles);
  // Storage/IDs differ, so compare the complete active projectile multiset.
  const describe = (p, local) => ({ kind: p.kind, x: p.x, y: p.y, vx: p.vx, vy: p.vy,
    radius: local ? p.r : p.radius, damage: p.damage,
    returning: local ? !!p.boomerang : !!p.returning,
    returnPhase: (local ? p.boomerangPhase : p.returnPhase) || '',
    lightning: !!p.lightning,
    pierce: local ? p.pierceCount : p.remainingPierces,
    bounces: p.bouncesRemaining, homing: p.homing,
    homingSpeed: p.homing ? p.homingSpeed : 0, homingAccel: p.homing ? p.homingAccel : 0,
    homingTurnRate: p.homing ? p.homingTurnRate : 0, homingRadius: p.homing ? p.homingRadius : 0,
    color: p.color || null, hitOptions: p.hitOptions || null, statusEffects: p.statusEffects || null });
  const normalized = (p, local) => JSON.parse(JSON.stringify(describe(p, local), (_key, value) =>
    typeof value === 'number' ? Math.round(value * 1e7) / 1e7 : value));
  function compare() {
    const sort = entries => entries.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    expect(sort(shots().map(p => normalized(p, false)))).toEqual(sort(h.Neo.projectiles.map(p => normalized(p, true))));
  }
  return { ...h, spawn, step, shots, compare };
}

module.exports = { projectileHarness };
