const fs = require('node:fs');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { GameState } = require('../../js/simulation/GameState');
const { RandomService } = require('../../js/simulation/RandomService');
const { createNetworkFloorState } = require('../../js/multiplayer/LocalMultiplayerSession');
const shared = Object.assign({}, ...['SharedStatusSystem', 'SharedDamageSystem', 'SharedHitResolutionSystem',
  'SharedProgressionSystem', 'SharedEventItemSystem', 'SharedPlayerDamageSystem', 'SharedEliteSystem', 'SharedProjectileSystem']
  .map(name => require(`../../js/simulation/${name}`)));
const read = file => fs.readFileSync(require.resolve(`../../js/${file}`), 'utf8');
const combat = read('game/combat.js');
const world = read('game/world.js');
function declaration(source, name) {
  const start = source.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`Missing function ${name}`);
  const body = source.indexOf(') {', start) + 2;
  let depth = 0;
  for (let index = body; index < source.length; index++) {
    if (source[index] === '{') depth++;
    if (source[index] === '}' && --depth === 0) return source.slice(start, index + 1);
  }
  throw new Error(`Unclosed function ${name}`);
}
const authorityPath = require.resolve('../../js/simulation/NetworkCombatSystem');
const authorityModule = { exports: {} };
vm.runInNewContext(fs.readFileSync(authorityPath, 'utf8').replace('    STAIRS_DWELL_TICKS,', `
    updateAuthorityStatuses, applyAuthorityStatus, applyFireStatus, applyPoisonStatus,
    applyAuthorityOnHitStatusProcs, damageEnemy, damagePlayer, defeatEnemy,
    applyAuthorityCombatStatus, applyAuthorityAreaStatus, triggerAuthorityStatusReactions, spreadAuthorityStatusCocktail,
    resolveInventoryCommand, resolvePlayerAbility, updateProjectiles, createPlayerProjectile, createAuthorityMirrorProjectile,
    setTestRandom: (state, random) => combatRandomByState.set(state, random),
    STAIRS_DWELL_TICKS,`), { module: authorityModule, require: createRequire(authorityPath) });
const authority = authorityModule.exports;

function harness(key, options = {}) {
  const state = new GameState({ matchSeed: 'status-outcomes', status: 'running',
    floorState: createNetworkFloorState({ matchSeed: 'status-outcomes', floorSeed: 'status-outcomes' }) });
  state.tick = 100; state.elapsedSeconds = 5; state.floorNumber = options.floor || 1;
  state.runLoopIndex = options.loop || 0;
  state.floorsEntered = options.depth || 1;
  state.matchRules.difficulty = { enemyBleedDamageMultiplier: 1, enemyLoopDamageReduction: 0.1 };
  state.matchRules.challengeModifiers = options.challenges || {};
  const player = state.players.p1 = { id: 'p1', roomId: state.floorState.currentRoomId, x: 200, y: 350,
    characterKey: 'princess', hp: 50, maxHp: 100, level: 1, attackPower: 0, damageMultiplier: 1,
    items: {}, barrier: 0, statuses: {}, ...options.player,
    itemStats: { critChance: 0, globalDamageMultiplier: 1, healingMultiplier: 1, ...options.stats } };
  const enemy = state.enemies.e1 = { id: 'e1', roomId: player.roomId, type: 'hunter', x: 500, y: 350,
    radius: 14, health: 10000, maxHealth: 10000, barrier: 0, vx: 0, vy: 0, ...options.enemy, statuses: {
      [key]: { stacks: 2, duration: 5, tick: 0, ownerId: player.id }, ...options.statuses,
    } };
  const localEnemy = { ...structuredClone(enemy), hp: enemy.health, max: enemy.maxHealth, r: enemy.radius,
    inv: enemy.invulnerableUntilTick > state.tick ? 1 : 0,
    graveZoneVulnerableUntil: enemy.graveZoneVulnerableUntilTick > state.tick ? 10 : 0 };
  const random = new RandomService({ matchSeed: state.matchSeed }); random.next = () => options.roll ?? 0.9;
  authority.setTestRandom(state, random);
  const particles = [], events = [];
  const Neo = {
    player: { ...structuredClone(player), character: player.characterKey, overhealBarrier: player.barrier },
    enemies: [localEnemy], gameElapsedTime: 5, simulationTick: 100, floor: state.floorNumber, MAX_FLOOR: 10,
    STATUS_STYLES: Object.fromEntries(shared.STATUS_EFFECT_KEYS.map(key => [key, { color: '#fff', textColor: '#fff' }])),
    STATUS_KEYS: shared.STATUS_EFFECT_KEYS, BOSS_TYPES: new Set(['god']),
    getItemStats: () => player.itemStats, getItemCount: key => player.items[key] || 0,
    getCharacterDef: () => ({ damageMultiplier: player.damageMultiplier }),
    getDifficultyDef: () => state.matchRules.difficulty, getProgressionDepth: () => state.floorsEntered,
    getStatusStacks: shared.getCampaignStatusStacks, ensureStatuses: shared.ensureCampaignStatuses,
    getStatusState: (entity, key) => shared.ensureCampaignStatuses(entity)[key],
    getPoisonDamageMultiplier: entity => shared.getCampaignPoisonDamageMultiplier(entity.statuses?.poison?.stacks || 0),
    isChallengeActive: key => !!options.challenges?.[key], isBossType: type => type === 'god',
    nextRandom: () => options.roll ?? 0.9, rand: () => 0, clamp: (x, min, max) => Math.max(min, Math.min(max, x)),
    spawnDamagePopup() {}, spawnHealPopup() {}, spawnParticle: particle => particles.push(particle),
    ringBurst() {}, forEachEnemyNearCircle() {},
  };
  const context = vm.createContext({ Neo, window: {}, performance: { now: () => 5000 }, NeoNyke: { simulation: shared } });
  vm.runInContext(combat, context);
  vm.runInContext(`getCurrentLoopNumber = () => ${state.runLoopIndex + 1}; spawnBleedSpray = () => {}; onEnemyDie = enemy => { enemy.dead = true; };`, context);
  const gameState = read('core/game-state.js');
  vm.runInContext(declaration(gameState, 'getPlayerHealingMultiplier') + '\n' + declaration(gameState, 'scalePlayerHealing')
    + '\nNeo.scalePlayerHealing = scalePlayerHealing;\n' + declaration(read('game/player.js'), 'applyPlayerHealing')
    + '\nNeo.applyPlayerHealing = applyPlayerHealing;', context);
  const local = (source, bindings = {}) => { Object.assign(context, bindings); return vm.runInContext(source, context); };
  const emit = (eventType, data) => events.push({ eventType, data });
  function tick(delta = 0.05) {
    local('updateEnemyStatuses(target, dt)', { target: localEnemy, dt: delta });
    authority.updateAuthorityStatuses(state, delta, emit);
    state.tick++; Neo.simulationTick = state.tick;
  }
  return { state, player, enemy, localEnemy, Neo, local, tick, events, particles, emit, random };
}


module.exports = { harness, authority, shared, declaration, read, combat, world };
