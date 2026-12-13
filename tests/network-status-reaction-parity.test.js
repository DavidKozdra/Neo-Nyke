const { harness, authority, shared, declaration, world, read } = require('./helpers/network-combat-outcome-harness');

function reactionFixture(key, options = {}) {
  const h = harness(key, options);
  h.state.matchRules.difficulty.statusResistScale = 0;
  const bursts = [];
  Object.assign(h.Neo, {
    applyStatus: (target, status, stacks, duration) => shared.applyCampaignStatus(target, status, stacks, duration),
    blastRadius: (...args) => bursts.push(args.slice(0, 5)),
    applyStatusInRadius() {},
  });
  const apply = (status, stacks = 1, duration = 4) => {
    h.local(status === 'fire' ? 'applyFire(target, stacks, duration)' : 'applyPoison(target, stacks, duration)',
      { target: h.localEnemy, stacks, duration });
    const run = status === 'fire' ? authority.applyFireStatus : authority.applyPoisonStatus;
    run(h.state, h.enemy, stacks, duration, h.player.id, h.emit);
  };
  return { ...h, apply, bursts };
}

describe('campaign status reaction outcomes', () => {
  test.each([
    ['toxic burst', 'poison', 'fire', {}],
    ['venom bleed', 'bleed', 'poison', {}],
    ['cauterize', 'bleed', 'fire', {}],
    ['dark siphon', 'dark_drain', 'fire', {}],
    ['direct damage bypasses barriers and hit invulnerability', 'poison', 'fire', { enemy: { barrier: 1000, invulnerableUntilTick: 1000 } }],
    ['raw reaction damage ignores hero damage items', 'poison', 'fire', { stats: { globalDamageMultiplier: 3 } }],
    ['reaction damage respects enemy defenses and loops', 'bleed', 'fire', { loop: 2, enemy: { elite: true, defenseMultiplier: 2, flatDamageReduction: 1 } }],
    ['siphon uses its unscaled heal amount', 'dark_drain', 'fire', { stats: { healingMultiplier: 3 } }],
    ['siphon overflow produces a barrier', 'dark_drain', 'fire', { player: { hp: 100 }, stats: {
      overhealBarrierChance: 1, overhealBarrierRatio: 0.35, overhealBarrierCapRatio: 0.16 } }],
  ])('%s', (_name, existing, applied, options) => {
    const h = reactionFixture(existing, options);
    h.apply(applied);
    expect(h.enemy.health).toBe(h.localEnemy.hp);
    expect(h.enemy.barrier).toBe(h.localEnemy.barrier);
    expect(h.player.hp).toBeCloseTo(h.Neo.player.hp, 7);
    expect(h.player.barrier).toBeCloseTo(h.Neo.player.overhealBarrier || 0, 7);
    for (const key of ['bleed', 'fire', 'poison']) {
      expect(h.enemy.statuses[key]?.stacks || 0).toBe(h.localEnemy.statuses[key]?.stacks || 0);
      expect(h.enemy.statuses[key]?.tick || 0).toBe(h.localEnemy.statuses[key]?.tick || 0);
    }
  });

  test('repeated applications respect the reaction gate and rearm on its boundary', () => {
    const h = reactionFixture('poison');
    for (const tick of [100, 100, 143, 144]) {
      h.state.tick = h.Neo.simulationTick = tick;
      h.apply('fire');
      expect(h.enemy.health).toBe(h.localEnemy.hp);
    }
  });

  test('primitive passive status upkeep does not trigger reactions', () => {
    const h = reactionFixture('dark_drain');
    authority.applyAuthorityStatus(h.state, h.enemy, 'bleed', 1, 0.25, h.player.id);
    expect(h.player.hp).toBe(50);
    expect(h.enemy.health).toBe(10000);
  });
});

function withNeighbours(key, options = {}) {
  const h = reactionFixture(key, options);
  const localProps = [];
  Object.assign(h.Neo, {
    getActiveSandboxSettings: () => null, getEnemyProgressionLevel: () => 1,
    applyImpulse: (target, angle, force) => { target.vx += Math.cos(angle) * force; target.vy += Math.sin(angle) * force; },
    getActiveStatusCount: target => Object.values(target.statuses || {}).filter(status => status.stacks > 0).length,
    forEachEnemyNearCircle: (_x, _y, _radius, visit, opts = {}) => h.Neo.enemies.forEach(target => {
      if (!target.dead && target !== opts.excludeEnemy) visit(target);
    }),
    playSfx() {}, dist: (x, y, a, b) => Math.hypot(x - a, y - b),
  });
  h.local(declaration(world, 'blastRadius') + '\nNeo.blastRadius = blastRadius;', {
    PRIMARY_AOE_HIT_OPTIONS: { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true },
    SECONDARY_AOE_HIT_OPTIONS: { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true },
    CULLED_AOE_HIT_OPTIONS: { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true },
    spawnAoeShockwave() {}, getLocalCoopSlots: () => [], hitPvpPlayer2InRadius() {},
    forEachEnemyNearCircle: h.Neo.forEachEnemyNearCircle,
    forEachDestructibleNearCircle: (_x, _y, _radius, visit) => localProps.forEach(visit),
    damageDestructible: (prop, damage) => { prop.damage = (prop.damage || 0) + damage; },
  });
  h.local('Neo.applyStatusInRadius = applyStatusInRadius;');
  const add = (id, x, statuses = {}, overrides = {}) => {
    const enemy = h.state.enemies[id] = { ...structuredClone(h.enemy), id, x, health: 1000, maxHealth: 1000, statuses, ...overrides };
    const local = { ...structuredClone(enemy), hp: enemy.health, max: enemy.maxHealth, r: enemy.radius };
    if (enemy.roomId === h.player.roomId) h.Neo.enemies.push(local);
    return { enemy, local };
  };
  const compare = () => {
    for (const local of h.Neo.enemies) {
      const enemy = h.state.enemies[local.id];
      expect(Math.max(0, enemy.health)).toBe(Math.max(0, local.hp));
      expect(!!enemy.dead).toBe(!!local.dead);
      for (const status of shared.STATUS_EFFECT_KEYS) {
        expect(enemy.statuses[status]?.stacks || 0).toBe(local.statuses[status]?.stacks || 0);
        expect(enemy.statuses[status]?.duration || 0).toBeCloseTo(local.statuses[status]?.duration || 0, 7);
      }
    }
    expect(h.player.hp).toBeCloseTo(h.Neo.player.hp, 7);
  };
  return { ...h, add, compare, localProps };
}

describe('reaction cascades and spread integration', () => {
  test('a reaction at tick zero cannot bypass its gate', () => {
    const h = reactionFixture('poison');
    h.state.tick = h.Neo.simulationTick = 0;
    h.apply('fire');
    const after = h.enemy.health;
    h.apply('fire');
    expect(h.enemy.health).toBe(after);
    expect(h.localEnemy.hp).toBe(after);
  });

  test('toxic splash uses real campaign blast hits, reaction spread and exact edge inclusion', () => {
    const h = withNeighbours('poison');
    h.add('near', 520);
    h.add('edge', 500 + 46 + 14);
    const outside = h.add('outside', 500 + 46 + 15);
    const distant = h.add('other-room', 520, {}, { roomId: 'another-room' });
    h.apply('fire'); h.compare();
    expect(h.state.enemies.near.health).toBeLessThan(1000);
    expect(h.state.enemies.edge.statuses.poison.stacks).toBe(1);
    expect(outside.enemy.health).toBe(1000);
    expect(distant.enemy.statuses).toEqual({});
  });

  test.each([['poison', 0], ['poison', 0.01], ['static', 0], ['static', 0.45]])('%s tick spreads at roll %s', (key, roll) => {
    const h = withNeighbours(key, { roll, stats: { statusDurationMultiplier: 1.5 } });
    const near = h.add('near', 530);
    h.add('far', 570);
    h.add('outside', 900);
    h.add('other-room', 510, {}, { roomId: 'another-room' });
    for (const target of h.Neo.enemies) h.local('updateEnemyStatuses(target, 0.05)', { target });
    authority.updateAuthorityStatuses(h.state, 0.05, h.emit);
    h.compare();
    expect(near.enemy.statuses[key]?.stacks || 0).toBe(roll === 0 ? 1 : 0);
    expect(h.state.enemies['other-room'].statuses[key]?.stacks || 0).toBe(0);
  });

  test('Procy copies all statuses, preserves remaining duration and bounds recursive reactions', () => {
    const statuses = Object.fromEntries(shared.STATUS_EFFECT_KEYS.map(key => [key, { stacks: 2, duration: 5, tick: 1 }]));
    const h = withNeighbours('bleed', { roll: 0.5, stats: { procyPickleSpreadChance: 1 }, statuses });
    for (let index = 0; index < 8; index++) h.add(`near-${index}`, 520 + index * 10);
    const outside = h.add('outside', 1000);
    h.local('procyPickleSpread(target)', { target: h.localEnemy });
    authority.spreadAuthorityStatusCocktail(h.state, h.enemy, h.player, h.emit);
    h.compare();
    expect(outside.enemy.statuses).toEqual({});
    expect(h.events.filter(event => event.eventType === 'STATUS_REACTION' && event.data.kind === 'spread')).toHaveLength(1);
    expect(h.state.enemies['near-0'].statuses.slow.stacks).toBe(1);
  });

  test.each([['ordinary hit', {}], ['AOE hit', { areaHit: true }], ['absorbed hit', { barrier: true }], ['lethal hit', { lethal: true }]])('%s applies on-hit reactions before death, once', (_label, options) => {
    const h = withNeighbours('dark_drain', { roll: 0, enemy: { health: options.lethal ? 1 : 10000, barrier: options.barrier ? 1000 : 0 } });
    const hitOptions = { fireChance: 1, fireStacks: 1, fireDuration: 4, areaHit: !!options.areaHit,
      suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true };
    h.local('hitEnemy(target, 10, 0, 0, "#fff", options)', { target: h.localEnemy, options: hitOptions });
    authority.damageEnemy(h.state, h.enemy, 10, h.player.id, h.emit, hitOptions);
    h.compare();
    expect(h.enemy.statuses.fire?.stacks || 0).toBe(options.barrier ? 0 : 1);
    expect(h.events.filter(event => event.eventType === 'ENEMY_DEFEATED')).toHaveLength(options.lethal ? 1 : 0);
  });

  test.each([0.5, 0.9])('mine hit options preserve campaign bleed rollback at roll %s', roll => {
    const h = withNeighbours('dark_drain', { roll });
    const hitOptions = { bleedChance: 1, bleedStacks: 1, bleedDuration: 4.5,
      suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true };
    h.local('hitEnemy(target, 18, 0, 0, "#fff", options)', { target: h.localEnemy, options: hitOptions });
    authority.damageEnemy(h.state, h.enemy, 18, h.player.id, h.emit, { hitOptions });
    h.compare();
    expect(h.enemy.statuses.bleed.stacks).toBe(roll < 0.8 ? 1 : 0);
    if (roll < 0.8) {
      expect(h.enemy.statuses.bleed.duration).toBeCloseTo(6.75);
      expect(h.enemy.statuses.bleed.damageMultiplier).toBe(h.localEnemy.statuses.bleed.damageMultiplier);
    }
  });

  test('a critical hit copies its statuses without another status proc', () => {
    const h = withNeighbours('bleed', { roll: 0.5, stats: { critChance: 1, procyPickleSpreadChance: 1 } });
    h.add('near', 540);
    const options = { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true };
    h.local('hitEnemy(target, 10, 0, 0, "#fff", options)', { target: h.localEnemy, options });
    authority.damageEnemy(h.state, h.enemy, 10, h.player.id, h.emit, options);
    h.compare();
    expect(h.state.enemies.near.statuses.bleed.stacks).toBe(1);
  });

  test('Cape ambush applies bleed and poison once before the ordinary proc transaction', () => {
    const h = withNeighbours('bleed', { player: { elBartoAmbushReady: true, equipmentEffectsUntilTick: { el_bartos_cape: 200 } } });
    h.Neo.player.equipmentEffects = { el_bartos_cape: { time: 5 } };
    const options = { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true };
    for (let index = 0; index < 2; index++) {
      h.local('hitEnemy(target, 10, 0, 0, "#fff", options)', { target: h.localEnemy, options });
      authority.damageEnemy(h.state, h.enemy, 10, h.player.id, h.emit, options);
      h.compare();
    }
    expect(h.player.elBartoAmbushReady).toBe(false);
    expect(h.enemy.statuses.poison.stacks).toBe(1);
    expect(h.events.filter(event => event.eventType === 'STATUS_REACTION' && event.data.kind === 'ambush')).toHaveLength(1);
  });

  test.each([['no relic', 0, 0], ['successful proc', 1, 0.5], ['failed roll', 0.5, 0.5]])('tool poison: %s', (_label, chance, roll) => {
    const h = withNeighbours('bleed', { roll, player: { x: 350, items: { iron_helm: 1, procy_pickle: 4 } },
      stats: { procyPickleToolPoisonChance: chance, procyPickleSpreadChance: 0.1 } });
    h.add('edge', 520);
    h.add('spread-only', 600);
    h.local(declaration(read('game/hud.js'), 'triggerProcyPickleOnToolUse') + '\ntriggerProcyPickleOnToolUse();');
    const action = { action: 'ACTIVATE_EQUIPMENT', itemKey: 'iron_helm' };
    expect(authority.resolveInventoryCommand(h.state, h.player, action, h.emit, h.random)).toBe(true);
    h.compare();
    const proc = chance > roll;
    expect(h.state.enemies['spread-only'].statuses.poison?.stacks || 0).toBe(proc ? 2 : 0);
    const after = JSON.stringify(h.state.enemies);
    expect(authority.resolveInventoryCommand(h.state, h.player, action, h.emit, h.random)).toBe(false);
    expect(JSON.stringify(h.state.enemies)).toBe(after);
    expect(h.events.filter(event => event.eventType === 'STATUS_REACTION' && event.data.kind === 'tool_poison')).toHaveLength(proc ? 1 : 0);
  });

  test('Toxic Burst damages a nearby player through the actual campaign damage path', () => {
    const h = withNeighbours('poison', { player: { x: 510 } });
    Object.assign(h.Neo, { isBossFightActive: () => false, getDamageSourceLabel: source => source,
      getBrittleDefenseMultiplier: () => 1, die() {}, spawnBleedSpray() {}, addTrauma() {}, addHitstop() {} });
    h.local(declaration(world, 'scaleKnockbackByAttackerLevel') + '\n' + declaration(world, 'damagePlayer') + '\nNeo.damagePlayer = damagePlayer;', {
      recordLastDamageSource() {}, playPlayerHurtSfx() {}, spawnDamagePopup() {},
      getLocalCoopSlots: () => [{ getEntity: () => h.Neo.player }],
      damagePlayerSlot: (_slot, damage, angle, knockback, source, options) => h.Neo.damagePlayer(damage, angle, knockback, source, options),
    });
    h.apply('fire');
    h.compare();
    expect(h.player.hp).toBeLessThan(50);
    expect(h.events.some(event => event.eventType === 'PLAYER_HIT' && event.data.attackKind === 'toxic_burst')).toBe(true);
  });

  test('a live fireball resolves direct burn, blast hits and area burn in campaign order', () => {
    const h = withNeighbours('bleed', { roll: 0, stats: {
      snakeKnifePoisonChance: 1, statusDurationMultiplier: 2, aoeStatusDurationMultiplier: 0.5,
    } });
    h.add('edge', 552);
    h.add('outside', 553);
    h.state.floorState.layout.rooms.forEach(room => { room.destructibles = []; room.interiorObstacles = []; });
    const projectile = h.state.projectiles.fireball = { id: 'fireball', ownerId: h.player.id, roomId: h.player.roomId,
      x: 480, y: 350, vx: 200, vy: 0, radius: 8, damage: 10, knockback: 90, lifeTicks: 20, expiresTick: h.state.tick + 20,
      kind: 'fireball', fireStacks: 2, fireDuration: 3.4, splash: 48, splashDamage: 14, splashFireStacks: 1 };
    const localProjectile = { ...structuredClone(projectile), x: 490 };
    h.local('hitEnemy(target, projectile.damage, 0, projectile.knockback, "#fff", { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true })',
      { target: h.localEnemy, projectile: localProjectile });
    const start = world.indexOf("          if (projectile.kind === 'fireball') {", world.indexOf('// Projectiles that count as beam-type'));
    const end = world.indexOf('          detonatePlayerStatusSplash(', start);
    expect(start).toBeGreaterThan(0); expect(end).toBeGreaterThan(start);
    h.local(world.slice(start, end), { target: h.localEnemy, projectile: localProjectile });
    authority.updateProjectiles(h.state, 0.05, h.emit, h.random);
    h.compare();
    expect(h.events.some(event => event.eventType === 'ENEMY_HIT' && event.data.projectileId === 'fireball')).toBe(true);
    expect(h.state.projectiles.fireball).toBeUndefined();
  });
});
