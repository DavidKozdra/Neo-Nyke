const { GameState } = require('../js/simulation/GameState');
const { GameSimulation } = require('../js/simulation/GameSimulation');
const { RandomService } = require('../js/simulation/RandomService');
const { createNetworkFloorState } = require('../js/multiplayer/LocalMultiplayerSession');
const { createNetworkCombatSystem, applyNetworkHeroProfile } = require('../js/simulation/NetworkCombatSystem');
const { deriveCampaignItemStats } = require('../js/simulation/SharedItemEffectSystem');
const { getScrollItemPool } = require('../js/simulation/SharedAcquisitionSystem');

function harness(items = {}) {
  const state = new GameState({
    matchId: 'item-activation', matchSeed: 'items', floorSeed: 'items-floor', status: 'running',
    floorState: createNetworkFloorState({ matchSeed: 'items', floorSeed: 'items-floor' }),
    players: { p1: { id: 'p1', characterKey: 'thorn_knight', x: 300, y: 350, hp: 100, maxHp: 100 } },
  });
  const player = state.players.p1;
  player.roomId = state.floorState.currentRoomId;
  applyNetworkHeroProfile(player, 'thorn_knight');
  const events = [];
  const random = new RandomService({ matchSeed: state.matchSeed });
  const simulation = new GameSimulation({ state, randomService: random, systems: [
    createNetworkCombatSystem({ emitEvent: (type, data) => events.push({ type, data }) }),
  ] });
  simulation.updateGame({}, 0.05);
  const enemy = Object.values(state.enemies)[0];
  Object.assign(enemy, { x: player.x + 50, y: player.y, health: 10000, hp: 10000, maxHealth: 10000,
    dead: false, spawnTick: -100, spawnUntilTick: 0, stunnedUntilTick: 10000, moveSpeed: 0 });
  state.enemies = { [enemy.id]: enemy };
  player.items = { ...items };
  player.attackCooldownUntilTick = 0;
  player.invulnerableUntilTick = 10000;
  events.length = 0;
  return { state, player, enemy, events, random, tick: actions => simulation.updateGame({ p1: { actions: actions || [] } }, 0.05) };
}

describe('multiplayer charge item activation', () => {
  test('Robot Arm auto-targets the nearest living enemy, uses its ready burst, and keeps attacking after recharge is spent', () => {
    const h = harness({ robot_arm: 1 });
    h.player.robotArmReady = true;
    h.player.robotArmChargeKills = 0;
    h.player.aimDirection = Math.PI;
    h.state.enemies.otherRoom = { ...h.enemy, id: 'otherRoom', roomId: 'elsewhere', x: h.player.x + 1 };
    const attackTick = h.state.tick;
    h.tick();
    expect(h.enemy.health).toBeLessThan(10000);
    expect(h.player.robotArmReady).toBe(false);
    expect(h.player.attackCooldownUntilTick).toBe(attackTick + 1);
    expect(h.events).toContainEqual(expect.objectContaining({
      type: 'PLAYER_ATTACKED', data: expect.objectContaining({ aimDirection: 0 }),
    }));
    const afterBurst = h.enemy.health;
    h.tick();
    expect(h.enemy.health).toBeLessThan(afterBurst);
    expect(h.player.attackCooldownUntilTick - h.state.tick).toBeGreaterThan(1);
  });

  test.each(['cooldown', 'stunned', 'no enemies'])('Robot Arm keeps its charge when %s prevents an attack', condition => {
    const h = harness({ robot_arm: 1 });
    h.player.robotArmReady = true;
    if (condition === 'cooldown') h.player.attackCooldownUntilTick = h.state.tick + 100;
    if (condition === 'stunned') h.player.stunnedUntilTick = h.state.tick + 100;
    if (condition === 'no enemies') h.state.enemies = {};
    h.tick();
    expect(h.player.robotArmReady).toBe(true);
    expect(h.events.filter(event => event.type === 'PLAYER_ATTACKED')).toEqual([]);
  });

  test('Keen Eye and Chrono Spring spend ready charges on a kill and grant finite buffs', () => {
    const h = harness({ keen_eye: 1, chrono_spring: 1 });
    const baselineStats = deriveCampaignItemStats(h.player, { currentTick: h.state.tick });
    h.player.keenEyeReady = true;
    h.player.chronoSpringReady = true;
    h.enemy.health = h.enemy.hp = 1;
    const killTick = h.state.tick;
    h.tick([{ action: 'ATTACK', aimDirection: 0 }]);
    expect(h.enemy.dead).toBe(true);
    expect(h.player.keenEyeReady).toBe(false);
    expect(h.player.chronoSpringReady).toBe(false);
    expect(h.player.keenEyeBuffUntilTick).toBe(killTick + 7 * 20);
    expect(h.player.chronoSpringBuffUntilTick).toBe(killTick + 6 * 20);
    expect(h.player.itemStats.critChance).toBeGreaterThanOrEqual(0.2);
    expect(h.player.itemStats.attackSpeedMultiplier).toBeGreaterThan(1);
    h.state.enemies = {};
    for (let index = 0; index < 141; index++) h.tick();
    expect(h.player.itemStats.critChance).toBe(baselineStats.critChance);
    expect(h.player.itemStats.attackSpeedMultiplier).toBe(baselineStats.attackSpeedMultiplier);
  });
});

describe('multiplayer acquisition item effects', () => {
  test.each(['voucher', 'scroll reroll'])('%s granting Jester’s Dice also grants its ten bonus items and floor-skip gate', source => {
    const h = harness(source === 'voucher' ? { voucher_yellow: 1 } : { scroll_reroll: 1, shield_of_aegis: 1 });
    let action;
    if (source === 'voucher') {
      h.state.floorState.layout.rooms.find(room => room.id === h.player.roomId).type = 'shop';
      action = { action: 'VOUCHER_REDEEM', voucherKey: 'voucher_yellow', itemKey: 'jesters_dice' };
    } else {
      const pool = getScrollItemPool({ rarity: 'god', exclude: ['shield_of_aegis'] });
      const roll = (pool.indexOf('jesters_dice') + 0.5) / pool.length;
      h.random.scoped = () => ({ next: () => roll });
      h.player.scrollPendingQueue = ['scroll_reroll'];
      action = { action: 'SCROLL_APPLY', scrollKey: 'scroll_reroll', picks: ['shield_of_aegis'] };
    }
    h.tick([action]);
    expect(h.events.filter(event => event.type === 'GAME_COMMAND_REJECTED')).toEqual([]);
    expect(h.player.items.jesters_dice).toBe(1);
    expect(Object.values(h.player.items).reduce((total, count) => total + count, 0)).toBe(11);
    expect(h.state.floorSkipPending).toBe(3);
    h.tick();
    expect(Object.values(h.state.pickups)).toContainEqual(expect.objectContaining({ type: 'jesterPortal', skipFloors: 3 }));
    if (source === 'voucher') expect(h.player.items.voucher_yellow).toBeUndefined();
    else {
      expect(h.player.items.scroll_reroll).toBeUndefined();
      expect(h.player.scrollPendingQueue).toEqual([]);
    }
  });
});

describe('multiplayer survival tools', () => {
  test('Churu Stick automatically heals below 15% HP and waits for its stacked cooldown', () => {
    const h = harness({ churu_stick: 2 });
    h.player.hp = h.player.maxHp * 0.14;
    const triggerTick = h.state.tick;
    h.tick();
    expect(h.player.hp).toBeCloseTo(h.player.maxHp * 0.44);
    expect(h.player.equipmentCooldownUntilTick.churu_stick).toBe(triggerTick + 36 * 20);
    expect(h.events).toContainEqual(expect.objectContaining({
      type: 'EQUIPMENT_ACTIVATED', data: expect.objectContaining({ itemKey: 'churu_stick' }),
    }));
    h.player.hp = h.player.maxHp * 0.14;
    h.tick();
    expect(h.player.hp).toBeCloseTo(h.player.maxHp * 0.14);
    expect(h.events.filter(event => event.type === 'EQUIPMENT_ACTIVATED')).toHaveLength(1);
  });

  test.each(['threshold', 'downed', 'disconnected'])('Churu Stick does not automatically activate for a %s player', condition => {
    const h = harness({ churu_stick: 1 });
    h.player.hp = h.player.maxHp * (condition === 'threshold' ? 0.15 : 0.14);
    if (condition === 'downed') h.player.downed = true;
    if (condition === 'disconnected') h.player.disconnected = true;
    h.tick();
    expect(h.events.filter(event => event.type === 'EQUIPMENT_ACTIVATED')).toEqual([]);
  });

  test('Panic Button cleanses the canonical damage and movement statuses while preserving active tool buffs', () => {
    const h = harness({ panic_button: 1 });
    h.player.statuses = {
      fire: { stacks: 2, duration: 4, tick: 0, ownerId: 'enemy' },
      poison: { stacks: 2, duration: 4, tick: 0, ownerId: 'enemy' },
      slow: { stacks: 2, duration: 4, tick: 0, ownerId: 'enemy' },
    };
    h.player.statusUntilTick = { mooggy_zoomies: h.state.tick + 40 };
    h.tick([{ action: 'ACTIVATE_EQUIPMENT', itemKey: 'panic_button' }]);
    for (const key of ['fire', 'poison', 'slow']) {
      expect(h.player.statuses[key].stacks).toBe(0);
      expect(h.player.statuses[key].duration).toBe(0);
    }
    expect(h.player.statusUntilTick.mooggy_zoomies).toBeGreaterThan(h.state.tick);
  });
});
