const assert = require('node:assert/strict');

// These scenarios run in the already loaded browser game. Only fixture state is
// seeded: the RAF/fixed-tick loop, combat, statuses and input handlers stay real.
async function runCombatScenarios({ page, check }) {
  async function resetPractice() {
    await page.evaluate(() => {
      Neo.pauseGame();
      Neo.clearGameplayInput();
      Neo.chosenCharacter = 'thorn_knight';
      Neo.gameMode = 'practice';
      Neo.practiceVariant = 'combat';
      Neo.startPractice();
      Neo.pauseGame();
      for (const key of ['enemies', 'projectiles', 'hazards', 'destructibles', 'structures', 'pickups', 'chests', 'deadBodies']) {
        Neo[key] = [];
        Neo.currentRoom[key] = Neo[key];
      }
      Object.assign(Neo.player, {
        x: Neo.ROOM_W / 2, y: Neo.ROOM_H / 2,
        hp: 1000, maxHp: 1000, inv: 0, stun: 0, vx: 0, vy: 0,
        blockActive: false, storedPotions: 0, items: {}, equipmentSlots: [],
        equipmentCooldowns: {}, equipmentEffects: {}, statuses: Neo.createStatusMap(),
        overhealBarrier: 0, overhealBarrierMax: 0, overhealBarrierAge: 0,
      });
      Neo.hitstop = 0;
      Neo.itemStatsCacheFrame = -1;
      Neo.updateEquipmentSlots();
    });
  }

  async function scenario(name, body) {
    await check(name, async () => {
      const errors = [];
      const onError = error => errors.push(error.message);
      page.on('pageerror', onError);
      try {
        await resetPractice();
        await body();
        assert.deepEqual(errors, [], 'the live game must not throw while the scenario runs');
      } finally {
        page.off('pageerror', onError);
        await page.evaluate(() => { Neo.clearGameplayInput(); Neo.pauseGame(); });
      }
    });
  }

  async function resumeForTicks(ticks = 4) {
    const initialTick = await page.evaluate(() => {
      const tick = Neo.simulationTick;
      Neo.resumeGame();
      return tick;
    });
    await page.waitForFunction(({ initialTick, ticks }) => Neo.simulationTick >= initialTick + ticks,
      { initialTick, ticks }, { timeout: 5000 });
    await page.evaluate(() => Neo.pauseGame());
  }

  await scenario('Campaign Hammer Throw preserves its return flags and heals on a live mouse cast', async () => {
    await page.evaluate(() => {
      Neo.render3D = false;
      Neo.player.character = 'sarge';
      Neo.player.hp = 600;
      Neo.player.equippedMoves.laser = 'hammer_throw';
      Neo.cooldowns.laser = { charges: 1, maxCharges: 1, timers: [], holding: 0 };
      Neo.resumeGame();
    });
    const aim = await page.evaluate(() => {
      const rect = Neo.canvas.getBoundingClientRect();
      return { x: rect.left + (Neo.player.x + 200 - Neo.camera.x) * rect.width / Neo.canvas.width,
        y: rect.top + (Neo.player.y - Neo.camera.y) * rect.height / Neo.canvas.height };
    });
    await page.mouse.click(aim.x, aim.y, { button: 'right' });
    await page.waitForFunction(() => Neo.projectiles.some(p => p.kind === 'sarges_hammer'
      && p.boomerang && p.lightning && p.boomerangPhase === 'out'));
    await page.waitForFunction(() => Neo.projectiles.some(p => p.kind === 'sarges_hammer' && p.boomerangPhase === 'back'));
    await page.waitForFunction(() => Neo.player.hp === 640 && !Neo.projectiles.some(p => p.kind === 'sarges_hammer'));
    assert.equal(await page.evaluate(() => Neo.player.hp), 640);
  });

  await scenario('Robot Arm auto-melee runs through the live fixed-tick loop', async () => {
    const initial = await page.evaluate(() => {
      Neo.player.items.robot_arm = 1;
      Neo.player.robotArmReady = true;
      Neo.itemStatsCacheFrame = -1;
      const enemy = Neo.spawnEnemy('hunter', Neo.player.x + 38, Neo.player.y, false, { level: 1 });
      Object.assign(enemy, { hp: 100000, max: 100000, barrier: 0, stun: 60, spawnT: 0, speed: 0, dmg: 0 });
      return { id: enemy.id, hp: enemy.hp, tick: Neo.simulationTick };
    });
    await resumeForTicks(6);
    const result = await page.evaluate(id => {
      const enemy = Neo.enemies.find(candidate => candidate.id === id);
      return { hp: enemy?.hp, charged: Neo.player.robotArmReady, tick: Neo.simulationTick };
    }, initial.id);
    assert.ok(result.tick >= initial.tick + 6, 'normal simulation ticks must continue');
    assert.ok(result.hp < initial.hp, 'Robot Arm must hit the nearby enemy without mouse input');
    assert.equal(result.charged, false, 'the first automatic swing must consume its ready charge');
  });

  for (const fixture of [
    { name: 'preserves a stronger Aegis shield', barrier: 800, max: 900, expected: 800, expectedMax: 900 },
    { name: 'replenishes a damaged shield', barrier: 100, max: 900, expected: 500, expectedMax: 900 },
    { name: 'shields an unshielded player', barrier: 0, max: 0, expected: 500, expectedMax: 500 },
  ]) {
    await scenario(`Iron Helm keyboard activation ${fixture.name}`, async () => {
      const key = await page.evaluate(({ barrier, max }) => {
        Neo.player.items.iron_helm = 1;
        Neo.player.items.shield_of_aegis = 3;
        Neo.player.equipmentSlots = ['iron_helm'];
        Neo.setOverhealBarrier(barrier, max, '#9cefff');
        Neo.itemStatsCacheFrame = -1;
        Neo.updateEquipmentSlots();
        Neo.resumeGame();
        return Neo.EQUIPMENT_SLOT_KEYS[0];
      }, fixture);
      await page.keyboard.press(key);
      await page.waitForFunction(() => Number(Neo.player.equipmentCooldowns.iron_helm) > 0, null, { timeout: 3000 });
      const result = await page.evaluate(() => {
        Neo.pauseGame();
        return {
          barrier: Neo.player.overhealBarrier, max: Neo.player.overhealBarrierMax,
          cooldown: Neo.player.equipmentCooldowns.iron_helm,
        };
      });
      assert.equal(result.barrier, fixture.expected);
      assert.equal(result.max, fixture.expectedMax);
      assert.ok(result.cooldown > 58 && result.cooldown <= 60, 'the real tool must enter its cooldown');
    });
  }

  await scenario("Heme's Scarf retaliates against the projectile owner in a same-type pack", async () => {
    const fixture = await page.evaluate(() => {
      Neo.player.items.hemes_scarf = 3;
      Neo.itemStatsCacheFrame = -1;
      const first = Neo.spawnEnemy('hunter', Neo.player.x - 250, Neo.player.y, false, { level: 1 });
      const attacker = Neo.spawnEnemy('hunter', Neo.player.x + 250, Neo.player.y, false, { level: 1 });
      for (const enemy of [first, attacker]) {
        Object.assign(enemy, { hp: 100000, max: 100000, barrier: 0, stun: 60, spawnT: 0, speed: 0, dmg: 0 });
      }
      return { firstId: first.id, attackerId: attacker.id };
    });
    let result;
    // Scarf intentionally has a capped 75% proc chance. Retry real projectile
    // impacts, stopping on either enemy's long retaliation bleed. Its short
    // passive bleed is <= 0.25s and cannot satisfy this condition.
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const beforeHp = await page.evaluate(({ attackerId }) => {
        const attacker = Neo.enemies.find(enemy => enemy.id === attackerId);
        Neo.player.inv = 0;
        Neo.player.vx = 0;
        Neo.player.vy = 0;
        Neo.spawnProjectile({
          x: Neo.player.x, y: Neo.player.y, vx: 0, vy: 0, r: 8,
          enemy: true, damage: 10, life: 1, source: 'hunter', owner: attacker,
        });
        const hp = Neo.player.hp;
        Neo.resumeGame();
        return hp;
      }, fixture);
      await page.waitForFunction(hp => Neo.player.hp < hp, beforeHp, { timeout: 3000 });
      result = await page.evaluate(({ firstId, attackerId }) => {
        Neo.pauseGame();
        return {
          firstDuration: Neo.enemies.find(enemy => enemy.id === firstId)?.statuses?.bleed?.duration || 0,
          attackerDuration: Neo.enemies.find(enemy => enemy.id === attackerId)?.statuses?.bleed?.duration || 0,
        };
      }, fixture);
      if (result.firstDuration > 1 || result.attackerDuration > 1) break;
    }
    assert.ok(result.attackerDuration > 1, 'the actual projectile owner must receive the long retaliation bleed');
    assert.ok(result.firstDuration <= 0.25, 'the unrelated first hunter must only have the short passive bleed');
  });

  for (const fixture of [
    { name: 'unblocked damage', barrier: 0, aegis: 0, hpLoss: 5, barrierAfter: 0 },
    { name: 'a full Iron Helm barrier block', barrier: 500, aegis: 0, hpLoss: 0, barrierAfter: 495 },
    { name: 'Aegis damage reduction', barrier: 0, aegis: 3, hpLoss: 2, barrierAfter: 0 },
    { name: 'a partial barrier block', barrier: 3, aegis: 0, hpLoss: 2, barrierAfter: 0 },
  ]) {
    await scenario(`Dark Drain heals only HP actually lost through ${fixture.name}`, async () => {
      const enemyId = await page.evaluate(({ barrier, aegis }) => {
        Neo.player.items.shield_of_aegis = aegis;
        Neo.itemStatsCacheFrame = -1;
        Neo.setOverhealBarrier(barrier, barrier, '#c8fbff');
        const attacker = Neo.spawnEnemy('hunter', Neo.player.x + 250, Neo.player.y, false, { level: 1 });
        Object.assign(attacker, { hp: 500, max: 1000, barrier: 0, stun: 60, spawnT: 0, speed: 0, dmg: 0 });
        Neo.applyDarkDrain(Neo.player, 1, 3, { sourceKey: 'hunter', owner: attacker });
        return attacker.id;
      }, fixture);
      // Four 20Hz steps include the first immediate DoT tick, but stay well
      // below the 0.6-second interval for a second tick.
      await resumeForTicks(4);
      const result = await page.evaluate(id => ({
        hp: Neo.player.hp, barrier: Neo.player.overhealBarrier,
        enemyHp: Neo.enemies.find(enemy => enemy.id === id)?.hp,
        remaining: Neo.player.statuses.dark_drain.duration,
      }), enemyId);
      assert.ok(result.remaining > 0, 'the real status must have been active during the frame-loop steps');
      assert.ok(Math.abs(result.hp - (1000 - fixture.hpLoss)) < 1e-6, 'player HP must reflect mitigation and barrier absorption');
      assert.ok(Math.abs(result.barrier - fixture.barrierAfter) < 1e-6, 'the barrier must absorb the expected damage');
      assert.equal(result.enemyHp, 500 + fixture.hpLoss, 'the owner must heal from actual HP damage, including zero on full block');
    });
  }
}

module.exports = { runCombatScenarios };
