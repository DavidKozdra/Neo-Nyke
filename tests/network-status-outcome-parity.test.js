const { harness, authority, declaration, world } = require('./helpers/network-combat-outcome-harness');

describe('actual campaign / authority status damage outcomes', () => {
  test.each(['bleed', 'fire', 'poison', 'dark_drain', 'static'].flatMap(key => [
    [key, 'ordinary', {}], [key, 'barrier and invulnerability', { enemy: { barrier: 1000, invulnerableUntilTick: 1000 } }],
    [key, 'elite loop', { enemy: { elite: true }, floor: 3, loop: 2, depth: 23 }],
    [key, 'cursed blood', { challenges: { cursed_blood: true } }],
    [key, 'cold and grave modifiers', { stats: { coldDamageTakenMultiplier: 1.4 },
      enemy: { graveZoneVulnerableUntilTick: 200, graveZoneDamageTakenMultiplier: 1.7 }, statuses: { slow: { stacks: 2, duration: 5, tick: 1 } } }],
  ]))('%s: %s', (key, _label, options) => {
    const h = harness(key, options); h.tick();
    expect(h.enemy.health).toBe(h.localEnemy.hp);
    expect(h.enemy.barrier).toBe(h.localEnemy.barrier);
    expect(h.player.hp).toBeCloseTo(h.Neo.player.hp, 7);
  });

  test.each([
    ['bleed crit', { stats: { bleedCritChance: 1, critMultiplier: 2.4 } }],
    ['poisoned owner', { player: { attackPower: 10, statuses: { poison: { stacks: 6, duration: 5, tick: 1 } } } }],
    ['bounty weakness', { enemy: { bountyWeakness: 'bleed' } }],
  ])('bleed preserves %s', (_name, options) => {
    const h = harness('bleed', options); h.tick();
    expect(h.enemy.health).toBe(h.localEnemy.hp);
  });

  test.each([[50, 2], [99, 2], [50, 0.25], [100, 2]])('Dark Drain healing at %s HP with %s multiplier', (hp, healingMultiplier) => {
    const h = harness('dark_drain', { player: { hp }, stats: { healingMultiplier, overhealBarrierChance: 1,
      overhealBarrierRatio: 0.35, overhealBarrierCapRatio: 0.16 } });
    h.tick();
    expect(h.player.hp).toBeCloseTo(h.Neo.player.hp, 7);
    expect(h.player.barrier).toBeCloseTo(h.Neo.player.overhealBarrier || 0, 7);
  });

  test('finite Dark Drain keeps the same tick and final-heal timing', () => {
    const h = harness('dark_drain');
    h.enemy.statuses.dark_drain.duration = h.localEnemy.statuses.dark_drain.duration = 1.2;
    for (let step = 0; step < 50; step++) {
      h.tick();
      expect(h.player.hp).toBeCloseTo(h.Neo.player.hp, 7);
      expect(h.enemy.health).toBe(h.localEnemy.hp);
      expect(h.enemy.statuses.dark_drain.stacks).toBe(h.localEnemy.statuses.dark_drain.stacks);
    }
  });

  test('a lethal Dark Drain tick heals before death handling and resolves the kill once', () => {
    const h = harness('dark_drain', { enemy: { health: 1 } });
    h.state.enemies.survivor = { ...structuredClone(h.enemy), id: 'survivor', health: 10000, statuses: {} };
    h.tick(); h.tick();
    expect(h.enemy.dead).toBe(true);
    expect(h.player.hp).toBe(h.Neo.player.hp);
    expect(h.events.filter(event => event.eventType === 'ENEMY_DEFEATED')).toHaveLength(1);
    const healAt = h.events.findIndex(event => event.eventType === 'PLAYER_HEALED');
    const deathAt = h.events.findIndex(event => event.eventType === 'ENEMY_DEFEATED');
    expect(healAt).toBeGreaterThanOrEqual(0);
    expect(healAt).toBeLessThan(deathAt);
  });

  test.each(['active', 'downed', 'disconnected', 'other room'])('credits only the %s status owner', condition => {
    const h = harness('dark_drain');
    const owner = h.state.players.p2 = { ...structuredClone(h.player), id: 'p2', hp: 50, itemStats: { healingMultiplier: 2 } };
    if (condition === 'downed') { owner.downed = true; owner.hp = 0; }
    if (condition === 'disconnected') owner.disconnected = true;
    if (condition === 'other room') owner.roomId = 'other';
    h.enemy.statuses.dark_drain.ownerId = owner.id;
    authority.updateAuthorityStatuses(h.state, 0.05, h.emit);
    expect(h.player.hp).toBe(50);
    expect(owner.hp).toBe(condition === 'active' ? 53 : condition === 'downed' ? 0 : 50);
    expect(h.events.filter(event => event.eventType === 'PLAYER_HEALED').map(event => event.data.playerId))
      .toEqual(condition === 'active' ? ['p2'] : []);
  });
});

describe('enemy-owned Dark Drain uses actual player damage', () => {
  test.each([
    ['ordinary', {}], ['partial barrier', { player: { barrier: 4 } }], ['full barrier', { player: { barrier: 100 } }],
    ['resistance and armor', { stats: { darkDrainResistance: 0.5, damageReduction: 0.4, flatDamageReduction: 1 } }],
    ['owner heal cap', { player: { hp: 200000, maxHp: 200000 } }],
    ['amplified lethal tick has no ordinary hit cap', { statusDamageMultiplier: 100 }],
    ['elite owner does not re-crit its DoT', { enemy: { elite: true, eliteCrit: 1, eliteCritMultiplier: 3, minorPackDamageMultiplier: 3 } }],
    ['dead owner', { enemy: { dead: true } }], ['fatal player tick', { player: { hp: 2 } }],
  ])('%s', (_label, options) => {
    const h = harness('dark_drain', { ...options,
      player: { hp: 900, maxHp: 1000, ...options.player }, enemy: { health: 200, maxHealth: 500, ...options.enemy } });
    h.enemy.statuses = {}; h.localEnemy.statuses = {};
    h.player.statuses = { dark_drain: { stacks: 6, duration: 5, tick: 0, ownerId: h.enemy.id,
      damageMultiplier: options.statusDamageMultiplier || 1 } };
    h.Neo.player.statuses = { dark_drain: { ...h.player.statuses.dark_drain, owner: h.localEnemy, sourceKey: 'hunter' } };
    Object.assign(h.Neo, { getActiveSandboxSettings: () => null, isBossFightActive: () => false,
      getDamageSourceLabel: source => source, die() {}, getBrittleDefenseMultiplier: () => 1, spawnBleedSpray() {} });
    h.local(declaration(world, 'damagePlayer') + '\n' + declaration(world, 'tickPlayerStatus'), {
      recordLastDamageSource() {}, playPlayerHurtSfx() {}, spawnDamagePopup() {},
    });
    const start = world.indexOf("    tickPlayerStatus('dark_drain', dt, {");
    const end = world.indexOf("    tickPlayerStatus('static', dt, {", start);
    h.local(world.slice(start, end), { dt: 0.05 });
    authority.updateAuthorityStatuses(h.state, 0.05, h.emit);
    expect(h.player.hp).toBe(h.Neo.player.hp);
    expect(h.player.barrier).toBe(h.Neo.player.overhealBarrier);
    expect(h.enemy.health).toBe(h.localEnemy.hp);
  });
});
