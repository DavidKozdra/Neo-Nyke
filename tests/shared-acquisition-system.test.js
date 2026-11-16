const fs = require('node:fs');
const path = require('node:path');
const {
  applyWizardPawSelection,
  applyExtraBatterySelection,
  getVoucherItemPool,
  redeemCampaignVoucher,
  createCampaignScrollPoolChoices,
  getScrollItemPool,
  applyCampaignScrollSelection,
  discardCampaignScroll,
  applyAcquisitionCommand,
  SCROLL_KEYS,
  applyJestersDiceAcquisition,
  collectCampaignPickup,
  createCampaignJesterGate,
  useCampaignJesterGate,
  getCampaignRichMansBluesCrystalReward,
} = require('../js/simulation/SharedAcquisitionSystem');

function player(overrides = {}) {
  return {
    hp: 80, maxHp: 100, attackPower: 10, attackSpeed: 1,
    character: 'thorn_knight', characterKey: 'thorn_knight',
    equippedWeapon: 'thorns_bleed_blade',
    equippedMoves: { melee: 'slash', laser: 'blood_beam', smash: 'crimson_smash', dash: 'dash' },
    ownedMoves: { slash: true, blood_beam: true, crimson_smash: true, dash: true },
    items: {}, equipmentSlots: [], ...overrides,
  };
}

describe('shared campaign acquisition transactions', () => {
  test("Rich Man's Blues uses the campaign's floor-scaled crystal transaction", () => {
    expect(getCampaignRichMansBluesCrystalReward(1, 1)).toBe(27);
    expect(getCampaignRichMansBluesCrystalReward(4, 2)).toBe(66);
    expect(getCampaignRichMansBluesCrystalReward(0, 3)).toBe(81);
  });

  test('Wizard Paw validates exactly two choices and applies campaign math once', () => {
    const target = player({ wizardPawPendingCount: 1 });
    expect(applyWizardPawSelection(target, ['maxHp'])).toMatchObject({ ok: false });
    expect(applyWizardPawSelection(target, ['maxHp', 'attackPower'])).toEqual({
      ok: true, type: 'WIZARD_PAW_SELECT', picks: ['maxHp', 'attackPower'],
    });
    expect(target).toEqual(expect.objectContaining({ hp: 120, maxHp: 150, attackPower: 15, wizardPawPendingCount: 0 }));
    expect(applyWizardPawSelection(target, ['maxHp', 'attackSpeed'])).toMatchObject({ ok: false });
  });

  test('Extra Battery mutates the canonical weapon or move override and consumes one debt', () => {
    const weaponTarget = player({ extraBatteryPendingCount: 1 });
    expect(applyExtraBatterySelection(weaponTarget, 'slash')).toMatchObject({ ok: true, weaponKey: 'thorns_bleed_blade', maxCharges: 2 });
    expect(weaponTarget.weaponChargeOverrides).toEqual({ thorns_bleed_blade: 2 });
    const moveTarget = player({ extraBatteryPendingCount: 1 });
    expect(applyExtraBatterySelection(moveTarget, 'dash')).toMatchObject({ ok: true, moveKey: 'dash', maxCharges: 3 });
    expect(moveTarget.moveStackOverrides).toEqual({ dash: 3 });
  });

  test('voucher redemption validates rarity, shop context and consumes exactly one voucher', () => {
    expect(getVoucherItemPool('voucher_white')).toContain('neo_knife');
    expect(getVoucherItemPool('voucher_purple')).not.toContain('neo_knife');
    const target = player({ items: { voucher_white: 1 } });
    expect(redeemCampaignVoucher(target, 'voucher_white', 'neo_knife', { inShop: false })).toMatchObject({ ok: false });
    expect(redeemCampaignVoucher(target, 'voucher_white', 'neo_knife', { inShop: true })).toMatchObject({ ok: true, itemKey: 'neo_knife' });
    expect(target.items).toEqual({ neo_knife: 1 });
  });

  test('scroll acquisition and application are one authority-safe transaction', () => {
    const target = player({
      items: { scroll_abundance: 1 },
      scrollPendingQueue: ['scroll_abundance'],
    });
    expect(applyCampaignScrollSelection(target, 'scroll_abundance', ['neo_knife'], { floorNumber: 4 })).toMatchObject({ ok: false });
    const result = applyCampaignScrollSelection(target, 'scroll_abundance', ['neo_knife', 'anchor_charm'], { floorNumber: 4 });
    expect(result).toMatchObject({ ok: true, type: 'SCROLL_APPLY' });
    expect(target.items.scroll_abundance).toBeUndefined();
    expect(target.scrollPendingQueue).toEqual([]);
    expect(target.scrollAbundance).toEqual({ items: ['neo_knife', 'anchor_charm'], nextCheckFloor: 6, expiresFloor: 12 });
  });

  test.each([...SCROLL_KEYS])('picking up %s grants and queues every collected copy', scrollKey => {
    const target = player();
    const result = collectCampaignPickup({}, target, scrollKey, { duplicateChance: 0.75, random: () => 0 });
    expect(result).toMatchObject({ ok: true, itemKey: scrollKey, amount: 2, duplicated: true });
    expect(target.items[scrollKey]).toBe(2);
    expect(target.scrollPendingQueue).toEqual([scrollKey, scrollKey]);
    expect(target.equipmentSlots).not.toContain(scrollKey);
  });

  test('scroll reroll consumes the owned relic and grants a same-rarity replacement', () => {
    const target = player({ items: { scroll_reroll: 1, neo_knife: 1 }, scrollPendingQueue: ['scroll_reroll'] });
    const result = applyCampaignScrollSelection(target, 'scroll_reroll', ['neo_knife'], { floorNumber: 2, random: () => 0 });
    expect(result).toMatchObject({ ok: true, scrollKey: 'scroll_reroll' });
    expect(result.rewardKey).not.toBe('neo_knife');
    expect(target.items.neo_knife).toBeUndefined();
    expect(target.items[result.rewardKey]).toBe(1);
  });

  test('a rejected reroll preserves the scroll, source relic, queue, and use serial', () => {
    const target = player({
      items: { scroll_reroll: 2, neo_knife: 1 },
      scrollPendingQueue: ['scroll_reroll', 'scroll_ego', 'scroll_reroll'],
      scrollUseSerial: 4,
    });
    const before = JSON.parse(JSON.stringify(target));
    expect(applyCampaignScrollSelection(target, 'scroll_reroll', ['neo_knife'], {
      random: () => 0,
      collectItem: (recipient, itemKey) => collectCampaignPickup({}, recipient, itemKey, { noItems: true }),
    })).toEqual({ ok: false, reason: 'ITEM_COLLECTION_FAILED' });
    expect(target).toEqual(before);
  });

  test('discard consumes one scroll without applying its effect and rejects exhausted or non-scroll items', () => {
    const target = player({ items: { scroll_ego: 1, neo_knife: 1 }, scrollPendingQueue: ['scroll_ego'] });
    expect(applyAcquisitionCommand(target, 'SCROLL_DISCARD', { scrollKey: 'scroll_ego' }))
      .toEqual({ ok: true, type: 'SCROLL_DISCARD', scrollKey: 'scroll_ego' });
    expect(target.items).toEqual({ neo_knife: 1 });
    expect(target.scrollPendingQueue).toEqual([]);
    expect(target.scrollUseSerial).toBe(1);
    expect(target.scrollEgoFloor).toBeUndefined();
    expect(discardCampaignScroll(target, 'scroll_ego').ok).toBe(false);
    expect(discardCampaignScroll(target, 'neo_knife').ok).toBe(false);
    expect(discardCampaignScroll(null, 'scroll_ego').ok).toBe(false);
    expect(target.items).toEqual({ neo_knife: 1 });
    expect(target.scrollUseSerial).toBe(1);
  });

  test('scroll pool choices are deterministic', () => {
    const rolls = Array(200).fill(0.25);
    expect(createCampaignScrollPoolChoices(() => rolls.shift(), 4)).toEqual(
      createCampaignScrollPoolChoices(() => 0.25, 4),
    );
  });

  test('black relics cannot bypass their boss encounter through scrolls or duplication', () => {
    expect(getScrollItemPool()).not.toEqual(expect.arrayContaining(['bug_card', 'dino_tooth', 'heart_of_the_ocean']));
    const target = player();
    const result = collectCampaignPickup({}, target, 'dino_tooth', {
      duplicateChance: 0.75,
      random: () => 0,
    });
    expect(result).toMatchObject({ ok: true, amount: 1, duplicated: false });
    expect(target.items.dino_tooth).toBe(1);
  });

  test('Jester acquisition grants ten shared items and three pending floors per copy', () => {
    const run = { floorSkipPending: 1 };
    const target = player();
    const result = applyJestersDiceAcquisition(run, target, 2, {
      random: () => 0,
      rollItem: () => 'neo_knife',
    });
    expect(result).toMatchObject({ ok: true, copies: 2, skipFloors: 6, bonusItemCounts: { neo_knife: 20 } });
    expect(run.floorSkipPending).toBe(7);
    expect(target.items.neo_knife).toBe(20);
  });

  test('canonical pickup transaction owns duplication and Jester chaining', () => {
    const run = {};
    const target = player({ items: { copycat_charm: 3 } });
    const result = collectCampaignPickup(run, target, 'jesters_dice', {
      duplicateChance: 0.75,
      random: () => 0,
      rollItem: () => 'anchor_charm',
    });
    expect(result).toMatchObject({ ok: true, amount: 2, duplicated: true });
    expect(target.items.jesters_dice).toBe(2);
    expect(target.items.anchor_charm).toBe(20);
    expect(run.floorSkipPending).toBe(6);
  });

  test('Jester gate creation and floor transition are shared and capped at the final floor', () => {
    const run = { floorNumber: 8, floorSkipPending: 6 };
    const created = createCampaignJesterGate(run, { maxFloor: 10, x: 90, y: 120 });
    expect(created).toMatchObject({ ok: true, gate: { type: 'jesterPortal', skipFloors: 2, x: 90, y: 120 } });
    expect(run.floorSkipPending).toBe(0);
    expect(useCampaignJesterGate(run, created.gate, { maxFloor: 10 })).toMatchObject({ ok: true, floorNumber: 10, skipFloors: 2 });
    expect(run.floorNumber).toBe(10);
  });

  test('browser and authority both invoke the shared acquisition operations', () => {
    const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    const browser = read('js/game/player.js');
    const world = read('js/game/world.js');
    const authority = read('js/simulation/NetworkCombatSystem.js');
    expect(browser).toContain('simulation?.applyWizardPawSelection?.');
    expect(browser).toContain('simulation?.applyExtraBatterySelection?.');
    expect(browser).toContain('simulation?.redeemCampaignVoucher?.');
    expect(browser).toContain('simulation.applyCampaignScrollSelection');
    expect(world).toContain('simulation.createCampaignJesterGate');
    expect(world).toContain('simulation.useCampaignJesterGate');
    expect(authority).toContain('applyAcquisitionCommand(player, action.action, action, {');
  });
});
