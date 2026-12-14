#!/usr/bin/env node
'use strict';

// Four real browser clients against a running Worker. Menus create/join the
// party; bots send ordinary client commands and never edit authority state.
// Like load-browser-multiplayer, the bot uses the session input seam because
// background tabs suppress keyboard input. This does not measure human input
// prediction, and software-rendered browser timings are machine-specific.
const { chromium } = require('playwright');
const fs = require('node:fs');
const { installNetworkProbe } = require('./e2e/multiplayer-network-probe');
const { requireProductionVersion, observeAuthorityVersion, assertAuthorityVersion } = require('./verify-production-version');

const baseUrl = String(process.argv[2] || 'http://127.0.0.1:8787').replace(/\/$/, '');
const option = name => process.argv.slice(3).find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
const completeRun = process.argv.includes('--complete-run');
const networkProfile = process.argv.includes('--network-profile');
const requireWorkspaceVersion = process.argv.includes('--require-workspace-version');
const seconds = Number(option('seconds') || process.env.NEONYKE_SOAK_SECONDS || (completeRun ? 600 : 180));
const cpuProfilePath = option('cpu-profile') || process.env.NEONYKE_SOAK_CPU_PROFILE;
const gpuMode = option('gpu') || 'default';
if (!['default', 'disabled', 'native'].includes(gpuMode)) throw new RangeError('--gpu must be default, disabled or native');
const renderedClients = Number(option('render-clients') || 4);
if (![1, 4].includes(renderedClients)) throw new RangeError('--render-clients must be 1 or 4');
if (!Number.isFinite(seconds) || seconds < 30 || seconds > 1800) {
  throw new RangeError('NEONYKE_SOAK_SECONDS must be between 30 and 1800');
}
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

// Runs entirely in the page. Observations are bounded; no fixture API, local
// simulation stepping, damage injection, teleporting or inventory grants.
function installBot({ index, rendered }) {
  const session = globalThis.Neo.gameSession;
  const view = globalThis.Neo.multiplayerGameView;
  const rules = globalThis.NeoNyke.simulation;
  const supportsAbilityRelease = globalThis.NeoNyke.protocol?.MESSAGE_DEFINITIONS
    ?.PLAYER_ACTION?.fields?.action?.enum?.includes('ABILITY_RELEASE') === true;
  clearInterval(view.inputTimer);
  view.inputTimer = null;
  // Fixed-size lifetime histograms retain early hitches during long runs.
  // Values up to one second have 0.1 ms precision; larger values keep an exact
  // maximum/count and return null for any percentile in the overflow bucket.
  const samples = Object.fromEntries(['frames', 'gaps', 'ages', 'bot', 'draw', 'callbackDelay'].map(key => [key, {
    counts: new Uint32Array(10002), total: 0, maximum: 0, sum: 0,
  }]));
  const push = (key, value) => {
    const sample = samples[key];
    const duration = Math.max(0, value);
    sample.counts[duration > 1000 ? 10001 : Math.round(duration * 10)] += 1;
    sample.total += 1;
    sample.maximum = Math.max(sample.maximum, duration);
    sample.sum += duration;
  };
  const metrics = {
    index, rendered, playerId: session.playerId, phase: 'steady', snapshots: 0,
    events: {}, ownEvents: {}, rooms: [], floors: [], errors: [], activeCombatMs: 0,
    maximumEventHistory: 0, maximumPlayerCount: 0, stopped: false,
    frameVisibility: {}, renderModes: {}, supportsAbilityRelease,
  };
  let lastFrame = 0;
  let lastSnapshot = 0;
  let phaseStartedAt = performance.now();
  let phaseStartTick = session.readState().tick;
  let steadyMs = 0;
  let steadyTicks = 0;
  const timing = () => {
    const active = metrics.phase === 'steady';
    const milliseconds = steadyMs + (active ? performance.now() - phaseStartedAt : 0);
    const ticks = steadyTicks + (active ? session.readState().tick - phaseStartTick : 0);
    return { steadyMs: Number(milliseconds.toFixed(1)), steadyTicks: ticks, authorityTicksPerSecond: Number((ticks * 1000 / Math.max(1, milliseconds)).toFixed(3)) };
  };
  const seenEvents = new Set();
  session.transport.onMessage((_peerId, message) => {
    if (message.type === 'WORLD_SNAPSHOT') {
      metrics.snapshots += 1;
      const now = performance.now();
      if (metrics.phase === 'steady') {
        if (lastSnapshot) push('gaps', now - lastSnapshot);
        push('ages', session.client.latestSnapshotAgeMs || 0);
        lastSnapshot = now;
      } else lastSnapshot = 0;
    }
    if (message.type === 'ERROR' || message.type === 'JOIN_REJECTED') {
      metrics.errors.push({ type: message.type, payload: message.payload });
    }
    const events = message.type === 'GAMEPLAY_EVENTS' ? message.payload.events
      : message.type === 'GAMEPLAY_EVENT' ? [message.payload] : [];
    for (const event of events) {
      if (seenEvents.has(event.eventId)) continue;
      seenEvents.add(event.eventId);
      if (seenEvents.size > 4096) seenEvents.delete(seenEvents.values().next().value);
      metrics.events[event.eventType] = (metrics.events[event.eventType] || 0) + 1;
      if (event.data?.playerId === session.playerId) metrics.ownEvents[event.eventType] = (metrics.ownEvents[event.eventType] || 0) + 1;
    }
  });
  const frame = now => {
    if (metrics.stopped) return;
    if (lastFrame && metrics.phase === 'steady') {
      push('frames', now - lastFrame);
      push('callbackDelay', performance.now() - now);
      const visibility = document.visibilityState;
      const mode = globalThis.Neo.getViewMode?.() || 'unknown';
      metrics.frameVisibility[visibility] = (metrics.frameVisibility[visibility] || 0) + 1;
      metrics.renderModes[mode] = (metrics.renderModes[mode] || 0) + 1;
    }
    lastFrame = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const originalDraw = globalThis.Neo.draw;
  const originalVisibility = document.body.style.visibility;
  // Optional isolation diagnostic: other clients keep receiving/projecting
  // real state and sending commands, but only the host paints. The default
  // still renders all four clients and never takes this branch.
  if (!rendered) document.body.style.visibility = 'hidden';
  globalThis.Neo.draw = function measuredDraw(...args) {
    const started = performance.now();
    try { return rendered ? originalDraw.apply(this, args) : view.syncPresentation(); }
    finally { if (!metrics.stopped && metrics.phase === 'steady') push('draw', performance.now() - started); }
  };

  const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const directions = { n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] };
  const visited = new Set();
  const holding = new Map();
  const nextCast = {};
  let nextAttack = 0;
  let nextInteraction = 0;
  let pathCache = null;
  let lastPosition = null;
  let lastMovedAt = 0;

  function nextRoomDirection(rooms, current, targetId) {
    const queue = [{ room: current, first: null }];
    const found = new Set([current.id]);
    for (let q = 0; q < queue.length; q += 1) {
      const entry = queue[q];
      if (entry.first && (targetId ? entry.room.id === targetId : !visited.has(entry.room.id))) return entry.first;
      for (const [direction, [dx, dy]] of Object.entries(directions)) {
        if (!entry.room.doors?.[direction]) continue;
        const next = rooms.find(room => room.gx === entry.room.gx + dx && room.gy === entry.room.gy + dy);
        if (!next || found.has(next.id)) continue;
        found.add(next.id);
        queue.push({ room: next, first: entry.first || direction });
      }
    }
    return null;
  }

  function steer(player, target, room, floor, now) {
    const radius = Number(player.radius || 14) + 2;
    const obstacles = rules.getRoomObstacles(room);
    const walls = rules.getCampaignRoomWallRects(floor, room.doors || {})
      .map(wall => ({ ...wall, x: wall.x + wall.w / 2, y: wall.y + wall.h / 2 }));
    const blockers = [...obstacles, ...walls];
    const blocked = (x, y) => blockers
      .some(obstacle => rules.circleIntersectsRoomObstacle(x, y, radius, obstacle));
    const clearLine = (a, b) => {
      const steps = Math.ceil(distance(a, b) / 12);
      for (let n = 1; n <= steps; n += 1) {
        if (blocked(a.x + (b.x - a.x) * n / steps, a.y + (b.y - a.y) * n / steps)) return false;
      }
      return true;
    };
    // Pathfind only when a direct line is obstructed. The collision geometry
    // comes from the same read-only room helpers used by gameplay.
    if (clearLine(player, target)) return target;
    if (!pathCache || pathCache.roomId !== room.id || now > pathCache.until || distance(pathCache.target, target) > 48) {
      const step = 28;
      const width = Number(floor.width || 900);
      const height = Number(floor.height || 700);
      const columns = Math.ceil(width / step);
      const rows = Math.ceil(height / step);
      const point = key => ({ x: key % columns * step + step / 2, y: Math.floor(key / columns) * step + step / 2 });
      const startX = Math.max(0, Math.min(columns - 1, Math.floor(player.x / step)));
      const startY = Math.max(0, Math.min(rows - 1, Math.floor(player.y / step)));
      const start = startY * columns + startX;
      const queue = [start];
      const parents = new Map([[start, null]]);
      let best = start;
      let bestDistance = distance(player, target);
      for (let q = 0; q < queue.length; q += 1) {
        const key = queue[q];
        // Begin at the real position. Its coarse cell center can intersect a
        // pillar even when the player has a clear route to adjacent cells.
        const p = key === start ? player : point(key);
        if (distance(p, target) < bestDistance) { best = key; bestDistance = distance(p, target); }
        if (bestDistance < step) break;
        for (const [dx, dy] of Object.values(directions)) {
          const x = key % columns + dx;
          const y = Math.floor(key / columns) + dy;
          const next = y * columns + x;
          if (x < 0 || y < 0 || x >= columns || y >= rows || parents.has(next)) continue;
          const destination = point(next);
          if (blocked(destination.x, destination.y) || !clearLine(p, destination)) continue;
          parents.set(next, key);
          queue.push(next);
        }
      }
      const points = [];
      // The player's grid cell can overlap the inflated wall margin. It is
      // only a search root, never a waypoint to steer back into the wall.
      for (let key = best; key !== start; key = parents.get(key)) points.unshift(point(key));
      pathCache = { roomId: room.id, target: { ...target }, until: now + 650, points };
    }
    let waypoint = player;
    for (const candidate of pathCache.points) {
      if (!clearLine(player, candidate)) break;
      waypoint = candidate;
    }
    return waypoint;
  }

  const step = () => {
    if (metrics.stopped || session.status !== 'running' || session.transport.socket?.readyState !== 1) return;
    const state = session.readState();
    const player = state?.players?.[session.playerId];
    if (!player) return;
    metrics.maximumEventHistory = Math.max(metrics.maximumEventHistory, session.client.gameplayEvents.length);
    metrics.maximumPlayerCount = Math.max(metrics.maximumPlayerCount, Object.keys(state.players).length);
    const roomKey = `${state.floorNumber}:${player.roomId}`;
    if (!metrics.rooms.includes(roomKey)) metrics.rooms.push(roomKey);
    if (!metrics.floors.includes(state.floorNumber)) { metrics.floors.push(state.floorNumber); visited.clear(); }
    visited.add(player.roomId);
    if (session.client.pauseState?.paused || player.downed) return;
    const now = performance.now();
    const floor = state.floorState;
    const rooms = floor?.layout?.rooms || [];
    const room = rooms.find(candidate => candidate.id === player.roomId);
    if (!room) return;
    if (!lastPosition || lastPosition.roomKey !== roomKey || distance(lastPosition, player) > 8) {
      lastPosition = { x: player.x, y: player.y, roomKey };
      lastMovedAt = now;
    }
    if (player.pendingUpgrade?.optionIds?.length && now > nextInteraction) {
      session.sendUpgrade(player.pendingUpgrade.selectionEventId, player.pendingUpgrade.optionIds[0]);
      nextInteraction = now + 750;
    }
    const enemies = Object.values(state.enemies || {}).filter(enemy => !enemy.dead && enemy.roomId === player.roomId)
      .sort((a, b) => distance(player, a) - distance(player, b));
    if (enemies.length) metrics.activeCombatMs += 50;
    // Break destructible cover when the route is blocked. An idle pathfinder
    // against an intact cover wall is a bot failure, not a network stall.
    const cover = now - lastMovedAt > 750 ? (room.destructibles || [])
      .filter(prop => !prop.broken && !prop.hidden && distance(player, prop) < 180)
      .sort((a, b) => distance(player, a) - distance(player, b))[0] : null;
    const enemy = enemies[0] || cover;
    const allies = Object.values(state.players).filter(ally => !ally.disconnected);
    const downed = allies.find(ally => ally.downed && ally.roomId === player.roomId);
    const leader = allies.find(ally => !ally.downed);
    let target = downed || enemy;
    let stopDistance = downed ? 20 : 52;
    if (!target) {
      const crown = Object.values(state.pickups || {}).find(item => item.roomId === player.roomId && item.type === 'crown' && item.endgameChoice);
      const chest = Object.values(state.interactables || {}).find(item => item.roomId === player.roomId && item.kind === 'relic_chest' && !item.opened);
      const stairs = Object.values(state.interactables || {}).find(item => item.roomId === player.roomId && item.kind === 'stairs');
      target = crown || chest || stairs;
      stopDistance = 10;
      if (chest && distance(player, chest) < 38 && now > nextInteraction) {
        session.sendInteract(chest.id);
        nextInteraction = now + 750;
      }
      if (!target) {
        const direction = nextRoomDirection(rooms, room, leader?.id !== player.id ? leader?.roomId : null);
        if (direction) {
          const width = Number(floor.width || 900);
          const height = Number(floor.height || 700);
          target = direction === 'n' ? { x: width / 2, y: 0 }
            : direction === 's' ? { x: width / 2, y: height }
              : direction === 'w' ? { x: 0, y: height / 2 } : { x: width, y: height / 2 };
          stopDistance = 0;
        }
      }
    }
    const aim = enemy ? Math.atan2(enemy.y - player.y, enemy.x - player.x) : Number(player.aimDirection || 0);
    let moveX = 0; let moveY = 0;
    let waypoint = null;
    if (target && distance(player, target) > stopDistance) {
      waypoint = steer(player, target, room, floor, now);
      const length = distance(player, waypoint) || 1;
      moveX = (waypoint.x - player.x) / length;
      moveY = (waypoint.y - player.y) / length;
    }
    metrics.navigation = {
      floor: state.floorNumber, roomId: player.roomId, characterKey: player.characterKey,
      position: { x: player.x, y: player.y },
      target: target ? { x: target.x, y: target.y, id: target.id } : null,
      waypoint: waypoint ? { x: waypoint.x, y: waypoint.y } : null,
      moveX, moveY, stopDistance, stationaryMs: Math.round(now - lastMovedAt),
      enemiesInRoom: enemies.length, leaderId: leader?.id, leaderRoomId: leader?.roomId,
    };
    let buttons = enemy ? 1 : 0;
    for (const [abilityId, hold] of holding) {
      if (now >= hold.until) {
        // Older deployed clients release held charges through button-up input.
        // Sending a newer action throws before movement can be transmitted.
        if (supportsAbilityRelease) session.sendAction('ABILITY_RELEASE', aim, { abilityId });
        holding.delete(abilityId);
      } else buttons |= hold.button;
    }
    const casts = [];
    if (enemy) {
      for (const slot of ['laser', 'smash']) {
        const abilityId = player.equippedMoves?.[slot];
        if (!abilityId || now < (nextCast[abilityId] || 0) || holding.has(abilityId) || (slot === 'laser' && player.beamChannel)) continue;
        const charge = rules.readMoveChargeState(player, abilityId);
        if (charge.charges <= 0) continue;
        const profile = rules.HOLD_TO_CHARGE_MOVES[abilityId];
        if (profile) {
          holding.set(abilityId, { button: profile.button, until: now + Math.min(1000, profile.maxChargeTicks * 50) });
          buttons |= profile.button;
        }
        casts.push(abilityId);
        nextCast[abilityId] = now + 800;
      }
    }
    session.sendInput({ moveX, moveY, aimDirection: aim, buttons, targetX: enemy?.x ?? player.x, targetY: enemy?.y ?? player.y });
    for (const abilityId of casts) session.sendAbility(abilityId, aim, { targetX: enemy.x, targetY: enemy.y });
    if (enemy && now > nextAttack) { session.sendAction('ATTACK', aim); nextAttack = now + 300; }
  };
  const timer = setInterval(() => {
    const started = performance.now();
    try { step(); } catch (error) {
      if (metrics.errors.length < 20) metrics.errors.push({ type: 'BOT_ERROR', message: error.message });
    }
    push('bot', performance.now() - started);
  }, 50);
  const distribution = sample => {
    const at = fraction => {
      const rank = Math.max(1, Math.ceil(sample.total * fraction));
      let count = 0;
      for (let index = 0; index < sample.counts.length; index += 1) {
        count += sample.counts[index];
        if (count >= rank) return index === 10001 ? null : index / 10;
      }
      return 0;
    };
    return {
      samples: sample.total, p50: at(0.5), p95: at(0.95), p99: at(0.99),
      max: Number(sample.maximum.toFixed(1)), mean: Number((sample.sum / Math.max(1, sample.total)).toFixed(2)),
      overflowAbove1000Ms: sample.counts[10001],
    };
  };
  globalThis.__multiplayerSoak = {
    metrics,
    setPhase(phase) {
      if (metrics.phase === 'steady') {
        steadyMs += performance.now() - phaseStartedAt;
        steadyTicks += session.readState().tick - phaseStartTick;
      }
      metrics.phase = phase;
      phaseStartedAt = performance.now();
      phaseStartTick = session.readState().tick;
      lastSnapshot = 0;
      lastFrame = 0;
    },
    stop() {
      this.setPhase('stopped'); metrics.stopped = true; clearInterval(timer);
      globalThis.Neo.draw = originalDraw;
      document.body.style.visibility = originalVisibility;
      if (view.active && view.inputTimer === null) view.inputTimer = setInterval(() => view._sendInput(), 50);
    },
    report() {
      const state = session.readState();
      return {
        ...metrics, ...timing(), status: session.status, tick: state?.tick,
        viewActive: globalThis.Neo.multiplayerGameView?.active,
        frameMs: distribution(samples.frames), snapshotGapMs: distribution(samples.gaps), snapshotAgeMs: distribution(samples.ages),
        botStepMs: distribution(samples.bot),
        drawMs: distribution(samples.draw), callbackDelayMs: distribution(samples.callbackDelay),
        players: Object.values(state?.players || {}).map(player => ({
          id: player.id, characterKey: player.characterKey, roomId: player.roomId,
          x: player.x, y: player.y, hp: player.hp, downed: player.downed, disconnected: player.disconnected,
          items: player.items, level: player.level,
        })),
        enemies: Object.values(state?.enemies || {}).filter(enemy => !enemy.dead).length,
      };
    },
  };
}

async function openMultiplayer(page) {
  await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('#altModesBtn').click();
  await page.locator('.altmodes-tab[data-tab="online"]').click();
  await page.locator('#multiplayerBtn').click();
  await page.waitForFunction(() => !document.querySelector('#multiplayerCreateRoom')?.disabled);
}

async function verifyNaturalResultsAndRematch(pages) {
  await Promise.all(pages.map(page => page.locator('#multiplayerEndScreen').waitFor({ state: 'visible', timeout: 10000 })));
  const results = await Promise.all(pages.map(page => page.evaluate(() => {
    const session = globalThis.Neo.gameSession;
    return {
      playerId: session.playerId, runEnd: session.client.runEnd,
      title: document.querySelector('#multiplayerEndTitle').textContent,
      playerCards: document.querySelectorAll('#multiplayerEndPlayers .multiplayer-end-screen__player').length,
      heroes: Object.values(session.readState().players).map(player => ({ id: player.id, characterKey: player.characterKey })).sort((a, b) => a.id.localeCompare(b.id)),
    };
  })));
  if (results.some(result => result.playerCards !== 4 || result.runEnd?.result !== results[0].runEnd?.result)) {
    throw new Error(`Players did not receive matching four-player results: ${JSON.stringify(results)}`);
  }
  await pages[0].locator('#multiplayerRematch').click();
  await pages[0].waitForFunction(() => document.querySelector('#multiplayerRematch').disabled
    && globalThis.Neo.gameSession.status === 'ended');
  await delay(400);
  const stillEnded = await Promise.all(pages.map(page => page.evaluate(() => globalThis.Neo.gameSession.status === 'ended')));
  if (stillEnded.some(value => !value)) throw new Error('Rematch started before the rest of the party voted');
  await Promise.all(pages.slice(1).map(page => page.locator('#multiplayerRematch').click()));
  await Promise.all(pages.map(page => page.waitForFunction(() => {
    const session = globalThis.Neo.gameSession;
    return session.status === 'running' && session.readState()?.floorNumber === 1
      && globalThis.Neo.multiplayerGameView?.active
      && document.querySelector('#multiplayerEndScreen').classList.contains('hidden');
  }, undefined, { timeout: 20000 })));
  const rematch = await Promise.all(pages.map(page => page.evaluate(() => {
    const state = globalThis.Neo.gameSession.readState();
    return { floor: state.floorNumber, players: Object.values(state.players).map(player => ({
      id: player.id, characterKey: player.characterKey, downed: player.downed, hp: player.hp,
      roomId: player.roomId, level: player.level,
    })).sort((a, b) => a.id.localeCompare(b.id)) };
  })));
  if (rematch.some(client => client.players.length !== 4 || client.players.some((player, index) => player.downed || player.hp <= 0
    || player.level !== 1 || player.id !== results[0].heroes[index].id || player.characterKey !== results[0].heroes[index].characterKey))) {
    throw new Error(`Rematch did not reset and preserve the four heroes: ${JSON.stringify(rematch)}`);
  }
  const host = pages[0];
  await host.bringToFront();
  const before = await host.evaluate(() => {
    const session = globalThis.Neo.gameSession;
    return session.readState().players[session.playerId].x;
  });
  await host.keyboard.down('d');
  await delay(400);
  await host.keyboard.up('d');
  await host.waitForFunction(x => {
    const session = globalThis.Neo.gameSession;
    return session.readState().players[session.playerId].x - x > 12;
  }, before, { timeout: 5000 });
  return { results, waitedForParty: true, rematched: true, rematch, keyboardMovement: true };
}

async function main() {
  const startedAt = new Date().toISOString();
  const versionGate = requireWorkspaceVersion ? await requireProductionVersion(baseUrl) : null;
  const browser = await chromium.launch({ headless: true, ...(gpuMode === 'native' ? { channel: 'chromium' } : {}), args: [
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    ...(gpuMode === 'disabled' ? ['--disable-gpu'] : []),
    ...(gpuMode === 'native' ? ['--enable-gpu', '--use-gl=angle', '--use-angle=gl'] : []),
  ] });
  const contexts = [];
  const pages = [];
  const authorityVersions = [];
  const errors = [];
  const disruptions = [];
  const wire = Array.from({ length: 4 }, () => ({ receivedBytes: 0, sentBytes: 0, receivedFrames: 0, sentFrames: 0 }));
  let profiler = null;
  let browserGraphics = null;
  let lifecycle = null;
  let report;
  try {
    const browserSession = await browser.newBrowserCDPSession();
    const info = await browserSession.send('SystemInfo.getInfo');
    browserGraphics = { devices: info.gpu.devices, features: info.gpu.featureStatus, auxiliary: info.gpu.auxAttributes };
    await browserSession.detach();
    for (let index = 0; index < 4; index += 1) {
      const context = await browser.newContext({ viewport: { width: 960, height: 720 }, serviceWorkers: 'block' });
      contexts.push(context);
      await context.addInitScript(apiBase => {
        globalThis.NEO_MULTIPLAYER_API_BASE = apiBase;
        localStorage.setItem('neonyke:settings', JSON.stringify({ gameplay: { pauseOnBlur: false } }));
      }, `${baseUrl}/api/multiplayer`);
      const page = await context.newPage();
      if (requireWorkspaceVersion) authorityVersions.push(observeAuthorityVersion(page));
      if (networkProfile) page.on('websocket', socket => {
        const size = payload => Buffer.isBuffer(payload) ? payload.length : Buffer.byteLength(payload);
        socket.on('framereceived', frame => { wire[index].receivedBytes += size(frame.payload); wire[index].receivedFrames += 1; });
        socket.on('framesent', frame => { wire[index].sentBytes += size(frame.payload); wire[index].sentFrames += 1; });
      });
      page.on('pageerror', error => errors.push({ index, message: error.message }));
      page.on('console', message => { if (message.type() === 'error') errors.push({ index, message: message.text() }); });
      pages.push(page);
    }
    await Promise.all(pages.map(openMultiplayer));
    const host = pages[0];
    if (await host.locator('#multiplayerVisibilityToggle').getAttribute('data-visibility') !== 'private') {
      await host.locator('#multiplayerVisibilityToggle').click();
    }
    await host.locator('#multiplayerCreateRoom').click();
    await host.waitForFunction(() => globalThis.Neo?.gameSession?.status === 'waiting');
    const roomCode = await host.evaluate(() => globalThis.Neo.gameSession.roomCode);
    await Promise.all(pages.slice(1).map(async page => {
      await page.locator('#multiplayerRoomCode').fill(roomCode);
      await page.locator('#multiplayerJoinRoom').click();
      await page.waitForFunction(() => globalThis.Neo?.gameSession?.status === 'waiting');
    }));
    await host.waitForFunction(() => globalThis.Neo.gameSession.snapshot().lobbyState.members.length === 4);
    if (versionGate) versionGate.authorities = await Promise.all(pages.map((page, index) => assertAuthorityVersion(page, authorityVersions[index])));
    const characters = ['princess', 'gelleh', 'thorn_knight', 'metao'];
    await Promise.all(pages.map(async (page, index) => {
      const card = page.locator(`#coopLobbyPicker [data-char="${characters[index]}"]`);
      if (await card.getAttribute('aria-pressed') !== 'true') await card.click();
      await page.waitForFunction(character => {
        const session = globalThis.Neo.gameSession;
        return session.client.lobbyState?.members?.find(member => member.playerId === session.playerId)?.characterKey === character;
      }, characters[index]);
    }));
    await Promise.all(pages.map(page => page.locator('#coopLobbyReady').click()));
    await Promise.all(pages.map(page => page.waitForFunction(() => globalThis.Neo?.gameSession?.status === 'running'
      && globalThis.Neo.multiplayerGameView?.active, undefined, { timeout: 30000 })));
    const starts = await Promise.all(pages.map(page => page.evaluate(() => {
      const state = globalThis.Neo.gameSession.readState();
      return { startRoomId: state.floorState.layout.startRoomId, roomIds: Object.values(state.players).map(player => player.roomId) };
    })));
    if (starts.some(start => start.roomIds.length !== 4 || start.roomIds.some(id => id !== start.startRoomId))) {
      throw new Error(`Party did not spawn together: ${JSON.stringify(starts)}`);
    }
    if (cpuProfilePath) {
      profiler = await contexts[0].newCDPSession(host);
      await profiler.send('Profiler.enable');
      await profiler.send('Profiler.start');
    }
    await Promise.all(pages.map((page, index) => page.evaluate(installBot, { index, rendered: index < renderedClients })));
    if (networkProfile) await Promise.all(pages.map((page, index) => page.evaluate(installNetworkProbe, { index })));
    const setPhase = phase => Promise.all(pages.map(page => page.evaluate(value => { globalThis.__multiplayerSoak.setPhase(value); }, phase)));
    const started = performance.now();
    let paused = false; let reconnects = 0; let nextProgress = 0;
    while (performance.now() - started < seconds * 1000) {
      const elapsed = performance.now() - started;
      if (completeRun && await host.evaluate(() => globalThis.Neo.gameSession.status === 'ended')) break;
      const disruptionWindow = Math.min(180, seconds);
      if (!paused && elapsed > disruptionWindow * 200) {
        await setPhase('pause');
        await host.bringToFront();
        await host.keyboard.press('Escape');
        await Promise.all(pages.map(page => page.waitForFunction(() => globalThis.Neo.gameSession.client.pauseState?.paused === true)));
        await delay(250);
        const before = await Promise.all(pages.map(page => page.evaluate(() => globalThis.Neo.gameSession.readState().tick)));
        await delay(600);
        const after = await Promise.all(pages.map(page => page.evaluate(() => globalThis.Neo.gameSession.readState().tick)));
        if (before.some((tick, index) => tick !== after[index])) throw new Error('Authority tick advanced while the party was paused');
        await host.keyboard.press('Escape');
        await Promise.all(pages.map(page => page.waitForFunction(() => globalThis.Neo.gameSession.client.pauseState?.paused === false)));
        disruptions.push({ kind: 'shared-pause', frozenTicks: after });
        paused = true;
        await setPhase('steady');
      }
      if (reconnects < 2 && elapsed > disruptionWindow * (reconnects ? 700 : 400)) {
        const page = pages[reconnects + 1];
        await setPhase('reconnect');
        await page.bringToFront();
        const identity = await page.evaluate(() => {
          const session = globalThis.Neo.gameSession;
          const player = session.readState().players[session.playerId];
          globalThis.__soakPreviousSocket = session.transport.socket;
          session.transport.socket.close(4000, 'soak-connection-interruption');
          return { id: player.id, items: { ...player.items }, tick: session.readState().tick, acknowledgedInput: session.client.lastAcknowledgedInput };
        });
        const interruptedAt = performance.now();
        await page.waitForFunction(previous => {
          const session = globalThis.Neo.gameSession;
          const player = session.readState()?.players?.[session.playerId];
          return session.transport.socket !== globalThis.__soakPreviousSocket && session.status === 'running'
            && session.playerId === previous.id && !player?.disconnected && session.readState().tick > previous.tick
            && session.client.lastAcknowledgedInput > previous.acknowledgedInput;
        }, identity, { timeout: 15000 });
        const after = await page.evaluate(() => globalThis.__multiplayerSoak.report());
        const player = after.players.find(candidate => candidate.id === identity.id);
        if (after.players.length !== 4 || !after.viewActive || Object.entries(identity.items).some(([key, count]) => Number(player.items[key] || 0) < count)) {
          throw new Error(`Reconnect lost the player, inventory or active view: ${JSON.stringify(after)}`);
        }
        disruptions.push({ kind: 'socket-reconnect', playerId: identity.id, recoveryMs: Number((performance.now() - interruptedAt).toFixed(1)) });
        reconnects += 1;
        await setPhase('steady');
      }
      if (elapsed >= nextProgress) {
        const observations = await Promise.all(pages.map(page => page.evaluate(() => globalThis.__multiplayerSoak.report())));
        const state = observations[0];
        const clientErrors = observations.flatMap(client => client.errors.map(error => ({ playerId: client.playerId, ...error })));
        process.stderr.write(`${JSON.stringify({ elapsedSeconds: Math.round(elapsed / 1000), tick: state.tick, status: state.status, rooms: state.rooms.length, kills: state.events.ENEMY_DEFEATED || 0, players: state.players.map(player => ({ id: player.id, room: player.roomId, hp: player.hp, downed: player.downed })), navigation: observations.map(client => ({ playerId: client.playerId, ...client.navigation })), errors: clientErrors })}\n`);
        if (clientErrors.length) throw new Error(`Client/bot errors: ${JSON.stringify(clientErrors)}`);
        if (state.status !== 'running' && !(completeRun && state.status === 'ended')) throw new Error(`Run ended before the requested soak duration (${state.status})`);
        const stalled = observations.find(client => {
          const nav = client.navigation;
          const player = client.players.find(candidate => candidate.id === client.playerId);
          return player && !player.downed && !player.disconnected && nav?.target
            && nav.enemiesInRoom === 0 && nav.stationaryMs > 60000
            && Math.hypot(nav.position.x - nav.target.x, nav.position.y - nav.target.y) > nav.stopDistance + 2;
        });
        if (stalled) throw new Error(`Test bot navigation stalled for ${stalled.playerId}: ${JSON.stringify(stalled.navigation)}`);
        nextProgress = elapsed + 15000;
      }
      await delay(250);
    }
    const clients = await Promise.all(pages.map(page => page.evaluate(() => { globalThis.__multiplayerSoak.stop(); return globalThis.__multiplayerSoak.report(); })));
    if (completeRun && clients.every(client => client.status === 'ended')) lifecycle = await verifyNaturalResultsAndRematch(pages);
    const gates = {
      ...(completeRun ? {
        naturalVictory: lifecycle?.results.every(result => result.runEnd?.result === 'victory' && result.runEnd?.summary?.floorNumber === 10) === true,
        resultsAndRematch: lifecycle?.rematched === true && lifecycle?.keyboardMovement === true,
      } : { fullDuration: performance.now() - started >= seconds * 1000 }),
      fourClientSessionsIntact: clients.every(client => client.status === (completeRun ? 'ended' : 'running')
        && (completeRun || client.viewActive) && client.players.length === 4 && client.maximumPlayerCount === 4),
      realCombat: clients.every(client => client.activeCombatMs >= 10000 && (client.events.ENEMY_DEFEATED || 0) >= 5),
      everyHeroActionsAccepted: clients.every(client => (client.ownEvents.PLAYER_ATTACKED || 0) > 0 && (client.ownEvents.PLAYER_ABILITY_USED || 0) > 0),
      authorityNear20Hz: clients.every(client => client.authorityTicksPerSecond >= 19.8 && client.authorityTicksPerSecond <= 20.2),
      roomProgress: clients.every(client => client.rooms.length >= 3),
      pauseAndTwoReconnects: disruptions.length === 3,
      boundedEventHistory: clients.every(client => client.maximumEventHistory <= 1024),
      noErrors: errors.length === 0 && clients.every(client => client.errors.length === 0),
    };
    report = { baseUrl, seconds, completeRun, gpuMode, renderedClients, browserGraphics, roomCode, characters, disruptions, lifecycle, gates, clients, errors };
    if (Object.values(gates).some(passed => !passed)) process.exitCode = 1;
  } catch (error) {
    report = { baseUrl, seconds, completeRun, gpuMode, renderedClients, browserGraphics, failure: error.message, disruptions, lifecycle, errors, clients: await Promise.all(pages.map(page => page.evaluate(() => globalThis.__multiplayerSoak?.report()).catch(() => null))) };
    process.exitCode = 1;
  } finally {
    if (versionGate) report.versionGate = versionGate;
    report.startedAt = startedAt;
    report.finishedAt = new Date().toISOString();
    if (networkProfile) {
      report.networkProfile = { wireIncludesAdmissionAndInterruptions: true, wire,
        clients: await Promise.all(pages.map(page => page.evaluate(() => {
          const probe = globalThis.__multiplayerNetworkProbe;
          const result = probe?.report(); probe?.stop(); return result;
        }).catch(() => null))) };
    }
    if (profiler) {
      try {
        const { profile } = await profiler.send('Profiler.stop');
        fs.writeFileSync(cpuProfilePath, JSON.stringify(profile));
        report.cpuProfile = cpuProfilePath;
      } catch (error) {
        report.cpuProfileError = error.message;
        process.exitCode = 1;
      }
    }
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    await Promise.all(contexts.map(context => context.close().catch(() => {})));
    await browser.close();
  }
}

if (require.main === module) main().catch(error => { process.stderr.write(`${error.stack || error}\n`); process.exitCode = 1; });
