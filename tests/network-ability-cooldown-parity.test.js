const fs = require('node:fs');
const vm = require('node:vm');
const combat = require('../js/simulation/SharedCombatContent');
const moves = require('../js/simulation/SharedMoveContent');
const enemies = require('../js/simulation/SharedEnemyContent');
const progression = require('../js/simulation/SharedProgressionSystem');
const { MOVE_UPGRADEABLE_STATS } = require('../js/simulation/SharedForgeSystem');
const { createCampaignSimulation, createCampaignPlayer } = require('../js/simulation/CampaignSimulation');
const { readMoveChargeState } = require('../js/simulation/NetworkCombatSystem');

const inputSource = fs.readFileSync(require.resolve('../js/ui/input.js'), 'utf8');
const stateSource = fs.readFileSync(require.resolve('../js/core/game-state.js'), 'utf8');
const content = { ...combat, ...moves, ...enemies };
const context = vm.createContext({ NeoNyke: { content, simulation: progression }, Neo: {} });
// Load the actual campaign registry (including its shared charge overlays) and
// actual cooldown/capacity functions, not a copy of the authority formula.
vm.runInContext(inputSource.slice(inputSource.indexOf('export const MOVE_DEFS ='),
  inputSource.indexOf('export const SHOP_MOVE_POOL =')).replace('export const MOVE_DEFS =', 'const MOVE_DEFS =')
  + '\nNeo.MOVE_DEFS = MOVE_DEFS;', context);
vm.runInContext(stateSource.slice(stateSource.indexOf('  function getMoveCooldownBase('),
  stateSource.indexOf('  function createCooldownEntry(')), context);

function localPlayer(player, forgeCount = 0, god = false) {
  Object.assign(context.Neo, {
    player: { ...player, character: player.characterKey }, MOVE_BASE_STATS: moves.MOVE_BASE_STATS,
    godTimer: god ? 10 : 0, storyState: {},
    getEquippedMove: slot => player.equippedMoves[slot],
    getCharacterDef: () => ({ laserCooldownMultiplier: player.laserCooldownMultiplier }),
    getAnvilMoveBonus: () => forgeCount * MOVE_UPGRADEABLE_STATS.cooldown.step,
    getMilestoneChargeBonus: progression.getMilestoneChargeBonus,
  });
}

function run(characterKey = 'princess') {
  const events = [];
  const simulation = createCampaignSimulation({ matchId: 'ability-parity', matchSeed: 'ability-parity',
    emitEvent: (eventType, data) => events.push({ eventType, data }) });
  const player = simulation.state.players.p1 = createCampaignPlayer({ id: 'p1', characterKey,
    roomId: simulation.state.floorState.currentRoomId });
  player.items = {};
  player.invulnerableUntilTick = 1_000_000;
  const step = (moveKey) => simulation.updateGame({ p1: { aimDirection: 0, actions: moveKey ? [{
    action: moves.MOVE_SLOT_BY_KEY[moveKey] === 'dash' ? 'DASH' : 'ABILITY', abilityId: moveKey, aimDirection: 0,
  }] : [] } }, 0.05);
  step();
  return { state: simulation.state, player, step, events };
}

const heroAbilities = Object.keys(moves.MOVE_BASE_STATS).filter(key => (
  moves.MOVE_SLOT_BY_KEY[key] !== 'melee' && !context.Neo.MOVE_DEFS[key]?.enemyOnly
));

describe('campaign / authority ability progression parity', () => {
  test.each(heroAbilities)('%s keeps authored cooldown through God mode, forge and character/story modifiers', moveKey => {
    for (const god of [false, true]) for (const forgeCount of [0, 3, 100]) {
      const { state, player, step, events } = run('metao');
      const slot = moves.MOVE_SLOT_BY_KEY[moveKey];
      player.equippedMoves[slot] = moveKey;
      player.attackSpeed = 1.3;
      player.storyBaneInsignia = true;
      player.anvilUpgrades = { move: { [moveKey]: { cooldown: forgeCount } } };
      player.godUntilTick = god ? 1000 : 0;
      localPlayer(player, forgeCount, god);
      const seconds = vm.runInContext(`getSlotCooldownDuration('${slot}', '${moveKey}', 1.3)`, context);
      const tick = state.tick;
      step(moveKey);
      const pool = readMoveChargeState(player, moveKey);
      expect(pool.charges).toBe(pool.maxCharges - 1);
      const duration = player.heldCharge?.cooldownTicks ?? player.beamChannel?.cooldownTicks
        ?? events.find(event => event.eventType === 'PLAYER_ABILITY_USED')?.data.cooldownTicks;
      expect(duration).toBe(Math.ceil(seconds * 20));
      // Deferred recharge starts after release for a hold/beam. Ordinary moves
      // must begin recharging immediately on the tick that accepts the cast.
      if (!player.heldCharge && !player.beamChannel) expect(pool.timers).toEqual([tick + duration]);
    }
  });

  test.each(['princess', 'thorn_knight', 'metao', 'gelleh', 'mooggy', 'turtle_boy', 'sarge', 'knave'])(
    '%s preserves base, Extra Battery, milestone and Bane charges for every hero move', characterKey => {
      const { player } = run(characterKey);
      for (const level of [1, 6, 7, 20, 21, 28]) for (const storyBaneInsignia of [false, true]) {
        player.level = level;
        player.storyBaneInsignia = storyBaneInsignia;
        for (const moveKey of heroAbilities) {
          player.moveStackOverrides = { [moveKey]: 5 };
          localPlayer(player);
          const maxCharges = vm.runInContext(`getMoveMaxStacks('${moveKey}')`, context);
          expect(readMoveChargeState(player, moveKey)).toEqual({ charges: maxCharges, maxCharges, timers: [] });
        }
      }
    },
  );

  test.each([
    ['thorn_knight', 'dash', 6, 2], ['metao', 'warp', 6, 4], ['gelleh', 'zip_lightning', 6, 1],
    ['metao', 'power_disks', 20, 1], ['mooggy', 'nail_shot', 20, 2],
  ])('%s gains an immediately usable %s charge on level-up without resetting old recharge timers', (characterKey, moveKey, level, base) => {
    const { player, step } = run(characterKey);
    player.level = level;
    player.attackSpeed = 0.2;
    for (let count = 0; count < base; count++) step(moveKey);
    const spent = readMoveChargeState(player, moveKey);
    expect(spent.charges).toBe(0);
    expect(spent.timers).toHaveLength(base);
    progression.applyCampaignLevelUp(player);
    expect(readMoveChargeState(player, moveKey)).toEqual({ charges: 1, maxCharges: base + 1, timers: spent.timers });
    step(moveKey);
    const upgraded = readMoveChargeState(player, moveKey);
    expect(upgraded.charges).toBe(0);
    expect(upgraded.maxCharges).toBe(base + 1);
    expect(upgraded.timers.slice(0, base)).toEqual(spent.timers);
    expect(upgraded.timers).toHaveLength(base + 1);
  });
});
