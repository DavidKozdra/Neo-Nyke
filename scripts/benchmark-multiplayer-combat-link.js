#!/usr/bin/env node
'use strict';

// Sustained real combat on a fixed-rate virtual link. Unlike the CPU/traffic
// profiler, never drain the network between simulation ticks: events, snapshots
// and ACKs must compete for the configured capacity throughout the fight.
const { createRoom, prepareCombatWorkload, prepareBeamWorkload, prepareZoneWorkload, prepareStatusWorkload, sendRoomInputs, verifyRoom, percentile } = require('./profile-multiplayer-bottlenecks');

function summary(values) {
  return { count: values.length, p95: Number(percentile(values, 0.95).toFixed(1)),
    max: Number((values.length ? Math.max(...values) : 0).toFixed(1)) };
}

async function runCombatLink({ bytesPerSecond, ticks = 600, beams = false, zones = false, statuses = false }) {
  const room = await createRoom(0, 4, { bytesPerSecond });
  if (statuses) prepareStatusWorkload(room);
  else if (zones) prepareZoneWorkload(room);
  else if (beams) prepareBeamWorkload(room);
  else prepareCombatWorkload(room);
  room.authority.sendFullCorrection();
  room.clock.runAll();
  const startedAt = room.clock.now();
  const firstTick = room.authority.simulation.state.tick;
  const peers = room.clients.map(client => ({ playerId: client.playerId, ages: [], gaps: [], bytes: 0, lastAt: null }));
  const receivedEvents = room.clients.map(() => new Map());
  const expectedEvents = new Map();
  const broadcast = room.authority._broadcast.bind(room.authority);
  room.authority._broadcast = (type, payload) => {
    const events = type === 'GAMEPLAY_EVENTS' ? payload.events : type === 'GAMEPLAY_EVENT' ? [payload] : [];
    events.forEach(event => expectedEvents.set(event.eventId, JSON.stringify(event)));
    return broadcast(type, payload);
  };
  room.clients.forEach((client, index) => client.transport.onMessage((_peer, message, delivery) => {
    const peer = peers[index];
    peer.bytes += delivery.wireBytes;
    const events = message.type === 'GAMEPLAY_EVENTS' ? message.payload.events
      : message.type === 'GAMEPLAY_EVENT' ? [message.payload] : [];
    events.forEach(event => {
      if (event.eventType !== 'ACTION_REJECTED') receivedEvents[index].set(event.eventId, JSON.stringify(event));
    });
    if (message.type !== 'WORLD_SNAPSHOT' || message.payload.snapshotSequence !== client.latestSnapshotSequence) return;
    if (message.payload.serverTick <= firstTick) return;
    const now = room.clock.now();
    const producedAt = startedAt + (message.payload.serverTick - firstTick - 1) * 50;
    peer.ages.push(Math.max(0, now - producedAt));
    if (peer.lastAt !== null && now > peer.lastAt) peer.gaps.push(now - peer.lastAt);
    peer.lastAt = now;
  }));
  for (let tick = 0; tick < ticks; tick++) {
    sendRoomInputs(room, tick);
    room.authority.step(1);
    room.clock.advanceBy(50);
  }
  // Capture backlog before the final drain, so a late correction cannot hide a
  // session that spent its entire fight stalled behind reliable event traffic.
  const queueDelayMs = Math.max(0, ...Array.from(room.network.linkAvailableAt.values(), at => at - room.clock.now()));
  const seconds = ticks / 20;
  const results = peers.map((peer, index) => ({
    playerId: peer.playerId, snapshotAgeMs: summary(peer.ages), snapshotGapMs: summary(peer.gaps),
    receivedBytesPerSecond: Math.round(peer.bytes / seconds),
    finalTickLag: room.authority.simulation.state.tick - room.clients[index].state.tick,
  }));
  verifyRoom(room, firstTick + ticks);
  const eventsComplete = receivedEvents.every(events => [...expectedEvents].every(([id, data]) => events.get(id) === data));
  const slo = {
    exercisedCombat: statuses ? room.combat.attacks >= ticks / 10 && room.combat.reactions >= ticks / 2 && room.combat.spreads >= ticks / 10 && room.combat.statusHits >= ticks
      : zones ? room.combat.zoneCasts >= ticks / 100 && room.combat.zoneHits >= ticks && room.combat.zoneHeals >= ticks / 5
      : beams ? room.combat.beamCasts >= ticks / 20 && room.combat.beamHits >= ticks / 2 : room.combat.attacks >= ticks / 2,
    everyPeerReceivesAtLeast4UpdatesPerSecond: results.every(peer => peer.snapshotAgeMs.count >= seconds * 4),
    snapshotAgeP95Under350Ms: results.every(peer => peer.snapshotAgeMs.p95 < 350),
    snapshotGapP95Under350Ms: results.every(peer => peer.snapshotGapMs.p95 < 350),
    snapshotGapMaxUnder750Ms: results.every(peer => peer.snapshotGapMs.max < 750),
    backlogUnder500Ms: queueDelayMs < 500,
    finalTickLagUnder20: results.every(peer => peer.finalTickLag < 20),
    allPublicEventsPreserved: eventsComplete,
    noResyncStorm: room.authority.metrics.snapshotResyncs < 4,
    converged: true,
  };
  return { bytesPerSecond, players: 4, seconds, acceptedAttacks: room.combat.attacks,
    ...(statuses ? { reactions: room.combat.reactions, spreads: room.combat.spreads, statusHits: room.combat.statusHits } : {}),
    ...(beams ? { acceptedBeamCasts: room.combat.beamCasts, beamHits: room.combat.beamHits } : {}),
    ...(zones ? { acceptedZoneCasts: room.combat.zoneCasts, zoneHits: room.combat.zoneHits, zoneHeals: room.combat.zoneHeals } : {}),
    publicEvents: expectedEvents.size, queueDelayMs: Number(queueDelayMs.toFixed(1)), peers: results, slo };
}

async function main() {
  const scenarios = [];
  const beams = process.argv.includes('--beams');
  const zones = process.argv.includes('--zones');
  const statuses = process.argv.includes('--statuses');
  for (const bytesPerSecond of [125_000, 31_250]) scenarios.push(await runCombatLink({ bytesPerSecond, beams, zones, statuses }));
  console.log(JSON.stringify({ workload: `24 live enemies, four ${statuses ? 'status-reaction' : zones ? 'overlapping-healing-zone' : beams ? 'held-beam' : 'P90'} players, 110ms RTT, 40ms jitter range, 3% unreliable loss`, scenarios }, null, 2));
  if (process.argv.includes('--enforce') && scenarios.some(scenario => Object.values(scenario.slo).includes(false))) process.exitCode = 1;
}

if (require.main === module) main().catch(error => { console.error(error); process.exitCode = 1; });
module.exports = { runCombatLink };
