const { GameState } = require('../js/simulation/GameState');
const { applyAuthorityRunEvent, getClientRunServiceIntents } = require('../js/simulation/SharedRunServiceSystem');

describe('SharedRunServiceSystem', () => {
  test('serializes authority-owned achievements, tutorial progress and save revision', () => {
    const state = new GameState({ status: 'running', players: { p1: { id: 'p1' } } });
    applyAuthorityRunEvent(state, 'PICKUP_COLLECTED', { playerId: 'p1', itemKey: 'neo_knife', amount: 2 });
    applyAuthorityRunEvent(state, 'FLOOR_ADVANCED', { floorNumber: 2 });
    const restored = GameState.deserialize(state.serialize());
    expect(restored.runServices).toMatchObject({
      saveRevision: 2,
      highestFloor: 2,
      achievementsByPlayer: { p1: { itemsCollected: 2 } },
      tutorialByPlayer: { p1: { relicCollected: true, ladderUsed: true } },
    });
  });

  test('maps authority events to the existing campaign achievement/tutorial services', () => {
    expect(getClientRunServiceIntents('SHOP_PURCHASED', { playerId: 'p1' }, 'p1')).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'achievement', name: 'shop:bought' }),
      expect.objectContaining({ kind: 'tutorial', name: 'shop-purchase' }),
    ]));
  });

  test('combat progress survives serialization without turning feedback or coin drops into immediate saves', () => {
    const state = new GameState({ status: 'running', players: { p1: { id: 'p1' } } });
    for (const type of ['PLAYER_ATTACKED', 'PLAYER_WEAPON_PROJECTILE_SPAWNED', 'ABILITY_ENTITY_PULSED',
      'ENEMY_DEFEATED', 'ITEM_DAMAGE_EFFECT', 'FUTURE_COMBAT_FEEDBACK']) {
      expect(applyAuthorityRunEvent(state, type, { playerId: 'p1' }).persistentEvent).toBe(false);
    }
    expect(applyAuthorityRunEvent(state, 'PICKUP_COLLECTED', { playerId: 'p1', pickupType: 'coin', amount: 5 }).persistentEvent).toBe(false);
    const restored = GameState.deserialize(state.serialize());
    expect(restored.runServices.saveRevision).toBe(0);
    expect(restored.runServices.achievementsByPlayer.p1.enemyKills).toBe(1);
    for (const type of ['SHOP_PURCHASED', 'FORGE_COMMITTED', 'PLAYER_DOWNED', 'PLAYER_REVIVED', 'RUN_ENDED']) {
      expect(applyAuthorityRunEvent(restored, type, { playerId: 'p1' }).persistentEvent).toBe(true);
    }
  });

  test('maps successful Reliquary choices to achievement progress for the acting player', () => {
    expect(getClientRunServiceIntents('SPECIAL_ROOM_CHOICE_APPLIED', {
      playerId: 'p1',
      roomType: 'reliquary',
      choiceId: 'distill',
    }, 'p1')).toContainEqual({
      kind: 'achievement',
      name: 'reliquary:used',
      data: { service: 'distill' },
    });
    expect(getClientRunServiceIntents('SPECIAL_ROOM_CHOICE_APPLIED', {
      playerId: 'p2',
      roomType: 'reliquary',
      choiceId: 'distill',
    }, 'p1')).toEqual([]);
  });
});

test('frequent healing feedback does not force a persistence write for every combat pulse', () => {
  const { applyAuthorityRunEvent, getClientRunServiceIntents } = require('../js/simulation/SharedRunServiceSystem');
  const state = { tick: 50 };
  for (const [type, data] of [
    ['PLAYER_HEALED', { playerId: 'p1', healedAmount: 1 }],
    ['ITEM_DAMAGE_EFFECT', { playerId: 'p1', kind: 'drain' }],
    ['PLAYER_BARRIER_GAINED', { playerId: 'p1', amount: 0.35 }],
    ['PLAYER_HEAL_PULSE', { playerId: 'p1', radius: 86 }],
    ['PLAYER_HEALTH_SPENT', { playerId: 'p1', amount: 2 }],
  ]) expect(applyAuthorityRunEvent(state, type, data).persistentEvent).toBe(false);
  expect(state.runServices.saveRevision).toBe(0);
  expect(getClientRunServiceIntents('PLAYER_HEALED', { playerId: 'p1', healedAmount: 1 }, 'p1'))
    .toEqual([{ kind: 'achievement', name: 'heal:applied', data: { amount: 1 } }]);
});
