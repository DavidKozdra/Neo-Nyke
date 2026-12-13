(function initializeSharedStatusSystem(root, factory) {
  const hitResolution = typeof require === 'function' ? require('./SharedHitResolutionSystem.js') : (root.NeoNyke?.simulation || {});
  const statusBook = typeof require === 'function' ? require('koz-engine-lib/Combat/statusBook.js') : root.KozEngine?.Combat?.statusBook;
  const timerApi = typeof require === 'function' ? require('koz-engine-lib/Time/stepTimer.js') : root.KozEngine?.Time?.stepTimer;
  const combatRules = typeof require === 'function'
    ? { ...require('./SharedDamageSystem.js'), ...require('./SharedEventItemSystem.js') } : (root.NeoNyke?.simulation || {});
  const api = factory(hitResolution, statusBook || {}, timerApi || {}, combatRules);
  const namespace = root.NeoNyke = root.NeoNyke || {};
  namespace.simulation = namespace.simulation || {};
  Object.assign(namespace.simulation, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createSharedStatusApi(hitResolution, statusBook, timerApi, combatRules) {
  'use strict';

  // The campaign's canonical status-effect rules, extracted DOM-free so the
  // browser campaign and the server authority mutate the exact same model:
  // one statuses map shape, one application rule set (stack cap, duration
  // merge, resistance, the player's cold budget), one DoT cadence/damage
  // table, and one bleed-resistance divisor. Presentation (popups, sprays,
  // spread FX) stays with each caller.

  const STATUS_EFFECT_KEYS = ['bleed', 'fire', 'poison', 'dark_drain', 'slow', 'static'];
  const MAX_STATUS_STACKS = 6;
  const COLD_SECONDS_PER_STACK = 15;
  const FIRE_FREEZE_DURATION_MULTIPLIER = 0.5;

  // The engine bundle and ES-module graph are cached as separate browser
  // assets. During an update, an older bundle can briefly be paired with this
  // module, so keep the campaign operational until the matching bundle takes
  // control instead of capturing undefined helpers and crashing at Start Game.
  const fallbackStatusBook = {
    createStatusMap(keys) {
      return Object.fromEntries((Array.isArray(keys) ? keys : []).map(key => [key, { stacks: 0, duration: 0, tick: 0 }]));
    },
    ensureStatusMap(entity, keys) {
      if (!entity || typeof entity !== 'object') return fallbackStatusBook.createStatusMap(keys);
      if (!entity.statuses || typeof entity.statuses !== 'object') entity.statuses = fallbackStatusBook.createStatusMap(keys);
      for (const key of keys || []) {
        if (!entity.statuses[key] || typeof entity.statuses[key] !== 'object') {
          entity.statuses[key] = { stacks: 0, duration: 0, tick: 0 };
        }
        const state = entity.statuses[key];
        state.stacks = Math.max(0, Number(state.stacks || 0));
        state.duration = Math.max(0, Number(state.duration || 0));
        state.tick = Number(state.tick || 0);
      }
      return entity.statuses;
    },
    clearStatusState(state) {
      if (!state || typeof state !== 'object') return state;
      state.stacks = 0;
      state.duration = 0;
      state.tick = 0;
      return state;
    },
    applyStackedStatus(state, { stacks = 0, duration = 0, maxStacks = Infinity } = {}) {
      if (!state || typeof state !== 'object') return null;
      state.stacks = Math.min(
        Math.max(0, Number(maxStacks)),
        Math.max(0, Number(state.stacks || 0)) + Math.max(0, Number(stacks || 0)),
      );
      state.duration = Math.max(Math.max(0, Number(state.duration || 0)), Math.max(0, Number(duration || 0)));
      return { stacks: state.stacks, duration: state.duration };
    },
  };
  const hasStatusBookApi = ['createStatusMap', 'ensureStatusMap', 'clearStatusState', 'applyStackedStatus']
    .every(name => typeof statusBook?.[name] === 'function');
  const statusApi = hasStatusBookApi ? statusBook : fallbackStatusBook;
  const { createStatusMap, ensureStatusMap, clearStatusState, applyStackedStatus } = statusApi;

  const fallbackTimerApi = {
    advanceCountdown(remaining, delta) {
      return Math.max(0, Number(remaining || 0) - Math.max(0, Number(delta || 0)));
    },
    advanceInterval(remaining, delta, interval) {
      const period = Math.max(0.000001, Number(interval || 0));
      const next = Number(remaining || 0) - Math.max(0, Number(delta || 0));
      return next <= 0 ? { triggered: true, remaining: period } : { triggered: false, remaining: next };
    },
  };
  const hasTimerApi = ['advanceCountdown', 'advanceInterval'].every(name => typeof timerApi?.[name] === 'function');
  const resolvedTimerApi = hasTimerApi ? timerApi : fallbackTimerApi;
  const { advanceCountdown, advanceInterval } = resolvedTimerApi;

  // Mirrors BLEED_RESIST_SCALING / STATUS_RESIST_SCALING in game-core.js. The
  // browser re-exports these same objects, so there is one set of numbers.
  const CAMPAIGN_BLEED_RESIST_SCALING = Object.freeze({
    floorInLoop: 0.16,
    loop: 0.95,
    elite: 0.45,
    miniBoss: 0.4,
    boss: 1.1,
    rival: 0.75,
  });
  const CAMPAIGN_STATUS_RESIST_SCALING = Object.freeze({
    minute: 0.05,
    timeCap: 0.6,
    max: 0.85,
  });

  // Canonical DoT cadence and damage shapes (combat.js updateEnemyStatuses):
  // bleed/fire deal authored flat-per-stack damage that then goes through the
  // shared damage pipeline; poison/dark_drain/static deal a fraction of the
  // victim's max HP per stack so they stay relevant against tanky foes.
  const CAMPAIGN_STATUS_TICKS = Object.freeze({
    bleed: Object.freeze({ interval: 0.5, baseDamage: stacks => 1.8 + Math.max(1, Number(stacks || 1)) * 2.2 }),
    fire: Object.freeze({ interval: 0.45, baseDamage: stacks => 1.5 + Number(stacks || 0) * 1.8 }),
    poison: Object.freeze({ interval: 0.7, maxHpFraction: 0.008 }),
    dark_drain: Object.freeze({ interval: 0.6, maxHpFraction: 0.006, healScale: 0.2 }),
    static: Object.freeze({ interval: 0.5, maxHpFraction: 0.007 }),
    slow: Object.freeze({ interval: 0.32 }),
  });

  function createCampaignStatusMap() {
    return createStatusMap(STATUS_EFFECT_KEYS);
  }

  function ensureCampaignStatuses(entity) {
    return ensureStatusMap(entity, STATUS_EFFECT_KEYS);
  }

  function getCampaignStatusStacks(entity, key) {
    return Math.max(0, Number(entity?.statuses?.[key]?.stacks || 0));
  }

  function clearCampaignStatus(entity, key) {
    const state = ensureCampaignStatuses(entity)[key];
    if (!state) return;
    clearStatusState(state);
    state.damageMultiplier = 1;
    state.ownerId = null;
    delete state.coldSecondsPerStack;
  }

  function getColdStacksFromDuration(duration, secondsPerStack = COLD_SECONDS_PER_STACK) {
    const interval = Math.max(0.001, Number(secondsPerStack || COLD_SECONDS_PER_STACK));
    return Math.min(MAX_STATUS_STACKS, Math.max(0, Math.ceil((Number(duration || 0) - 0.001) / interval)));
  }

  // The numeric core of the campaign's applyStatus (core/status.js): immunity,
  // difficulty/resistance-scaled stacks and duration, the 6-stack cap with
  // max-duration merge, and the player's cold stack-time budget.
  // `options.resistance` is the realized 0..0.95 resistance the caller looked
  // up; `durationMultiplier` comes from the difficulty preset; `severity` is
  // the player's negativeStatusMultiplier (1 for enemies).
  function applyCampaignStatus(entity, key, stacks, duration, options = {}) {
    if (!entity || !STATUS_EFFECT_KEYS.includes(key)) return null;
    if (entity[`${key}Immune`]) return null;
    const statuses = ensureCampaignStatuses(entity);
    const state = statuses[key];
    const resistanceMultiplier = 1 - Math.max(0, Math.min(0.95, Number(options.resistance || 0)));
    const durationMultiplier = Math.max(0, Number(options.durationMultiplier ?? 1));
    const addedStacks = Math.max(0, Number(stacks || 0)) * resistanceMultiplier;
    const severity = Math.max(0, Number(options.severity ?? 1));
    const adjustedDuration = Math.max(0, Number(duration || 0)) * durationMultiplier * severity * resistanceMultiplier;
    if (key === 'slow' && options.playerColdBudget) {
      const coldSecondsPerStack = COLD_SECONDS_PER_STACK * durationMultiplier * severity;
      const existingBudget = Number(state.duration || 0) > 0
        ? Number(state.duration || 0)
        : Math.max(0, Number(state.stacks || 0)) * coldSecondsPerStack;
      state.coldSecondsPerStack = coldSecondsPerStack;
      state.duration = Math.min(
        MAX_STATUS_STACKS * coldSecondsPerStack,
        existingBudget + addedStacks * coldSecondsPerStack,
      );
      state.stacks = getColdStacksFromDuration(state.duration, coldSecondsPerStack);
    } else {
      applyStackedStatus(state, { stacks: addedStacks, duration: adjustedDuration, maxStacks: MAX_STATUS_STACKS });
    }
    // Fire thaws an existing freeze/frostbite effect by cutting its remaining
    // duration in half. Player cold uses duration as a stack-time budget, so
    // refresh its visible stack count immediately after the reduction.
    if (key === 'fire' && addedStacks > 0) {
      const freeze = statuses.slow;
      if (Number(freeze.stacks || 0) > 0 && Number(freeze.duration || 0) > 0) {
        freeze.duration *= FIRE_FREEZE_DURATION_MULTIPLIER;
        if (options.playerColdBudget) freeze.stacks = getColdStacksFromDuration(freeze.duration, freeze.coldSecondsPerStack);
      }
    }
    if (options.ownerId != null && addedStacks > 0) state.ownerId = options.ownerId;
    if (Number(options.damageMultiplier || 1) > 1 && Number(state.stacks || 0) > 0) {
      state.damageMultiplier = Math.max(Number(state.damageMultiplier || 1), Number(options.damageMultiplier));
    }
    return { addedStacks, stacks: state.stacks, duration: state.duration };
  }

  // Campaign bleed resistance divisor (combat.js getEnemyBleedResistance):
  // grows with floor-in-loop and loop count, plus flat bumps for elites,
  // mini-bosses, bosses and rivals. Mirror-exact copies resist nothing.
  function getCampaignBleedResistance(target = {}, progression = {}) {
    if (target.mirrorExactCopy) return 1;
    const depth = Math.max(1, Number(progression.progressionDepth || progression.floorNumber || 1));
    const maxFloor = Math.max(1, Number(progression.maxFloor || 10));
    const loopNumber = Math.max(1, Math.floor((depth - 1) / maxFloor) + 1);
    const floorInLoop = ((depth - 1) % maxFloor) + 1;
    const scaling = CAMPAIGN_BLEED_RESIST_SCALING;
    let resistance = 1;
    resistance += Math.max(0, floorInLoop - 1) * scaling.floorInLoop;
    resistance += Math.max(0, loopNumber - 1) * scaling.loop;
    if (target.elite) resistance += scaling.elite;
    if (target.miniBoss) resistance += scaling.miniBoss;
    if (target.boss || target.type === 'god') resistance += scaling.boss;
    if (target.type === 'rival' || target.type === 'mirror_knight') resistance += scaling.rival;
    return Math.max(1, resistance);
  }

  // Generic (non-bleed) enemy status resistance ramp (core/status.js): the
  // difficulty's statusResistScale grows with elapsed run time, capped.
  function getCampaignGenericStatusResistance(key, options = {}) {
    if (key === 'bleed') return 0;
    const scale = Number(options.statusResistScale || 0);
    if (scale <= 0) return 0;
    const cfg = CAMPAIGN_STATUS_RESIST_SCALING;
    const minutes = Math.max(0, Number(options.elapsedSeconds || 0) / 60);
    const timeRamp = Math.min(cfg.timeCap, minutes * cfg.minute);
    return Math.max(0, Math.min(cfg.max, scale * (1 + timeRamp)));
  }

  function getCampaignStatusTickDamage(key, stacks, maxHp, options = {}) {
    const count = Math.max(0, Number(stacks || 0));
    const maximum = Math.max(1, Number(maxHp || 1));
    if (options.targetKind === 'player') {
      if (key === 'bleed') return 1.2 + count * 1.3;
      if (key === 'fire') return (1 + count * 1.6) * Math.max(0.2, 1 - Math.max(0, Number(options.fireResistance || 0)));
      if (key === 'poison') return maximum * (0.004 + count * 0.0025);
      if (key === 'dark_drain') return maximum * (0.003 + count * 0.002);
      if (key === 'static') return maximum * (0.004 + count * 0.003);
      return 0;
    }
    const config = CAMPAIGN_STATUS_TICKS[key];
    if (!config) return 0;
    if (config.baseDamage) return config.baseDamage(count);
    if (config.maxHpFraction) {
      return Math.max(1, maximum * config.maxHpFraction * count);
    }
    return 0;
  }

  function resolveCampaignEnemyStatusTickDamage(enemy, key, rawDamage, options = {}) {
    const stats = options.itemStats || {};
    let damage;
    if (key === 'bleed' || key === 'fire') {
      damage = combatRules.scaleCampaignDamage({ ...options, damage: rawDamage, enemy,
        itemStats: stats, applyBleedBonus: key !== 'bleed' });
      if (key === 'bleed') {
        const resistance = getCampaignBleedResistance({ ...enemy, boss: options.isBoss }, options);
        damage = Math.max(1, Math.round(damage / resistance
          * Math.max(0.2, 1 - Math.max(0, Math.min(0.8, Number(enemy?.bleedResistance || 0))))
          * Math.max(0, Number(options.enemyBleedDamageMultiplier ?? 1))));
      }
    } else damage = Math.max(1, Math.round(Number(rawDamage || 0)));
    if (options.cursedBlood) damage = Math.max(1, Math.round(damage * 1.35));
    const crit = key === 'bleed' && Number(stats.bleedCritChance || 0) > 0
      && (options.random?.() ?? 1) < Number(stats.bleedCritChance);
    if (crit) damage = Math.max(1, Math.round(damage * Number(stats.critMultiplier || 1.6)));
    return { damage, crit };
  }

  function getCampaignStatusDrainHealing(key, damage, options = {}) {
    const maxHp = Number(options.maxHp || 0);
    if (key !== 'dark_drain' || !(damage > 0) || maxHp <= 0 || Number(options.hp || 0) >= maxHp || options.unavailable) return 0;
    if (options.ownerKind === 'enemy') return Math.max(1, Math.min(Math.round(damage), Math.round(maxHp * 0.02)));
    return combatRules.scaleCampaignHealingAmount(Math.min(damage * CAMPAIGN_STATUS_TICKS.dark_drain.healScale, maxHp * 0.015), options.itemStats);
  }

  function canTriggerCampaignStatusReaction(entity, key, currentTick, frameGap = 9) {
    const frames = entity.statusReactionFrames ||= {};
    const now = Number(currentTick || 0);
    if (now - Number(frames[key] ?? -9999) < frameGap) return false;
    frames[key] = now;
    return true;
  }

  // Wrappers invoke reactions; primitive status upkeep deliberately does not.
  // Capture the starting stack counts, then resolve each branch in campaign
  // order. A damage hook may kill the target or trigger another reaction.
  function applyCampaignStatusReactions(entity, appliedKey, options = {}) {
    if (!entity || entity.dead || options.playerTarget) return;
    const stats = options.itemStats || {};
    const bleed = getCampaignStatusStacks(entity, 'bleed');
    const fire = getCampaignStatusStacks(entity, 'fire');
    const poison = getCampaignStatusStacks(entity, 'poison');
    const dark = getCampaignStatusStacks(entity, 'dark_drain');
    const gate = (key, gap) => canTriggerCampaignStatusReaction(entity, key, options.currentTick, gap);
    if (['fire', 'poison'].includes(appliedKey) && fire > 0 && poison > 0 && gate('toxic_burst', 44)) {
      const radius = 46 * Number(stats.aoeRadiusMultiplier || 1);
      const damage = 10 + fire * 2 + poison * 2;
      options.damage?.(entity, damage, '#aaff67', 'TOXIC');
      if (!entity.dead) {
        options.blast?.(entity, radius, Math.max(5, Math.round(damage * 0.55)), '#aaff67');
        options.areaStatus?.(entity, radius, 'poison', 1, 3.2);
      }
    }
    if (['bleed', 'poison'].includes(appliedKey) && bleed > 0 && poison > 0 && gate('venom_bleed', 36)) {
      const state = ensureCampaignStatuses(entity).poison;
      state.tick = Math.min(Number(state.tick || 0.7), 0.16);
      options.damage?.(entity, 4 + bleed + poison, '#b7ff70', 'VENOM');
    }
    if (['fire', 'bleed'].includes(appliedKey) && fire > 0 && bleed > 0 && gate('cauterize_pop', 52)) {
      const state = ensureCampaignStatuses(entity).bleed;
      state.stacks = Math.max(0, Number(state.stacks || 0) - 1);
      options.damage?.(entity, 8 + bleed * 2 + fire, '#ffb35c', 'POP');
      options.present?.('cauterize', entity);
    }
    if (appliedKey !== 'dark_drain' && dark > 0 && options.hasOwner && gate('dark_siphon', 34)) {
      options.heal?.(Math.max(0.5, dark * 0.65));
      options.present?.('dark_siphon', entity);
    }
    if (Number(stats.procyPickleSpreadChance || 0) > 0) options.spread?.(entity);
  }

  function spreadCampaignStatusCocktail(source, options = {}) {
    const guard = options.guard || {};
    if (guard.procy || !source || source.dead || options.playerTarget) return false;
    const stats = options.itemStats || {};
    const chance = Number(stats.procyPickleSpreadChance || 0);
    if (chance <= 0 || (!options.guaranteed && (options.random?.() ?? 1) >= chance)) return false;
    if (!canTriggerCampaignStatusReaction(source, 'procy_pickle_spread', options.currentTick, 26)) return false;
    const carried = STATUS_EFFECT_KEYS.filter(key => getCampaignStatusStacks(source, key) > 0);
    if (!carried.length) return false;
    const radius = 130 * Number(stats.aoeRadiusMultiplier || 1);
    let spread = false;
    guard.procy = true;
    try {
      options.visitTargets?.(source, radius + 80, target => {
        if (!target || target === source || target.dead) return;
        const reach = radius + Number(target.radius ?? target.r ?? 0);
        if ((target.x - source.x) ** 2 + (target.y - source.y) ** 2 > reach ** 2) return;
        carried.forEach(key => {
          const duration = Math.max(1.6, Number(source.statuses[key]?.duration || 0) * 0.6);
          options.apply?.(target, key, 1, duration);
        });
        spread = true;
      });
    } finally { guard.procy = false; }
    if (spread) options.present?.('spread', source);
    return spread;
  }

  function spreadCampaignTickStatus(source, key, status, options = {}) {
    const guard = options.guard || {};
    if (!['poison', 'static'].includes(key) || guard[key] || !source || source.dead) return null;
    const stacks = Math.max(1, Number(status?.stacks || 1));
    const chance = key === 'poison' ? 0.01 : Math.min(0.85, 0.25 + stacks * 0.1);
    if ((options.random?.() ?? 1) >= chance) return null;
    const radius = (key === 'poison' ? 150 : 170) * Number(options.itemStats?.aoeRadiusMultiplier || 1);
    let target = null, bestDistance = Infinity;
    options.visitTargets?.(source, radius + 80, candidate => {
      if (!candidate || candidate === source || candidate.dead) return;
      if (getCampaignStatusStacks(candidate, key) >= (key === 'poison' ? 1 : stacks)) return;
      const distance = (candidate.x - source.x) ** 2 + (candidate.y - source.y) ** 2;
      if (distance > radius ** 2 || distance >= bestDistance) return;
      target = candidate; bestDistance = distance;
    });
    if (!target) return null;
    guard[key] = true;
    try {
      const duration = Math.max(key === 'poison' ? 1.6 : 2, Number(status?.duration || 0) * (key === 'poison' ? 0.6 : 0.7));
      options.apply?.(target, key, 1, duration);
      if (key === 'static') options.present?.('static_arc', target, source);
    } finally { guard[key] = false; }
    return target;
  }

  function applyCampaignToolStatusBurst(player, options = {}) {
    if (!player) return false;
    const stats = options.itemStats || {};
    const chance = Number(stats.procyPickleToolPoisonChance || 0);
    if (chance <= 0 || (options.random?.() ?? 1) >= chance) return false;
    const stacks = Math.max(1, Math.floor(Number(player.items?.procy_pickle || 0)));
    const radius = 170 * Number(stats.aoeRadiusMultiplier || 1);
    let hit = false;
    options.visitTargets?.(player, radius + 80, target => {
      if (!target || target.dead || (target.x - player.x) ** 2 + (target.y - player.y) ** 2 > radius ** 2) return;
      options.apply?.(target, 'poison', Math.min(3, 1 + Math.floor(stacks / 2)), 4.5);
      options.spread?.(target, { guaranteed: true });
      hit = true;
    });
    if (hit) options.present?.('tool_poison', player, null, radius);
    return hit;
  }

  // Advance every DoT on an entity by dt, in the campaign's order (bleed →
  // fire → poison → dark_drain → static → slow decay). The caller owns damage
  // delivery and presentation through hooks:
  //   dealDamage(key, rawDamage, state) → actually applied damage (scaling,
  //     popups, death handling). Return value is echoed in the results.
  //   isDead() → stop ticking further statuses once the victim died mid-tick.
  //   onTick(key, state) → per-tick side effects (poison/static spread).
  function tickCampaignStatuses(entity, dt, hooks = {}) {
    const statuses = ensureCampaignStatuses(entity);
    const results = [];
    const isDead = () => (typeof hooks.isDead === 'function' ? hooks.isDead() : !!entity.dead);
    const requestedKeys = Array.isArray(hooks.keys) ? new Set(hooks.keys) : null;
    for (const key of ['bleed', 'fire', 'poison', 'dark_drain', 'static']) {
      if (requestedKeys && !requestedKeys.has(key)) continue;
      const state = statuses[key];
      if (Number(state.stacks || 0) <= 0) continue;
      if (entity[`${key}Immune`]) {
        clearCampaignStatus(entity, key);
        continue;
      }
      const durationDecay = typeof hooks.getDurationDecay === 'function'
        ? Math.max(0, Number(hooks.getDurationDecay(key, state) || 0))
        : 1;
      state.duration = advanceCountdown(state.duration, dt * durationDecay);
      const tickResult = advanceInterval(state.tick, dt, CAMPAIGN_STATUS_TICKS[key].interval);
      state.tick = tickResult.remaining;
      if (tickResult.triggered) {
        const raw = getCampaignStatusTickDamage(key, state.stacks, hooks.maxHp ?? entity.maxHp ?? entity.maxHealth ?? entity.max, {
          targetKind: hooks.targetKind,
          fireResistance: hooks.fireResistance,
        })
          * Math.max(1, Number(state.damageMultiplier || 1));
        const dealt = typeof hooks.dealDamage === 'function' ? hooks.dealDamage(key, raw, state) : 0;
        results.push({ key, dealt, stacks: state.stacks, state });
        if (isDead()) return results;
        if (typeof hooks.onTick === 'function') hooks.onTick(key, state, dealt);
      }
      if (state.duration <= 0) clearCampaignStatus(entity, key);
    }
    const slow = statuses.slow;
    if (requestedKeys && !requestedKeys.has('slow')) return results;
    if (Number(slow.stacks || 0) > 0) {
      slow.duration = advanceCountdown(slow.duration, dt);
      const tickResult = advanceInterval(slow.tick, dt, CAMPAIGN_STATUS_TICKS.slow.interval);
      slow.tick = tickResult.remaining;
      if (tickResult.triggered) {
        if (typeof hooks.onTick === 'function') hooks.onTick('slow', slow);
      }
      if (slow.duration <= 0) clearCampaignStatus(entity, 'slow');
      else if (hooks.playerColdBudget) slow.stacks = getColdStacksFromDuration(slow.duration, slow.coldSecondsPerStack);
    }
    return results;
  }

  // Derived debuff multipliers (core/status.js). `severity` is the player's
  // negativeStatusMultiplier; enemies always pass 1.
  function getCampaignSlowMultiplier(stacks, severity = 1) {
    const applied = Math.max(0, Number(stacks || 0));
    if (applied <= 0) return 1;
    return Math.max(0.35, 1 - applied * 0.1 * Math.max(0, Number(severity || 1)));
  }

  function getCampaignPoisonDamageMultiplier(stacks, severity = 1) {
    const applied = Math.max(0, Number(stacks || 0));
    if (applied <= 0) return 1;
    return Math.max(0.85, 1 - applied * 0.01 * Math.max(0, Number(severity || 1)));
  }

  function getCampaignBrittleDefenseMultiplier(stacks, severity = 1) {
    const applied = Math.max(0, Number(stacks || 0));
    if (applied <= 0) return 1;
    return Math.max(0, 1 - applied * 0.25 * Math.max(0, Number(severity || 1)));
  }

  function getCampaignPlayerStatusDamageMultiplier(key, itemStats = {}) {
    const resistance = key === 'bleed'
      ? Number(itemStats.bleedResistance || 0)
      : key === 'dark_drain'
        ? Number(itemStats.darkDrainResistance || 0)
        : 0;
    return Math.max(0.2, 1 - Math.max(0, Math.min(0.8, resistance || 0)));
  }

  // The itemStats-driven on-hit status procs from the campaign's hitEnemy():
  // authored weapon bleed/fire, item bleed, Snake Knife poison, Weapon Fatigue
  // chill/freeze, Confuse Ray stun, Overstimulate stun and lightning Static.
  // Returns a list of applications; the caller applies each with its own
  // status/stun machinery and presentation.
  function resolveCampaignOnHitStatusProcs(context = {}) {
    const stats = context.itemStats || {};
    const options = context.hitOptions || {};
    const random = context.random;
    const procs = [];
    const roll = chance => hitResolution.resolveCampaignProc(chance, { random });
    const pushStatus = (key, chance, stacks, duration) => {
      if (!(Number(chance || 0) > 0)) return;
      const rolled = roll(chance);
      if (!rolled.triggered) return;
      procs.push({
        kind: 'status',
        key,
        stacks,
        duration: Number(duration || 0) * rolled.durationMultiplier,
        damageMultiplier: rolled.effectMultiplier,
      });
    };
    // Keep this order identical to the campaign hitEnemy operation. Seeded
    // encounter RNG must be consumed in the same order locally and remotely.
    if (Number(stats.confuseRayStunChance || 0) > 0) {
      const rolled = roll(stats.confuseRayStunChance);
      if (rolled.triggered) procs.push({ kind: 'stun', presentation: 'stun', seconds: 0.55 * rolled.effectMultiplier });
    }
    if (context.canBlind !== false && Number(stats.confuseRayBlindChance || 0) > 0) {
      const rolled = roll(stats.confuseRayBlindChance);
      if (rolled.triggered) procs.push({ kind: 'blind', presentation: 'blind', seconds: 1.6 * rolled.effectMultiplier });
    }
    pushStatus('poison', stats.snakeKnifePoisonChance, 1, 4);
    pushStatus('slow', stats.weaponFatigueChance, 1, 4);
    if (Number(stats.weaponFatigueFreezeChance || 0) > 0) {
      const rolled = roll(stats.weaponFatigueFreezeChance);
      if (rolled.triggered) {
        procs.push({ kind: 'freeze', seconds: 0.6 * rolled.effectMultiplier, slowStacks: 1, slowDuration: 4 * rolled.effectMultiplier });
      }
    }
    if (Number(stats.overstimulateStunChance || 0) > 0 && Number(context.activeStatusCount || 0) >= 2) {
      const rolled = roll(stats.overstimulateStunChance);
      if (rolled.triggered) procs.push({ kind: 'stun', presentation: 'stimulated', seconds: 1.4 * rolled.effectMultiplier });
    }
    if (options.lightning && Number(context.targetSlowStacks || 0) > 0) {
      const rolled = roll(0.35);
      if (rolled.triggered) procs.push({ kind: 'stun', presentation: 'shock', seconds: 0.62 });
    }
    if (options.lightning && !options.noStatic) {
      procs.push({ kind: 'status', key: 'static', stacks: 1 + Math.max(0, Number(context.copperPennyStacks || 0)), duration: 4, damageMultiplier: 1 });
    }
    pushStatus('bleed', options.bleedChance, Number(options.bleedStacks || 1), Number(options.bleedDuration || 4));
    pushStatus('fire', options.fireChance, Number(options.fireStacks || 1), Number(options.fireDuration || 2.8));
    pushStatus('slow', options.slowChance, Number(options.slowStacks || 1), Number(options.slowDuration || 4));
    pushStatus('dark_drain', options.darkDrainChance, Number(options.darkDrainStacks || 1), Number(options.darkDrainDuration || 4.2));
    // Item bleed is not implicit: campaign weapon paths decide whether the hit
    // type can proc it and opt in. This prevents projectiles from gaining a proc
    // that the single-player operation never supplied.
    pushStatus('bleed', options.itemBleedChance, 1, 5);
    return procs;
  }

  return {
    STATUS_EFFECT_KEYS,
    MAX_STATUS_STACKS,
    COLD_SECONDS_PER_STACK,
    FIRE_FREEZE_DURATION_MULTIPLIER,
    CAMPAIGN_STATUS_TICKS,
    CAMPAIGN_BLEED_RESIST_SCALING,
    CAMPAIGN_STATUS_RESIST_SCALING,
    createCampaignStatusMap,
    ensureCampaignStatuses,
    getCampaignStatusStacks,
    clearCampaignStatus,
    getColdStacksFromDuration,
    applyCampaignStatus,
    getCampaignBleedResistance,
    getCampaignGenericStatusResistance,
    getCampaignStatusTickDamage,
    resolveCampaignEnemyStatusTickDamage,
    getCampaignStatusDrainHealing,
    canTriggerCampaignStatusReaction,
    applyCampaignStatusReactions,
    spreadCampaignStatusCocktail,
    spreadCampaignTickStatus,
    applyCampaignToolStatusBurst,
    tickCampaignStatuses,
    getCampaignSlowMultiplier,
    getCampaignPoisonDamageMultiplier,
    getCampaignBrittleDefenseMultiplier,
    getCampaignPlayerStatusDamageMultiplier,
    resolveCampaignOnHitStatusProcs,
  };
});
