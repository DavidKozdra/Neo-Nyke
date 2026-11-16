const assert = require('node:assert/strict');

// The caller owns the isolated browser/page, error collection, and result output.
// Only fixtures are seeded through evaluate; pickups run through the live game
// loop and choices/confirmation/discard run through the real DOM event handlers.
async function runAcquisitionScenarios({ page, check }) {
  async function resetPractice(seed) {
    await page.evaluate(async runSeed => {
      Neo.cancelVoucherRedeem();
      Neo.gameMode = 'practice';
      Neo.practiceVariant = 'standard';
      Neo.chosenCharacter = 'thorn_knight';
      Neo.ui.seed.value = runSeed;
      await Neo.startGame(false);
      Neo.player.items = {};
      Neo.player.equipmentSlots = [];
      Neo.player.scrollPendingQueue = [];
      Neo.player.scrollUseSerial = 0;
      Neo.player.wizardPawPendingCount = 0;
      Neo.player.extraBatteryPendingCount = 0;
      Neo.suppressPanelItemSelectionUntil = 0;
      Neo.currentRoom.pickups = Neo.pickups;
      Neo.markInventoryPanelDirty();
      Neo.updateHud();
    }, seed);
    await page.waitForFunction(() => Neo.gameState === 'play' && !Neo.isOverlayBlockingInput());
  }

  async function scenario(name, run) {
    await check(name, async () => {
      try {
        await resetPractice(`e2e-acquisition:${name}`);
        await run();
      } finally {
        await page.evaluate(() => Neo.pauseGame());
      }
    });
  }

  async function dropItems(keys) {
    await page.evaluate(itemKeys => {
      for (const key of itemKeys) {
        Neo.pickups.push({ type: 'item', key, x: Neo.player.x, y: Neo.player.y });
      }
    }, keys);
  }

  async function readScrollState() {
    return page.evaluate(() => ({
      items: { ...Neo.player.items },
      queue: [...Neo.player.scrollPendingQueue],
      serial: Neo.player.scrollUseSerial,
      selection: Neo.scrollControlSelection,
      floor: Neo.floor,
      effects: {
        branching: Neo.player.scrollBranchingTargets || {},
        replacements: Neo.player.scrollReplaceMap || {},
        abundance: Neo.player.scrollAbundance || null,
        weights: Neo.player.scrollPoolWeights || [],
        egoFloor: Neo.player.scrollEgoFloor || 0,
      },
    }));
  }

  async function assertScrollChoicesAllowed() {
    const offers = await page.locator('#scrollControlChoices [data-scroll-choice]').evaluateAll(nodes => (
      nodes.map(node => {
        const key = node.dataset.scrollChoice;
        const item = Neo.ITEM_DEFS[key];
        return { key, known: !!item, voucher: !!item?.voucher, rarity: item?.rarity };
      })
    ));
    for (const offer of offers) {
      assert.equal(offer.known, true, `Unknown scroll offer ${offer.key}`);
      assert.equal(offer.voucher, false, `Voucher offered by scroll: ${offer.key}`);
      assert.ok(!['black', 'blue'].includes(offer.rarity), `Restricted scroll offer ${offer.key}`);
    }
    return offers.map(offer => offer.key);
  }

  async function chooseScroll(key) {
    await page.locator(`#scrollControlChoices [data-scroll-choice="${key}"]`).click();
  }

  async function enableNoItemsChallenge() {
    const active = await page.evaluate(() => {
      // Menu refreshes remove unowned modifiers. Seed the same ownership and
      // selection fields as purchasing/enabling this challenge, then normalize
      // through the real refresh before attempting an acquisition.
      Neo.metaProgress.unlockedChallenges = Neo.normalizeChallengeSelection([
        ...(Neo.metaProgress.unlockedChallenges || []), 'no_items',
      ]);
      Neo.selectedChallenges = ['no_items'];
      Neo.metaProgress.selectedChallenges = ['no_items'];
      Neo.refreshMenuState();
      return Neo.isChallengeActive('no_items');
    });
    assert.equal(active, true, 'No Items must be active before clicking Confirm');
  }

  const scrollKeys = [
    'scroll_reroll', 'scroll_branching', 'scroll_replace',
    'scroll_abundance', 'scroll_pool_weight', 'scroll_ego',
  ];
  for (const scrollKey of scrollKeys) {
    await scenario(`${scrollKey}: world pickup, confirm, duplicate prompt, discard`, async () => {
      await page.evaluate(() => {
        // Seed valid targets plus forbidden owned targets for the reroll picker.
        Neo.player.items = { neo_knife: 1, tooth_of_thorn: 1, bug_card: 1, forge_voucher: 1, voucher_white: 1 };
      });
      await dropItems([scrollKey, scrollKey]);
      await page.locator('#scrollControlModal').waitFor({ state: 'visible' });
      await page.waitForFunction(key => Neo.player.items[key] === 2, scrollKey);
      const before = await readScrollState();
      assert.deepEqual(before.queue, [scrollKey, scrollKey]);
      assert.equal(before.serial, 0);
      const offers = await assertScrollChoicesAllowed();
      let picked = '';

      if (scrollKey === 'scroll_ego') {
        assert.deepEqual(offers, []);
      } else if (scrollKey === 'scroll_pool_weight') {
        assert.equal(offers.length, 4);
        picked = offers[0];
        await chooseScroll(picked);
      } else {
        assert.ok(offers.includes('neo_knife'));
        picked = 'neo_knife';
        await chooseScroll(picked);
        if (scrollKey === 'scroll_abundance') await chooseScroll('tooth_of_thorn');
        if (scrollKey === 'scroll_replace') {
          await page.locator('#scrollControlConfirm').click();
          await page.waitForFunction(() => Neo.scrollControlSelection?.phase === 'to');
          const replacements = await assertScrollChoicesAllowed();
          assert.ok(!replacements.includes('neo_knife'));
          assert.ok(replacements.includes('tooth_of_thorn'));
          await chooseScroll('tooth_of_thorn');
        }
      }
      await page.locator('#scrollControlConfirm').click();
      await page.waitForFunction(key => Neo.player.scrollUseSerial === 1
        && Neo.scrollControlSelection?.scrollKey === key
        && Neo.scrollControlSelection.picks.length === 0, scrollKey);

      const confirmed = await readScrollState();
      assert.equal(confirmed.items[scrollKey], 1);
      assert.deepEqual(confirmed.queue, [scrollKey]);
      assert.equal(confirmed.serial, 1);
      assert.equal(await page.locator('#scrollControlModal').isVisible(), true);
      if (scrollKey === 'scroll_reroll') {
        assert.equal(confirmed.items.neo_knife || 0, 0);
        const nonScrollTotal = items => Object.entries(items)
          .filter(([key]) => !key.startsWith('scroll_')).reduce((sum, [, count]) => sum + count, 0);
        assert.equal(nonScrollTotal(confirmed.items), nonScrollTotal(before.items));
      } else if (scrollKey === 'scroll_branching') {
        assert.equal(confirmed.effects.branching.knight, picked);
      } else if (scrollKey === 'scroll_replace') {
        assert.equal(confirmed.effects.replacements.neo_knife, 'tooth_of_thorn');
      } else if (scrollKey === 'scroll_abundance') {
        assert.deepEqual(confirmed.effects.abundance.items, ['neo_knife', 'tooth_of_thorn']);
      } else if (scrollKey === 'scroll_pool_weight') {
        assert.equal(confirmed.effects.weights.at(-1).itemKey, picked);
      } else if (scrollKey === 'scroll_ego') {
        assert.equal(confirmed.effects.egoFloor, confirmed.floor);
      }

      await page.locator('#scrollControlCancel').click();
      await page.locator('#scrollControlModal').waitFor({ state: 'hidden' });
      const discarded = await readScrollState();
      assert.equal(discarded.items[scrollKey] || 0, 0);
      assert.deepEqual(discarded.queue, []);
      assert.equal(discarded.serial, 2);
      assert.equal(discarded.selection, null);
      assert.deepEqual(discarded.effects, confirmed.effects, 'Discard must not apply a second effect');
    });
  }

  async function openVoucher(voucherKey) {
    await dropItems([voucherKey]);
    await page.waitForFunction(key => Neo.player.items[key] === 1, voucherKey);
    await page.evaluate(key => {
      Neo.currentRoom.type = 'shop';
      Neo.setShopPanelOpen(true);
      Neo.refreshShopVoucherBanner(key);
    }, voucherKey);
    await page.locator('#shopVoucherRedeem').click();
    await page.locator('#voucherModal').waitFor({ state: 'visible' });
  }

  await scenario('Yellow voucher grants Jester bonus items and three floor skips', async () => {
    await openVoucher('voucher_yellow');
    await page.locator('#voucherChoices [data-voucher-item="jesters_dice"]').click();
    await page.locator('#voucherConfirm').click();
    await page.waitForFunction(() => Neo.player.items.jesters_dice === 1);
    const result = await page.evaluate(() => ({
      jester: Neo.player.items.jesters_dice,
      total: Object.values(Neo.player.items).reduce((sum, count) => sum + Number(count || 0), 0),
      floorSkips: Number(Neo.floorSkipPending || 0)
        + Neo.pickups.filter(pickup => pickup.type === 'jesterPortal').reduce((sum, pickup) => sum + pickup.skipFloors, 0),
    }));
    assert.equal(result.jester, 1);
    // Bonus loot may itself include a voucher. The exact total proves the
    // original voucher was spent while all ten bonus grants were retained.
    assert.equal(result.total, 11);
    assert.equal(result.floorSkips, 3);
  });

  await scenario('White voucher excludes Forge Voucher and redeems an eligible relic', async () => {
    await openVoucher('voucher_white');
    assert.equal(await page.locator('#voucherChoices [data-voucher-item="forge_voucher"]').count(), 0);
    const invalidOffers = await page.locator('#voucherChoices [data-voucher-item]').evaluateAll(nodes => (
      nodes.map(node => node.dataset.voucherItem).filter(key => Neo.ITEM_DEFS[key]?.voucher)
    ));
    assert.deepEqual(invalidOffers, []);
    await page.locator('#voucherChoices [data-voucher-item="neo_knife"]').click();
    await page.locator('#voucherConfirm').click();
    await page.locator('#voucherModal').waitFor({ state: 'hidden' });
    const items = await page.evaluate(() => Neo.player.items);
    assert.equal(items.voucher_white || 0, 0);
    assert.equal(items.neo_knife, 1);
  });

  await scenario('Rejected reroll preserves relic, scroll copies, queue, and serial', async () => {
    await page.evaluate(() => { Neo.player.items.neo_knife = 1; });
    await dropItems(['scroll_reroll', 'scroll_reroll']);
    await page.locator('#scrollControlModal').waitFor({ state: 'visible' });
    await page.waitForFunction(() => Neo.player.items.scroll_reroll === 2);
    await chooseScroll('neo_knife');
    const before = await readScrollState();
    await enableNoItemsChallenge();
    await page.locator('#scrollControlConfirm').click();
    assert.deepEqual(await readScrollState(), before);
    assert.equal(await page.locator('#scrollControlModal').isVisible(), true);
  });

  await scenario('No Items challenge rejects voucher confirmation without spending it', async () => {
    await openVoucher('voucher_white');
    await page.locator('#voucherChoices [data-voucher-item="neo_knife"]').click();
    const before = await page.evaluate(() => ({ items: { ...Neo.player.items }, selection: Neo.voucherRedeemState }));
    await enableNoItemsChallenge();
    await page.locator('#voucherConfirm').click();
    const after = await page.evaluate(() => ({ items: { ...Neo.player.items }, selection: Neo.voucherRedeemState }));
    assert.deepEqual(after, before);
    assert.equal(await page.locator('#voucherModal').isVisible(), true);
  });
}

module.exports = { runAcquisitionScenarios };
