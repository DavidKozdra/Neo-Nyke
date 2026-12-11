const fs = require('node:fs');
const vm = require('node:vm');
const content = require('../js/simulation/SharedCombatContent');
const { MOVE_BASE_STATS } = require('../js/simulation/SharedMoveContent');
const { WEAPON_UPGRADEABLE_STATS, MOVE_UPGRADEABLE_STATS } = require('../js/simulation/SharedForgeSystem');
const { createCampaignSimulation, createCampaignPlayer } = require('../js/simulation/CampaignSimulation');
const { readMoveChargeState } = require('../js/simulation/NetworkCombatSystem');
const playerDamage = require('../js/simulation/SharedPlayerDamageSystem');

const inputSource = fs.readFileSync(require.resolve('../js/ui/input.js'), 'utf8');
const definitions = vm.runInNewContext(inputSource.slice(inputSource.indexOf('export const WEAPON_DEFS ='),
  inputSource.indexOf('export const WEAPON_KEYS =')).replace('export const WEAPON_DEFS =', 'const definitions =') + '\ndefinitions;');
const combatSource = fs.readFileSync(require.resolve('../js/game/combat.js'), 'utf8');
const stateSource = fs.readFileSync(require.resolve('../js/core/game-state.js'), 'utf8');
function functionBody(source, name, next) {
  return source.slice(source.indexOf(`  function ${name}(`), source.indexOf(`  function ${next}(`));
}

function campaignCooldown(key, weapon, attackSpeed, forgeCount, god) {
  const step = (weapon ? WEAPON_UPGRADEABLE_STATS : MOVE_UPGRADEABLE_STATS).cooldown.step;
  const Neo = {
    WEAPON_DEFS: definitions, MOVE_BASE_STATS, godTimer: god ? 12 : 0,
    ATTACKS: { melee: { baseCooldown: 0.35 } },
    getAnvilWeaponBonus: () => forgeCount * step, getAnvilMoveBonus: () => forgeCount * step,
  };
  const context = vm.createContext({ Neo, NeoNyke: { content } });
  // Execute the campaign's actual cooldown functions, including the registry
  // sentinel and forge floor, rather than a second expected network formula.
  vm.runInContext('const DEFAULT_WEAPON_COOLDOWN = 0.5;\n'
    + functionBody(combatSource, 'getWeaponBaseCooldown', 'getWeaponMaxCharges')
    + functionBody(stateSource, 'getMoveCooldownBase', 'getLaserCooldownDuration'), context);
  return vm.runInContext(weapon
    ? `getWeaponBaseCooldown(${JSON.stringify(key)}) / ${attackSpeed}`
    : `getMeleeCooldownDuration(${JSON.stringify(key)}, ${attackSpeed})`, context);
}

function run() {
  const events = [];
  const simulation = createCampaignSimulation({ matchId: 'primary-parity', matchSeed: 'primary-parity',
    emitEvent: (eventType, data) => events.push({ eventType, data }) });
  const player = simulation.state.players.p1 = createCampaignPlayer({ id: 'p1', characterKey: 'princess',
    roomId: simulation.state.floorState.currentRoomId });
  player.items = {};
  player.invulnerableUntilTick = 1_000_000;
  const step = (attack = false) => simulation.updateGame({ p1: { aimDirection: 0,
    actions: attack ? [{ action: 'ATTACK', aimDirection: 0, predictionId: `attack-${simulation.state.tick}` }] : [] } }, 0.05);
  step();
  return { simulation, state: simulation.state, player, events, step };
}

describe('campaign / authority primary cooldowns', () => {
  test.each([false, true])('Shield Bash preserves the campaign block window before damage and no-hit failure (no-hit: %s)', noHit => {
    const { state, player, events, step } = run();
    player.equippedWeapon = 'shield_bash';
    player.invulnerableUntilTick = 0;
    state.matchRules.noHit = noHit;
    Object.values(state.enemies).forEach(enemy => { enemy.stunnedUntilTick = 10000; enemy.health = 10000; });
    const local = { player: { equippedWeapon: 'shield_bash', weaponCooldown: 0 },
      WEAPON_DEFS: definitions, WEAPON_BASE_STATS: content.WEAPON_BASE_STATS,
      getAnvilWeaponBonus: () => 0, getAttackSpeedValue: () => 1,
      getItemStats: () => ({}), angleToMouse: () => 0, nextRandom: () => 0.5,
      clawSwipeQueue: [], weaponBurstQueue: [],
    };
    const context = vm.createContext({ Neo: local, NeoNyke: { content, simulation: playerDamage } });
    vm.runInContext(combatSource, context);
    vm.runInContext('fireWeaponSweep = () => {}; tryWeaponAttack();', context);
    step(true);
    expect(player.blockTimer).toBe(local.player.blockTimer);
    const hp = player.hp;
    for (let index = 0; index < 5; index++) {
      state.projectiles[`block-probe-${index}`] = { id: `block-probe-${index}`, ownerId: 'enemy-probe',
        roomId: player.roomId, x: player.x, y: player.y, vx: 0, vy: 0, radius: 4,
        damage: 10, hostile: true, expiresTick: state.tick + 10 };
      vm.runInContext('updateWeaponSystems(0.05)', context);
      step();
      expect(player.blockTimer).toBe(local.player.blockTimer);
      expect(player.blockActive).toBe(local.player.blockActive);
      if (index < 4) {
        expect(player.hp).toBe(hp);
        expect(state.status).toBe('running');
      }
    }
    expect(player.hp).toBeLessThan(hp);
    expect(events.filter(event => event.eventType === 'PLAYER_DAMAGE_BLOCKED' && event.data.reason === 'block')).toHaveLength(4);
    if (noHit) expect(state.status).toBe('ended');
  });

  test.each(Object.keys(content.WEAPON_BASE_STATS))('%s keeps campaign cooldown in God mode, with attack speed and forge', weaponKey => {
    for (const god of [false, true]) for (const forgeCount of [0, 3, 100]) {
      const { state, player, step } = run();
      player.equippedWeapon = weaponKey;
      player.attackSpeed = 1.3;
      player.anvilUpgrades = { weapon: { [weaponKey]: { cooldown: forgeCount } } };
      player.godUntilTick = god ? 1000 : 0;
      const startedTick = state.tick;
      step(true);
      const readyAt = player.weaponChargeTimers?.[0] ?? player.attackCooldownUntilTick;
      expect(readyAt - startedTick).toBe(Math.ceil(campaignCooldown(weaponKey, true, 1.3, forgeCount, god) * 20));
    }
  });

  test.each(['slash', 'fire_balls', 'smite', 'narwal_fight', 'knave_blade'])('%s spends every Extra Battery pip and recharges independently', moveKey => {
    const { state, player, events, step } = run();
    player.equippedWeapon = '';
    player.equippedMoves.melee = moveKey;
    player.moveStackOverrides = { [moveKey]: 2 };
    player.attackSpeed = 1.3;
    player.anvilUpgrades = { move: { [moveKey]: { cooldown: 2 } } };
    player.godUntilTick = 1000;
    const startedTick = state.tick;
    const durationTicks = Math.ceil(campaignCooldown(moveKey, false, 1.3, 2, true) * 20);
    step(true);
    step(true);
    step(true);
    expect(events.filter(event => event.eventType === 'PLAYER_ATTACKED')).toHaveLength(2);
    expect(readMoveChargeState(player, moveKey)).toEqual({ charges: 0, maxCharges: 2,
      timers: [startedTick + durationTicks, startedTick + durationTicks + 1] });
    expect(events.find(event => event.eventType === 'ACTION_REJECTED').data.moveChargeState.charges).toBe(0);
    while (state.tick < startedTick + durationTicks) step();
    step(true);
    expect(events.filter(event => event.eventType === 'PLAYER_ATTACKED')).toHaveLength(3);
    expect(readMoveChargeState(player, moveKey).charges).toBe(0);
  });
});
