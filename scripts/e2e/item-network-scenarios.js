'use strict';

const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { RandomService } = require('../../js/simulation/RandomService');
const { getScrollItemPool } = require('../../js/simulation/SharedAcquisitionSystem');
const { critCharmRequirement } = require('../../js/simulation/SharedEventItemSystem');

async function until(predicate, description) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(20);
  }
  throw new Error(`Timed out: ${description}`);
}

async function runNetworkScenarios({ host, guest, server, check }) {
  let code;
  let hostId;
  let authority;
  await check('Multiplayer: two independent browsers join through the lobby and render a real WebSocket match', async () => {
    for (const page of [host, guest]) {
      await page.locator('#altModesBtn').click();
      await page.locator('.altmodes-tab[data-tab="online"]').click();
      await page.locator('#multiplayerBtn').click();
      await page.waitForFunction(() => !document.querySelector('#multiplayerCreateRoom').disabled);
    }
    await host.locator('#multiplayerCreateRoom').click();
    await host.waitForFunction(() => Neo.gameSession?.snapshot().status === 'waiting');
    code = await host.evaluate(() => Neo.gameSession.snapshot().roomCode);
    await guest.locator('#multiplayerRoomCode').fill(code);
    await guest.locator('#multiplayerJoinRoom').click();
    await guest.waitForFunction(() => Neo.gameSession?.snapshot().status === 'waiting');
    for (const page of [host, guest]) await page.locator('#coopLobbyPicker [data-char="thorn_knight"]').click();
    await Promise.all([host, guest].map(page => page.locator('#coopLobbyReady').click()));
    for (const page of [host, guest]) {
      await page.waitForFunction(() => Neo.multiplayerGameView?.active && Neo.gameSession.snapshot().status === 'running');
      await page.locator('#actionBar').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#c').isVisible(), true);
      await page.evaluate(() => { Neo.render3D = false; });
    }
    hostId = await host.evaluate(() => Neo.gameSession.snapshot().playerId);
    authority = server.rooms.get(code).authority;
    assert.equal(Object.keys(authority.simulation.state.players).length, 2);
    return { room: code, players: 2, transport: 'real WebSocket', authority: 'LocalMultiplayerAuthority' };
  });
  if (!authority) throw new Error('Multiplayer lobby setup failed');
  const state = authority.simulation.state;
  const baseline = structuredClone(state.snapshot());
  const templateEnemy = structuredClone(Object.values(state.enemies)[0]);
  assert.ok(templateEnemy, 'A real encounter supplies the enemy fixture');
  const player = () => state.players[hostId];
  const enemy = () => state.enemies[templateEnemy.id];

  async function publish(mutate) {
    const sequences = await Promise.all([host, guest].map(page => page.evaluate(() => Neo.gameSession.snapshot().snapshotSequence)));
    await mutate();
    await Promise.all([host, guest].map((page, index) => page.waitForFunction(sequence => (
      Neo.gameSession.snapshot().snapshotSequence > sequence
    ), sequences[index])));
    await host.waitForFunction(expected => JSON.stringify(Neo.player.items) === JSON.stringify(expected), player().items);
  }

  async function reset(items = {}, configure = () => {}) {
    for (const page of [host, guest]) await page.evaluate(() => {
      Neo.wizardPawSelection = null; Neo.scrollControlSelection = null;
      Neo.setWizardPawModalOpen(false); Neo.setScrollControlModalOpen(false);
      Neo.cancelVoucherRedeem?.(); Neo.closeShopPanel?.();
      Neo.setGameState('play');
    });
    await publish(() => server.fixture(code, () => {
      state.players = structuredClone(baseline.players);
      state.floorState = structuredClone(baseline.floorState);
      state.status = 'running';
      state.projectiles = {}; state.hazards = {}; state.pickups = {}; state.floorSkipPending = 0;
      state.enemies = { [templateEnemy.id]: structuredClone(templateEnemy) };
      for (const other of Object.values(state.players)) {
        other.items = {}; other.invulnerableUntilTick = state.tick + 100000;
        other.attackCooldownUntilTick = 0; other.statuses = {}; other.statusUntilTick = {};
        other.equipmentCooldownUntilTick = {}; other.barrier = 0;
        other.wizardPawPendingCount = 0; other.extraBatteryPendingCount = 0; other.scrollPendingQueue = [];
      }
      Object.assign(player(), { items, x: 300, y: 350, hp: player().maxHp, aimDirection: 0 });
      Object.assign(enemy(), { x: 350, y: 350, roomId: player().roomId, health: 10000, hp: 10000,
        maxHealth: 10000, dead: false, spawnTick: -100, spawnUntilTick: 0,
        stunnedUntilTick: state.tick + 100000, moveSpeed: 0, vx: 0, vy: 0 });
      authority.recentStateByTick.clear();
      configure(player(), enemy());
    }));
  }

  async function step(ticks = 1) { await publish(() => server.step(code, ticks)); }
  async function commandFromUI(run, action) {
    await run();
    await until(() => authority.pendingActions[hostId]?.some(item => item.action === action), `${action} arriving over WebSocket`);
  }
  async function attack() {
    const position = await host.evaluate(id => {
      const target = Neo.gameSession.snapshot().gameState.enemies[id];
      const view = Neo.multiplayerGameView;
      const rect = view.canvas.getBoundingClientRect();
      return { x: rect.left + (target.x - view.camera.x) * rect.width / view.canvas.width,
        y: rect.top + (target.y - view.camera.y) * rect.height / view.canvas.height };
    }, templateEnemy.id);
    await commandFromUI(() => host.mouse.click(position.x, position.y), 'ATTACK');
    await step();
  }
  async function assertMirrors(predicate, expected) {
    for (const page of [host, guest]) await page.waitForFunction(predicate, { hostId, ...expected });
  }

  await check('Multiplayer Robot Arm auto-targets, spends its burst, and continues attacking without attack input', async () => {
    await reset({ robot_arm: 1 }, p => { p.robotArmReady = true; p.aimDirection = Math.PI; });
    const tick = state.tick;
    await step();
    assert.ok(enemy().health < 10000);
    assert.equal(player().robotArmReady, false);
    assert.equal(player().attackCooldownUntilTick, tick + 1);
    const first = enemy().health;
    await step();
    assert.ok(enemy().health < first);
    assert.ok(player().attackCooldownUntilTick - state.tick > 1);
    await assertMirrors(({ hostId }) => !Neo.gameSession.snapshot().gameState.players[hostId].robotArmReady, {});
    return { healthAfterBurst: first, healthAfterSecondAttack: enemy().health };
  });

  await check('Multiplayer Robot Arm preserves charge while stunned, cooling down, or without enemies', async () => {
    for (const gate of ['stun', 'cooldown', 'empty']) {
      await reset({ robot_arm: 1 }, p => {
        p.robotArmReady = true;
        if (gate === 'stun') p.stunnedUntilTick = state.tick + 100;
        if (gate === 'cooldown') p.attackCooldownUntilTick = state.tick + 100;
        if (gate === 'empty') state.enemies = {};
      });
      await step();
      assert.equal(player().robotArmReady, true, gate);
      if (gate !== 'empty') assert.equal(enemy().health, 10000, gate);
    }
  });

  await check('Multiplayer Keen Eye and Chrono Spring activate on a real mouse attack and expire', async () => {
    await reset({ keen_eye: 1, chrono_spring: 1 }, (p, e) => {
      p.keenEyeReady = true; p.chronoSpringReady = true; e.health = e.hp = 1;
    });
    const baselineCrit = player().itemStats.critChance;
    const baselineSpeed = player().itemStats.attackSpeedMultiplier;
    const tick = state.tick;
    await attack();
    assert.equal(enemy().dead, true);
    assert.equal(player().keenEyeReady, false);
    assert.equal(player().chronoSpringReady, false);
    assert.equal(player().keenEyeBuffUntilTick, tick + 140);
    assert.equal(player().chronoSpringBuffUntilTick, tick + 120);
    assert.ok(player().itemStats.critChance > baselineCrit);
    assert.ok(player().itemStats.attackSpeedMultiplier > baselineSpeed);
    await step(141);
    assert.equal(player().itemStats.critChance, baselineCrit);
    assert.equal(player().itemStats.attackSpeedMultiplier, baselineSpeed);
    await assertMirrors(({ hostId, crit }) => Neo.gameSession.snapshot().gameState.players[hostId].itemStats.critChance === crit, { crit: baselineCrit });
  });

  await check('Multiplayer Crit Charm surge expires after four seconds of authority ticks', async () => {
    await reset({ crit_charm: 1 }, (p, e) => {
      p.critCharmChargeKills = critCharmRequirement(p, state.difficulty?.key || 'normal', {}) - 1;
      e.health = e.hp = 1;
    });
    const baselineCrit = player().itemStats.critChance;
    const tick = state.tick;
    await attack();
    assert.equal(player().critCharmBuffTime, 0);
    assert.equal(player().critCharmBuffUntilTick, tick + 80);
    assert.ok(player().itemStats.critChance > baselineCrit);
    await step(81);
    assert.equal(player().itemStats.critChance, baselineCrit);
    await assertMirrors(({ hostId, crit }) => Neo.gameSession.snapshot().gameState.players[hostId].itemStats.critChance === crit, { crit: baselineCrit });
  });

  await check('Multiplayer Churu Stick autoheals below 15% HP and respects cooldown and exact threshold', async () => {
    await reset({ churu_stick: 2 }, p => { p.hp = p.maxHp * 0.14; });
    const tick = state.tick;
    await step();
    assert.ok(Math.abs(player().hp - player().maxHp * 0.44) < 0.001);
    assert.equal(player().equipmentCooldownUntilTick.churu_stick, tick + 720);
    await assertMirrors(({ hostId, hp }) => Math.abs(Neo.gameSession.snapshot().gameState.players[hostId].hp - hp) < 0.01, { hp: player().hp });
    await publish(() => server.fixture(code, () => { player().hp = player().maxHp * 0.14; }));
    await step();
    assert.ok(Math.abs(player().hp - player().maxHp * 0.14) < 0.001);
    await reset({ churu_stick: 1 }, p => { p.hp = p.maxHp * 0.15; });
    await step();
    assert.ok(!player().equipmentCooldownUntilTick.churu_stick);
  });

  await check('Multiplayer Panic Button keyboard activation clears debuffs and preserves active buffs', async () => {
    await reset({ panic_button: 1 }, p => {
      p.equipmentSlots = ['panic_button'];
      p.statuses = Object.fromEntries(['fire', 'poison', 'slow'].map(key => [key, { stacks: 2, duration: 4, tick: 0, ownerId: templateEnemy.id }]));
      p.statusUntilTick = { mooggy_zoomies: state.tick + 40 };
    });
    await commandFromUI(() => host.keyboard.press('1'), 'ACTIVATE_EQUIPMENT');
    await step();
    for (const key of ['fire', 'poison', 'slow']) {
      assert.equal(player().statuses[key].stacks, 0);
      assert.equal(player().statuses[key].duration, 0);
    }
    assert.ok(player().statusUntilTick.mooggy_zoomies > state.tick);
    await assertMirrors(({ hostId }) => ['fire', 'poison', 'slow'].every(key => Neo.gameSession.snapshot().gameState.players[hostId].statuses[key].stacks === 0), {});
  });

  for (const source of ['voucher', 'reroll']) {
    await check(`Multiplayer Jester's Dice ${source} grants ten bonus relics and its portal through the UI`, async () => {
      await reset(source === 'voucher' ? { voucher_yellow: 1 } : { scroll_reroll: 1, shield_of_aegis: 1 }, p => {
        state.floorState.layout.rooms.find(room => room.id === p.roomId).type = source === 'voucher' ? 'shop' : 'normal';
        if (source === 'reroll') {
          p.scrollPendingQueue = ['scroll_reroll'];
          p.scrollUseSerial = 0;
          const pool = getScrollItemPool({ rarity: 'god', exclude: ['shield_of_aegis'] });
          const scope = `scroll:scroll_reroll:use:1:floor:${state.floorNumber}:choices:shield_of_aegis`;
          for (let seed = 1; seed < 100000; seed++) {
            const candidate = new RandomService({ matchSeed: seed });
            if (pool[Math.floor(candidate.scoped(scope).next() * pool.length)] === 'jesters_dice') {
              authority.simulation.random.matchSeed = seed;
              break;
            }
          }
        }
      });
      if (source === 'voucher') {
        await host.evaluate(() => Neo.openVoucherRedeem('voucher_yellow'));
        await host.locator('#voucherChoices [data-voucher-item="jesters_dice"]').click();
        await commandFromUI(() => host.locator('#voucherConfirm').click(), 'VOUCHER_REDEEM');
      } else {
        await host.evaluate(() => Neo.requestPanelItemSelection());
        await host.locator('#scrollControlChoices [data-scroll-choice="shield_of_aegis"]').click();
        await commandFromUI(() => host.locator('#scrollControlConfirm').click(), 'SCROLL_APPLY');
      }
      await step();
      assert.equal(player().items.jesters_dice, 1);
      assert.equal(Object.values(player().items).reduce((a, b) => a + b, 0), 11);
      assert.equal(state.floorSkipPending, 3);
      await step();
      assert.ok(Object.values(state.pickups).some(pickup => pickup.type === 'jesterPortal' && pickup.skipFloors === 3));
      await assertMirrors(({ hostId }) => Neo.gameSession.snapshot().gameState.players[hostId].items.jesters_dice === 1, {});
    });
  }

  await check('Multiplayer Wizard Paw stays closed before and after authority confirmation', async () => {
    await reset({ wizards_paw: 1 }, p => { p.wizardPawPendingCount = 1; p.attackPower = 20; });
    const beforeHp = player().maxHp;
    const beforeAttack = player().attackPower;
    await host.evaluate(() => Neo.requestPanelItemSelection());
    await host.locator('#wizardPawChoices [data-stat="maxHp"]').click();
    await host.locator('#wizardPawChoices [data-stat="attackPower"]').click();
    await commandFromUI(() => host.locator('#wizardPawConfirm').click(), 'WIZARD_PAW_SELECT');
    // Deliberately withhold the authority tick to expose the stale-mirror race.
    assert.equal(player().wizardPawPendingCount, 1);
    await host.waitForTimeout(250);
    assert.equal(await host.locator('#wizardPawModal').isVisible(), false);
    await step();
    assert.equal(player().wizardPawPendingCount, 0);
    assert.equal(player().maxHp, beforeHp * 1.5);
    assert.equal(player().attackPower, beforeAttack * 1.5);
    assert.equal(await host.locator('#wizardPawModal').isVisible(), false);
  });

  await check('Multiplayer scroll discard consumes exactly one scroll through authority and keeps the next prompt', async () => {
    await reset({ scroll_branching: 2 }, p => { p.scrollPendingQueue = ['scroll_branching', 'scroll_branching']; });
    await host.evaluate(() => Neo.requestPanelItemSelection());
    await commandFromUI(() => host.locator('#scrollControlCancel').click(), 'SCROLL_DISCARD');
    await step();
    assert.equal(player().items.scroll_branching, 1);
    assert.deepEqual(player().scrollPendingQueue, ['scroll_branching']);
    await host.evaluate(() => Neo.requestPanelItemSelection());
    await commandFromUI(() => host.locator('#scrollControlCancel').click(), 'SCROLL_DISCARD');
    await step();
    assert.ok(!player().items.scroll_branching);
    assert.deepEqual(player().scrollPendingQueue, []);
    assert.equal(await host.locator('#scrollControlModal').isVisible(), false);
  });
}

module.exports = { runNetworkScenarios };
