const fs = require('node:fs');
const vm = require('node:vm');
const elite = require('../js/simulation/SharedEliteSystem.js');
const damage = require('../js/simulation/SharedPlayerDamageSystem.js');
const events = require('../js/simulation/SharedEventItemSystem.js');
const progression = require('../js/simulation/SharedProgressionSystem.js');
const statuses = require('../js/simulation/SharedStatusSystem.js');

function loadGameModule(name, Neo) {
  const context = vm.createContext({
    Neo, window: {},
    NeoNyke: { simulation: { ...elite, ...damage, ...events, ...progression, ...statuses } },
  });
  vm.runInContext(fs.readFileSync(require.resolve(`../js/game/${name}.js`), 'utf8'), context);
  return context;
}

describe('item combat combinations', () => {
  test.each([
    ['stronger Aegis barrier', 100, 120, 100, 120],
    ['damaged barrier', 20, 80, 50, 80],
    ['unshielded player', 0, 0, 50, 50],
  ])('Iron Helm preserves or refreshes a %s', (_label, barrier, barrierMax, expected, expectedMax) => {
    const player = { x: 100, y: 100, maxHp: 100, overhealBarrier: barrier, overhealBarrierMax: barrierMax };
    const Neo = {
      player, getItemCount: () => 1,
      spawnHealPopup: jest.fn(), spawnParticle: jest.fn(), ringBurst: jest.fn(),
      shieldRingRadius: value => value,
      setOverhealBarrier: (value, max) => {
        player.overhealBarrier = value;
        player.overhealBarrierMax = max;
      },
    };
    const context = loadGameModule('hud', Neo);
    Neo.scheduleRunSave = jest.fn();

    expect(vm.runInContext('startTimedEquipment("iron_helm")', context)).toBe(true);
    expect(player.overhealBarrier).toBe(expected);
    expect(player.overhealBarrierMax).toBe(expectedMax);
    expect(player.equipmentCooldowns.iron_helm).toBe(60);
  });

  test.each([true, false])("Heme's Scarf targets the hit's attacker when supplied (%s)", explicitAttacker => {
    const firstHunter = { id: 'first', type: 'hunter', hp: 100 };
    const actualAttacker = { id: 'attacker', type: 'hunter', hp: 100 };
    const player = { x: 100, y: 100, hp: 100, maxHp: 100, inv: 0, items: { hemes_scarf: 1 } };
    const Neo = {
      player, enemies: [firstHunter, actualAttacker],
      getActiveSandboxSettings: () => null, isChallengeActive: () => false,
      getItemStats: () => ({ scarfBleedsOnHit: 1 }), isBossFightActive: () => false,
      nextRandom: () => 0, getItemCount: () => 0,
      getDamageSourceLabel: key => key,
      resolveKillerPresentation: ({ sourceKey, sourceLabel }) => ({ sourceKey, label: sourceLabel }),
      findKillerEnemyEntity: () => firstHunter,
      applyBleed: jest.fn(), applyImpulse: jest.fn(), applyPlayerImpactStun: jest.fn(),
      clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
    };
    loadGameModule('world', Neo);

    Neo.damagePlayer(10, 0, 0, 'hunter', {
      ...(explicitAttacker ? { attacker: actualAttacker } : {}),
      showPopup: false, bloodOnHit: false,
    });

    expect(player.hp).toBe(90);
    expect(Neo.applyBleed).toHaveBeenCalledWith(explicitAttacker ? actualAttacker : firstHunter, 1, 4);
  });

  test.each([
    ['unmitigated damage', 0, 0, 5],
    ['a full barrier block', 10, 0, 0],
    ['damage reduction', 0, 0.6, 2],
    ['a partial barrier block', 3, 0, 2],
  ])('Dark Drain heals from actual HP lost with %s', (_label, barrier, reduction, expectedHeal) => {
    const attacker = { hp: 500, maxHp: 1000, type: 'rival' };
    const player = { x: 100, y: 100, hp: 1000, maxHp: 1000, inv: 0, overhealBarrier: barrier };
    statuses.applyCampaignStatus(player, 'dark_drain', 1, 3);
    player.statuses.dark_drain.owner = attacker;
    const Neo = {
      player, enemies: [attacker],
      STATUS_STYLES: Object.fromEntries(statuses.STATUS_EFFECT_KEYS.map(key => [key, { color: '#fff' }])),
      getActiveSandboxSettings: () => null, isChallengeActive: () => false,
      getItemStats: () => ({ damageReduction: reduction }), isBossFightActive: () => false,
      nextRandom: () => 1, rand: () => 0, getItemCount: () => 0,
      clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
      getDamageSourceLabel: key => key,
      resolveKillerPresentation: ({ sourceKey, sourceLabel }) => ({ sourceKey, label: sourceLabel }),
    };
    loadGameModule('world', Neo);
    Neo.spawnParticle = jest.fn();
    Neo.spawnDamagePopup = jest.fn();
    Neo.spawnHealPopup = jest.fn();
    Neo.particles = [];

    Neo.updatePlayerStatuses(0.05);

    expect(player.hp).toBe(1000 - expectedHeal);
    expect(attacker.hp).toBe(500 + expectedHeal);
  });
});
