const { harness, authority, shared, combat, world, declaration } = require('./helpers/network-combat-outcome-harness');

function runGrave(options = {}) {
  const h = harness('bleed', { ...options, stats: { graveZoneChance: 1, ...options.stats } });
  if (options.firstProcOnly) {
    let localRoll = 0, authorityRoll = 0;
    h.Neo.nextRandom = stream => stream === 'encounter' && localRoll++ === 0 ? 0 : 0.9;
    h.random.next = stream => stream === 'encounter' && authorityRoll++ === 0 ? 0 : 0.9;
  }
  const corpse = h.enemy;
  corpse.health = 0;
  h.state.matchRules.difficulty.ccResistScale = 0;
  h.state.matchRules.difficulty.statusResistScale = 0;
  const target = { ...structuredClone(corpse), id: 'target', x: corpse.x + 50, y: corpse.y,
    health: 1000, maxHealth: 1000, statuses: {}, ...options.target };
  const edge = { ...structuredClone(target), id: 'edge', x: corpse.x + 118 + target.radius, health: 1000 };
  const outside = { ...structuredClone(target), id: 'outside', x: corpse.x + 119 + target.radius, health: 1000 };
  const targets = [target, edge, outside];
  targets.forEach(enemy => { h.state.enemies[enemy.id] = enemy; });
  h.Neo.enemies = targets.map(enemy => ({ ...structuredClone(enemy), hp: enemy.health, max: enemy.maxHealth, r: enemy.radius }));
  const projectiles = [];
  const spawnStart = world.indexOf('    const enemyProjectile =', world.indexOf('  function spawnProjectile('));
  const spawnEnd = world.indexOf('    p.hitOptions =', spawnStart);
  Object.assign(h.Neo, {
    ATTACKS: { melee: { damage: 24 } }, hazards: [], getActiveSandboxSettings: () => null,
    getEnemyProgressionLevel: () => 1, playSfx() {}, applyImpulse: (enemy, angle, power) => {
      enemy.vx += Math.cos(angle) * power; enemy.vy += Math.sin(angle) * power;
    },
    applyStatus: (enemy, key, stacks, duration) => shared.applyCampaignStatus(enemy, key, stacks, duration),
    spawnProjectile: props => {
      const p = {};
      h.local(declaration(world, 'getProjectileSpeedMultiplier') + '\n{' + world.slice(spawnStart, spawnEnd) + '}', { p, props: { ...props, animSeed: 0 } });
      projectiles.push(p);
    },
  });
  const areaEffects = shared.resolveCampaignKillAreaEffects(corpse, h.player, {
    itemStats: h.player.itemStats, random: () => h.Neo.nextRandom('encounter'),
  });
  const start = combat.indexOf("    const graveZone = killAreaEffects.find(intent => intent.kind === 'grave_zone');");
  const end = combat.indexOf('    const bloodMult = getBloodMultiplier();', start);
  h.local(combat.slice(start, end), { enemy: { ...h.localEnemy, hp: 0 }, killAreaEffects: areaEffects, itemStats: h.player.itemStats });
  authority.defeatEnemy(h.state, corpse, h.player.id, h.emit, { suppressRoomClear: true });
  return { ...h, targets, projectiles };
}

describe('Grave Zone campaign kill outcomes', () => {
  test.each([
    ['ordinary', {}], ['boosted healing', { stats: { healingMultiplier: 2 } }],
    ['reduced healing with minimum', { stats: { healingMultiplier: 0.05 } }],
    ['full health', { player: { hp: 100 } }], ['absorbing barrier', { target: { barrier: 1000 } }],
    ['damage and attack modifiers', { player: { attackPower: 8, damageMultiplier: 1.1 }, stats: { globalDamageMultiplier: 1.5, flatHitDamageBonus: 2 } }],
    ['freeze roll', { roll: 0.01 }],
    ['projectile and rock relic modifiers', { stats: { rockDamageMultiplier: 1.4, projectileSpeedMultiplier: 1.3,
      projectileLifeMultiplier: 1.2, projectilePierceBonus: 2 } }],
    ['overkill drains the full campaign damage', { target: { health: 1 }, stats: { graveZoneChance: 0.5 }, firstProcOnly: true }],
  ])('%s preserves burst targets, damage, healing, freeze and debris', (_label, options) => {
    const h = runGrave(options);
    h.targets.forEach((target, index) => {
      const local = h.Neo.enemies[index];
      expect(target.health).toBe(Math.max(0, local.hp));
      expect(target.barrier || 0).toBe(local.barrier || 0);
      // Campaign removes a corpse from its actor list; authority retains a
      // stationary death record. Compare active movement/status outcomes only.
      if (!target.dead) {
        expect(target.vx).toBeCloseTo(local.vx, 7);
        expect(target.statuses.slow?.stacks || 0).toBe(local.statuses.slow?.stacks || 0);
        expect(Math.max(0, Number(target.stunnedUntilTick || 0) - h.state.tick)).toBe(Math.ceil(Number(local.stun || 0) * 20));
      }
    });
    expect(h.player.hp).toBeCloseTo(h.Neo.player.hp, 7);
    const debris = Object.values(h.state.projectiles).filter(projectile => projectile.attackKind === 'grave_zone');
    expect(debris).toHaveLength(6);
    debris.forEach((projectile, index) => {
      const local = h.projectiles[index];
      expect(projectile.kind).toBe(local.kind);
      expect(projectile.x).toBeCloseTo(local.x, 7); expect(projectile.y).toBeCloseTo(local.y, 7);
      expect(projectile.vx).toBeCloseTo(local.vx, 7); expect(projectile.vy).toBeCloseTo(local.vy, 7);
      expect(projectile.damage).toBe(local.damage); expect(projectile.radius).toBe(local.r);
      expect(projectile.lifeTicks).toBeCloseTo(local.life * 20, 7); expect(projectile.remainingPierces).toBe(local.pierceCount);
      expect(projectile.color).toBe(local.color);
    });
  });

  test('chained lethal bursts resolve each corpse once and remain confined to the room', () => {
    const h = harness('bleed', { stats: { graveZoneChance: 1 } });
    h.enemy.health = 0;
    for (let index = 0; index < 3; index++) {
      const id = `chain-${index}`;
      h.state.enemies[id] = { ...structuredClone(h.enemy), id, x: h.enemy.x + 30 * index, health: 1, statuses: {} };
    }
    h.state.enemies.distant = { ...structuredClone(h.enemy), id: 'distant', roomId: 'another-room', health: 1, statuses: {} };
    authority.defeatEnemy(h.state, h.enemy, h.player.id, h.emit, { suppressRoomClear: true });
    const defeated = h.events.filter(event => event.eventType === 'ENEMY_DEFEATED').map(event => event.data.enemyId);
    expect(defeated).toHaveLength(4);
    expect(new Set(defeated).size).toBe(4);
    expect(h.state.enemies.distant.health).toBe(1);
    expect(Object.values(h.state.projectiles).filter(projectile => projectile.attackKind === 'grave_zone')).toHaveLength(24);
    const room = h.state.floorState.layout.rooms.find(room => room.id === h.player.roomId);
    expect(room.hazards.filter(hazard => hazard.kind === 'grave_zone')).toHaveLength(4);
  });
});
