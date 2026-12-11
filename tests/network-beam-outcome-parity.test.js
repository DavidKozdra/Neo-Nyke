const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const moves = require('../js/simulation/SharedMoveContent');
const beams = require('../js/simulation/SharedBeamPathSystem');
const hazards = require('../js/simulation/SharedHazardSystem');
const itemEvents = require('../js/simulation/SharedEventItemSystem');
const { MOVE_UPGRADEABLE_STATS } = require('../js/simulation/SharedForgeSystem');
const { GameState } = require('../js/simulation/GameState');
const { createNetworkFloorState } = require('../js/multiplayer/LocalMultiplayerSession');
const combatSource = fs.readFileSync(require.resolve('../js/game/combat.js'), 'utf8');
const stateSource = fs.readFileSync(require.resolve('../js/core/game-state.js'), 'utf8');
const coreSource = fs.readFileSync(require.resolve('../js/core/game-core.js'), 'utf8');
const ATTACKS = vm.runInNewContext(coreSource.slice(coreSource.indexOf('export const ATTACKS ='),
  coreSource.indexOf('export const SLASH_KNOCKBACK')).replace('export const ATTACKS =', 'const ATTACKS =') + '\nATTACKS;');
const authorityPath = require.resolve('../js/simulation/NetworkCombatSystem');
const authorityModule = { exports: {} };
vm.runInNewContext(fs.readFileSync(authorityPath, 'utf8').replace('    STAIRS_DWELL_TICKS,',
  '    updatePlayerBeamChannels, setTestRandom: (state, next) => combatRandomByState.set(state, { next }),\n    STAIRS_DWELL_TICKS,'),
{ module: authorityModule, require: createRequire(authorityPath) });
const authority = authorityModule.exports;

function run(moveKey, options = {}) {
  const state = new GameState({ matchSeed: 'beam-parity', status: 'running',
    floorState: createNetworkFloorState({ matchSeed: 'beam-parity', floorSeed: 'beam-parity' }) });
  state.tick = 20;
  state.elapsedSeconds = 1;
  state.matchRules.difficulty = { ccResistScale: 0 };
  const room = state.floorState.layout.rooms.find(room => room.id === state.floorState.currentRoomId);
  room.structures = []; room.destructibles = []; room.hazards = [];
  const player = state.players.p1 = { id: 'p1', characterKey: 'turtle_boy', roomId: room.id,
    x: 400, y: 350, vx: 0, vy: 0, radius: 14, hp: 50, maxHp: 200, level: 1, items: {},
    attackPower: 0, damageMultiplier: 1, attackSpeed: 1, turtleLaserSteps: 2,
    itemStats: { beamDamageMultiplier: 1.3, beamWidthMultiplier: 1.2, laserWeightMultiplier: 1 },
    equippedMoves: { laser: moveKey }, moveStackOverrides: { [moveKey]: 2 },
    anvilUpgrades: { move: { [moveKey]: { damage: options.forge || 0, duration: options.forge || 0, critChance: options.critForge || 0 } } },
    godUntilTick: options.god ? 1000 : 0 };
  const enemy = state.enemies.target = { id: 'target', roomId: room.id, type: 'hunter',
    x: 460, y: 350, radius: 40, health: 100000, maxHealth: 100000, vx: 0, vy: 0, statuses: {} };
  const hits = [];
  const statuses = [];
  const Neo = { player: { ...structuredClone(player), character: player.characterKey, r: 14 },
    enemies: [{ ...enemy, r: enemy.radius }], destructibles: [], hazards: [], ATTACKS,
    MOVE_DEFS: { [moveKey]: { slot: 'laser' } }, MOVE_BASE_STATS: moves.MOVE_BASE_STATS,
    godTimer: options.god ? 10 : 0, TURTLE_WAVE_HP_PER_SECOND: 2,
    getEquippedMove: () => moveKey, getItemStats: () => player.itemStats,
    getAttackSpeedValue: () => 1, getLaserCooldownDuration: () => 2,
    getAnvilMoveBonus: (_move, stat) => Number(player.anvilUpgrades.move[moveKey][stat] || 0) * MOVE_UPGRADEABLE_STATS[stat].step,
    spendSkillCharge: () => true, queueHeldSkillRecharge() {},
    angleToMouse: () => 0, nextRandom: () => options.roll ?? 1, rng: () => options.roll ?? 1, rand: () => 0,
    getItemCount: key => Number(Neo.player.items?.[key] || 0), getEnemyProgressionLevel: () => 1,
    getPlayerBeamRange: () => moves.BEAM_CHANNEL_PROFILES[moveKey].range,
    getPlayerBeamBounceCount: () => 0, getBeamPathBounds: () => null,
    buildRicochetBeamPath: (x, y, angle, range) => beams.buildCampaignRicochetBeamPath({ originX: x, originY: y, angle, range, rects: [], maxBounces: 0 }),
    beamPathHitsCircle: beams.campaignBeamPathHitsCircle,
    scalePlayerHealing: value => value, applyPlayerHealing: value => {
      const before = Neo.player.hp; Neo.player.hp = Math.min(Neo.player.maxHp, before + value); return Neo.player.hp - before;
    },
    isBossFightActive: () => false, spawnParticle() {}, spawnHealPopup() {}, spawnDamagePopup() {},
    hits, statuses,
  };
  const context = vm.createContext({ Neo, NeoNyke: { content: moves, simulation: { ...beams, ...hazards, ...itemEvents } } });
  vm.runInContext(combatSource, context);
  vm.runInContext(stateSource.slice(stateSource.indexOf('  function getLaserCastDuration('),
    stateSource.indexOf('  function getMoveCooldownBase(')) + '\nNeo.getLaserCastDuration = getLaserCastDuration;', context);
  vm.runInContext(`tryEnemyNativePrimary = () => false; tryEnemyProjectileSignature = () => false;
    updateBeamStruggle = () => false; tryStartBeamStruggle = () => false; cancelBeamStruggle = () => {};
    hitEnemy = (enemy, damage, angle, knockback, color, options) => Neo.hits.push({ damage, angle, knockback, options });
    chainBeamHit = () => {}; rollToothOfThornDrain = () => {};
    applyBleed = () => Neo.statuses.push('bleed'); applyDarkDrain = () => Neo.statuses.push('dark_drain');
    applyPoison = () => Neo.statuses.push('poison'); freezeEnemy = () => Neo.statuses.push('freeze');
    tryLaser();`, context);
  const events = [];
  const emit = (eventType, data) => events.push({ eventType, data });
  authority.setTestRandom(state, () => options.roll ?? 1);
  authority.resolvePlayerAbility(state, player, { action: 'ABILITY', abilityId: moveKey, aimDirection: 0 }, emit, () => 1);
  const localStep = delta => vm.runInContext(`updatePlayerLaser(${delta})`, context);
  const networkStep = () => {
    authority.updatePlayerBeamChannels(state, { p1: { buttons: 1, aimDirection: 0 } }, 0.05, emit);
    state.tick++; state.elapsedSeconds += 0.05;
  };
  return { state, player, enemy, room, Neo, hits, statuses, events, localStep, networkStep, emit, context };
}

describe('actual campaign / authority continuous beams', () => {
  test.each(moves.CONTINUOUS_BEAM_MOVES)('%s keeps authored damage, forge bonuses, duration and God behavior', moveKey => {
    for (const god of [false, true]) for (const forge of [0, 3]) {
      const runState = run(moveKey, { god, forge });
      const { Neo, player, state, hits, events, localStep, networkStep } = runState;
      expect(player.beamChannel.untilTick - state.tick).toBe(Math.ceil(Neo.laserTime * 20));
      localStep(0.05); networkStep();
      expect(hits).toHaveLength(1);
      const hit = events.find(event => event.eventType === 'ENEMY_HIT').data;
      expect(hit.damage).toBe(Math.round(hits[0].damage));
      expect(hit.knockback).toBe(hits[0].knockback);
    }
  });

  test.each(moves.CONTINUOUS_BEAM_MOVES)('%s deals the same number of pulses at 20/60/120/144 FPS', moveKey => {
    const expected = Math.ceil(moves.getCampaignBeamDuration(moveKey) / moves.BEAM_CHANNEL_PROFILES[moveKey].tickInterval);
    const counts = [20, 60, 120, 144].map(fps => {
      const { Neo, hits, localStep } = run(moveKey);
      // A wide stationary detector catches every sweep angle, isolating the
      // pulse clock from the target crossing a rotating beam's edge.
      Neo.enemies[0].r = 1000;
      for (let tick = 0; Neo.laserActive && tick < fps * 2; tick++) localStep(1 / fps);
      return hits.length;
    });
    expect(counts).toEqual([expected, expected, expected, expected]);
    const { player, enemy, events, networkStep } = run(moveKey);
    enemy.radius = 1000;
    for (let tick = 0; player.beamChannel && tick < 100; tick++) networkStep();
    expect(events.filter(event => event.eventType === 'ENEMY_HIT')).toHaveLength(expected);
  });

  test('an active channel cannot be replaced by another pip', () => {
    const { state, player, emit } = run('love_beam');
    const channel = player.beamChannel;
    const pool = structuredClone(authority.readMoveChargeState(player, 'love_beam'));
    const result = authority.resolvePlayerAbility(state, player, { action: 'ABILITY', abilityId: 'love_beam', aimDirection: 1 }, emit, () => 1);
    expect(result).toBeNull();
    expect(player.beamChannel).toBe(channel);
    expect(authority.readMoveChargeState(player, 'love_beam')).toEqual(pool);
  });

  test('Blood Beam retains its separate Dark Drain proc', () => {
    const { statuses, enemy, localStep, networkStep } = run('blood_beam', { roll: 0.06 });
    localStep(0.05); networkStep();
    expect(statuses).toEqual(['dark_drain']);
    expect(enemy.statuses.dark_drain?.stacks).toBe(1);
  });

  test('forged beam crit chance reaches the actual hit resolver', () => {
    const { hits, events, localStep, networkStep } = run('blood_beam', { critForge: 10, roll: 0.001 });
    localStep(0.05); networkStep();
    expect(hits[0].options.critBonus).toBeGreaterThan(0.001);
    expect(events.find(event => event.eventType === 'ENEMY_HIT').data.crit).toBe(true);
  });

  test('Mooggy beam freezes for the campaign duration and also applies Cold', () => {
    const { state, enemy, statuses, localStep, networkStep } = run('mooggy_blood_beam', { roll: 0.1 });
    localStep(0.05); networkStep();
    expect(statuses).toEqual(['poison', 'freeze']);
    expect(enemy.stunnedUntilTick - (state.tick - 1)).toBe(12);
    expect(enemy.statuses.slow.stacks).toBe(1);
  });

  test('Love Beam heals for direct contacts, without counting extra chain targets', () => {
    const { state, player, enemy, Neo, hits, events, context, localStep, networkStep } = run('love_beam');
    player.itemStats.beamChainTargets = 1;
    const side = state.enemies.side = { ...structuredClone(enemy), id: 'side', y: 460, radius: 12 };
    Neo.enemies.push({ ...side, r: side.radius });
    Neo.findNearestEnemy = (x, y, range, visited) => Neo.enemies.find(target => (
      !visited.has(target) && Math.hypot(target.x - x, target.y - y) < range
    ));
    Neo.angleBetween = (first, second) => Math.atan2(second.y - first.y, second.x - first.x);
    vm.runInContext(combatSource.slice(combatSource.indexOf('  function chainBeamHit('),
      combatSource.indexOf('  function getStatusReactionFrameState(')), context);
    localStep(0.05); networkStep();
    expect(hits).toHaveLength(2);
    expect(events.filter(event => event.eventType === 'ENEMY_HIT')).toHaveLength(2);
    expect(player.hp).toBeCloseTo(50.8);
    expect(player.hp).toBe(Neo.player.hp);
  });

  test('a beam struggle freezes channel expiry and recharges only after resolution', () => {
    const { state, player, enemy, networkStep } = run('blood_beam');
    const cooldownTicks = player.beamChannel.cooldownTicks;
    const duration = player.beamChannel.remainingSeconds;
    state.beamStruggles = { p1: { playerId: 'p1', enemyId: enemy.id, startTick: 20, endTick: 80, progress: 0.9 } };
    enemy.beamTime = 1;
    for (let tick = 0; tick < 30; tick++) networkStep();
    expect(player.beamChannel.remainingSeconds).toBe(duration);
    expect(state.beamStruggles.p1).toBeDefined();
    while (state.tick <= 80) networkStep();
    expect(player.beamChannel).toBeNull();
    expect(authority.readMoveChargeState(player, 'blood_beam').timers).toEqual([80 + cooldownTicks]);
  });
});

describe('beam item, health-cost and world contact outcomes', () => {
  test('Thorn rolls drain on every contacting ray while damage remains one hit', () => {
    const { player, Neo, events, hits, context, localStep, networkStep } = run('thorn_blood_beams', { roll: 0 });
    player.itemStats.drainChance = 1;
    player.items.tooth_of_thorn = Neo.player.items.tooth_of_thorn = 2;
    vm.runInContext(combatSource.slice(combatSource.indexOf('  function rollToothOfThornDrain('),
      combatSource.indexOf('  function applyStatusPower(')), context);
    localStep(0.05); networkStep();
    expect(hits).toHaveLength(1);
    expect(events.filter(e => e.eventType === 'ENEMY_HIT')).toHaveLength(1);
    expect(events.filter(e => e.eventType === 'ITEM_DAMAGE_EFFECT' && e.data.kind === 'drain')).toHaveLength(4);
    expect(player.hp).toBe(54);
    expect(player.hp).toBe(Neo.player.hp);
    expect(player.thornDrainTime).toBe(2.5);
    expect(player.thornDrainTime).toBe(Neo.player.thornDrainTime);
  });

  test.each(['blood_beam', 'thorn_blood_beams'])('%s pushes physical hazards with the campaign force per contacting ray', move => {
    const { state, room, Neo, localStep, networkStep } = run(move);
    const descriptors = [
      { kind: 'red_spikes', x: 480, y: 350, r: 40, vx: 0, vy: 0 },
      { kind: 'red_spikes', x: 480, y: 600, r: 12, vx: 0, vy: 0 },
      { kind: 'lava', x: 480, y: 350, r: 40, vx: 0, vy: 0 },
    ];
    room.hazards = structuredClone(descriptors);
    Neo.hazards = structuredClone(descriptors);
    const elsewhere = state.floorState.layout.rooms.find(candidate => candidate !== room);
    elsewhere.hazards = [structuredClone(descriptors[0])];
    localStep(0.05); networkStep();
    expect(room.hazards[0].vx).toBeGreaterThan(0);
    room.hazards.forEach((hazard, index) => {
      expect(hazard.vx).toBeCloseTo(Neo.hazards[index].vx);
      expect(hazard.vy).toBeCloseTo(Neo.hazards[index].vy);
    });
    expect(room.hazards[1].vx).toBe(0);
    expect(room.hazards[2].vx).toBe(0);
    expect(elsewhere.hazards[0].vx).toBe(0);
  });

  test.each([false, true])('Turtle Wave accounts for health costs and exhaustion, boss=%s', boss => {
    const { player, room, Neo, events, localStep, networkStep } = run('turtle_wave');
    room.type = boss ? 'boss' : 'combat';
    Neo.isBossFightActive = () => boss;
    player.hp = Neo.player.hp = 3;
    for (let tick = 0; tick < 20; tick++) { localStep(0.05); networkStep(); }
    expect(player.hp).toBe(1);
    expect(player.hp).toBe(Neo.player.hp);
    expect(player.roomDamageTaken || 0).toBe(boss ? 0 : 2);
    expect(player.roomDamageTaken || 0).toBe(Neo.player.roomDamageTaken || 0);
    expect(player.beamChannel).toBeNull();
    expect(Neo.laserActive).toBe(false);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ eventType: 'PLAYER_HEALTH_SPENT', data: expect.objectContaining({ amount: 2 }) }),
      expect.objectContaining({ eventType: 'PLAYER_CHANNEL_EXHAUSTED' }),
    ]));
  });
});
