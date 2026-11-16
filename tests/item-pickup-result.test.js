const fs = require('node:fs');
const vm = require('node:vm');
const acquisition = require('../js/simulation/SharedAcquisitionSystem');
const { ITEM_DEFS } = require('../js/simulation/SharedItemDefinitions');

function harness(items = {}, noItems = false) {
  const Neo = {
    player: { x: 0, y: 0, items: { ...items } },
    itemRegistry: new Map(Object.entries(ITEM_DEFS)),
    ITEM_KEYS: Object.keys(ITEM_DEFS),
    metaProgress: { unlockedItems: Object.keys(ITEM_DEFS) },
    isChallengeActive: key => noItems && key === 'no_items',
    isFirstRunTutorialActive: () => false,
    getItemStats: () => ({}),
    getItemCount: key => Number(Neo.player.items[key] || 0),
    rng: () => 0.5,
    spawnParticle: jest.fn(),
    markInventoryPanelDirty: jest.fn(),
    pushItemNotification: jest.fn(),
    uiController: { setItemStatus: jest.fn() },
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../js/game/combat.js'), 'utf8'), {
    Neo, window: {}, NeoNyke: { simulation: acquisition },
  });
  Neo.rollItemDrop = () => 'neo_knife';
  return Neo;
}

describe('browser pickup result propagation', () => {
  test('successful pickups return their committed shared transaction', () => {
    const Neo = harness();
    expect(Neo.collectItem('neo_knife')).toMatchObject({ ok: true, itemKey: 'neo_knife', amount: 1 });
    expect(Neo.player.items.neo_knife).toBe(1);
  });

  test('a real no-items challenge rejection preserves the redeemed voucher', () => {
    const Neo = harness({ voucher_yellow: 1 }, true);
    const result = acquisition.redeemCampaignVoucher(Neo.player, 'voucher_yellow', 'jesters_dice', {
      inShop: true, collectItem: (_player, key) => Neo.collectItem(key),
    });
    expect(result).toMatchObject({ ok: false });
    expect(Neo.player.items).toEqual({ voucher_yellow: 1 });
  });

  test('a real no-items challenge rejection preserves a scroll and its source relic', () => {
    const Neo = harness({ scroll_reroll: 1, neo_knife: 1 }, true);
    Neo.player.scrollPendingQueue = ['scroll_reroll'];
    const result = acquisition.applyCampaignScrollSelection(Neo.player, 'scroll_reroll', ['neo_knife'], {
      collectItem: (_player, key) => Neo.collectItem(key),
    });
    expect(result).toMatchObject({ ok: false });
    expect(Neo.player.items).toEqual({ scroll_reroll: 1, neo_knife: 1 });
    expect(Neo.player.scrollPendingQueue).toEqual(['scroll_reroll']);
    expect(Neo.player.scrollUseSerial).toBeUndefined();
  });
});
