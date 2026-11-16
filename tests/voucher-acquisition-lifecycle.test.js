const fs = require('node:fs');
const path = require('node:path');
const acquisition = require('../js/simulation/SharedAcquisitionSystem');
const { ITEM_DEFS } = require('../js/simulation/SharedItemDefinitions');

const source = fs.readFileSync(path.join(__dirname, '../js/game/player.js'), 'utf8');
function declaration(name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`Missing function ${name}`);
  const body = source.indexOf(') {', start) + 2;
  let depth = 0;
  for (let end = body; end < source.length; end++) {
    if (source[end] === '{') depth++;
    if (source[end] === '}' && --depth === 0) return source.slice(start, end + 1);
  }
  throw new Error(`Unclosed function ${name}`);
}

function harness(voucherKey = 'voucher_yellow', itemKey = 'jesters_dice') {
  const runState = {};
  const Neo = {
    player: { x: 100, y: 100, items: { [voucherKey]: 1 }, equipmentSlots: [] },
    currentRoom: { type: 'shop' },
    ITEM_DEFS,
    ITEM_KEYS: Object.keys(ITEM_DEFS),
    VOUCHER_KEYS: Object.keys(acquisition.VOUCHER_RARITY),
    VOUCHER_TYPES: Object.entries(acquisition.VOUCHER_RARITY).map(([key, rarity]) => ({ key, rarity })),
    voucherRedeemState: { voucherKey, selectedItemKey: itemKey },
  };
  Neo.collectItem = jest.fn(key => acquisition.collectCampaignPickup(runState, Neo.player, key, {
    random: () => 0.5, rollItem: () => 'neo_knife',
  }));
  const names = ['getVoucherType', 'getVoucherCount', 'getOwnedVoucherTypes', 'getVoucherRarityPool', 'confirmVoucherRedeem'];
  const api = new Function('Neo', 'globalThis', 'window', 'cancelVoucherRedeem', 'renderVoucherModal',
    `${names.map(declaration).join('\n')}; return { getVoucherRarityPool, confirmVoucherRedeem };`,
  )(Neo, { NeoNyke: { simulation: acquisition } }, {}, jest.fn(), jest.fn());
  return { Neo, runState, ...api };
}

describe('voucher acquisition lifecycle', () => {
  test('every displayed voucher reward is accepted by the shared redemption rules', () => {
    const h = harness();
    for (const [voucherKey, rarity] of Object.entries(acquisition.VOUCHER_RARITY)) {
      expect(h.getVoucherRarityPool(rarity).sort()).toEqual(acquisition.getVoucherItemPool(voucherKey));
    }
    expect(h.getVoucherRarityPool('knight')).not.toContain('forge_voucher');
  });

  test("redeeming Jester's Dice grants its ten bonus items and pending floor skips", () => {
    const h = harness();
    expect(h.confirmVoucherRedeem()).toBe(true);
    expect(h.Neo.collectItem).toHaveBeenCalledTimes(1);
    expect(h.Neo.collectItem).toHaveBeenCalledWith('jesters_dice');
    expect(h.Neo.player.items).toEqual({ jesters_dice: 1, neo_knife: 10 });
    expect(h.runState.floorSkipPending).toBe(3);
  });

  test('a rejected reward leaves its voucher available', () => {
    const h = harness();
    h.Neo.collectItem.mockReturnValue({ ok: false, reason: 'ITEMS_DISABLED' });
    expect(h.confirmVoucherRedeem()).toBe(false);
    expect(h.Neo.player.items).toEqual({ voucher_yellow: 1 });
  });
});
