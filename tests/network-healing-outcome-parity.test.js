const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { GameState } = require('../js/simulation/GameState');
const { RandomService } = require('../js/simulation/RandomService');
const { createNetworkFloorState } = require('../js/multiplayer/LocalMultiplayerSession');
const itemEvents = require('../js/simulation/SharedEventItemSystem');
const potions = require('../js/simulation/SharedPotionSystem');
const shop = require('../js/simulation/SharedShopSystem');
const projectilePolicy = require('../js/simulation/SharedProjectileSystem');
const moveEffects = require('../js/simulation/SharedMoveEffectSystem');
const inventory = require('../js/simulation/SharedInventorySystem');

const read = file => fs.readFileSync(require.resolve(`../js/${file}`), 'utf8');
const combat = read('game/combat.js');
const world = read('game/world.js');
const hud = read('game/hud.js');
const playerSource = read('game/player.js');
function section(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + start.length);
  if (a < 0 || b < 0) throw new Error(`Missing campaign section: ${start}`);
  return source.slice(a, b);
}
function declaration(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`Missing campaign function: ${name}`);
  const body = source.indexOf(') {', start) + 2;
  let depth = 0;
  for (let end = body; end < source.length; end++) {
    if (source[end] === '{') depth++;
    if (source[end] === '}' && --depth === 0) return source.slice(start, end + 1);
  }
  throw new Error(`Unclosed campaign function: ${name}`);
}

// Expose actual authority adapters only inside the test VM. Campaign snippets
// below execute the corresponding live source, including its scaling/minimums.
const authorityPath = require.resolve('../js/simulation/NetworkCombatSystem');
const authorityModule = { exports: {} };
vm.runInNewContext(fs.readFileSync(authorityPath, 'utf8').replace('    STAIRS_DWELL_TICKS,', `
    updatePlayerEquipmentEffects, updateGenericHealthRegen, resolveInventoryCommand,
    resolveShopPurchase, resolveUsePotion, updatePickups, updatePotionBathEffects,
    updateRoomHazards, updateAbilityEntities, resolvePlayerAbility, updateProjectiles, defeatEnemy, advanceToNextFloor,
    setTestRandom: (state, random) => combatRandomByState.set(state, random),
    STAIRS_DWELL_TICKS,`), { module: authorityModule, require: createRequire(authorityPath) });
const authority = authorityModule.exports;

function harness(hp = 96, healingMultiplier = 2) {
  const state = new GameState({ matchSeed: 'healing-parity', status: 'running',
    floorState: createNetworkFloorState({ matchSeed: 'healing-parity', floorSeed: 'healing-parity' }) });
  state.tick = 40;
  const random = new RandomService({ matchSeed: state.matchSeed });
  random.next = () => 0;
  authority.setTestRandom(state, random);
  const player = state.players.p1 = { id: 'p1', roomId: state.floorState.currentRoomId, x: 450, y: 350 };
  authority.applyNetworkHeroProfile(player, 'gelleh');
  Object.assign(player, { maxHp: 100, hp, items: {}, coins: 1000, barrier: 0,
    itemStats: { healingMultiplier, overhealBarrierChance: 1, overhealBarrierRatio: 0.35,
      overhealBarrierCapRatio: 0.16, globalDamageMultiplier: 1, critChance: 0 } });
  const events = [];
  const emit = (eventType, data) => events.push({ eventType, data });
  const particles = [];
  const Neo = {
    player: { ...structuredClone(player), character: 'gelleh' }, simulationTick: state.tick,
    getItemStats: () => player.itemStats, nextRandom: () => 0, rng: () => 0, rand: () => 0,
    dist: (x1, y1, x2, y2) => Math.hypot(x2 - x1, y2 - y1),
    spawnParticle: particle => particles.push(particle), spawnHealPopup() {}, ringBurst() {}, playSfx() {},
    forEachEnemyNearCircle() {}, pickups: [], updateHud() {},
  };
  const context = vm.createContext({ Neo, window: {}, NeoNyke: { simulation: { ...itemEvents, ...potions, ...projectilePolicy, ...moveEffects, ...inventory } } });
  const gameState = read('core/game-state.js');
  vm.runInContext(declaration(gameState, 'getPlayerHealingMultiplier') + '\n'
    + declaration(gameState, 'scalePlayerHealing') + '\nNeo.scalePlayerHealing = scalePlayerHealing;\n'
    + declaration(playerSource, 'applyPlayerHealing') + '\nNeo.applyPlayerHealing = applyPlayerHealing;', context);
  const local = (source, bindings = {}) => { Object.assign(context, bindings); return vm.runInContext(`{ ${source} }`, context); };
  function compare() {
    expect(player.hp).toBeCloseTo(Neo.player.hp, 7);
    expect(Number(player.barrier || 0)).toBeCloseTo(Number(Neo.player.overhealBarrier || 0), 7);
    expect(events.filter(event => event.eventType === 'PLAYER_HEAL_PULSE')).toHaveLength(particles.filter(particle => particle.ring === 86).length);
  }
  return { state, player, random, emit, events, Neo, local, compare };
}

const sources = {
  kill_healing(h) {
    h.player.itemStats.genericHealthItemHealRatio = 0.1;
    h.local(section(playerSource, '    const result = globalThis.NeoNyke.simulation.applyCampaignKillCharge(', '    result.intents.forEach'),
      { stats: h.player.itemStats });
    const enemy = h.state.enemies.target = { id: 'target', type: 'hunter', tutorialDummy: true,
      roomId: h.player.roomId, x: 650, y: 350, radius: 14, health: 0, maxHealth: 100, statuses: {} };
    authority.defeatEnemy(h.state, enemy, h.player.id, h.emit, { suppressRoomClear: true });
  },
  golden_fleece(h) {
    h.Neo.player.fleeceTick = 0;
    h.local(section(combat, "    const equippedWeapon = getEquippedWeapon();\n    if (equippedWeapon === 'golden_fleece')", "    if (equippedWeapon === 'lazer_glasses'"),
      { dt: 2, getEquippedWeapon: () => 'golden_fleece' });
    h.player.equippedWeapon = 'golden_fleece'; h.player.goldenFleeceNextTick = h.state.tick;
    authority.updatePlayerEquipmentEffects(h.state, h.emit, h.random);
  },
  generic_regeneration(h) {
    h.player.itemStats.genericHealthItemRegenRatio = 0.03;
    h.player.genericHealthRegenDelay = h.Neo.player.genericHealthRegenDelay = 0;
    h.local(section(world, '    const genericHealthRegen =', '    // Mateo Potion Bath:'), { dt: 1 });
    authority.updateGenericHealthRegen(h.state, 1, h.emit);
  },
  churu_stick(h) {
    h.local(declaration(hud, 'activateChuruStick') + '; activateChuruStick();');
    h.player.items.churu_stick = 1; h.player.equipmentSlots = ['churu_stick'];
    authority.resolveInventoryCommand(h.state, h.player, { action: 'ACTIVATE_EQUIPMENT', itemKey: 'churu_stick' }, h.emit, h.random);
  },
  skizzard_tail(h) {
    h.local(declaration(hud, 'tickSkizzardRegen') + '; tickSkizzardRegen(2);');
    h.player.items.skizzard_tail = 2;
    h.player.equipmentEffectsUntilTick = { skizzard_tail: 200 };
    h.player.equipmentEffectNextPulseTick = { skizzard_tail: h.state.tick };
    authority.updatePlayerEquipmentEffects(h.state, h.emit, h.random);
  },
  shop_healing(h) {
    const command = { kind: 'heal', healKind: 'small' };
    const room = h.state.floorState.layout.rooms.find(room => room.id === h.player.roomId);
    room.type = 'shop';
    const localHealing = vm.runInNewContext('(' + section(read('ui/panels.js'), '        applyHealing: amount => {', '\n      });').replace('        applyHealing: ', '').replace(/,\s*$/, '') + ')', { Neo: h.Neo });
    shop.purchaseCampaignShop(h.state, room, h.Neo.player, command, { applyHealing: localHealing });
    authority.resolveShopPurchase(h.state, h.player, command, h.emit);
  },
  potion_pickup(h) {
    const baseHeal = potions.resolveCampaignPotionBaseHeal({ healingMultiplier: h.player.itemStats.healingMultiplier });
    potions.resolveCampaignPotionPickup(h.Neo.player, { baseHeal, heal: amount => h.Neo.applyPlayerHealing(amount), random: () => 0 });
    h.state.pickups.potion = { id: 'potion', type: 'potion', x: h.player.x, y: h.player.y, roomId: h.player.roomId };
    authority.updatePickups(h.state, h.emit, h.random);
  },
  garden_fruit(h) {
    const pickup = { id: 'fruit', type: 'apple', heal: 20, x: h.player.x, y: h.player.y, roomId: h.player.roomId };
    h.local(section(world, '        const heal = Neo.scalePlayerHealing(Math.max(10, Number(pickup.heal', '        const fruitRoom ='),
      { pickup, pickupPlayer: h.Neo.player, healPickupPlayer: amount => h.Neo.applyPlayerHealing(amount), spawnHealPopup() {} });
    h.state.pickups.fruit = pickup;
    authority.updatePickups(h.state, h.emit, h.random);
  },
  potion_bath(h) {
    h.local(section(combat, '    const burst = Neo.applyPlayerHealing(bath.immediateHeal);', '    // Explosions around you'),
      { bath: moveEffects.planCampaignPotionBath({ maxHp: 100, randomAngle: () => 0, randomDistance: () => 0 }) });
    h.player.equippedMoves.smash = 'potion_bath';
    authority.resolvePlayerAbility(h.state, h.player, { action: 'ABILITY', abilityId: 'potion_bath', aimDirection: 0 }, h.emit, h.random);
  },
  potion_bath_regeneration(h) {
    h.Neo.player.potionRegenTime = 5;
    h.local(section(world, '    if (Number(Neo.player.potionRegenTime || 0)', '    globalThis.NeoNyke.simulation.advanceCampaignThornDrain'), { dt: 0.5 });
    h.player.potionBathRegenUntilTick = 140; h.player.potionBathRegenHeal = 1;
    authority.updatePotionBathEffects(h.state, 0.5, h.emit);
  },
  lightning_cross(h) {
    h.local('if (hazard.healPct > 0) Neo.applyPlayerHealing?.(Neo.player.maxHp * hazard.healPct);', { hazard: { healPct: 0.01 } });
    const room = h.state.floorState.layout.rooms.find(room => room.id === h.player.roomId);
    room.hazards = [{ kind: 'lightning_strike_line', x1: 600, y1: 350, x2: 800, y2: 350, r: 26, ttl: 1, warn: 0,
      damage: 1, ownerId: h.player.id, healPct: 0.01, source: 'lightning_cross' }];
    h.state.enemies.e1 = { id: 'e1', type: 'hunter', roomId: h.player.roomId, x: 650, y: 350,
      radius: 14, health: 10000, maxHealth: 10000, statuses: {} };
    authority.updateRoomHazards(h.state, 0.05, h.emit);
  },
  returning_hammer(h) {
    h.local(declaration(world, 'resolveBoomerangCatch') + '; resolveBoomerangCatch({});');
    h.state.projectiles.hammer = { id: 'hammer', kind: 'sarges_hammer', attackKind: 'sarges_hammer', ownerId: h.player.id,
      roomId: h.player.roomId, x: h.player.x, y: h.player.y, vx: 0, vy: 0, radius: 10, returning: true, returnPhase: 'back',
      homingTarget: 'player', expiresTick: 100, damage: 1, spawnTick: 0 };
    authority.updateProjectiles(h.state, 0.05, h.emit, h.random);
  },
};

describe('campaign and authority healing source outcomes', () => {
  test.each(Object.entries(sources).flatMap(([name, run]) => [[96, 2], [50, 0.25], [100, 2]]
    .map(([hp, multiplier]) => [name, hp, multiplier, run])))('%s at %s HP / %s healing scale', (_name, hp, healingMultiplier, run) => {
      const h = harness(hp, healingMultiplier);
      run(h);
      h.compare();
  });
});

describe('Healing Zone continuous campaign healing', () => {
  test.each([0, 0.5, 1])('charge ratio %s deals campaign contact damage every step and excludes the radius boundary', chargeRatio => {
    const h = harness(100, 1);
    const zone = moveEffects.resolveCampaignHealingZone({ chargeRatio });
    const hazard = { x: 450, y: 350, r: zone.radius, damageMult: zone.damagePerSecond / 10 };
    const targets = [0, zone.radius + 14, zone.radius + 15].map((distance, index) => ({
      id: `enemy-${index}`, type: 'hunter', roomId: h.player.roomId, x: 450 + distance, y: 350,
      radius: 14, health: 10000, maxHealth: 10000, statuses: {},
    }));
    targets.forEach(enemy => { h.state.enemies[enemy.id] = structuredClone(enemy); });
    const localHits = [];
    h.Neo.hitEnemy = (enemy, damage) => { localHits.push({ id: enemy.id, damage }); };
    h.state.abilityEntities.zone = { id: 'zone', kind: 'healing_zone', ownerId: h.player.id,
      x: 450, y: 350, roomId: h.player.roomId, radius: zone.radius, healPerSecond: 0,
      damagePerSecond: zone.damagePerSecond, expiresTick: 60 };
    const source = section(world, '        const zoneDamageMult', "      } else if (hazard.kind === 'fire_circle')");
    for (let step = 0; step < 20; step++) {
      h.local(source, { hazard, dt: 0.05, forEachEnemyNearCircle: (_x, _y, _r, visit) => targets.forEach(enemy => visit({ ...enemy, r: enemy.radius })) });
      authority.updateAbilityEntities(h.state, h.emit, h.random, {}, 0.05);
      expect(localHits).toHaveLength(step + 1);
      expect(localHits[step]).toEqual({ id: targets[0].id, damage: zone.damagePerSecond * 0.05 });
      // The separately compared campaign hit pipeline rounds these small
      // contacts to one HP. Half-second authority pulses cannot substitute.
      expect(h.state.enemies[targets[0].id].health).toBe(10000 - (step + 1));
      targets.slice(1).forEach(enemy => expect(h.state.enemies[enemy.id].health).toBe(10000));
      h.state.tick++;
    }
    authority.updateAbilityEntities(h.state, h.emit, h.random, {}, 0.05);
    expect(localHits).toHaveLength(20);
    expect(h.events.filter(event => event.eventType === 'ENEMY_HIT')).toHaveLength(20);
    expect(h.state.abilityEntities.zone).toBeUndefined();
  });

  test.each([0, 0.5, 1])('charge ratio %s heals each simulation step with the same shield and pulse outcomes', chargeRatio => {
    const h = harness(96, 2);
    const zone = moveEffects.resolveCampaignHealingZone({ chargeRatio });
    const hazard = { x: h.player.x, y: h.player.y, r: zone.radius, healMult: zone.healPerSecond / 7.36 };
    h.state.abilityEntities.zone = { id: 'zone', kind: 'healing_zone', abilityId: 'healing_zone', ownerId: h.player.id,
      x: h.player.x, y: h.player.y, roomId: h.player.roomId, radius: zone.radius,
      heal: zone.healPerSecond * 0.5, damage: 0, pulseIntervalTicks: 10, nextPulseTick: 40, expiresTick: 240 };
    const localSource = section(world, '        } else if (!hazard.enemy) {', '        const zoneDamageMult')
      .replace('} else if (!hazard.enemy)', 'if (!hazard.enemy)');
    for (let step = 0; step < 20; step++) {
      h.Neo.simulationTick = h.state.tick;
      h.local(localSource, { hazard, dt: 0.05, spawnHealPopup() {},
        getNearestLivingPlayerSlot: () => ({ entity: h.Neo.player }) });
      authority.updateAbilityEntities(h.state, h.emit, h.random, {}, 0.05);
      h.compare();
      h.state.tick++;
    }
    expect(h.events.filter(event => event.eventType === 'PLAYER_HEALED').length).toBeLessThanOrEqual(4);
  });

  test.each(['expiry', 'owner exit', 'floor change'])('flushes accumulated healing once on %s', removal => {
    const h = harness(50, 1);
    h.player.characterKey = 'princess';
    h.state.abilityEntities.zone = { id: 'zone', kind: 'healing_zone', ownerId: h.player.id,
      x: 450, y: 350, roomId: h.player.roomId, radius: 100, healPerSecond: 10, damagePerSecond: 0, expiresTick: 41 };
    authority.updateAbilityEntities(h.state, h.emit, h.random, {}, 0.05);
    expect(h.player.hp).toBe(50.5);
    expect(h.events.filter(e => e.eventType === 'PLAYER_HEALED')).toHaveLength(0);
    if (removal === 'expiry') h.state.tick++;
    if (removal === 'owner exit') h.player.roomId = 'other-room';
    if (removal === 'floor change') authority.advanceToNextFloor(h.state, h.emit);
    else authority.updateAbilityEntities(h.state, h.emit, h.random, {}, 0.05);
    authority.updateAbilityEntities(h.state, h.emit, h.random, {}, 0.05);
    const heals = h.events.filter(e => e.eventType === 'PLAYER_HEALED');
    expect(heals).toHaveLength(1);
    expect(heals[0].data.healedAmount).toBe(0.5);
  });

  test('heals the nearest living teammate using the caster scaling and isolates room/recipient feedback', () => {
    const h = harness(50, 2);
    h.player.x = 500;
    h.player.characterKey = 'princess';
    const ally = h.state.players.p2 = { ...structuredClone(h.player), id: 'p2', x: 450,
      itemStats: { healingMultiplier: 0.25 }, hp: 20 };
    h.state.players.absent = { ...ally, id: 'absent', x: 449, disconnected: true };
    h.state.players.downed = { ...ally, id: 'downed', x: 449, downed: true, hp: 0 };
    h.state.players.other = { ...ally, id: 'other', x: 449, roomId: 'other-room' };
    h.state.abilityEntities.zone = { id: 'zone', kind: 'healing_zone', ownerId: h.player.id,
      x: 450, y: 350, roomId: h.player.roomId, radius: 100, healPerSecond: 10, damagePerSecond: 0, expiresTick: 100 };
    for (let i = 0; i < 5; i++) { authority.updateAbilityEntities(h.state, h.emit, h.random, {}, 0.05); h.state.tick++; }
    expect(ally.hp).toBe(25);
    expect(h.player.hp).toBe(50);
    const heals = h.events.filter(e => e.eventType === 'PLAYER_HEALED');
    expect(heals).toHaveLength(1);
    expect(heals[0].data).toMatchObject({ playerId: 'p2', healedAmount: 5 });
    expect(h.state.players.downed.hp).toBe(0);
    expect(h.state.players.other.hp).toBe(20);
  });
});
