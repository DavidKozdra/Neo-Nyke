(function initializeSharedProgressionSystem(root, factory) {
  const bodies = typeof module !== 'undefined' && module.exports ? require('./SharedEnemyBodySystem') : root.NeoNyke?.simulation;
  const api = factory(bodies);
  const namespace = root.NeoNyke = root.NeoNyke || {};
  namespace.simulation = namespace.simulation || {};
  Object.assign(namespace.simulation, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createSharedProgressionApi(bodies) {
  'use strict';

  const KNOCKBACK_BONUS_PER_LEVEL = 0.02;
  const EXPERIENCE_STAT_PRESSURE_RANGE = 0.52;
  const EXPERIENCE_DIFFICULTY_BONUS = 0.16;
  const EXPERIENCE_TIME_STEP_SECONDS = 300;
  const EXPERIENCE_TIME_STEP_BONUS = 0.05;

  function grantCampaignFloorCharacterBonus(player, floorsEntered) {
    if ((player?.characterKey || player?.character) !== 'turtle_boy'
      || Number(floorsEntered) <= 1 || Number(floorsEntered) % 3 !== 0) return false;
    player.turtleLaserSteps = Number(player.turtleLaserSteps || 0) + 1;
    return true;
  }

  function getCampaignEnemyProgressionLevel(enemy, options = {}) {
    if (enemy?.bossRushBoss) return Math.max(1, Math.floor(Number(enemy.level) || 1));
    return Math.max(1, Number(enemy?.level || 0), Number(enemy?.rivalData?.level || 0),
      Number(options.playerLevel || 0), Number(options.progressionDepth || 0),
      Number(options.floorsEntered || 0), Number(options.floor || 0));
  }

  function resolveCampaignExperienceGain(baseAmount, options = {}) {
    const difficulty = options.difficulty || {};
    const statMultiplier = Number(difficulty.statMultiplier || 1);
    const statPressure = Math.min(1, Math.max(
      0,
      (statMultiplier - 1) / EXPERIENCE_STAT_PRESSURE_RANGE,
    ));
    const difficultyMultiplier = 1 + statPressure * EXPERIENCE_DIFFICULTY_BONUS;
    const elapsedSeconds = Math.max(0, Number(options.elapsedSeconds) || 0);
    const timeMultiplier = 1
      + Math.floor(elapsedSeconds / EXPERIENCE_TIME_STEP_SECONDS) * EXPERIENCE_TIME_STEP_BONUS;
    const xpGainMultiplier = Math.max(0, Number(options.xpGainMultiplier || 1));
    const scaledAmount = Number(baseAmount || 0)
      * difficultyMultiplier
      * timeMultiplier
      * xpGainMultiplier;
    return Math.max(1, Math.round(scaledAmount));
  }

  function getEntityLevelKnockbackMultiplier(entityOrLevel) {
    const rawLevel = typeof entityOrLevel === 'object' && entityOrLevel !== null
      ? entityOrLevel.level ?? entityOrLevel.rivalData?.level
      : entityOrLevel;
    const level = Math.max(1, Math.floor(Number(rawLevel) || 1));
    return 1 + (level - 1) * KNOCKBACK_BONUS_PER_LEVEL;
  }

  const DEFAULT_LEVEL_MILESTONES = Object.freeze({
    7:  Object.freeze({ moveCharge: 'dash', stat: Object.freeze({ maxHp: 10, attackPower: 2 }), label: '+1 MOBILITY CHARGE' }),
    14: Object.freeze({ stat: Object.freeze({ maxHp: 20, attackPower: 3, attackSpeed: 0.03 }), moveSpeed: 0.03, label: 'STAT SURGE' }),
    21: Object.freeze({ moveCharge: 'laser', stat: Object.freeze({ maxHp: 14, attackPower: 3 }), label: '+1 LASER CHARGE' }),
    28: Object.freeze({ stat: Object.freeze({ maxHp: 30, attackPower: 5, attackSpeed: 0.04 }), moveSpeed: 0.04, label: 'MAJOR STAT SURGE' }),
  });
  const CHARACTER_LEVEL_MILESTONES = Object.freeze({
    princess: Object.freeze({
      7: Object.freeze({ moveCharge: Object.freeze({ slot: 'dash', moveKey: 'flying_unhitable' }), stat: Object.freeze({ maxHp: 10, attackPower: 2 }), label: 'FLYING +1 CHARGE' }),
      21: Object.freeze({ moveCharge: Object.freeze({ slot: 'laser', moveKey: 'love_beam' }), stat: Object.freeze({ maxHp: 14, attackPower: 3 }), label: 'PETAL BEAM +1 CHARGE' }),
    }),
    thorn_knight: Object.freeze({
      7: Object.freeze({ moveCharge: 'dash', stat: Object.freeze({ maxHp: 10, attackPower: 2 }), label: 'DASH +1 CHARGE' }),
      21: Object.freeze({ moveCharge: Object.freeze({ slot: 'laser', moveKey: 'blood_beam' }), stat: Object.freeze({ maxHp: 14, attackPower: 3 }), label: 'BLOOD BEAM +1 CHARGE' }),
    }),
    metao: Object.freeze({
      7: Object.freeze({ moveCharge: Object.freeze({ slot: 'dash', moveKey: 'warp' }), stat: Object.freeze({ maxHp: 10, attackPower: 2 }), label: 'WARP +1 CHARGE' }),
      21: Object.freeze({ moveCharge: Object.freeze({ slot: 'laser', moveKey: 'power_disks' }), stat: Object.freeze({ maxHp: 14, attackPower: 3 }), label: 'POWER DISKS +1 CHARGE' }),
    }),
    gelleh: Object.freeze({
      7: Object.freeze({ moveCharge: Object.freeze({ slot: 'dash', moveKey: 'zip_lightning' }), stat: Object.freeze({ maxHp: 10, attackPower: 2 }), label: 'ZIP LIGHTNING +1 CHARGE' }),
      21: Object.freeze({ moveCharge: Object.freeze({ slot: 'laser', moveKey: 'blade_justice' }), stat: Object.freeze({ maxHp: 14, attackPower: 3 }), label: 'BLADE JUSTICE +1 CHARGE' }),
    }),
    mooggy: Object.freeze({
      7: Object.freeze({ moveCharge: Object.freeze({ slot: 'dash', moveKey: 'mooggy_zoomies' }), stat: Object.freeze({ maxHp: 10, attackPower: 2 }), label: 'ZOOMIES +1 CHARGE' }),
      21: Object.freeze({ moveCharge: Object.freeze({ slot: 'laser', moveKey: 'nail_shot' }), stat: Object.freeze({ maxHp: 14, attackPower: 3 }), label: 'NAIL SHOT +1 CHARGE' }),
    }),
  });
  const LEVEL_MILESTONE_LEVELS = Object.freeze(Object.keys(DEFAULT_LEVEL_MILESTONES).map(Number).sort((a, b) => a - b));

  function getArtificerLevelGains(stacks = 0) {
    const active = Math.max(0, Number(stacks) || 0) > 0;
    return { maxHp: active ? 16 : 15, attackPower: active ? 4 : 3, attackSpeed: active ? 0.02 : 0.01 };
  }

  function getLevelMilestone(level, characterKey) {
    if (bodies.getPlayableEnemyBodyDefinition(characterKey)) return null;
    const numericLevel = Math.floor(Number(level) || 0);
    return CHARACTER_LEVEL_MILESTONES[characterKey]?.[numericLevel]
      || DEFAULT_LEVEL_MILESTONES[numericLevel]
      || null;
  }

  function milestoneChargesMove(milestone, slot, moveKey) {
    const target = milestone?.moveCharge;
    if (!target) return false;
    if (typeof target === 'string') return target === slot;
    return (!target.slot || target.slot === slot) && (!target.moveKey || target.moveKey === moveKey);
  }

  function getMilestoneChargeBonus(slot, moveKey, characterKey, level) {
    return LEVEL_MILESTONE_LEVELS.reduce((bonus, milestoneLevel) => {
      if (Number(level || 1) < milestoneLevel) return bonus;
      return bonus + (milestoneChargesMove(getLevelMilestone(milestoneLevel, characterKey), slot, moveKey) ? 1 : 0);
    }, 0);
  }

  function resolveCampaignMoveChargeCapacity(options = {}) {
    // Extra Battery stores an absolute base capacity. Milestone and story
    // rewards are additive, including when the move has never been cast.
    const base = Math.max(1, Number(options.baseCharges || 1), Number(options.overrideCharges || 0));
    const milestoneBonus = getMilestoneChargeBonus(options.slot, options.moveKey, options.characterKey, options.level);
    const storyBonus = options.slot === 'dash' && options.storyBaneInsignia ? 1 : 0;
    return base + milestoneBonus + storyBonus;
  }

  function getLevelMoveSpeedBonus(characterKey, level) {
    return LEVEL_MILESTONE_LEVELS.reduce((bonus, milestoneLevel) => (
      Number(level || 1) < milestoneLevel
        ? bonus
        : bonus + Number(getLevelMilestone(milestoneLevel, characterKey)?.moveSpeed || 0)
    ), 0);
  }

  function applyCampaignLevelUp(player, options = {}) {
    if (!player) return null;
    player.level = Math.max(1, Math.floor(Number(player.level || 1))) + 1;
    player.xpToNext = Math.max(1, Math.round(Number(player.xpToNext || 20) * 1.22));
    if (bodies.getPlayableEnemyBodyDefinition(player.characterKey || player.character)) {
      const previousMax = player.maxHp;
      bodies.syncPlayableEnemyBody(player, player.enemyBodyContext || {});
      return { level: player.level, maxHpGain: player.maxHp - previousMax,
        gains: { maxHp: 0, attackPower: 0, attackSpeed: 0 }, milestone: null, levelBonusMultiplier: 1 };
    }
    const artificerStacks = Math.max(0, Number(options.artificerStacks ?? player.items?.artificer_charger) || 0);
    const gains = getArtificerLevelGains(artificerStacks);
    const milestone = getLevelMilestone(player.level, player.character || player.characterKey);
    const stat = milestone?.stat || {};
    const levelBonusMultiplier = Math.max(1, Number(options.levelBonusMultiplier
      ?? (Number(player.items?.dino_tooth || 0) > 0 ? 2 : 1)) || 1);
    const maxHpGain = (gains.maxHp + Number(stat.maxHp || 0)) * levelBonusMultiplier;
    player.maxHp = Math.max(1, Number(player.maxHp || 100)) + maxHpGain;
    player.hp = Math.min(player.maxHp, Number(player.hp || 0) + maxHpGain);
    player.attackPower = Number(player.attackPower || 0) + (gains.attackPower + Number(stat.attackPower || 0)) * levelBonusMultiplier;
    player.attackSpeed = Number(player.attackSpeed || 1) + (gains.attackSpeed + Number(stat.attackSpeed || 0)) * levelBonusMultiplier;
    return { level: player.level, maxHpGain, gains, milestone, levelBonusMultiplier };
  }

  return {
    grantCampaignFloorCharacterBonus,
    getCampaignEnemyProgressionLevel,
    KNOCKBACK_BONUS_PER_LEVEL,
    DEFAULT_LEVEL_MILESTONES,
    CHARACTER_LEVEL_MILESTONES,
    LEVEL_MILESTONE_LEVELS,
    getArtificerLevelGains,
    getLevelMilestone,
    getMilestoneChargeBonus,
    resolveCampaignMoveChargeCapacity,
    getLevelMoveSpeedBonus,
    getEntityLevelKnockbackMultiplier,
    resolveCampaignExperienceGain,
    applyCampaignLevelUp,
  };
});
