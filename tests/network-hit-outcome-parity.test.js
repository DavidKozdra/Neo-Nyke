const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const damagePolicy = require('../js/simulation/SharedDamageSystem');
const progression = require('../js/simulation/SharedProgressionSystem');
const hitPolicy = require('../js/simulation/SharedHitResolutionSystem');
const itemEvents = require('../js/simulation/SharedEventItemSystem');
const statusPolicy = require('../js/simulation/SharedStatusSystem');
const { GameState } = require('../js/simulation/GameState');
const { RandomService } = require('../js/simulation/RandomService');
const { createNetworkFloorState } = require('../js/multiplayer/LocalMultiplayerSession');

const combatSource = fs.readFileSync(require.resolve('../js/game/combat.js'), 'utf8');
// Expose the actual private authority mutation only inside this VM. Tests must
// compare both runtime adapters, not merely call one shared formula twice.
const authorityPath = require.resolve('../js/simulation/NetworkCombatSystem');
const authorityModule = { exports: {} };
vm.runInNewContext(fs.readFileSync(authorityPath, 'utf8').replace('    STAIRS_DWELL_TICKS,',
  '    damageEnemy, updateAuthorityThornDrain, healAuthorityPlayer, setTestRandom: (state, next) => combatRandomByState.set(state, { next }),\n    STAIRS_DWELL_TICKS,'), { module: authorityModule, require: createRequire(authorityPath) });
const authority = authorityModule.exports;
const damageEnemy = authority.damageEnemy;

function compare(options = {}) {
  const localRandom = options.seed ? new RandomService({ matchSeed: options.seed }) : null;
  const authorityRandom = options.seed ? new RandomService({ matchSeed: options.seed }) : null;
  const state = new GameState({ matchSeed: 'hit-parity', status: 'running',
    floorState: createNetworkFloorState({ matchSeed: 'hit-parity', floorSeed: 'hit-parity' }) });
  state.tick = 20;
  state.elapsedSeconds = 1;
  state.matchRules.difficulty = { ccResistScale: 0, enemyLoopDamageReduction: 0.12 };
  state.runLoopIndex = options.loop || 0;
  state.floorNumber = options.floor || 1;
  const itemStats = { critChance: 0, critMultiplier: 2, globalDamageMultiplier: 1, knockbackMultiplier: 1,
    ...options.itemStats };
  const player = state.players.p1 = { id: 'p1', characterKey: 'princess', level: 3,
    roomId: state.floorState.currentRoomId, attackPower: 5, damageMultiplier: 1.1, items: {}, itemStats,
    godUntilTick: options.god ? 100 : 0, x: 400, y: 350, hp: 50, maxHp: 100, ...options.player };
  authority.setTestRandom(state, stream => authorityRandom ? authorityRandom.next(stream) : options.roll ?? 1);
  const enemy = state.enemies.target = { id: 'target', roomId: player.roomId, type: 'hunter',
    x: 500, y: 350, radius: 15, health: 10000, maxHealth: 10000, vx: 0, vy: 0, statuses: {},
    ...options.enemy };
  const local = { ...structuredClone(enemy), hp: enemy.health, max: enemy.maxHealth, r: enemy.radius,
    critSparkle: enemy.critSparkleUntilTick > state.tick ? 1 : 0,
    graveZoneVulnerableUntil: enemy.graveZoneVulnerableUntilTick > state.tick ? 2 : 0 };
  const Neo = {
    player: { ...structuredClone(player), character: player.characterKey }, godTimer: options.god ? 5 : 0,
    floor: state.floorNumber, runLoopIndex: state.runLoopIndex,
    MAX_FLOOR: 10, gameElapsedTime: 1, RIVAL_DAMAGE_REDUCTION: 0.05,
    HEAVY_HIT_HEALTH_RATIO: 0.5, HEAVY_KNOCKBACK_THRESHOLD: 6600,
    HEAVY_HIT_STUN: 0.62, HEAVY_KNOCKBACK_STUN: 0.46, HEAVY_IMPACT_BOSS_STUN_MULTIPLIER: 0.65,
    BOSS_TYPES: new Set(['god']), getDifficultyDef: () => state.matchRules.difficulty,
    getCharacterDef: () => ({ damageMultiplier: player.damageMultiplier }),
    getItemStats: () => itemStats, getItemCount: key => Number(player.items?.[key] || 0), getActiveSandboxSettings: () => null,
    getStatusStacks: (target, key) => Number(target.statuses?.[key]?.stacks || 0),
    isBossType: type => type === 'god', isChallengeActive: () => false,
    nextRandom: stream => localRandom ? localRandom.next(stream) : options.roll ?? 1, simulationTick: state.tick,
    getEnemyProgressionLevel: target => progression.getCampaignEnemyProgressionLevel(target, { playerLevel: player.level, floor: state.floorNumber, floorsEntered: state.floorsEntered }), rand: () => 0, clamp: (x, min, max) => Math.max(min, Math.min(max, x)),
    applyImpulse: (target, angle, magnitude) => { target.vx += Math.cos(angle) * magnitude; target.vy += Math.sin(angle) * magnitude; },
    spawnParticle() {}, ringBurst() {}, spawnDamagePopup() {}, spawnHealPopup() {},
  };
  const context = vm.createContext({ Neo, window: {}, performance: { now: () => 1000 },
    NeoNyke: { simulation: { ...damagePolicy, ...progression, ...hitPolicy, ...itemEvents, ...statusPolicy } }, target: local });
  vm.runInContext(combatSource, context);
  const playerSource = fs.readFileSync(require.resolve('../js/game/player.js'), 'utf8');
  vm.runInContext(playerSource.slice(playerSource.indexOf('export function applyPlayerHealing('),
    playerSource.indexOf('export function getWizardPawStatCards(')).replace('export function', 'function')
    + '\nNeo.applyPlayerHealing = applyPlayerHealing;', context);
  vm.runInContext('applyCampaignOnHitStatusProcs = () => {}; procyPickleSpread = () => {};', context);
  const hitOptions = { suppressHitFx: true, suppressHitSfx: true, suppressHitFeel: true, ...options.hitOptions };
  context.hitOptions = hitOptions;
  const damage = options.damage ?? 40;
  const knockback = options.knockback ?? 120;
  const events = [];
  for (let hit = 0; hit < (options.hits || 1); hit += 1) {
    vm.runInContext(`hitEnemy(target, ${damage}, 0, ${knockback}, '#fff', hitOptions)`, context);
    damageEnemy(state, enemy, damage, player.id, (eventType, data) => events.push({ eventType, data }),
      { ...hitOptions, angle: 0, knockback });
  }
  const worldSource = fs.readFileSync(require.resolve('../js/game/world.js'), 'utf8');
  const start = worldSource.indexOf('    globalThis.NeoNyke.simulation.advanceCampaignThornDrain(');
  const localTickSource = worldSource.slice(start, worldSource.indexOf('    Neo.player.critCharmBuffTime', start));
  const advance = delta => {
    vm.runInContext(`{ const dt = ${delta}; ${localTickSource} }`, context);
    authority.updateAuthorityThornDrain(state, delta, (eventType, data) => events.push({ eventType, data }));
  };
  return { state, player, enemy, local, events, Neo, advance, localRandom, authorityRandom };
}

describe('actual campaign / authority hit outcomes', () => {
  test.each([
    ['ordinary hits', {}],
    ['cosmetically throttled beam contacts', { beamFx: true }],
    ['native attacks', { nativeEnemyAttack: true }],
  ])('%s consume identical combat RNG despite local cosmetic audio', (_name, hitOptions) => {
    const result = compare({ seed: 'cosmetic-hit-stream', hits: 2, hitOptions,
      itemStats: { critChance: 0.5, drainChance: 0.35 } });
    expect(result.localRandom.stream('encounter').snapshot()).toEqual(result.authorityRandom.stream('encounter').snapshot());
    expect(result.local.hp).toBe(result.enemy.health);
    expect(result.Neo.player.hp).toBe(result.player.hp);
  });

  test.each([
    ['ordinary', {}], ['God mode', { god: true }], ['rival resistance', { enemy: { type: 'rival' } }],
    ['second loop starts on floor one', { loop: 1 }],
    ['fourth loop late floor', { loop: 3, floor: 9 }],
    ['raw hits retain loop reduction', { loop: 2, hitOptions: { rawDamage: true } }],
    ['boss loop resistance', { loop: 4, enemy: { type: 'god' } }],
    ['raw damage with damage relics', { itemStats: { globalDamageMultiplier: 2 }, hitOptions: { rawDamage: true } }],
    ['cold weakness', { itemStats: { coldDamageTakenMultiplier: 1.4 }, enemy: { statuses: { slow: { stacks: 1 } } } }],
    ['grave vulnerability', { enemy: { graveZoneVulnerableUntilTick: 100, graveZoneDamageTakenMultiplier: 1.7 } }],
    ['bounty weakness', { enemy: { bountyWeakness: 'bleed', statuses: { bleed: { stacks: 1 } } } }],
    ['forced crit', { enemy: { critSparkleUntilTick: 100 } }],
    ['barrier', { enemy: { barrier: 1000 } }],
    ['knockback relic', { itemStats: { knockbackMultiplier: 2 } }],
    ['stun resistance does not reduce displacement', { enemy: { stunResistance: 1.5 } }],
    ['ordinary knockback does not heavy-stun', { knockback: 350 }],
    ['heavy hit threshold and duration', { damage: 500, enemy: { maxHealth: 1000 } }],
    ['heavy hit immunity window', { damage: 500, enemy: { maxHealth: 1000, heavyStunImmuneUntil: 2 } }],
    ['native attacks ignore hero crit items', { itemStats: { critChance: 2, critMultiplier: 3 }, hitOptions: { nativeEnemyAttack: true } }],
  ])('%s preserves damage, barrier, impulse and stun', (_name, options) => {
    const { state, enemy, local } = compare(options);
    expect(enemy.health).toBe(local.hp);
    expect(Number(enemy.barrier || 0)).toBe(Number(local.barrier || 0));
    expect(enemy.vx).toBeCloseTo(local.vx);
    const stunTicks = Math.max(0, Number(enemy.stunnedUntilTick || 0) - state.tick);
    expect(stunTicks).toBe(Math.ceil(Number(local.stun || 0) * 20));
  });
});


describe('Tooth of Thorn campaign hit and lingering healing parity', () => {
  test.each([
    ['ranged proc', {}, {}, 0.01, 1],
    ['melee proc uses higher chance', { meleeDrainChance: 0.5 }, { melee: true }, 0.2, 1],
    ['ranged miss at the same roll', { meleeDrainChance: 0.5 }, {}, 0.2, 0],
    ['per-hit bonus', {}, { drainChanceBonus: 0.1 }, 0.15, 1],
    ['native hits cannot proc', {}, { nativeEnemyAttack: true }, 0.01, 0],
    ['Thorn fan skips the generic roll', {}, { skipDrainRoll: true }, 0.01, 0],
    ['healing item multiplier', { healingMultiplier: 2 }, {}, 0.01, 2],
    ['healing minimum', { healingMultiplier: 0.1 }, {}, 0.01, 1],
  ])('%s', (_name, stats, hitOptions, roll, expected) => {
    const { player, Neo, events, advance } = compare({
      itemStats: { drainChance: 0.1, ...stats }, hitOptions, roll,
      player: { items: { tooth_of_thorn: 2 } },
    });
    expect(player.hp).toBe(50 + expected);
    expect(player.hp).toBe(Neo.player.hp);
    expect(player.thornDrainTime).toBe(Neo.player.thornDrainTime);
    for (let tick = 0; tick < 40; tick++) advance(0.05);
    expect(player.hp).toBeCloseTo(Neo.player.hp);
    expect(player.thornDrainTime).toBe(Neo.player.thornDrainTime);
    expect(player.thornDrainRate).toBe(Neo.player.thornDrainRate);
    expect(events.filter(e => e.eventType === 'ITEM_DAMAGE_EFFECT' && e.data.kind === 'drain')).toHaveLength(expected ? 1 : 0);
  });

  test.each([5, 10, 20, 100])('level %i resists drain at the campaign threshold', level => {
    const chance = 0.1 * (1 - Math.min(0.6, Math.floor(level / 5) * 0.15));
    for (const [roll, expected] of [[chance - 0.00001, 51], [chance, 50]]) {
      const { player, Neo } = compare({ enemy: { level }, roll, itemStats: { drainChance: 0.1 } });
      expect(player.hp).toBe(expected);
      expect(player.hp).toBe(Neo.player.hp);
    }
  });

  test('full absorption prevents a direct-hit drain', () => {
    const { player, Neo } = compare({ enemy: { barrier: 1000 }, roll: 0, itemStats: { drainChance: 1 } });
    expect(player.hp).toBe(50);
    expect(player.thornDrainTime).toBeUndefined();
    expect(Neo.player.thornDrainTime).toBeUndefined();
  });

  test('a proc at full health arms healing and grants the same overflow shield', () => {
    const { player, Neo, advance, events } = compare({
      player: { hp: 100, items: { tooth_of_thorn: 2 } }, roll: 0,
      itemStats: { drainChance: 1, overhealBarrierChance: 1, overhealBarrierRatio: 0.35, overhealBarrierCapRatio: 0.16 },
    });
    expect(player.barrier).toBeCloseTo(0.35);
    expect(player.barrier).toBe(Neo.player.overhealBarrier);
    expect(player.thornDrainTime).toBe(1);
    player.hp = Neo.player.hp = 80;
    advance(0.5);
    expect(player.hp).toBe(81.5);
    expect(player.hp).toBe(Neo.player.hp);
    expect(events).toEqual(expect.arrayContaining([expect.objectContaining({ eventType: 'PLAYER_BARRIER_GAINED' })]));
  });

  test('lingering drain cannot heal a downed teammate', () => {
    const { player, state, events } = compare({ roll: 0, itemStats: { drainChance: 1 } });
    player.downed = true; player.hp = 0;
    const before = events.length;
    authority.updateAuthorityThornDrain(state, 1, (eventType, data) => events.push({ eventType, data }));
    expect(player.hp).toBe(0);
    expect(events).toHaveLength(before);
  });
});

test('Gelleh heal pulse on authority tick zero cannot recursively retrigger through Thorn', () => {
  const { state, player, enemy, events } = compare({ player: { characterKey: 'gelleh', hp: 100 } });
  state.tick = 0;
  player.itemStats.drainChance = 1;
  authority.setTestRandom(state, () => 0);
  const before = enemy.health;
  const emit = (eventType, data) => events.push({ eventType, data });
  authority.healAuthorityPlayer(state, player, 1, 'test_heal', emit);
  expect(enemy.health).toBeLessThan(before);
  expect(player.thornDrainTime).toBe(1);
  expect(events.filter(e => e.eventType === 'PLAYER_HEAL_PULSE')).toHaveLength(1);
  expect(events.filter(e => e.eventType === 'ITEM_DAMAGE_EFFECT' && e.data.kind === 'drain')).toHaveLength(1);
});
