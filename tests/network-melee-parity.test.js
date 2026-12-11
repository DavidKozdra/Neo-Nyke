const fs = require('node:fs');
const vm = require('node:vm');
const hitPolicy = require('../js/simulation/SharedHitResolutionSystem');
const movePolicy = require('../js/simulation/SharedMoveEffectSystem');
const { GameState } = require('../js/simulation/GameState');
const { GameSimulation } = require('../js/simulation/GameSimulation');
const { RandomService } = require('../js/simulation/RandomService');
const { createNetworkFloorState } = require('../js/multiplayer/LocalMultiplayerSession');
const { createNetworkCombatSystem, applyNetworkHeroProfile } = require('../js/simulation/NetworkCombatSystem');

function harness(characterKey = 'thorn_knight') {
  const events = [];
  const state = new GameState({
    matchSeed: 'melee-parity', status: 'running',
    floorState: createNetworkFloorState({ matchSeed: 'melee-parity', floorSeed: 'melee-floor' }),
  });
  const player = state.players.p1 = { id: 'p1', characterKey, roomId: state.floorState.currentRoomId, x: 450, y: 350 };
  applyNetworkHeroProfile(player, characterKey);
  const simulation = new GameSimulation({ state, randomService: new RandomService({ matchSeed: state.matchSeed }), systems: [
    createNetworkCombatSystem({ emitEvent: (eventType, data) => events.push({ eventType, data }) }),
  ] });
  simulation.updateGame({}, 0.05);
  const room = state.floorState.layout.rooms.find(candidate => candidate.id === player.roomId);
  room.destructibles = [];
  room.hazards = [];
  room.structures = [];
  state.enemies = {};
  state.projectiles = {};
  player.invulnerableUntilTick = 10000;
  function enemy(id, x, y, radius = 12) {
    return state.enemies[id] = {
      id, roomId: player.roomId, type: 'hunter', x, y, radius,
      health: 10000, maxHealth: 10000, moveSpeed: 0, stunnedUntilTick: 10000, statuses: {},
    };
  }
  function attack(angle = 0) {
    simulation.updateGame({ p1: { aimDirection: angle, actions: [{ action: 'ATTACK', aimDirection: angle }] } }, 0.05);
  }
  return { state, player, room, events, simulation, enemy, attack };
}

// Execute the actual campaign attack body, replacing only the final mutation
// sinks. This compares its chosen hits and impulses against authority outcomes.
function campaignSweep(player, enemies, props, range = 90, arc = 1.04) {
  const Neo = {
    player: { ...player, character: player.characterKey, r: player.radius },
    enemies: enemies.map(enemy => ({ ...enemy, r: enemy.radius })),
    destructibles: props.map(prop => ({ ...prop })),
    ATTACKS: { melee: { active: 0.2 } },
    angleToMouse: () => 0, getItemStats: () => player.itemStats,
    hits: [], propHits: [],
    damageDestructible: (prop, damage) => Neo.propHits.push({ id: prop.id, damage }),
  };
  const context = vm.createContext({ Neo, NeoNyke: { simulation: hitPolicy } });
  vm.runInContext(fs.readFileSync(require.resolve('../js/game/combat.js'), 'utf8'), context);
  vm.runInContext('hitEnemy = (enemy, damage, angle, push) => Neo.hits.push({ id: enemy.id, damage, angle, push })', context);
  vm.runInContext(`fireWeaponSweep(32, ${range}, ${arc}, 120, '#fff')`, context);
  return Neo;
}

describe('campaign / authority melee outcomes', () => {
  test('Thorn weapon reach, edge targets and aim-directed knockback match the campaign', () => {
    const run = harness();
    const { player } = run;
    const bonus = Math.min(34, player.itemStats.tagCounts.bleed * 3);
    expect(bonus).toBeGreaterThan(0);
    run.enemy('reach-bonus', player.x + 90 + 12 + bonus - 1, player.y);
    run.enemy('outside-reach', player.x + 90 + 12 + bonus + 1, player.y);
    run.enemy('off-axis', player.x + 45, player.y + 25);
    run.enemy('behind', player.x - 40, player.y);
    const local = campaignSweep(player, Object.values(run.state.enemies), []);

    run.attack();
    const accepted = run.events.find(event => event.eventType === 'PLAYER_ATTACKED').data;
    expect(accepted.targetIds.sort()).toEqual(local.hits.map(hit => hit.id).sort());
    expect(accepted.targetIds).toContain('reach-bonus');
    expect(run.state.enemies['off-axis']._lastHitAngle).toBe(local.hits.find(hit => hit.id === 'off-axis').angle);
    expect(run.state.enemies['off-axis'].vy).toBeCloseTo(0);
  });

  test('weapons preserve campaign pot forgiveness and exact non-pot reach/arc', () => {
    const run = harness('princess');
    run.player.equippedWeapon = 'thorns_bleed_blade';
    const { x, y } = run.player;
    run.enemy('keep-room-active', x + 300, y);
    run.room.destructibles = [
      { id: 'pot-behind', kind: 'pot', x: x - 120, y, r: 10, hp: 5 },
      { id: 'barrel-edge', kind: 'barrel', x: x + 109, y, r: 10, hp: 5 },
      { id: 'outside-arc', kind: 'barrel', x: x + Math.cos(1.27) * 85, y: y + Math.sin(1.27) * 85, r: 10, hp: 5 },
      { id: 'hidden', kind: 'pot', x: x + 30, y, r: 10, hp: 5, hidden: true },
    ];
    const local = campaignSweep(run.player, [], run.room.destructibles);
    run.attack();
    expect(run.room.destructibles.filter(prop => prop.hp === 4).map(prop => prop.id).sort())
      .toEqual(local.propHits.map(hit => hit.id).sort());
    expect(local.propHits.map(hit => hit.id)).toEqual(['pot-behind', 'barrel-edge']);
  });

  test('unarmed Knave Blade uses move forge upgrades, god damage and its focused prop cone', () => {
    const run = harness('knave');
    run.player.equippedWeapon = null;
    run.player.anvilUpgrades = { move: { knave_blade: { range: 2, damage: 3 } } };
    run.player.godUntilTick = 100;
    const blade = movePolicy.resolveCampaignKnaveBlade({ godMode: true, anvilDamage: 15, anvilRange: 20 });
    run.enemy('forged-reach', run.player.x + blade.range + 10, run.player.y);
    run.room.destructibles = [{ id: 'behind', kind: 'pot', x: run.player.x - 50, y: run.player.y, r: 10, hp: 5 }];
    run.attack();
    const accepted = run.events.find(event => event.eventType === 'PLAYER_ATTACKED').data;
    expect(accepted).toEqual(expect.objectContaining({ attackKind: 'knave_blade', range: blade.range, targetIds: ['forged-reach'] }));
    expect(run.room.destructibles[0].hp).toBe(5);
    const hit = run.events.find(event => event.eventType === 'ENEMY_HIT');
    expect(hit.data.damage).toBeGreaterThan(0);
  });

  test('delayed claw swipe tracks current aim without rotating the stored input again', () => {
    const run = harness('mooggy');
    run.attack(0);
    for (let tick = 0; tick < 3; tick += 1) run.simulation.updateGame({ p1: { aimDirection: Math.PI } }, 0.05);
    const followup = run.events.find(event => event.eventType === 'PLAYER_ATTACK_FOLLOWUP');
    expect(followup.data.aimDirection).toBeCloseTo(Math.PI + 0.18);
  });

  test('two charged Katana presses retain both complete three-strike combos', () => {
    const run = harness('princess');
    run.player.equippedWeapon = 'katana_excalibur_777x';
    run.attack(0);
    run.attack(0);
    for (let tick = 0; tick < 12; tick += 1) run.simulation.updateGame({ p1: { aimDirection: 0.5 } }, 0.05);
    expect(run.events.filter(event => event.eventType === 'PLAYER_ATTACKED')).toHaveLength(2);
    expect(run.events.filter(event => event.eventType === 'PLAYER_ATTACK_FOLLOWUP')).toHaveLength(4);
  });
});
