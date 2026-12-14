'use strict';

const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { RandomService } = require('../../js/simulation/RandomService');
const { getScrollItemPool } = require('../../js/simulation/SharedAcquisitionSystem');
const { critCharmRequirement } = require('../../js/simulation/SharedEventItemSystem');
const { planCampaignAntonyFreezeBall } = require('../../js/simulation/SharedMoveEffectSystem');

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
    const focusedHero = await host.locator('#coopLobbyPicker [aria-pressed="true"]').elementHandle();
    await focusedHero.focus();
    await guest.locator('#coopLobbyPicker [data-char="gelleh"]').click();
    await host.waitForFunction(() => {
      const session = Neo.gameSession;
      return session.client.lobbyState.members.some(member => member.playerId !== session.playerId && member.characterKey === 'gelleh');
    });
    assert.equal(await focusedHero.evaluate(card => card.isConnected && document.activeElement === card), true,
      'another player choosing a hero must preserve the focused picker button');
    const princess = host.locator('#coopLobbyPicker [data-char="princess"]');
    await princess.focus();
    await princess.press('Enter');
    await host.waitForFunction(() => {
      const session = Neo.gameSession;
      return session.client.lobbyState.members.find(member => member.playerId === session.playerId)?.characterKey === 'princess';
    });
    assert.equal(await princess.evaluate(card => document.activeElement === card && card.getAttribute('aria-pressed') === 'true'), true,
      'keyboard hero selection must preserve focus after authority confirmation');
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
    return { room: code, players: 2, transport: 'real WebSocket', authority: 'LocalMultiplayerAuthority', pickerFocusPreserved: true };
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
    if (state.status === 'running') {
      await host.waitForFunction(expected => JSON.stringify(Neo.player?.items) === JSON.stringify(expected), player().items);
    }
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
      state.abilityEntities = {};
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
    await waitForPresentedPlayer();
  }

  async function waitForPresentedPlayer() {
    // Fixtures can teleport the authority while the browser is still smoothing
    // its previous position. Aim only once the actual rendered hero catches up.
    await host.waitForFunction(expected => Neo.player?.roomId === expected.roomId
      && Math.hypot(Neo.player.x - expected.x, Neo.player.y - expected.y) < 1,
    { x: player().x, y: player().y, roomId: player().roomId });
  }

  async function step(ticks = 1) { await publish(() => server.step(code, ticks)); }
  async function commandFromUI(run, action) {
    await run();
    await until(() => authority.pendingActions[hostId]?.some(item => item.action === action), `${action} arriving over WebSocket`);
  }
  async function aimAtEnemy() {
    await host.evaluate(() => { globalThis.__networkE2EAimCamera = null; });
    await host.waitForFunction(() => {
      const camera = Neo.multiplayerGameView.camera;
      const previous = globalThis.__networkE2EAimCamera;
      const stable = previous && Math.hypot(camera.x - previous.x, camera.y - previous.y) < 0.25
        ? previous.stable + 1 : 0;
      globalThis.__networkE2EAimCamera = { x: camera.x, y: camera.y, stable };
      return stable >= 3;
    });
    const position = await host.evaluate(id => {
      const target = Neo.gameSession.snapshot().gameState.enemies[id];
      const view = Neo.multiplayerGameView;
      const rect = view.canvas.getBoundingClientRect();
      return { x: rect.left + (target.x - view.camera.x) * rect.width / view.canvas.width,
        y: rect.top + (target.y - view.camera.y) * rect.height / view.canvas.height };
    }, templateEnemy.id);
    await host.mouse.move(position.x, position.y);
    return position;
  }
  async function mouseAttack() {
    const position = await aimAtEnemy();
    await host.mouse.click(position.x, position.y);
  }
  async function attack() {
    await commandFromUI(mouseAttack, 'ATTACK');
    await step();
  }
  async function assertMirrors(predicate, expected) {
    for (const page of [host, guest]) await page.waitForFunction(predicate, { hostId, ...expected });
  }
  async function combatDiagnostic() {
    return { tick: state.tick,
      player: { x: player().x, y: player().y, level: player().level, action: player().action,
        dashUntilTick: player().dashUntilTick, beamChannel: player().beamChannel },
      enemy: { x: enemy().x, y: enemy().y, health: enemy().health, dead: enemy().dead },
      view: await host.evaluate(() => ({ player: { x: Neo.player.x, y: Neo.player.y },
        camera: Neo.multiplayerGameView.camera,
        events: Neo.gameSession.snapshot().gameplayEvents.filter(e => e.eventType === 'PLAYER_ATTACKED'
          || e.eventType === 'PLAYER_ABILITY_USED').slice(-3) })) };
  }

  await check('Multiplayer keeps rendering while the floor atlas is unavailable and refreshes it on recovery', async () => {
    await reset();
    for (const page of [host, guest]) {
      const frame = await page.evaluate(() => {
        globalThis.__recoverAtlas = Neo.ENV_TILE_ATLAS;
        Neo.ENV_TILE_ATLAS = null;
        return Neo.frameId;
      });
      try {
        await page.waitForFunction(frame => Neo.frameId >= frame + 3
          && Neo.environmentBackgroundCache.canvas && Neo.environmentBackgroundCache.atlas === null, frame);
      } finally {
        await page.evaluate(() => { Neo.ENV_TILE_ATLAS = globalThis.__recoverAtlas; });
      }
      await page.waitForFunction(() => Neo.environmentBackgroundCache.atlas === globalThis.__recoverAtlas
        && Neo.multiplayerGameView.active);
      await page.evaluate(() => { delete globalThis.__recoverAtlas; });
    }
    return { clients: 2, frameLoopContinuesDuringFallback: true, roomArtRestored: true };
  });

  await check('Multiplayer unarmed Extra Battery spends two real mouse attacks and mirrors both recharge timers', async () => {
    await reset({}, p => {
      p.equippedWeapon = '';
      p.equippedMoves.melee = 'slash';
      p.moveStackOverrides = { slash: 2 };
      p.moveChargeState = {};
      // A slow attack speed gives the browser assertions time to observe the
      // empty pool without its real-time prediction reaching the refill first.
      p.attackSpeed = 0.2;
    });
    await attack();
    assert.equal(player().moveChargeState.slash.charges, 1);
    const afterFirst = enemy().health;
    await attack();
    assert.ok(enemy().health < afterFirst);
    assert.equal(player().moveChargeState.slash.charges, 0);
    assert.equal(player().moveChargeState.slash.timers.length, 2);
    await assertMirrors(({ hostId }) => Neo.gameSession.snapshot().gameState.players[hostId].moveChargeState?.slash?.charges === 0, {});
    await host.waitForFunction(() => Neo.cooldowns.melee.charges === 0 && Neo.cooldowns.melee.maxCharges === 2);
    const sentBefore = authority.metrics.acceptedActions;
    await mouseAttack();
    await delay(40);
    assert.equal(authority.metrics.acceptedActions, sentBefore, 'empty primary pool must suppress speculative input');
    assert.equal(await host.evaluate(() => Neo.multiplayerGameView.pendingCombatPredictions.length), 0);
    const readyAt = Math.min(...player().moveChargeState.slash.timers);
    await step(readyAt - state.tick + 1);
    assert.equal(player().moveChargeState.slash.charges, 1);
    await attack();
    assert.equal(player().moveChargeState.slash.charges, 1, 'second timer refills independently while the first restored pip is spent');
    return { replicatedCharges: 2, independentRecharge: true };
  });

  await check('Multiplayer single-charge weapon suppresses a second mouse swing after its cooldown snapshot', async () => {
    await reset({}, p => { p.attackSpeed = 0.2; });
    await attack();
    const readyAt = player().attackCooldownUntilTick;
    await assertMirrors(({ hostId, readyAt }) => Neo.gameSession.snapshot().gameState.players[hostId].attackCooldownUntilTick === readyAt, { readyAt });
    const sentBefore = authority.metrics.acceptedActions;
    await mouseAttack();
    await delay(40);
    assert.equal(authority.metrics.acceptedActions, sentBefore);
    assert.equal(await host.evaluate(() => Neo.multiplayerGameView.pendingCombatPredictions.length), 0);
  });

  await check('Multiplayer level-up grants a usable dash pip while earlier charges recharge', async () => {
    await reset({}, p => {
      p.level = 6; p.xp = 99; p.xpToNext = 100;
      p.attackSpeed = 0.2;
    });
    await host.waitForFunction(() => Neo.cooldowns.dash.maxCharges === 2);
    async function dash() {
      await commandFromUI(() => host.keyboard.press('Shift'), 'DASH');
      await step();
    }
    await dash();
    await dash();
    const originalTimers = [...player().moveChargeState.dash.timers];
    assert.equal(player().moveChargeState.dash.charges, 0);
    // The harness advances authority time manually. Finish the real dash
    // before positioning a melee target; otherwise wall-clock prediction can
    // move past a target while the authority is frozen mid-dash.
    await step(Math.max(1, player().dashUntilTick - state.tick + 1));
    await waitForPresentedPlayer();
    await publish(() => server.fixture(code, () => {
      Object.assign(enemy(), { health: 1, hp: 1, x: player().x + 35, y: player().y });
    }));
    await attack();
    if (player().level !== 7) console.log('Level-up diagnostic:', JSON.stringify(await combatDiagnostic()));
    assert.equal(player().level, 7, 'a real combat kill must award the milestone');
    await assertMirrors(({ hostId }) => Neo.gameSession.snapshot().gameState.players[hostId].level === 7, {});
    await host.waitForFunction(() => Neo.cooldowns.dash.maxCharges === 3 && Neo.cooldowns.dash.charges === 1);
    await dash();
    assert.equal(player().moveChargeState.dash.charges, 0);
    assert.deepEqual(player().moveChargeState.dash.timers.slice(0, 2), originalTimers);
    await publish(() => server.fixture(code, () => {
      player().moveStackOverrides = { dash: 5 };
      player().storyBaneInsignia = true;
    }));
    await host.waitForFunction(() => Neo.cooldowns.dash.maxCharges === 7 && Neo.cooldowns.dash.charges === 4);
    await assertMirrors(({ hostId }) => {
      const p = Neo.gameSession.snapshot().gameState.players[hostId];
      const pool = NeoNyke.simulation.readMoveChargeState(p, 'dash');
      return pool.maxCharges === 7 && pool.charges === 4;
    }, {});
    return { level: 7, immediateMilestoneCharge: true, combinedBatteryMilestoneStoryCapacity: 7 };
  });

  await check('Multiplayer held beam keeps forged duration, protects its spare pip, and recharges on release', async () => {
    await reset({}, p => {
      p.equippedMoves.laser = 'love_beam';
      p.moveStackOverrides = { love_beam: 2 };
      p.anvilUpgrades = { move: { love_beam: { duration: 3, damage: 3 } } };
      p.moveChargeState = {};
    });
    await aimAtEnemy();
    try {
      await commandFromUI(() => host.mouse.down({ button: 'right' }), 'ABILITY');
      await until(() => Number(authority.pendingInputs[hostId]?.buttons || 0) & 1, 'held laser input arriving over WebSocket');
      await step();
      const channel = player().beamChannel;
      assert.equal(channel.moveKey, 'love_beam');
      const duration = await host.evaluate(() => Neo.getLaserCastDuration('love_beam'));
      assert.equal(channel.untilTick - channel.startTick, Math.ceil(duration * 20));
      if (!(enemy().health < 10000)) console.log('Beam diagnostic:', JSON.stringify(await combatDiagnostic()));
      assert.ok(enemy().health < 10000);
      assert.equal(player().moveChargeState.love_beam.charges, 1);
      await assertMirrors(({ hostId }) => Neo.gameSession.snapshot().gameState.players[hostId].beamChannel?.moveKey === 'love_beam', {});
      await host.mouse.up({ button: 'right' });
      await host.mouse.down({ button: 'right' });
      await delay(80);
      assert.equal((authority.pendingActions[hostId] || []).filter(action => action.action === 'ABILITY').length, 0, 'the active beam must keep its spare charge');
      assert.equal(player().moveChargeState.love_beam.charges, 1);
      const deferredDeadline = player().moveChargeState.love_beam.timers[0];
      await host.mouse.up({ button: 'right' });
      await until(() => !(Number(authority.pendingInputs[hostId]?.buttons || 0) & 1), 'laser release arriving over WebSocket');
      await step();
      assert.equal(player().beamChannel, null);
      assert.ok(player().moveChargeState.love_beam.timers[0] < deferredDeadline);
      await assertMirrors(({ hostId }) => !Neo.gameSession.snapshot().gameState.players[hostId].beamChannel, {});
      await commandFromUI(() => host.mouse.down({ button: 'right' }), 'ABILITY');
      await until(() => Number(authority.pendingInputs[hostId]?.buttons || 0) & 1, 'second held laser input arriving over WebSocket');
      await step();
      assert.equal(player().moveChargeState.love_beam.charges, 0);
      assert.equal(player().moveChargeState.love_beam.timers.length, 2);
      return { forgedDurationSeconds: duration, independentCharges: 2, rechargeStartsOnRelease: true };
    } finally {
      await host.mouse.up({ button: 'right' });
    }
  });

  await check('Multiplayer short beam tap releases before the first authority tick', async () => {
    await reset({}, p => {
      p.equippedMoves.laser = 'blood_beam';
      p.moveStackOverrides = { blood_beam: 2 }; p.moveChargeState = {};
    });
    const position = await aimAtEnemy();
    await host.mouse.click(position.x, position.y, { button: 'right' });
    await until(() => (authority.pendingActions[hostId] || []).some(action => action.action === 'ABILITY_RELEASE' && action.abilityId === 'blood_beam'), 'reliable short-tap release');
    await step();
    assert.equal(player().beamChannel, null);
    assert.equal(player().moveChargeState.blood_beam.charges, 1);
    assert.equal(enemy().health, 10000, 'a released tap must not become a sustained damaging beam');
    await assertMirrors(({ hostId }) => !Neo.gameSession.snapshot().gameState.players[hostId].beamChannel, {});
    return { releaseBeforeTick: true, chargesSpent: 1, enemyHealth: enemy().health };
  });

  await check('Multiplayer Blood Beam applies Dark Drain and heals its owner after release on both clients', async () => {
    await reset({ drink_master: 2 }, p => {
      p.hp = p.maxHp - 30;
      p.equippedMoves.laser = 'blood_beam'; p.moveChargeState = {};
    });
    const initialHp = player().hp;
    const heal = player().maxHp * 0.015 * player().itemStats.healingMultiplier;
    const random = authority.simulation.random;
    const originalNext = random.next;
    random.next = function (stream) { return stream === 'encounter' ? 0 : originalNext.call(this, stream); };
    try {
      await aimAtEnemy();
      await commandFromUI(() => host.mouse.down({ button: 'right' }), 'ABILITY');
      await until(() => Number(authority.pendingInputs[hostId]?.buttons || 0) & 1, 'held Blood Beam input');
      await step();
      assert.ok(enemy().statuses.dark_drain.stacks > 0);
      assert.equal(enemy().statuses.dark_drain.ownerId, hostId);
      assert.ok(Math.abs(player().hp - initialHp - heal) < 0.00001);
      await host.mouse.up({ button: 'right' });
      await until(() => (authority.pendingActions[hostId] || []).some(action => action.action === 'ABILITY_RELEASE'), 'Blood Beam release');
      // Shared campaign countdown subtraction leaves a tiny positive residue
      // at exactly 0.6 seconds; the next fixed step delivers the second tick.
      await step(13);
      assert.equal(player().beamChannel, null);
      assert.ok(Math.abs(player().hp - initialHp - heal * 2) < 0.00001);
      await assertMirrors(({ hostId, hp }) => Math.abs(Neo.gameSession.snapshot().gameState.players[hostId].hp - hp) < 0.00001, { hp: player().hp });
      for (const page of [host, guest]) await page.waitForFunction(id => Neo.gameSession.snapshot().gameplayEvents.some(event => (
        event.eventType === 'PLAYER_HEALED' && event.data.playerId === id && event.data.source === 'dark_drain'
      )), hostId);
      return { healPerTick: heal, ticksAfterRelease: 13, bothClientsConverged: true };
    } finally {
      random.next = originalNext;
      await host.mouse.up({ button: 'right' });
    }
  });

  await check('Multiplayer enemy-owned Dark Drain returns actual damage as visible healing', async () => {
    await reset({}, (p, e) => {
      p.hp = p.maxHp * 0.8;
      e.health = e.hp = 200; e.maxHealth = 1000;
      p.statuses.dark_drain = { stacks: 6, duration: 5, tick: 0, ownerId: e.id };
    });
    const before = player().hp;
    await step();
    const damage = before - player().hp;
    assert.ok(damage > 0);
    const healed = Math.max(1, Math.min(Math.round(damage), 20));
    assert.equal(enemy().health, 200 + healed);
    for (const page of [host, guest]) await page.waitForFunction(({ id, health }) => {
      const snapshot = Neo.gameSession.snapshot();
      const event = snapshot.gameplayEvents.find(event => event.eventType === 'ENEMY_HEALED' && event.data.enemyId === id && event.data.source === 'dark_drain');
      return snapshot.gameState.enemies[id].health === health && event && Neo.multiplayerGameView.seenGameplayEvents.has(event.eventId);
    }, { id: templateEnemy.id, health: enemy().health });
    return { playerDamage: damage, enemyHealing: healed };
  });

  await check('Multiplayer real melee procs all status reactions and Procy spread with feedback on both browsers', async () => {
    const targetId = 'status-spread-target';
    await reset({ snake_knife: 10, procy_pickle: 10 }, (p, e) => {
      p.hp = p.maxHp - 30;
      e.statuses = Object.fromEntries(['bleed', 'fire', 'dark_drain'].map(key => [key,
        { stacks: 2, duration: 5, tick: 1, ownerId: p.id }]));
      state.enemies[targetId] = { ...structuredClone(e), id: targetId, x: 480, statuses: {} };
    });
    for (const page of [host, guest]) await page.evaluate(() => {
      const original = Neo.spawnParticle;
      globalThis.__reactionLabels = [];
      globalThis.__restoreReactionLabels = () => { Neo.spawnParticle = original; };
      Neo.spawnParticle = function (particle) {
        if (particle.text) globalThis.__reactionLabels.push(particle.text);
        return original.call(this, particle);
      };
    });
    const random = authority.simulation.random, originalNext = random.next;
    random.next = function (stream) { return stream === 'encounter' ? 0 : originalNext.call(this, stream); };
    try {
      const hp = player().hp;
      await attack();
      assert.ok(player().hp > hp, 'Dark Siphon heals its owner');
      assert.ok(state.enemies[targetId].statuses.poison.stacks > 0, 'Procy reaches the target beyond the primary swing');
      for (const page of [host, guest]) await page.waitForFunction(({ targetId, health }) => {
        const snapshot = Neo.gameSession.snapshot();
        return snapshot.gameState.enemies[targetId].health === health
          && ['TOXIC', 'VENOM', 'POP', 'SPREAD'].every(label => globalThis.__reactionLabels.includes(label))
          && snapshot.gameplayEvents.some(event => event.eventType === 'STATUS_REACTION' && event.data.kind === 'dark_siphon'
            && Neo.multiplayerGameView.seenGameplayEvents.has(event.eventId));
      }, { targetId, health: state.enemies[targetId].health });
      return { reactions: ['TOXIC', 'VENOM', 'POP', 'dark_siphon'], spreadBeyondPrimary: true, bothBrowsersShowFeedback: true };
    } finally {
      random.next = originalNext;
      for (const page of [host, guest]) await page.evaluate(() => globalThis.__restoreReactionLabels?.());
    }
  });

  await check('Multiplayer Procy tool poison follows a real equipment hotkey and replicates its feedback', async () => {
    await reset({ procy_pickle: 8, iron_helm: 1 }, p => { p.equipmentSlots = ['iron_helm']; });
    const random = authority.simulation.random, originalNext = random.next;
    random.next = function (stream) { return stream === 'encounter' ? 0 : originalNext.call(this, stream); };
    try {
      await commandFromUI(() => host.keyboard.press('1'), 'ACTIVATE_EQUIPMENT');
      await step();
      assert.ok(enemy().statuses.poison.stacks > 0);
      assert.ok(player().equipmentCooldownUntilTick.iron_helm > state.tick);
      for (const page of [host, guest]) await page.waitForFunction(id => {
        const snapshot = Neo.gameSession.snapshot();
        const event = snapshot.gameplayEvents.find(event => event.eventType === 'STATUS_REACTION' && event.data.kind === 'tool_poison');
        return snapshot.gameState.enemies[id].statuses.poison.stacks > 0 && event
          && Neo.multiplayerGameView.seenGameplayEvents.has(event.eventId);
      }, templateEnemy.id);
      return { keyboardActivation: true, poisonStacks: enemy().statuses.poison.stacks };
    } finally { random.next = originalNext; }
  });

  await check('Multiplayer real Power Disks cast preserves relic damage, echo origins and fourth-frame shards on both clients', async () => {
    await reset({ dragon_orb: 2, heart_of_the_ocean: 1 }, (p, e) => {
      p.characterKey = 'metao'; p.equippedMoves.laser = 'power_disks';
      p.moveChargeState = {}; p.moveCooldownUntilTick = {}; p.heartOceanProjectileCount = 0;
      e.x = 750; e.y = 650;
      const room = state.floorState.layout.rooms.find(candidate => candidate.id === p.roomId);
      room.structures = []; room.destructibles = [];
    });
    await commandFromUI(() => host.mouse.click(800, 350, { button: 'right' }), 'ABILITY');
    await step();
    const disks = Object.values(state.projectiles).filter(p => p.kind === 'disk');
    assert.equal(disks.length, 12, 'eight disks plus four Heart echoes');
    assert.ok(disks.every(p => p.damage === 34), 'Dragon Orb scales the disk payload');
    const originOffsets = disks.map(p => Math.hypot(p.x - p.vx * 0.05 - player().x, p.y - p.vy * 0.05 - player().y));
    assert.equal(originOffsets.filter(distance => distance < 0.001).length, 8);
    assert.equal(originOffsets.filter(distance => Math.abs(distance - 5) < 0.001).length, 4);
    await step(2);
    assert.equal(Object.values(state.projectiles).filter(p => p.kind === 'disk_shard').length, 0);
    await step();
    const shards = Object.values(state.projectiles).filter(p => p.kind === 'disk_shard');
    assert.equal(shards.length, 36, 'each disk emits two shards, with Heart echoes applied to those shots');
    assert.ok(shards.every(p => p.damage === 14 && p.hitOptions.fireChance === 0.25));
    const ids = [...disks, ...shards].map(p => p.id);
    for (const page of [host, guest]) await page.waitForFunction(({ ids, tick }) => {
      const snapshot = Neo.gameSession.snapshot();
      const projected = new Set(Neo.projectiles.map(p => p.id));
      return snapshot.gameState.tick === tick && ids.every(id => snapshot.gameState.projectiles[id] && projected.has(id));
    }, { ids, tick: state.tick });
    return { realMouseCast: true, disks: 12, diskDamage: 34, echoesOffsetByFivePixels: 4,
      shardsOnFourthFrame: 36, shardDamage: 14, bothBrowsersProjectAllShots: true };
  });

  await check('Multiplayer status-splash projectile fixture bursts on a blocker and mirrors damage, slow and impact FX', async () => {
    await reset({}, (p, e) => {
      e.x = 450; e.statuses = {};
      const room = state.floorState.layout.rooms.find(candidate => candidate.id === p.roomId);
      room.structures = [{ kind: 'block', x: 400, y: 350, w: 24, h: 100 }];
      room.destructibles = [{ id: 'cold-burst-prop', kind: 'pot', x: 350, y: 410, r: 6, hp: 100, maxHp: 100 }];
      // The legacy status-splash move is no longer an equipable native move.
      // Establish its authored projectile payload explicitly; collision, damage,
      // statuses, binary transport and presentation all execute production code.
      const ball = planCampaignAntonyFreezeBall({ baseDamage: 40 });
      const id = state.allocateEntityId('projectile');
      state.projectiles[id] = { id, ownerId: p.id, roomId: p.roomId, kind: ball.kind,
        attackKind: 'antony_freeze_ball', x: 332, y: 350, vx: ball.speed, vy: 0,
        radius: ball.radius, damage: ball.damage, knockback: ball.knockback,
        spawnTick: state.tick, lifeTicks: 68, expiresTick: state.tick + 68,
        splash: ball.splashRadius, splashDamage: ball.splashDamage,
        splashStatusKey: 'slow', splashStatusStacks: ball.slowStacks, splashStatusDuration: ball.splashSlowDurationSeconds,
        homing: ball.homing, homingTarget: ball.homingTarget, homingRadius: ball.homingRadius,
        homingSpeed: ball.homingSpeed, homingAccel: ball.homingAccel, homingTurnRate: ball.homingTurnRate };
    });
    for (const page of [host, guest]) await page.evaluate(() => {
      const ring = Neo.ringBurst, shockwave = Neo.spawnAoeShockwave;
      globalThis.__coldBurstFx = { rings: [], shockwaves: [] };
      globalThis.__restoreColdBurstFx = () => { Neo.ringBurst = ring; Neo.spawnAoeShockwave = shockwave; };
      Neo.ringBurst = function (...args) {
        globalThis.__coldBurstFx.rings.push(args.slice(0, 3));
        return ring.apply(this, args);
      };
      Neo.spawnAoeShockwave = function (...args) {
        globalThis.__coldBurstFx.shockwaves.push(args.slice(0, 3));
        return shockwave.apply(this, args);
      };
    });
    try {
      await step(3);
      assert.ok(enemy().health < 10000, 'the target behind the blocker receives splash damage');
      const slowStacks = enemy().statuses.slow.stacks;
      assert.ok(slowStacks > 0 && slowStacks <= 1, 'the enemy receives the resistance-scaled slow');
      const snapshot = await host.evaluate(() => Neo.gameSession.snapshot());
      const burst = snapshot.gameplayEvents.find(event => event.eventType === 'PLAYER_PROJECTILE_SPLASH');
      assert.ok(burst, 'the authority emits the terminal burst over WebSocket');
      assert.equal(burst.data.x, 350, 'expanded blocker contact, not the advanced projectile center');
      assert.equal(burst.data.y, 350);
      assert.equal(burst.data.radius, 120);
      assert.equal(burst.data.statusStacks, 1);
      const room = state.floorState.layout.rooms.find(candidate => candidate.id === player().roomId);
      assert.equal(room.destructibles[0].hp, 100 - burst.data.damage);
      for (const page of [host, guest]) await page.waitForFunction(({ id, health, eventId, slowStacks }) => {
        const snapshot = Neo.gameSession.snapshot();
        const target = snapshot.gameState.enemies[id];
        const atImpact = args => args[0] === 350 && args[1] === 350 && args[2] === 120;
        return target.health === health && target.statuses.slow.stacks === slowStacks
          && Neo.multiplayerGameView.seenGameplayEvents.has(eventId)
          && globalThis.__coldBurstFx.rings.filter(atImpact).length === 1
          && globalThis.__coldBurstFx.shockwaves.filter(atImpact).length === 1;
      }, { id: templateEnemy.id, health: enemy().health, eventId: burst.eventId, slowStacks });
      return { explicitProjectileFixture: true, blockerContact: [350, 350], splashDamage: burst.data.damage,
        propDamage: 100 - room.destructibles[0].hp, slowStacks, bothBrowsersShowOneBurst: true };
    } finally {
      for (const page of [host, guest]) await page.evaluate(() => globalThis.__restoreColdBurstFx?.());
    }
  });

  await check('Multiplayer Grave Zone kill bursts, heals and replicates six purple rocks to both browsers', async () => {
    const targetId = 'grave-burst-target';
    await reset({ grave_zone: 4 }, (p, e) => {
      p.hp = p.maxHp - 30;
      p.equippedWeapon = ''; p.equippedMoves.melee = 'slash'; p.moveChargeState = {};
      e.health = e.hp = 1;
      state.enemies[targetId] = { ...structuredClone(e), id: targetId,
        y: e.y + 115, health: 10000, hp: 10000, maxHealth: 10000 };
    });
    const initialHp = player().hp;
    const random = authority.simulation.random;
    const originalNext = random.next;
    random.next = function (stream) { return stream === 'encounter' ? 0 : originalNext.call(this, stream); };
    try {
      await attack();
      assert.ok(enemy().dead, 'a real primary attack triggers the kill effect');
      assert.ok(state.enemies[targetId].health < 10000, 'the burst reaches beyond the primary melee sweep');
      assert.ok(player().hp > initialHp, 'burst damage returns healing');
      const rocks = Object.values(state.projectiles).filter(projectile => projectile.attackKind === 'grave_zone');
      assert.equal(rocks.length, 6);
      assert.ok(rocks.every(projectile => projectile.color === '#c9b3ff'));
      for (const page of [host, guest]) await page.waitForFunction(({ hostId, hp, targetId, health }) => {
        const snapshot = Neo.gameSession.snapshot();
        const projectiles = Object.values(snapshot.gameState.projectiles).filter(projectile => projectile.attackKind === 'grave_zone');
        const event = snapshot.gameplayEvents.find(event => event.eventType === 'ITEM_KILL_EFFECT' && event.data.kind === 'grave_zone');
        return snapshot.gameState.players[hostId].hp === hp && snapshot.gameState.enemies[targetId].health === health
          && projectiles.length === 6 && projectiles.every(projectile => projectile.color === '#c9b3ff')
          && event && Neo.multiplayerGameView.seenGameplayEvents.has(event.eventId);
      }, { hostId, hp: player().hp, targetId, health: state.enemies[targetId].health });
      return { healing: player().hp - initialHp, burstDamage: 10000 - state.enemies[targetId].health, rocks: rocks.length };
    } finally {
      random.next = originalNext;
    }
  });

  await check('Multiplayer Tooth of Thorn heals on a real attack, continues healing, and shows the normal feedback', async () => {
    await reset({ tooth_of_thorn: 10 }, p => { p.hp = p.maxHp - 30; });
    const startHp = player().hp;
    for (const page of [host, guest]) await page.evaluate(() => {
      const original = Neo.spawnHealPopup;
      globalThis.__thornHealFeedback = [];
      globalThis.__restoreThornHealFeedback = () => { Neo.spawnHealPopup = original; };
      Neo.spawnHealPopup = function (...args) {
        globalThis.__thornHealFeedback.push(args[2]);
        return original.apply(this, args);
      };
    });
    try {
      await attack();
      assert.equal(player().hp, startHp + 1);
      assert.equal(player().thornDrainRate, 15);
      await step(9);
      assert.equal(player().hp, startHp + 8.5);
      await assertMirrors(({ hostId, hp }) => Neo.gameSession.snapshot().gameState.players[hostId].hp === hp, { hp: player().hp });
      for (const page of [host, guest]) await page.waitForFunction(() => globalThis.__thornHealFeedback.includes(1) && globalThis.__thornHealFeedback.includes(7.5));
      return { instantHeal: 1, firstLingeringHeal: 7.5, bothBrowsersShowHealing: true };
    } finally {
      for (const page of [host, guest]) await page.evaluate(() => globalThis.__restoreThornHealFeedback?.());
    }
  });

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

  await check('Multiplayer manual healing applies item scaling and overflow shielding on both clients', async () => {
    await reset({ churu_stick: 1, drink_master: 2, generic_health_item: 1 }, (p, e) => {
      p.hp = p.maxHp - 5;
      p.characterKey = 'gelleh';
      p.equipmentSlots = ['churu_stick'];
      e.x = 750;
    });
    const requested = player().maxHp * 0.3 * player().itemStats.healingMultiplier;
    const expectedBarrier = Math.min(player().maxHp * player().itemStats.overhealBarrierCapRatio, (requested - 5) * 0.35);
    // Fixture RNG selects the existing chance-based overflow effect; all item
    // stats, activation, healing, events and rendering still run normally.
    const random = authority.simulation.random;
    const originalNext = random.next;
    random.next = function (stream) { return stream === 'encounter' ? 0 : originalNext.call(this, stream); };
    try {
      await commandFromUI(() => host.keyboard.press('1'), 'ACTIVATE_EQUIPMENT');
      await step();
      assert.equal(player().hp, player().maxHp);
      assert.ok(Math.abs(player().barrier - expectedBarrier) < 0.00001);
      await assertMirrors(({ hostId, barrier }) => {
        const p = Neo.gameSession.snapshot().gameState.players[hostId];
        return p.hp === p.maxHp && Math.abs(p.barrier - barrier) < 0.00001;
      }, { barrier: expectedBarrier });
      await host.waitForFunction(barrier => Math.abs(Neo.player.overhealBarrier - barrier) < 0.00001, expectedBarrier);
      return { healed: 5, requestedHeal: requested, overflowBarrier: expectedBarrier };
    } finally { random.next = originalNext; }
  });

  await check('Multiplayer ordinary apple pickup heals without requiring a garden node', async () => {
    await reset({ drink_master: 1 }, p => { p.hp = p.maxHp - 40; });
    const before = player().hp;
    await publish(() => server.fixture(code, () => {
      state.pickups.apple = { id: 'apple', type: 'apple', heal: 20, roomId: player().roomId, x: player().x, y: player().y };
    }));
    await step();
    assert.equal(state.pickups.apple, undefined);
    assert.equal(player().hp, before + 24);
    await assertMirrors(({ hostId, hp }) => Neo.gameSession.snapshot().gameState.players[hostId].hp === hp, { hp: player().hp });
    return { healed: 24, pickupRemoved: true };
  });

  await check('Multiplayer Healing Zone heals continuously after a real charged keyboard cast', async () => {
    await reset({ drink_master: 2 }, (p, e) => {
      p.characterKey = 'gelleh'; p.hp = 20;
      p.equippedMoves.smash = 'healing_zone'; p.moveChargeState = {}; p.moveCooldownUntilTick = {};
      e.x = 750;
      for (const other of Object.values(state.players)) if (other.id !== hostId) other.x = 700;
    });
    const key = await host.evaluate(() => NeoSettings.getBindings().smash || 'r');
    try {
      await commandFromUI(() => host.keyboard.down(key), 'ABILITY');
      await until(() => Number(authority.pendingInputs[hostId]?.buttons || 0) & 2, 'held smash input');
      await step(26);
    } finally { await host.keyboard.up(key); }
    await until(() => !(Number(authority.pendingInputs[hostId]?.buttons || 0) & 2), 'released smash input');
    const zone = Object.values(state.abilityEntities).find(entity => entity.kind === 'healing_zone');
    assert.ok(zone);
    assert.equal(zone.radius, 124);
    const perStep = zone.healPerSecond * player().itemStats.healingMultiplier * 0.05;
    for (let tick = 0; tick < 5; tick++) {
      const before = player().hp;
      await step();
      assert.ok(Math.abs(player().hp - before - perStep) < 0.00001, 'every 50ms step must heal');
    }
    await assertMirrors(({ hostId, hp }) => Math.abs(Neo.gameSession.snapshot().gameState.players[hostId].hp - hp) < 0.00001, { hp: player().hp });
    for (const page of [host, guest]) await page.waitForFunction(() => Neo.hazards.some(hazard => hazard.kind === 'healing_zone'));
    return { healPerStep: perStep, projectedOnBothClients: true };
  });

  await check('Multiplayer dense zone batches retain every hit in both browser presentations', async () => {
    await reset({}, (p, template) => {
      p.characterKey = 'princess';
      state.enemies = {};
      for (let index = 0; index < 24; index++) {
        const id = `zone-stress-enemy-${index}`;
        state.enemies[id] = { ...structuredClone(template), id, x: p.x + 30, y: p.y + index, health: 10000, maxHealth: 10000 };
      }
      state.floorState.encounters[p.roomId].enemyIds = Object.keys(state.enemies);
      for (let index = 0; index < 8; index++) {
        const id = `zone-stress-${index}`;
        state.abilityEntities[id] = { id, kind: 'healing_zone', abilityId: 'healing_zone', ownerId: p.id,
          x: p.x, y: p.y, roomId: p.roomId, radius: 124, damagePerSecond: 25, healPerSecond: 0, expiresTick: state.tick + 200 };
      }
    });
    const hitIds = [];
    const broadcast = authority._broadcast;
    authority._broadcast = function(type, payload) {
      const events = type === 'GAMEPLAY_EVENTS' ? payload.events : type === 'GAMEPLAY_EVENT' ? [payload] : [];
      for (const event of events) if (event.eventType === 'ENEMY_HIT' && event.data.attackKind === 'healing_zone') hitIds.push(event.eventId);
      return broadcast.call(this, type, payload);
    };
    try { await step(); } finally { authority._broadcast = broadcast; }
    assert.equal(hitIds.length, 192);
    for (const page of [host, guest]) await page.waitForFunction(ids => {
      const events = new Set(Neo.gameSession.snapshot().gameplayEvents.map(event => event.eventId));
      return ids.every(id => events.has(id) && Neo.multiplayerGameView.seenGameplayEvents.has(id));
    }, hitIds);
    return { zones: 8, enemies: 24, hitsRetainedOnEachBrowser: hitIds.length };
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

  function lethalShot(target) {
    const id = `lifecycle-shot-${target.id}`;
    state.projectiles[id] = { id, ownerId: templateEnemy.id, roomId: target.roomId,
      x: target.x, y: target.y, vx: 0, vy: 0, radius: 4, damage: 10000,
      hostile: true, expiresTick: state.tick + 10 };
    target.invulnerableUntilTick = 0;
    // Campaign caps incoming damage per hit, so use a near-death player rather
    // than expecting an oversized projectile to bypass that protection.
    target.hp = 1;
  }

  await check('Multiplayer downing enters spectator mode and an ally revive restores controls', async () => {
    await reset({}, p => { lethalShot(p); });
    const ally = Object.values(state.players).find(p => p.id !== hostId);
    await step();
    assert.equal(player().downed, true);
    assert.equal(state.status, 'running');
    await assertMirrors(({ hostId }) => Neo.gameSession.snapshot().gameState.players[hostId].downed, {});
    await host.locator('#multiplayerSpectator').waitFor({ state: 'visible' });
    assert.equal(await host.evaluate(() => Neo.multiplayerGameView.spectatorPlayerId), ally.id);
    const accepted = authority.metrics.acceptedActions;
    await mouseAttack();
    await delay(40);
    assert.equal(authority.metrics.acceptedActions, accepted, 'downed clicks must not attack');
    await publish(() => server.fixture(code, () => {
      ally.roomId = player().roomId;
      ally.x = player().x + 20; ally.y = player().y;
    }));
    await step(20);
    assert.equal(player().downed, true);
    assert.ok(player().reviveProgress >= 0.5);
    await step(20);
    assert.equal(player().downed, false);
    assert.equal(player().hp, player().maxHp * 0.4);
    await host.locator('#multiplayerSpectator').waitFor({ state: 'hidden' });
    await assertMirrors(({ hostId }) => !Neo.gameSession.snapshot().gameState.players[hostId].downed, {});
    const hpBefore = enemy().health;
    await attack();
    assert.ok(enemy().health < hpBefore, 'revived player must regain real attack control');
    return { spectator: true, revivalSeconds: 2, restoredHealthFraction: 0.4, controlsRestored: true };
  });

  await check('Multiplayer reconnect keeps the same match without replaying consumed combat feedback', async () => {
    await reset();
    await attack();
    const previous = await host.evaluate(() => {
      const session = Neo.gameSession;
      const view = Neo.multiplayerGameView;
      globalThis.__reconnectFeedback = {
        socket: session.transport.socket, original: view._spawnGameplayEventEffect,
        seen: new Set(view.seenGameplayEvents), replayed: [],
      };
      view._spawnGameplayEventEffect = function(event) {
        const probe = globalThis.__reconnectFeedback;
        if (probe.seen.has(event.eventId)) probe.replayed.push(event.eventId);
        return probe.original.call(this, event);
      };
      session.transport.socket.close(4000, 'item-regression-reconnect');
      return { epoch: session.client.stateEpoch, matchId: session.readState().matchId, playerId: session.playerId };
    });
    try {
      await host.waitForFunction(previous => {
        const session = Neo.gameSession;
        return session.transport.socket !== globalThis.__reconnectFeedback.socket
          && session.client.stateEpoch > previous.epoch && session.status === 'running';
      }, previous);
      const recovered = await host.evaluate(() => ({ matchId: Neo.gameSession.readState().matchId,
        playerId: Neo.gameSession.playerId, replayed: globalThis.__reconnectFeedback.replayed,
        checkedEvents: globalThis.__reconnectFeedback.seen.size }));
      assert.equal(recovered.matchId, previous.matchId);
      assert.equal(recovered.playerId, previous.playerId);
      assert.ok(recovered.checkedEvents > 0);
      assert.deepEqual(recovered.replayed, []);
      return recovered;
    } finally {
      await host.evaluate(() => {
        Neo.multiplayerGameView._spawnGameplayEventEffect = globalThis.__reconnectFeedback.original;
        delete globalThis.__reconnectFeedback;
      });
    }
  });

  await check('Multiplayer party wipe shows results and both Play Again buttons start a clean rematch', async () => {
    await reset({}, () => {
      Object.values(state.players).forEach((p, index) => {
        p.x = 300 + index * 160; p.y = 350;
        lethalShot(p);
      });
    });
    const playerIds = Object.keys(state.players).sort();
    await step();
    assert.equal(state.status, 'ended');
    for (const page of [host, guest]) {
      await page.waitForFunction(() => Neo.gameSession.snapshot().status === 'ended');
      await page.locator('#multiplayerEndScreen').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#multiplayerEndTitle').textContent(), 'PARTY DEFEATED');
      assert.equal(await page.locator('#multiplayerRematch').isEnabled(), true);
      await page.evaluate(() => {
        globalThis.__previousRunFeedback = {
          eventIds: new Set(Neo.gameSession.snapshot().gameplayEvents.map(event => event.eventId)),
          particles: new Set(Neo.particles),
        };
      });
    }
    await host.locator('#multiplayerRematch').click();
    await host.waitForFunction(() => document.querySelector('#multiplayerRematch').textContent === 'WAITING FOR PARTY…');
    assert.equal(authority.simulation.state.status, 'ended');
    await guest.locator('#multiplayerRematch').click();
    for (const page of [host, guest]) {
      await page.waitForFunction(() => Neo.gameSession.snapshot().status === 'running' && Neo.multiplayerGameView?.active);
      await page.locator('#multiplayerEndScreen').waitFor({ state: 'hidden' });
      await page.locator('#multiplayerSpectator').waitFor({ state: 'hidden' });
      await page.locator('#actionBar').waitFor({ state: 'visible' });
      const stale = await page.evaluate(() => {
        const previous = globalThis.__previousRunFeedback;
        const result = {
          events: Neo.gameSession.snapshot().gameplayEvents.filter(event => previous.eventIds.has(event.eventId)).length,
          particles: Neo.particles.filter(particle => previous.particles.has(particle)).length,
          statusToasts: document.querySelectorAll('#statusToastStack .status-toast').length,
        };
        delete globalThis.__previousRunFeedback;
        return result;
      });
      assert.deepEqual(stale, { events: 0, particles: 0, statusToasts: 0 });
    }
    const rematch = authority.simulation.state;
    assert.notEqual(rematch, state);
    assert.equal(rematch.floorNumber, 1);
    assert.deepEqual(Object.keys(rematch.players).sort(), playerIds);
    assert.ok(Object.values(rematch.players).every(p => !p.downed && p.hp === p.maxHp && p.level === 1));
    return { results: true, waitsForParty: true, rematch: true, samePlayers: playerIds.length };
  });
}

module.exports = { runNetworkScenarios };
