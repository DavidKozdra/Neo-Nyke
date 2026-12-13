#!/usr/bin/env node
'use strict';

// Pipeline profiler for the actual multiplayer authority/client protocol. It
// answers "what is slow?" rather than merely reporting that a synthetic swarm
// completed: each simulated tick is attributed to input serialization, inbound
// delivery, authoritative simulation, and outbound snapshot/client delivery.

const { performance } = require('node:perf_hooks');
const { CONTINUOUS_BEAM_MOVES } = require('../js/simulation/SharedMoveContent');
const { readMoveChargeState } = require('../js/simulation/NetworkCombatSystem');
const { syncCampaignItemStats } = require('../js/simulation/SharedItemEffectSystem');
const {
  VirtualNetworkClock,
  LocalLoopbackNetwork,
  LocalLoopbackTransport,
} = require('../js/multiplayer/LocalLoopbackTransport');
const {
  LocalMultiplayerAuthority,
  LocalMultiplayerClient,
} = require('../js/multiplayer/LocalMultiplayerSession');

function option(name, fallback, minimum, maximum) {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = Math.trunc(Number(process.argv[index + 1]));
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`--${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function percentile(values, ratio) {
  if (!values.length) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * ratio))];
}

function summarize(values) {
  const total = values.reduce((sum, value) => sum + value, 0);
  return {
    count: values.length,
    meanMs: Number((total / Math.max(1, values.length)).toFixed(3)),
    p50Ms: Number(percentile(values, 0.5).toFixed(3)),
    p95Ms: Number(percentile(values, 0.95).toFixed(3)),
    p99Ms: Number(percentile(values, 0.99).toFixed(3)),
    maxMs: Number((values.length ? Math.max(...values) : 0).toFixed(3)),
  };
}

function makeTransport(network, id) {
  return new LocalLoopbackTransport({
    network,
    identity: { provider: 'guest', id, displayName: id },
  });
}

async function createRoom(index, players, networkOptions = {}) {
  const roomCode = `PROFILE${index.toString(36).toUpperCase()}`;
  const clock = new VirtualNetworkClock();
  const network = new LocalLoopbackNetwork({
    clock,
    latencyMs: 55,
    jitterMs: 20,
    unreliablePacketLoss: 0.03,
    duplicateMessageRate: 0.01,
    bytesPerSecond: 125_000,
    seed: `profile-${index}`,
    ...networkOptions,
  });
  const authority = new LocalMultiplayerAuthority({
    transport: makeTransport(network, `${roomCode}-authority`),
    sessionId: roomCode,
    matchSeed: `profile-seed-${index}`,
    minPlayers: players,
    maxPlayers: players,
  });
  const clients = Array.from({ length: players }, (_unused, playerIndex) => new LocalMultiplayerClient({
    transport: makeTransport(network, `${roomCode}-player-${playerIndex}`),
  }));
  const admissionStartedAt = performance.now();
  await authority.start();
  await Promise.all(clients.map(client => client.connect(roomCode)));
  clock.runAll();
  clients.forEach(client => client.sendReady(true));
  clock.runAll();
  if (authority.simulation.state.status !== 'running') throw new Error(`${roomCode} did not start`);
  return {
    roomCode, clock, network, authority, clients,
    admissionMs: performance.now() - admissionStartedAt,
    authoritySamples: [],
  };
}

function prepareCombatWorkload(room) {
  // Use live campaign enemy records and attack commands. High health keeps the
  // same crowded fight active throughout the sample instead of measuring an
  // empty room after the first volley. This is synthetic load, not difficulty
  // balancing or a replacement for a browser/Worker soak.
  room.authority.step(1);
  room.clock.runAll();
  const state = room.authority.simulation.state;
  const templates = Object.values(state.enemies).filter(enemy => !enemy.dead);
  if (!templates.length) throw new Error('Combat profiler requires a live campaign encounter');
  const roomId = Object.values(state.players)[0].roomId;
  const encounter = state.floorState.encounters[roomId];
  state.enemies = {};
  for (let index = 0; index < 24; index += 1) {
    const enemy = structuredClone(templates[index % templates.length]);
    const angle = index * Math.PI * 2 / 24;
    Object.assign(enemy, {
      id: `profile-enemy-${index}`, roomId,
      x: 450 + Math.cos(angle) * 230, y: 350 + Math.sin(angle) * 220,
      health: 1_000_000, maxHealth: 1_000_000,
    });
    state.enemies[enemy.id] = enemy;
  }
  encounter.enemyIds = Object.keys(state.enemies);
  Object.values(state.players).forEach(player => {
    player.ownedWeapons.magenta_p90 = true;
    player.equippedWeapon = 'magenta_p90';
    player.invulnerableUntilTick = 1_000_000;
  });
  room.combat = { attacks: 0, peakEnemies: 0, peakProjectiles: 0 };
  const emit = room.authority._queueGameplayEvent.bind(room.authority);
  room.authority._queueGameplayEvent = (eventType, data) => {
    if (eventType === 'PLAYER_ATTACKED') room.combat.attacks += 1;
    return emit(eventType, data);
  };
}

function prepareBeamWorkload(room, offset = 0) {
  prepareCombatWorkload(room);
  Object.values(room.authority.simulation.state.players).forEach((player, index) => {
    const moveKey = CONTINUOUS_BEAM_MOVES[(offset + index) % CONTINUOUS_BEAM_MOVES.length];
    player.equippedMoves.laser = moveKey;
    player.ownedMoves[moveKey] = true;
    player.moveStackOverrides = { [moveKey]: 2 };
    player.anvilUpgrades = { move: { [moveKey]: { damage: 3, duration: 3, cooldown: 3 } } };
  });
  Object.assign(room.combat, { beams: true, beamCasts: 0, beamHits: 0, peakChannels: 0 });
  const emit = room.authority._queueGameplayEvent.bind(room.authority);
  room.authority._queueGameplayEvent = (eventType, data) => {
    if (eventType === 'PLAYER_ABILITY_USED' && data.mode === 'beam') room.combat.beamCasts++;
    if (eventType === 'ENEMY_HIT' && CONTINUOUS_BEAM_MOVES.includes(data.attackKind)) room.combat.beamHits++;
    return emit(eventType, data);
  };
  room.authority.sendFullCorrection();
  room.clock.runAll();
}

function prepareZoneWorkload(room) {
  prepareCombatWorkload(room);
  const state = room.authority.simulation.state;
  Object.values(state.players).forEach(player => {
    player.equippedMoves.smash = 'healing_zone';
    player.ownedMoves.healing_zone = true;
    // Keep the four fields overlapping, and healing active throughout the
    // sample. These health/position fixtures are not campaign balance.
    Object.assign(player, { x: 450, y: 350, hp: 5000, maxHp: 10000 });
  });
  Object.values(state.enemies).forEach((enemy, index) => {
    const angle = index * Math.PI * 2 / 24;
    enemy.x = 450 + Math.cos(angle) * 100;
    enemy.y = 350 + Math.sin(angle) * 100;
  });
  Object.assign(room.combat, { zones: true, zoneCasts: 0, zoneHits: 0, zoneHeals: 0, peakZones: 0 });
  const emit = room.authority._queueGameplayEvent.bind(room.authority);
  room.authority._queueGameplayEvent = (eventType, data) => {
    if (eventType === 'PLAYER_ABILITY_USED' && data.abilityId === 'healing_zone') room.combat.zoneCasts++;
    if (eventType === 'ENEMY_HIT' && data.attackKind === 'healing_zone') room.combat.zoneHits++;
    if (eventType === 'PLAYER_HEALED' && data.source === 'healing_zone') room.combat.zoneHeals++;
    return emit(eventType, data);
  };
  room.authority.sendFullCorrection();
  room.clock.runAll();
}

function prepareStatusWorkload(room) {
  prepareCombatWorkload(room);
  const state = room.authority.simulation.state;
  const players = Object.values(state.players);
  players.forEach((player, index) => {
    player.items = { procy_pickle: 12, snake_knife: 6, hemes_scarf: 2, copper_penny: 2, weapon_fatigue: 4 };
    player.ownedWeapons.metao_fire_staff = true;
    player.equippedWeapon = index % 2 ? '' : 'metao_fire_staff';
    player.equippedMoves.melee = 'smite';
    player.ownedMoves.smite = true;
    Object.assign(player, { x: 450, y: 350, hp: 5000, maxHp: 10000 });
  });
  syncCampaignItemStats(state);
  Object.values(state.enemies).forEach((enemy, index) => {
    const angle = index * Math.PI * 2 / 24;
    // HP deliberately exceeds the max-HP damage basis so percentage DoTs do
    // not empty the room halfway through this sustained stress measurement.
    Object.assign(enemy, { x: 450 + Math.cos(angle) * 65, y: 350 + Math.sin(angle) * 65,
      health: 1_000_000_000, maxHealth: 1_000_000, stunnedUntilTick: 1_000_000 });
    enemy.statuses = { dark_drain: { stacks: 2, duration: 60, tick: 0, ownerId: players[index % players.length].id } };
  });
  Object.assign(room.combat, { statuses: true, reactions: 0, spreads: 0, statusHits: 0 });
  const emit = room.authority._queueGameplayEvent.bind(room.authority);
  room.authority._queueGameplayEvent = (eventType, data) => {
    if (eventType === 'ENEMY_HIT' && data.reaction) room.combat.reactions++;
    if (eventType === 'STATUS_REACTION' && data.kind === 'spread') room.combat.spreads++;
    if (eventType === 'ENEMY_HIT' && data.statusTick) room.combat.statusHits++;
    return emit(eventType, data);
  };
  room.authority.sendFullCorrection();
  room.clock.runAll();
}

function sendRoomInputs(room, tick) {
  room.clients.forEach((client, playerIndex) => {
    const angle = ((tick * 0.15) + playerIndex * (Math.PI / 2)) % (Math.PI * 2);
    client.sendInput({ moveX: room.combat?.zones || room.combat?.statuses ? 0 : Math.cos(angle), moveY: room.combat?.zones || room.combat?.statuses ? 0 : Math.sin(angle),
      aimDirection: angle, buttons: room.combat?.zones ? 2 : room.combat?.beams ? 1 : 0 });
    if (!room.combat || tick % 6 !== 0) return;
    if (room.combat.zones) {
      const player = client.state?.players?.[client.playerId];
      if (player && !player.moveCharge && readMoveChargeState(player, 'healing_zone').charges > 0) client.sendAbility('healing_zone', angle);
    } else if (room.combat.beams) {
      const player = client.state?.players?.[client.playerId];
      const moveKey = player?.equippedMoves?.laser;
      if (moveKey && !player.beamChannel && readMoveChargeState(player, moveKey).charges > 0) client.sendAbility(moveKey, angle);
    } else client.sendAction('ATTACK', angle);
  });
}

function exercisedCombat(room) {
  return room.combat.peakEnemies >= 24 && (room.combat.statuses
    ? room.combat.attacks > 0 && room.combat.reactions > 0 && room.combat.spreads > 0 && room.combat.statusHits > 0
    : room.combat.zones
    ? room.combat.zoneCasts > 0 && room.combat.zoneHits > 0 && room.combat.zoneHeals > 0 && room.combat.peakZones >= 4
    : room.combat.beams
    ? room.combat.beamCasts > 0 && room.combat.beamHits > 0 && room.combat.peakChannels > 0
    : room.combat.attacks > 0 && room.combat.peakProjectiles > 0);
}

function phaseDuration(samples, name, operation) {
  const startedAt = performance.now();
  operation();
  const elapsed = performance.now() - startedAt;
  samples[name].push(elapsed);
  return elapsed;
}

function driveTick(room, tick, samples) {
  phaseDuration(samples, 'input', () => sendRoomInputs(room, tick));
  phaseDuration(samples, 'inboundDelivery', () => room.clock.runAll());
  const authorityStartedAt = performance.now();
  room.authority.step(1);
  const authorityMs = performance.now() - authorityStartedAt;
  samples.authority.push(authorityMs);
  room.authoritySamples.push(authorityMs);
  if (room.combat) {
    room.combat.peakEnemies = Math.max(room.combat.peakEnemies, Object.keys(room.authority.simulation.state.enemies).length);
    room.combat.peakProjectiles = Math.max(room.combat.peakProjectiles, Object.keys(room.authority.simulation.state.projectiles).length);
    if (room.combat.beams) room.combat.peakChannels = Math.max(room.combat.peakChannels,
      Object.values(room.authority.simulation.state.players).filter(player => player.beamChannel).length);
    if (room.combat.zones) room.combat.peakZones = Math.max(room.combat.peakZones,
      Object.values(room.authority.simulation.state.abilityEntities).filter(entity => entity.kind === 'healing_zone').length);
  }
  phaseDuration(samples, 'outboundDelivery', () => room.clock.runAll());
}

function verifyRoom(room, expectedTick) {
  room.authority.sendFullCorrection();
  room.clock.runAll();
  const authoritativePlayers = room.authority.simulation.state.snapshot().players;
  const invalid = room.clients.find(client => client.status !== 'running'
    || client.state?.tick !== expectedTick
    || JSON.stringify(client.state?.players) !== JSON.stringify(authoritativePlayers));
  if (invalid) throw new Error(`${room.roomCode} diverged for ${invalid.playerId || 'unidentified client'}`);
}

async function main() {
  const rooms = option('rooms', 25, 1, 100);
  const players = option('players', 4, 1, 4);
  const ticks = option('ticks', 180, 20, 10_000);
  const enforce = process.argv.includes('--enforce');
  const beams = process.argv.includes('--beams');
  const zones = process.argv.includes('--zones');
  const statuses = process.argv.includes('--statuses');
  const combat = process.argv.includes('--combat') || beams || zones || statuses;
  const beforeMemory = process.memoryUsage();
  const startedAt = performance.now();
  const instances = await Promise.all(Array.from({ length: rooms }, (_unused, index) => createRoom(index, players)));
  if (statuses) instances.forEach(prepareStatusWorkload);
  else if (zones) instances.forEach(prepareZoneWorkload);
  else if (beams) instances.forEach((room, index) => prepareBeamWorkload(room, index * players));
  else if (combat) instances.forEach(prepareCombatWorkload);
  const admissionMs = performance.now() - startedAt;
  const samples = { input: [], inboundDelivery: [], authority: [], outboundDelivery: [] };
  for (let tick = 0; tick < ticks; tick += 1) instances.forEach(room => driveTick(room, tick, samples));
  instances.forEach(room => verifyRoom(room, ticks + (combat ? 1 : 0)));
  const afterMemory = process.memoryUsage();
  const network = instances.reduce((total, room) => {
    const metrics = room.network.getMetrics();
    total.sent += metrics.sent;
    total.delivered += metrics.delivered;
    total.dropped += metrics.dropped;
    total.superseded += metrics.superseded;
    total.bytes += metrics.bytes;
    return total;
  }, { sent: 0, delivered: 0, dropped: 0, superseded: 0, bytes: 0 });
  const recovery = instances.reduce((total, room) => {
    total.snapshotAcks += room.authority.metrics.snapshotAcks;
    total.snapshotResyncs += room.authority.metrics.snapshotResyncs;
    total.snapshotBytes += room.authority.metrics.snapshotBytes;
    total.maxSnapshotBytes = Math.max(total.maxSnapshotBytes, room.authority.metrics.maxSnapshotBytes);
    total.degradedSnapshotSkips += room.authority.metrics.degradedSnapshotSkips;
    return total;
  }, {
    snapshotAcks: 0, snapshotResyncs: 0, snapshotBytes: 0, maxSnapshotBytes: 0, degradedSnapshotSkips: 0,
  });
  const phases = Object.fromEntries(Object.entries(samples).map(([name, values]) => [name, summarize(values)]));
  const logicalSeconds = ticks / 20;
  const slowestRooms = instances.map(room => ({ room: room.roomCode, authority: summarize(room.authoritySamples) }))
    .sort((left, right) => right.authority.p95Ms - left.authority.p95Ms).slice(0, 5);
  const bottleneck = Object.entries(phases)
    .sort(([, left], [, right]) => right.p95Ms - left.p95Ms)[0]?.[0] || 'unknown';
  const report = {
    rooms,
    playersPerRoom: players,
    totalPlayers: rooms * players,
    ticksPerRoom: ticks,
    workload: statuses ? 'status-reaction-cascades' : zones ? 'overlapping-healing-zones' : beams ? 'sustained-beams' : combat ? 'sustained-combat' : 'movement',
    ...(combat ? { combat: {
      enemiesPerRoom: 24,
      acceptedAttacks: instances.reduce((sum, room) => sum + room.combat.attacks, 0),
      peakProjectilesPerRoom: Math.max(...instances.map(room => room.combat.peakProjectiles)),
      ...(statuses ? {
        reactions: instances.reduce((sum, room) => sum + room.combat.reactions, 0),
        spreads: instances.reduce((sum, room) => sum + room.combat.spreads, 0),
        statusHits: instances.reduce((sum, room) => sum + room.combat.statusHits, 0),
      } : {}),
      ...(zones ? {
        acceptedZoneCasts: instances.reduce((sum, room) => sum + room.combat.zoneCasts, 0),
        zoneHits: instances.reduce((sum, room) => sum + room.combat.zoneHits, 0),
        zoneHeals: instances.reduce((sum, room) => sum + room.combat.zoneHeals, 0),
        peakZonesPerRoom: Math.max(...instances.map(room => room.combat.peakZones)),
      } : {}),
      ...(beams ? {
        acceptedBeamCasts: instances.reduce((sum, room) => sum + room.combat.beamCasts, 0),
        beamHits: instances.reduce((sum, room) => sum + room.combat.beamHits, 0),
        peakChannelsPerRoom: Math.max(...instances.map(room => room.combat.peakChannels)),
      } : {}),
      allRoomsExercisedCombat: instances.every(exercisedCombat),
    } } : {}),
    admissionMs: Number(admissionMs.toFixed(1)),
    phases,
    bottleneck,
    network: {
      ...network,
      aggregateBytesPerSecond: Math.round(network.bytes / logicalSeconds),
      bytesPerPlayerPerSecond: Math.round(network.bytes / logicalSeconds / (rooms * players)),
    },
    recovery,
    memory: {
      heapDeltaMiB: Number(((afterMemory.heapUsed - beforeMemory.heapUsed) / 1024 / 1024).toFixed(1)),
      rssDeltaMiB: Number(((afterMemory.rss - beforeMemory.rss) / 1024 / 1024).toFixed(1)),
    },
    slowestRooms,
    slo: {
      authorityP95Under25Ms: phases.authority.p95Ms < 25,
      outboundP95Under25Ms: phases.outboundDelivery.p95Ms < 25,
      bandwidthPerPlayerUnder80KiB: Math.round(network.bytes / logicalSeconds / (rooms * players)) < 80 * 1024,
      converged: true,
      ...(combat ? { allRoomsExercisedCombat: instances.every(exercisedCombat) } : {}),
    },
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (enforce && Object.values(report.slo).includes(false)) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`${error.stack || error}\n`);
    process.exitCode = 1;
  });
}

module.exports = { percentile, summarize, phaseDuration, prepareCombatWorkload, prepareBeamWorkload, prepareZoneWorkload, prepareStatusWorkload, sendRoomInputs, createRoom, driveTick, verifyRoom };
