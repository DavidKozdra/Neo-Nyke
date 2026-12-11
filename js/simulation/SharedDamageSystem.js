(function initializeSharedDamageSystem(root, factory) {
  const api = factory();
  const namespace = root.NeoNyke = root.NeoNyke || {};
  namespace.simulation = namespace.simulation || {};
  Object.assign(namespace.simulation, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createSharedDamageSystemApi() {
  'use strict';

  function getCampaignEnemyDamageTakenMultiplier(enemy, options = {}) {
    if (enemy?.mirrorExactCopy) return 1;
    const eliteFactor = enemy?.elite ? 0.95 : 1;
    const completedLoops = Math.max(0, Math.floor(Number(options.loopNumber || 1)) - 1);
    const reductionPerLoop = Math.max(0, Number(options.enemyLoopDamageReduction || 0));
    return eliteFactor * (1 - Math.min(0.95, completedLoops * reductionPerLoop));
  }

  function getCampaignTotalStatusStacks(entity) {
    return Object.values(entity?.statuses || {}).reduce((total, status) => (
      total + Math.max(0, Number(status?.stacks || 0))
    ), 0);
  }

  // Mooggy's Zoomies is otherwise a pure movement buff. While it is up the
  // player also deals +5% damage, so the window is worth entering a fight in
  // rather than only worth running with.
  const ZOOMIES_DAMAGE_MULTIPLIER = 1.05;

  function getCampaignZoomiesDamageMultiplier(active) {
    return active ? ZOOMIES_DAMAGE_MULTIPLIER : 1;
  }

  function scaleCampaignDamage(options = {}) {
    const enemy = options.enemy || {};
    const stats = options.itemStats || {};
    const rawDamage = Math.max(0, Number(options.damage || 0));
    const defenseMultiplier = Math.max(1, Number(enemy.defenseMultiplier || 1));
    const flatReduction = Math.max(0, Number(enemy.flatDamageReduction || 0));
    const damageTakenMultiplier = getCampaignEnemyDamageTakenMultiplier(enemy, options);
    if (options.raw) {
      return Math.max(0, Math.round(rawDamage * Math.max(0, Number(stats.globalDamageMultiplier || 1)) * damageTakenMultiplier / defenseMultiplier - flatReduction));
    }
    const bossMultiplier = options.isBoss ? Math.max(0, Number(stats.kronosBossDamageMultiplier || 1)) : 1;
    const bleedMultiplier = options.applyBleedBonus !== false && options.hasBleed
      ? Math.max(1, Number(stats.bleedDamageMultiplier || 1)) : 1;
    const factorOfElementsMultiplier = 1
      + getCampaignTotalStatusStacks(enemy)
        * Math.max(0, Number(stats.factorOfElementsDamagePerStatusStack || 0));
    const powered = (rawDamage + Math.max(0, Number(options.attackPower || 0)))
      * Math.max(0, Number(options.attackerDamageMultiplier || 1))
      * Math.max(0, Number(options.poisonDamageMultiplier || 1))
      * Math.max(0, Number(stats.globalDamageMultiplier || 1))
      * Math.max(0, Number(stats.levelEdgeDamageMultiplier || 1))
      * Math.max(0, Number(stats.kronosDamageMultiplier || 1))
      * bossMultiplier
      * Math.max(0, Number(options.bountyWeaknessMultiplier || 1))
      * Math.max(0, Number(options.zoomiesDamageMultiplier || 1))
      * (options.glassCannon ? 1.25 : 1)
      * bleedMultiplier
      * factorOfElementsMultiplier;
    return Math.max(0, Math.round(powered * damageTakenMultiplier / defenseMultiplier - flatReduction));
  }

  // Hit-time modifiers run after base scaling, in campaign order. God mode
  // belongs to each move's authored damage; there is no second global bonus.
  function resolveCampaignEnemyHitDamage(options = {}) {
    let damage = Math.max(0, Number(options.scaledDamage || 0));
    const stats = options.itemStats || {};
    const enemy = options.enemy || {};
    if (options.lightning && Number(options.copperPennyStacks || 0) > 0) {
      damage = Math.max(1, Math.round(damage * (1 + Number(options.copperPennyStacks) * 0.2)));
    }
    if (options.graveZoneActive) damage = Math.max(1, Math.round(damage * Math.max(1, Number(enemy.graveZoneDamageTakenMultiplier || 1))));
    if (Number(stats.coldDamageTakenMultiplier || 1) > 1 && options.hasSlow) {
      damage = Math.max(1, Math.round(damage * Number(stats.coldDamageTakenMultiplier)));
    }
    if (options.sandboxMultiplier != null) damage = Math.max(1, Math.round(damage * Number(options.sandboxMultiplier)));
    if (options.crit?.isCrit) damage = Math.round(damage * options.crit.critMultiplier);
    if (enemy.type === 'rival' || enemy.type === 'god') damage = Math.max(1, Math.round(damage * 0.95));
    return damage;
  }

  function resolveCampaignEnemyKnockback(options = {}) {
    return Number(options.knockback || 0) * Number(options.levelMultiplier || 1)
      * Number(options.itemMultiplier || 1) / (1 + Math.max(0, Number(options.ccLevel || 0)))
      * (options.fullyAbsorbed ? 0.35 : 1);
  }

  function resolveCampaignEnemyImpactStun(options = {}) {
    const resistance = Math.max(0, Number(options.stunResistance || 0)) + Math.max(0, Number(options.ccLevel || 0));
    const thresholdMultiplier = 1 + resistance * 0.35;
    const threshold = 6600 * thresholdMultiplier;
    const heavyHit = Number(options.maxHealth || 0) > 0
      && Number(options.damage || 0) >= Number(options.maxHealth) * 0.5 * thresholdMultiplier;
    const heavyKnockback = Number(options.knockback || 0) >= threshold;
    if ((!heavyHit && !heavyKnockback) || Number(options.currentTime || 0) < Number(options.immuneUntil || 0)) return null;
    const excess = Math.max(0, Math.min(1, (Number(options.knockback || 0) - threshold) / threshold));
    const seconds = Math.max(heavyHit ? 0.62 : 0, heavyKnockback ? 0.46 + excess * 0.18 : 0)
      * Math.max(0.28, 1 - resistance * 0.28) * (options.boss ? 0.65 : 1);
    return { seconds, immuneUntil: Number(options.currentTime || 0) + 0.35 };
  }

  return {
    ZOOMIES_DAMAGE_MULTIPLIER,
    getCampaignEnemyDamageTakenMultiplier,
    getCampaignTotalStatusStacks,
    getCampaignZoomiesDamageMultiplier,
    scaleCampaignDamage,
    resolveCampaignEnemyHitDamage,
    resolveCampaignEnemyKnockback,
    resolveCampaignEnemyImpactStun,
  };
});
