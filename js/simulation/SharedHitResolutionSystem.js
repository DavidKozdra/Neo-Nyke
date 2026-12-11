(function initializeSharedHitResolutionSystem(root, factory) {
  const itemEffects = typeof require === 'function' ? require('./SharedItemEffectSystem.js') : (root.NeoNyke?.simulation || {});
  const api = factory(itemEffects);
  const namespace = root.NeoNyke = root.NeoNyke || {};
  namespace.simulation = namespace.simulation || {};
  Object.assign(namespace.simulation, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createSharedHitResolutionApi(itemEffects) {
  'use strict';

  const clamp = (value, min, max) => Math.max(min, Math.min(max, Number(value) || 0));
  const next = random => {
    if (typeof random === 'function') return random();
    if (typeof random?.next === 'function') return random.next();
    return 1;
  };

  function applyProcRollback(procChance, effectMultiplier = 1) {
    let chance = Number(procChance) || 0;
    let multiplier = Number(effectMultiplier) || 1;
    for (let guard = 0; chance >= 1 && guard < 20; guard += 1) {
      multiplier *= 1.5;
      chance -= 0.2;
    }
    return { procChance: chance, effectMultiplier: multiplier };
  }

  function resolveCampaignCrit(options = {}) {
    const stats = options.itemStats || {};
    const rolled = itemEffects.applyCritRollback?.(
      Number(stats.critChance || 0) + Number(options.critBonus || 0),
      Number(stats.critMultiplier || 1.6),
    ) || { critChance: Number(stats.critChance || 0), critMultiplier: Number(stats.critMultiplier || 1.6) };
    const chance = clamp(rolled.critChance, 0, 1);
    const forced = !!options.forced;
    return {
      isCrit: forced || (chance > 0 && next(options.random) < chance),
      forced,
      critChance: chance,
      critMultiplier: Math.max(1, Number(rolled.critMultiplier || 1)),
    };
  }

  function resolveCampaignProc(chance, options = {}) {
    const rolled = applyProcRollback(chance, options.baseMultiplier || 1);
    const procChance = clamp(rolled.procChance, 0, 0.999);
    const effectMultiplier = Math.max(1, Number(rolled.effectMultiplier || 1));
    return {
      triggered: procChance > 0 && next(options.random) < procChance,
      procChance,
      effectMultiplier,
      durationMultiplier: options.durationScales === false ? 1 : effectMultiplier,
    };
  }

  function getCampaignWeaponSweepRange(range, characterKey, bleedTagCount) {
    return Number(range) + (characterKey === 'thorn_knight'
      ? Math.min(34, Math.max(0, Number(bleedTagCount || 0)) * 3) : 0);
  }

  function isCampaignSweepTarget(origin, target, angle, range, arc) {
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const reach = range + Number(target.r ?? target.radius ?? 0);
    if (dx * dx + dy * dy > reach * reach) return false;
    const difference = Math.atan2(dy, dx) - angle;
    return Math.abs(Math.atan2(Math.sin(difference), Math.cos(difference))) <= arc;
  }

  // Weapon and Slash swings deliberately let nearby pots break even behind
  // the hero. Focused moves (Knave Blade/Mooggy Swipe) keep their authored cone.
  function isCampaignSweepProp(origin, prop, angle, range, arc, style = 'weapon', focusedArcBonus = 0.25) {
    if (!prop || prop.broken || prop.hidden) return false;
    const potAssist = style !== 'focused' && prop.kind === 'pot';
    const radius = Number(prop.r ?? prop.radius ?? 0);
    const reach = range + radius + (potAssist ? 24 : style === 'weapon' ? 10 : 8);
    const dx = prop.x - origin.x;
    const dy = prop.y - origin.y;
    const distanceSq = dx * dx + dy * dy;
    if (distanceSq > reach * reach) return false;
    if (potAssist) return true;
    if (style !== 'focused') {
      const touchingReach = Number(origin.r ?? origin.radius ?? 0) + radius + 18;
      if (distanceSq <= touchingReach * touchingReach) return true;
    }
    const arcBonus = style === 'focused' ? focusedArcBonus : style === 'weapon' ? 0.2 : 0.25;
    const difference = Math.atan2(dy, dx) - angle;
    return Math.abs(Math.atan2(Math.sin(difference), Math.cos(difference))) <= arc + arcBonus;
  }

  return {
    applyProcRollback, resolveCampaignCrit, resolveCampaignProc,
    getCampaignWeaponSweepRange, isCampaignSweepTarget, isCampaignSweepProp,
  };
});
