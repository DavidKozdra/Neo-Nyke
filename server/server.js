import '../js/simulation/RandomService.js';
import '../js/simulation/SharedCombatContent.js';
import '../js/simulation/SharedMoveContent.js';
import '../js/simulation/SharedEnemyContent.js';
import '../js/simulation/SharedEnemyScalingSystem.js';
import '../js/simulation/SharedRivalSystem.js';
import '../js/simulation/SharedItemContent.js';
import '../js/simulation/SharedEndgameSystem.js';
import '../js/simulation/SharedRoomLifecycleSystem.js';
import '../js/simulation/SharedRunServiceSystem.js';
import '../js/simulation/GameState.js';
import '../js/simulation/GameSimulation.js';
import '../js/simulation/DeterministicFloorGenerator.js';
import '../js/simulation/CampaignMovementRules.js';
import '../js/simulation/NetworkCombatSystem.js';
import '../js/simulation/CampaignSimulation.js';
import '../js/multiplayer/NetworkTransport.js';
import '../js/protocol/ProtocolV1.js';
import '../js/vendor/fflate-sync.js';
import '../js/protocol/WireCodec.js';
import '../js/multiplayer/LocalMultiplayerSession.js';
const { resolveCampaignEnemyDifficulty } = globalThis.NeoNyke?.simulation || {};

function normalizeRoomDifficulty(options = {}) {
  if (typeof resolveCampaignEnemyDifficulty !== 'function') {
    throw new Error('Shared campaign difficulty resolution is unavailable');
  }
  return resolveCampaignEnemyDifficulty({
    ...(options.difficulty || {}),
    ...(options.difficultyKey ? { key: options.difficultyKey } : {}),
  });
}


// Cloudflare Worker — NeoNyke backend
// Bindings required (wrangler.toml):
//   KV namespace: STORE
//   Cron trigger: "0 0 * * 1" (weekly seed reset)

const MAX_FLOOR = 10_000;
const MAX_TIME  = 86_400;
const COMPETITIVE_WIN_FLOOR = 10;
const VALID_CHARACTERS = new Set(['thorn_knight', 'metao', 'gelleh', 'granialla', 'mooggy']);
const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LENGTH = 6;
const ROOM_CODE_PATTERN = /^[A-HJ-NP-Z2-9]{4,8}$/;
const MULTIPLAYER_ROOM_LIMIT = 4;
const MULTIPLAYER_MIN_PLAYERS = 1;
const PUBLIC_ROOM_INDEX_PREFIX = 'multiplayer:public-room:';
const PUBLIC_ROOM_INDEX_TTL_SECONDS = 10 * 60;
const PUBLIC_ROOM_LIST_LIMIT = 20;
const PUBLIC_ROOM_CANDIDATE_LIMIT = 40;
const MAX_ROOM_CREATE_BYTES = 2 * 1024;
const ROOM_TICK_INTERVAL_MS = 50;
const MAX_TICK_CATCH_UP_STEPS = 3;
const CHECKPOINT_INTERVAL_TICKS = 20 * 15;
const SOCKET_HANDSHAKE_TIMEOUT_MS = 15_000;
const MAX_SOCKET_MESSAGES_PER_SECOND = 60;
const MAX_SOCKET_BYTES_PER_SECOND = 64 * 1024;
const ACTIVE_PLAYER_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_ACTIVE_MATCH_SECONDS = 4 * 60 * 60;
const SOCKET_HEARTBEAT_REQUEST = '__neo_ping__';
const SOCKET_HEARTBEAT_RESPONSE = '__neo_pong__';
// Match the client reconnect reservation: if every browser is suspended at the
// same time, keep the Durable Object room available long enough for one of the
// tabs to wake and reclaim it.
const EMPTY_ROOM_TTL_MS = 30 * 60 * 1000;
const ABANDONED_LOBBY_TTL_MS = 5 * 60 * 1000;
const SLOW_CLIENT_BUFFER_WARNING_BYTES = 256 * 1024;
const SLOW_CLIENT_BUFFER_CLOSE_BYTES = 1024 * 1024;
const MULTIPLAYER_TELEMETRY_INTERVAL_MS = 60 * 1000;
const DURABLE_OBJECT_REGION_HINTS = new Set([
  'wnam', 'enam', 'sam', 'weur', 'eeur', 'apac', 'apac-ne', 'apac-se', 'oc', 'afr', 'me',
]);

const multiplayerApi = globalThis.NeoNyke?.multiplayer || {};
const protocolApi = globalThis.NeoNyke?.protocol || {};
const { NetworkTransport } = multiplayerApi;
const { MultiplayerRoomAuthority } = multiplayerApi;
const { getDeliveryIntent, MAX_CLIENT_MESSAGE_BYTES = 16 * 1024 } = protocolApi;
const { encodeMultiplayerMessage, multiplayerWireBytes } = protocolApi;
const { GameState } = globalThis.NeoNyke?.simulation || {};

function normalizeRoomCode(value) {
  const code = String(value || '').trim().toUpperCase();
  return ROOM_CODE_PATTERN.test(code) ? code : null;
}

function createRoomCode(randomValues = crypto.getRandomValues(new Uint8Array(ROOM_CODE_LENGTH))) {
  let code = '';
  for (let index = 0; index < ROOM_CODE_LENGTH; index += 1) {
    code += ROOM_CODE_ALPHABET[randomValues[index] % ROOM_CODE_ALPHABET.length];
  }
  return code;
}

function normalizeRegionHint(value) {
  const region = String(value || '').trim().toLowerCase();
  return DURABLE_OBJECT_REGION_HINTS.has(region) ? region : null;
}

function normalizeLobbyVisibility(value) {
  return value === 'public' ? 'public' : 'private';
}

function normalizePauseMode(value) {
  return value === 'vote' ? 'vote' : 'shared';
}

function publicRoomIndexKey(roomCode) {
  return `${PUBLIC_ROOM_INDEX_PREFIX}${roomCode}`;
}

async function registerPublicRoom(env, room) {
  if (room?.visibility !== 'public' || typeof env?.STORE?.put !== 'function') return false;
  await env.STORE.put(publicRoomIndexKey(room.roomCode), JSON.stringify({
    roomCode: room.roomCode,
    createdAt: room.createdAt,
  }), { expirationTtl: PUBLIC_ROOM_INDEX_TTL_SECONDS });
  return true;
}

// A location hint matters only on the first get() that creates an object.
// getByName remains the local/test fallback where the lower-level namespace API
// is unavailable.
function getRoomStub(env, roomCode, regionHint = null) {
  if (!env?.MULTIPLAYER_ROOMS) return null;
  const locationHint = normalizeRegionHint(regionHint);
  if (locationHint && typeof env.MULTIPLAYER_ROOMS.idFromName === 'function'
    && typeof env.MULTIPLAYER_ROOMS.get === 'function') {
    return env.MULTIPLAYER_ROOMS.get(env.MULTIPLAYER_ROOMS.idFromName(roomCode), { locationHint });
  }
  return env.MULTIPLAYER_ROOMS.getByName(roomCode);
}

// Stable non-cryptographic Analytics Engine sampling key; room codes never
// become a telemetry dimension or visible user identifier.
function telemetryIndex(value) {
  let hash = 2166136261;
  for (const character of String(value || 'unknown')) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return `match-${(hash >>> 0).toString(36)}`;
}

class DurableObjectRoomTransport extends NetworkTransport {
  constructor(roomCode) {
    super({ identity: { provider: 'account', id: 'cloudflare-authority', displayName: 'Neo Nyke Authority' } });
    this.roomCode = roomCode;
    this.peers = new Map();
    this.messageBuckets = new Map();
    this.lastActivityAt = new Map();
    this.pendingReplaceable = new Map();
    this.metrics = { coalescedSnapshots: 0, slowClientDisconnects: 0, maxBufferedBytes: 0 };
    this.maxPeers = MULTIPLAYER_ROOM_LIMIT;
  }

  async createSession(options = {}) {
    if (!this.initialized) await this.initialize();
    this.sessionId = String(options.sessionId || this.roomCode);
    // Local transports include the authority in maxPeers; production stores only
    // browser sockets, so subtract that authority slot here.
    this.maxPeers = Math.max(1, Math.min(MULTIPLAYER_ROOM_LIMIT, Math.trunc(Number(options.maxPeers) || MULTIPLAYER_ROOM_LIMIT + 1) - 1));
    return { sessionId: this.sessionId, authorityPeerId: this.identity.id };
  }

  async joinSession() {
    throw new Error('The Durable Object transport is authority-only');
  }

  attach(peerId, socket, identity, announce = true) {
    if (!this.peers.has(peerId) && this.peers.size >= this.maxPeers) {
      try { socket.close(1008, 'Room connection limit reached'); } catch { /* already closed */ }
      return false;
    }
    this.peers.set(peerId, { socket, identity });
    if (!this.lastActivityAt.has(peerId)) this.lastActivityAt.set(peerId, Date.now());
    if (announce) this._emit('peerConnected', identity);
    return true;
  }

  receive(peerId, data) {
    if (typeof data === 'string' && data.length > MAX_CLIENT_MESSAGE_BYTES) {
      throw new RangeError('Multiplayer message exceeds byte limit');
    }
    const rawBytes = typeof data === 'string'
      ? new TextEncoder().encode(data).byteLength
      : data instanceof ArrayBuffer
        ? data.byteLength
        : ArrayBuffer.isView(data)
          ? data.byteLength
          : MAX_CLIENT_MESSAGE_BYTES + 1;
    if (rawBytes > MAX_CLIENT_MESSAGE_BYTES) throw new RangeError('Multiplayer message exceeds byte limit');
    const now = Date.now();
    const bucket = this.messageBuckets.get(peerId) || {
      updatedAt: now,
      messageTokens: MAX_SOCKET_MESSAGES_PER_SECOND * 2,
      byteTokens: MAX_SOCKET_BYTES_PER_SECOND * 2,
    };
    const elapsedSeconds = Math.max(0, now - bucket.updatedAt) / 1000;
    bucket.updatedAt = now;
    bucket.messageTokens = Math.min(MAX_SOCKET_MESSAGES_PER_SECOND * 2,
      bucket.messageTokens + elapsedSeconds * MAX_SOCKET_MESSAGES_PER_SECOND);
    bucket.byteTokens = Math.min(MAX_SOCKET_BYTES_PER_SECOND * 2,
      bucket.byteTokens + elapsedSeconds * MAX_SOCKET_BYTES_PER_SECOND);
    if (bucket.messageTokens < 1 || bucket.byteTokens < rawBytes) {
      this.messageBuckets.set(peerId, bucket);
      throw new RangeError('Multiplayer message rate limit exceeded');
    }
    bucket.messageTokens -= 1;
    bucket.byteTokens -= rawBytes;
    this.messageBuckets.set(peerId, bucket);
    const message = JSON.parse(typeof data === 'string' ? data : new TextDecoder().decode(data));
    this.lastActivityAt.set(peerId, now);
    this._emit('message', peerId, message, getDeliveryIntent(message.type));
    return message;
  }

  detach(peerId, reason = 'disconnected') {
    const peer = this.peers.get(peerId);
    if (!peer) return false;
    this.peers.delete(peerId);
    this.messageBuckets.delete(peerId);
    this.lastActivityAt.delete(peerId);
    Array.from(this.pendingReplaceable.keys()).forEach(key => {
      if (key.startsWith(`${peerId}|`)) this.pendingReplaceable.delete(key);
    });
    this._emit('peerDisconnected', peer.identity, reason);
    return true;
  }

  send(peerId, message, delivery = {}) {
    return this.sendSerialized(peerId, encodeMultiplayerMessage(message), delivery);
  }

  sendSerialized(peerId, serialized, delivery = {}) {
    const peer = this.peers.get(String(peerId));
    const wireBytes = multiplayerWireBytes(serialized);
    // Socket close delivery and the 20 Hz room timer can race by one turn.
    // Treat that ordinary stale-recipient window as a dropped delivery so one
    // departing browser can never abort the authoritative tick for its room.
    // The WebSocket close/error handler remains responsible for detach and the
    // reconnect reservation.
    if (!peer || peer.socket.readyState !== 1) {
      return { queued: false, dropped: true, reason: 'peer-unavailable', wireBytes };
    }
    const bufferedAmount = Math.max(0, Number(peer.socket.bufferedAmount) || 0);
    this.metrics.maxBufferedBytes = Math.max(this.metrics.maxBufferedBytes, bufferedAmount);
    if (bufferedAmount >= SLOW_CLIENT_BUFFER_CLOSE_BYTES) {
      this.metrics.slowClientDisconnects += 1;
      this.disconnectPeer(peerId, 'slow-client');
      return { queued: false, dropped: true, reason: 'slow-client', wireBytes };
    }
    const channel = String(delivery?.channel || 'control');
    const pendingKey = `${peerId}|${channel}`;
    if (delivery?.replaceable === true && bufferedAmount >= SLOW_CLIENT_BUFFER_WARNING_BYTES) {
      // A WebSocket cannot be unreliable. Coalescing replaceable snapshots
      // bounds the server-side queue until the receiver catches up.
      this.pendingReplaceable.set(pendingKey, serialized);
      this.metrics.coalescedSnapshots += 1;
      return { queued: true, dropped: true, reason: 'coalesced', wireBytes };
    }
    this.pendingReplaceable.delete(pendingKey);
    peer.socket.send(serialized);
    return { queued: true, dropped: false, wireBytes };
  }

  broadcast(message, delivery = {}) {
    const serialized = encodeMultiplayerMessage(message);
    const results = [];
    this.peers.forEach((_peer, peerId) => {
      try { results.push(this.sendSerialized(peerId, serialized, delivery)); } catch { /* disconnect cleanup handles stale sockets */ }
    });
    return results;
  }

  getPeerIdentity(peerId) {
    const identity = this.peers.get(String(peerId))?.identity;
    return identity ? { ...identity } : null;
  }

  disconnectPeer(peerId, reason = 'authority-disconnect') {
    const peer = this.peers.get(String(peerId));
    if (!peer) return false;
    try { peer.socket.close(1008, String(reason).slice(0, 96)); } catch { /* already closed */ }
    return this.detach(String(peerId), reason);
  }
}

export class MultiplayerRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.roomCode = normalizeRoomCode(ctx.id?.name) || 'UNKNOWN';
    this.region = 'auto';
    this.transport = new DurableObjectRoomTransport(this.roomCode);
    // A hibernated lobby may reconstruct this class for a heartbeat, close, or
    // alarm. Delay floor generation and simulation wiring until a route actually
    // needs authority state.
    this.authority = null;
    this.startPromise = null;
    this.tickTimer = null;
    this.checkpointWrite = null;
    this.checkpointQueued = false;
    this.lastCheckpointTick = -1;
    this.lastCheckpointRevision = -1;
    this.lastIdleSweepAt = 0;
    this.nextTickAt = null;
    this.tickMetrics = {
      ticks: 0,
      catchUpTicks: 0,
      overruns: 0,
      maxDriftMs: 0,
      tickWorkMs: 0,
      maxTickWorkMs: 0,
      tickWorkSamples: 0,
      checkpointFailures: 0,
      maxCheckpointCompletionMs: 0,
    };
    this.lastTelemetryAt = 0;
    if (typeof WebSocketRequestResponsePair === 'function') {
      this.ctx.setWebSocketAutoResponse?.(
        new WebSocketRequestResponsePair(SOCKET_HEARTBEAT_REQUEST, SOCKET_HEARTBEAT_RESPONSE),
      );
    }
  }

  createAuthority(room = {}) {
    const mode = ['rival', 'boss_rush'].includes(room.mode) ? room.mode : 'coop';
    const maxPlayers = Math.max(2, Math.min(MULTIPLAYER_ROOM_LIMIT,
      Math.trunc(Number(room.maxPlayers) || MULTIPLAYER_ROOM_LIMIT)));
    const authority = new MultiplayerRoomAuthority({
      transport: this.transport,
      sessionId: this.roomCode,
      matchId: `cloudflare-${this.roomCode}`,
      matchSeed: `cloudflare-${this.roomCode}`,
      minPlayers: mode === 'rival' ? 2 : MULTIPLAYER_MIN_PLAYERS,
      maxPlayers,
      mode,
      visibility: normalizeLobbyVisibility(room.visibility),
      pauseMode: normalizePauseMode(room.pauseMode),
      deferFloorGeneration: true,
      difficultyKey: room.difficultyKey,
      difficulty: room.difficulty,
    });
    authority.mode = mode;
    authority.simulation.state.matchRules = {
      mode,
      gameMode: mode,
      difficultyKey: authority.difficulty.key || 'medium',
      difficulty: authority.difficulty,
      friendlyFire: mode === 'rival',
      reviveEnabled: mode === 'coop',
      floorAdvance: mode === 'rival' ? 'first' : 'all-living',
      sharedDiscovery: mode === 'coop',
      pauseMode: authority.pauseMode,
    };
    return authority;
  }

  async ensureStarted(roomHint = null) {
    if (!this.startPromise) {
      this.startPromise = (async () => {
        const room = roomHint || await this.ctx.storage.get('room');
        if (!room) return false;
        // DurableObjectId is an opaque identifier: it does not reliably expose
        // the human room code supplied to getByName(). The persisted room row
        // is therefore the authority for the protocol session ID.
        this.roomCode = normalizeRoomCode(room.roomCode) || this.roomCode;
        this.transport.roomCode = this.roomCode;
        this.region = room.region || 'auto';
        this.authority = this.createAuthority(room);
        const checkpoint = await this.ctx.storage.get('checkpoint');
        if (checkpoint?.serialized && GameState) {
          if (checkpoint.checksum && checkpoint.checksum !== telemetryIndex(checkpoint.serialized)) {
            throw new Error('Multiplayer checkpoint integrity check failed');
          }
          const restored = GameState.deserialize(checkpoint.serialized);
          this.authority.simulation.state = restored;
          if (restored.randomState) this.authority.simulation.random.restore(restored.randomState);
          this.authority.restoreRuntimeCheckpoint?.(checkpoint.runtime);
          this.lastCheckpointTick = Math.max(-1, Math.trunc(Number(checkpoint.tick) || 0));
          this.lastCheckpointRevision = Math.max(-1, Math.trunc(Number(
            checkpoint.persistenceRevision ?? checkpoint.runtime?.persistenceRevision,
          ) || 0));
        }
        await this.authority.start();
        this.restoreAcceptedSockets();
        this.syncTicking();
        return true;
      })().catch(error => {
        this.startPromise = null;
        this.authority = null;
        throw error;
      });
    }
    return this.startPromise;
  }

  recordTiming(event, details = {}) {
    const diagnosticId = this.authority?.diagnosticSessionByPeer?.values?.().next().value;
    if (!diagnosticId) return false;
    const now = Date.now();
    if (!this.timingLogWindow || now - this.timingLogWindow.startedAt >= 60000) {
      this.timingLogWindow = { startedAt: now, counts: new Map() };
    }
    // Diagnostic clients cannot turn normal per-tick work into unbounded logs.
    const count = this.timingLogWindow.counts.get(event) || 0;
    if (count >= 30) return false;
    this.timingLogWindow.counts.set(event, count + 1);
    try {
      console.log(JSON.stringify({
        event: `multiplayer.${event}`, at: now,
        room: telemetryIndex(this.roomCode), diagnosticSession: telemetryIndex(diagnosticId),
        ...details,
      }));
    } catch { /* Diagnostics must never interrupt authoritative play. */ }
    return true;
  }

  observeCheckpointFlush(details) {
    if (!this.authority?.diagnosticSessionByPeer?.size || typeof this.ctx.storage.sync !== 'function') return;
    // put() can resolve after buffering a write. Observe actual disk completion
    // only for diagnostic sessions, without awaiting it in the gameplay path.
    const task = Promise.resolve().then(() => this.ctx.storage.sync()).then(
      () => this.recordTiming('checkpoint-flush', { ...details, completionMs: Math.max(0, Date.now() - details.startedAt), succeeded: true }),
      () => this.recordTiming('checkpoint-flush', { ...details, completionMs: Math.max(0, Date.now() - details.startedAt), succeeded: false }),
    );
    this.ctx.waitUntil(task);
  }

  persistCheckpoint(options = {}) {
    if (!this.authority) return Promise.resolve(false);
    const force = options.force === true;
    const tick = Math.max(0, Math.trunc(Number(this.authority.simulation.state.tick) || 0));
    const persistenceRevision = Math.max(0, Math.trunc(Number(this.authority.persistenceRevision) || 0));
    if (force && tick <= this.lastCheckpointTick && persistenceRevision <= this.lastCheckpointRevision) {
      return Promise.resolve(false);
    }
    if (!force) {
      if (this.authority.simulation.state.status !== 'running') return Promise.resolve(false);
      if (tick <= this.lastCheckpointTick || tick - this.lastCheckpointTick < CHECKPOINT_INTERVAL_TICKS) {
        return Promise.resolve(false);
      }
    }
    if (this.checkpointWrite) {
      // The in-flight periodic write already represents this cadence window.
      // Only a lifecycle boundary needs a guaranteed follow-up snapshot.
      this.checkpointQueued = this.checkpointQueued || force;
      return this.checkpointWrite;
    }
    const startedAt = Date.now();
    const serialized = this.authority.simulation.serialize();
    const checkpoint = {
      version: 2,
      serialized,
      checksum: telemetryIndex(serialized),
      runtime: this.authority.exportRuntimeCheckpoint?.() || null,
      tick,
      persistenceRevision,
      saveRevision: this.authority.simulation.state.runServices?.saveRevision || 0,
      status: this.authority.simulation.state.status,
      connectedPlayers: this.authority.playerIdByPeer.size,
      updatedAt: Date.now(),
    };
    this.checkpointStartedAt = startedAt;
    this.checkpointStartedTick = tick;
    let succeeded = false;
    this.checkpointWrite = this.ctx.storage.put('checkpoint', checkpoint).then(() => {
      succeeded = true;
      this.lastCheckpointTick = Math.max(this.lastCheckpointTick, tick);
      this.lastCheckpointRevision = Math.max(this.lastCheckpointRevision, persistenceRevision);
      return true;
    }).catch(error => {
      this.tickMetrics.checkpointFailures += 1;
      throw error;
    }).finally(() => {
      // Preparation plus put() promise resolution, which may only buffer the
      // write. The diagnostic checkpoint-flush event observes disk completion.
      const completionMs = Math.max(0, Date.now() - startedAt);
      this.tickMetrics.maxCheckpointCompletionMs = Math.max(Number(this.tickMetrics.maxCheckpointCompletionMs) || 0, completionMs);
      this.recordTiming?.('checkpoint', {
        tick, startedAt, completionMs, forced: force, succeeded,
        completionKind: 'write-buffer',
        serializedChars: serialized.length, persistenceRevision,
      });
      this.checkpointWrite = null;
      this.checkpointStartedAt = null;
      this.checkpointStartedTick = null;
      if (this.checkpointQueued) {
        this.checkpointQueued = false;
        const followUp = this.persistCheckpoint({ force: true });
        this.ctx.waitUntil(followUp);
      }
    });
    this.observeCheckpointFlush?.({ tick, startedAt, forced: force, serializedChars: serialized.length, persistenceRevision });
    this.ctx.waitUntil(this.checkpointWrite);
    return this.checkpointWrite;
  }

  restoreAcceptedSockets() {
    const sockets = this.ctx.getWebSockets?.() || [];
    sockets.forEach(socket => {
      const attachment = socket.deserializeAttachment?.();
      const peerId = String(attachment?.peerId || '');
      const identity = attachment?.identity;
      if (!peerId || !identity?.id) {
        try { socket.close(1008, 'Missing room identity'); } catch { /* already closed */ }
        return;
      }
      if (!this.transport.attach(peerId, socket, identity, false)) return;
      // CLIENT_HELLO is short-lived handshake state, not durable game state.
      // Keep it with the hibernatable socket so JOIN_MATCH can follow a wake
      // without forcing a storage write for the hello itself.
      if (attachment.helloAccepted === true && !this.authority.peerRecords.has(peerId)) {
        this.authority.peerRecords.set(peerId, { helloAccepted: true, rejected: false });
      }
    });
  }

  socketAttachment(socket) {
    const attachment = socket?.deserializeAttachment?.();
    return attachment && typeof attachment === 'object' ? attachment : null;
  }

  ensureSocketAttached(socket) {
    const attachment = this.socketAttachment(socket);
    const peerId = String(attachment?.peerId || '');
    if (!peerId || !attachment?.identity?.id) return null;
    if (!this.transport.peers.has(peerId)
      && !this.transport.attach(peerId, socket, attachment.identity, false)) return null;
    return { peerId, identity: attachment.identity };
  }

  acceptedSockets() {
    return this.ctx.getWebSockets?.() || [];
  }

  pendingSockets() {
    return this.acceptedSockets().filter(socket => this.socketAttachment(socket)?.joined !== true);
  }

  async scheduleHandshakeAlarm(deadlineAt) {
    const current = await this.ctx.storage.getAlarm();
    if (current == null || deadlineAt < current) await this.ctx.storage.setAlarm(deadlineAt);
  }

  async clearAlarmIfAllSocketsJoined() {
    if (this.acceptedSockets().length === 0 || this.pendingSockets().length > 0) return;
    if (await this.ctx.storage.getAlarm() != null) await this.ctx.storage.deleteAlarm();
  }

  emptyRoomTtl() {
    return this.authority?.simulation.state.status === 'running'
      ? EMPTY_ROOM_TTL_MS
      : ABANDONED_LOBBY_TTL_MS;
  }

  async scheduleCleanupIfEmpty() {
    if (this.acceptedSockets().length > 0) return false;
    await this.ctx.storage.setAlarm(Date.now() + this.emptyRoomTtl());
    return true;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/initialize' && request.method === 'POST') return this.initializeRoom(request);
    if (url.pathname === '/info' && request.method === 'GET') return this.roomInfo();
    if (url.pathname === '/socket' && request.method === 'GET') return this.openSocket(request);
    return json({ error: 'Room route not found' }, 404);
  }

  async initializeRoom(request) {
    const existing = await this.ctx.storage.get('room');
    if (existing) return json({ error: 'Room code collision' }, 409);
    const options = await request.json().catch(() => ({}));
    const mode = ['rival', 'boss_rush'].includes(options.mode) ? options.mode : 'coop';
    const maxPlayers = Math.max(2, Math.min(MULTIPLAYER_ROOM_LIMIT, Math.trunc(Number(options.maxPlayers) || MULTIPLAYER_ROOM_LIMIT)));
    const difficulty = normalizeRoomDifficulty(options);
    const pauseMode = normalizePauseMode(options.pauseMode);
    const requestedRoomCode = normalizeRoomCode(options.roomCode);
    if (!requestedRoomCode) return json({ error: 'Room code is required' }, 400);
    this.roomCode = requestedRoomCode;
    this.transport.roomCode = requestedRoomCode;
    const room = {
      roomCode: requestedRoomCode,
      createdAt: Date.now(),
      maxPlayers,
      mode,
      visibility: normalizeLobbyVisibility(options.visibility),
      pauseMode,
      difficultyKey: difficulty.key,
      difficulty,
      region: normalizeRegionHint(options.region),
      status: 'waiting',
    };
    await this.ctx.storage.put('room', room);
    await this.ctx.storage.setAlarm(Date.now() + ABANDONED_LOBBY_TTL_MS);
    return json(room, 201);
  }

  async roomInfo() {
    const room = await this.ctx.storage.get('room');
    if (!room) return json({ error: 'Room not found' }, 404);
    let status;
    let players;
    let pauseMode = normalizePauseMode(room.pauseMode);
    if (this.authority) {
      status = this.authority.simulation.state.status;
      players = this.authority.playerIdByPeer.size;
      pauseMode = normalizePauseMode(this.authority.pauseMode);
    } else {
      // The compact fields live in the same checkpoint row as the game save.
      // Reading them avoids constructing a generated floor merely to answer a
      // lobby availability request.
      const checkpoint = await this.ctx.storage.get('checkpoint');
      status = checkpoint?.status;
      players = Number(checkpoint?.connectedPlayers);
      if (!status && checkpoint?.serialized) {
        try { status = JSON.parse(checkpoint.serialized)?.status; } catch { /* legacy/corrupt checkpoint */ }
      }
      if (!Number.isFinite(players) && Array.isArray(checkpoint?.runtime?.playerIdByPeer)) {
        players = checkpoint.runtime.playerIdByPeer.length;
      }
      pauseMode = normalizePauseMode(checkpoint?.runtime?.pauseMode || pauseMode);
    }
    status = ['waiting', 'starting', 'running', 'ended'].includes(status) ? status : room.status;
    players = Math.max(0, Math.trunc(Number(players) || 0));
    return json({
      ...room,
      pauseMode,
      status,
      players,
      joinable: status === 'waiting' && players < room.maxPlayers,
    });
  }

  async openSocket(request) {
    const room = await this.ctx.storage.get('room');
    if (!room) return json({ error: 'Room not found' }, 404);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return json({ error: 'Expected WebSocket upgrade' }, 426);
    }
    const sockets = this.acceptedSockets();
    if (sockets.length >= room.maxPlayers) {
      return json({ error: 'Room is full' }, 409);
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const peerId = `guest-${crypto.randomUUID()}`;
    const identity = { provider: 'guest', id: peerId, displayName: `Player ${sockets.length + 1}` };
    this.ctx.acceptWebSocket(server);
    const connectedAt = Date.now();
    server.serializeAttachment({
      peerId,
      identity,
      helloAccepted: false,
      joined: false,
      connectedAt,
    });
    if (!this.transport.attach(peerId, server, identity)) {
      return json({ error: 'Room connection limit reached' }, 409);
    }
    await this.scheduleHandshakeAlarm(connectedAt + SOCKET_HANDSHAKE_TIMEOUT_MS);
    this.syncTicking();
    return new Response(null, { status: 101, webSocket: client });
  }

  ensureTicking() {
    if (this.tickTimer !== null || !this.authority
      || this.authority.simulation.state.status !== 'running'
      || this.authority.authorityPaused
      || this.authority.playerIdByPeer.size === 0) return;
    this.nextTickAt = Date.now() + ROOM_TICK_INTERVAL_MS;
    this.tickTimer = setInterval(() => {
      if (this.authority.playerIdByPeer.size === 0 || this.authority.simulation.state.status !== 'running'
        || this.authority.authorityPaused) {
        this.stopTicking();
        return;
      }
      const idleDisconnects = this.disconnectIdlePlayers();
      if (this.authority.playerIdByPeer.size === 0) {
        if (idleDisconnects > 0) this.persistCheckpoint({ force: true });
        this.stopTicking();
        return;
      }
      if (this.authority.simulation.state.elapsedSeconds >= MAX_ACTIVE_MATCH_SECONDS) {
        this.authority.endMatch?.('match-time-limit');
        this.persistCheckpoint({ force: true });
        this.stopTicking();
        return;
      }
      const now = Date.now();
      if (now < this.nextTickAt) return;
      const driftMs = Math.max(0, now - this.nextTickAt);
      if (driftMs >= ROOM_TICK_INTERVAL_MS) {
        this.recordTiming?.('tick-delay', {
          tick: this.authority.simulation.state.tick, expectedAt: this.nextTickAt, driftMs,
          checkpointPending: !!this.checkpointWrite,
          checkpointTick: this.checkpointWrite ? this.checkpointStartedTick : null,
          checkpointPendingMs: this.checkpointWrite ? Math.max(0, now - this.checkpointStartedAt) : 0,
        });
      }
      const dueTicks = 1 + Math.floor(driftMs / ROOM_TICK_INTERVAL_MS);
      const tickCount = Math.min(MAX_TICK_CATCH_UP_STEPS, dueTicks);
      this.tickMetrics.ticks += tickCount;
      this.tickMetrics.maxDriftMs = Math.max(this.tickMetrics.maxDriftMs, driftMs);
      if (tickCount > 1) {
        this.tickMetrics.catchUpTicks += tickCount - 1;
        this.tickMetrics.overruns += 1;
      }
      // Preserve the fixed deadline instead of restarting a 50 ms period at
      // every late callback. Otherwise even 2–3 ms of scheduler overhead per
      // callback permanently slows the game. Large stalls still discard work
      // beyond the catch-up cap, retaining only the next fractional interval.
      this.nextTickAt += dueTicks * ROOM_TICK_INTERVAL_MS;
      const previousFloor = Number(this.authority.simulation.state.floorNumber || 1);
      const previousRevision = Number(this.authority.simulation.state.runServices?.saveRevision || 0);
      const workStartedAt = performance.now();
      this.authority.step(tickCount);
      // Useful in local profiles; production Workers clocks can remain frozen
      // through synchronous work. A zero here is not a CPU-time measurement.
      const tickWorkMs = performance.now() - workStartedAt;
      this.tickMetrics.tickWorkMs += tickWorkMs;
      this.tickMetrics.maxTickWorkMs = Math.max(this.tickMetrics.maxTickWorkMs, tickWorkMs);
      this.tickMetrics.tickWorkSamples += 1;
      const crossedBoundary = Number(this.authority.simulation.state.floorNumber || 1) !== previousFloor
        || Number(this.authority.simulation.state.runServices?.saveRevision || 0) !== previousRevision
        || this.authority.simulation.state.status !== 'running';
      this.persistCheckpoint({ force: crossedBoundary || idleDisconnects > 0 });
      this.flushTelemetry();
      if (this.authority.simulation.state.status !== 'running') this.stopTicking();
    }, ROOM_TICK_INTERVAL_MS);
  }

  disconnectIdlePlayers(now = Date.now()) {
    if (!this.authority || now - this.lastIdleSweepAt < 1000) return 0;
    this.lastIdleSweepAt = now;
    let disconnected = 0;
    Array.from(this.authority.playerIdByPeer.keys()).forEach(peerId => {
      const lastActivity = this.transport.lastActivityAt.get(peerId) || now;
      if (now - lastActivity < ACTIVE_PLAYER_IDLE_TIMEOUT_MS) return;
      if (this.transport.disconnectPeer(peerId, 'idle-timeout')) disconnected += 1;
    });
    return disconnected;
  }

  stopTicking() {
    if (this.tickTimer === null) return;
    clearInterval(this.tickTimer);
    this.tickTimer = null;
    this.nextTickAt = null;
  }

  flushTelemetry(force = false) {
    const now = Date.now();
    if (!force && now - this.lastTelemetryAt < MULTIPLAYER_TELEMETRY_INTERVAL_MS) return false;
    this.lastTelemetryAt = now;
    const state = this.authority?.simulation.state;
    const authorityMetrics = this.authority?.metrics || {};
    const maximumAckLag = Math.max(0, ...Array.from(this.authority?.lastSnapshotSentByPeer || [])
      .map(([peerId, sent]) => Math.max(0, Number(sent) - Number(this.authority.lastSnapshotAckByPeer.get(peerId) ?? -1))));
    const diagnosticId = Array.from(this.authority?.diagnosticSessionByPeer?.values?.() || [])[0];
    try {
      this.env.MULTIPLAYER_ANALYTICS?.writeDataPoint?.({
        // blobs: region, mode, status. doubles: scheduler/network health.
        blobs: [
          this.region,
          String(this.authority?.mode || 'coop'),
          String(state?.status || 'waiting'),
          diagnosticId ? telemetryIndex(diagnosticId) : 'diagnostics-off',
        ],
        doubles: [
          this.tickMetrics.maxDriftMs,
          this.tickMetrics.catchUpTicks,
          this.tickMetrics.overruns,
          this.tickMetrics.checkpointFailures,
          this.transport.metrics.coalescedSnapshots,
          this.transport.metrics.slowClientDisconnects,
          this.transport.metrics.maxBufferedBytes,
          this.authority?.playerIdByPeer.size || 0,
          this.tickMetrics.tickWorkSamples ? this.tickMetrics.tickWorkMs / this.tickMetrics.tickWorkSamples : 0,
          this.tickMetrics.maxTickWorkMs,
          Number(authorityMetrics.snapshotBytes || 0),
          Number(authorityMetrics.maxSnapshotBytes || 0),
          Number(authorityMetrics.droppedSnapshots || 0),
          Number(authorityMetrics.degradedSnapshotSkips || 0),
          Number(authorityMetrics.snapshotResyncs || 0),
          maximumAckLag,
          Object.keys(state?.enemies || {}).length,
          Object.keys(state?.projectiles || {}).length,
          Object.keys(state?.abilityEntities || {}).length,
          Number(this.tickMetrics.maxCheckpointCompletionMs || 0),
        ],
        indexes: [telemetryIndex(this.roomCode)],
      });
      this.tickMetrics.maxDriftMs = 0;
      this.tickMetrics.catchUpTicks = 0;
      this.tickMetrics.overruns = 0;
      this.tickMetrics.tickWorkMs = 0;
      this.tickMetrics.maxTickWorkMs = 0;
      this.tickMetrics.tickWorkSamples = 0;
      this.tickMetrics.checkpointFailures = 0;
      this.tickMetrics.maxCheckpointCompletionMs = 0;
      this.transport.metrics.coalescedSnapshots = 0;
      this.transport.metrics.slowClientDisconnects = 0;
      this.transport.metrics.maxBufferedBytes = 0;
      authorityMetrics.snapshotBytes = 0;
      authorityMetrics.maxSnapshotBytes = 0;
      authorityMetrics.droppedSnapshots = 0;
      authorityMetrics.degradedSnapshotSkips = 0;
      authorityMetrics.snapshotResyncs = 0;
      return true;
    } catch { return false; }
  }

  syncTicking() {
    if (this.authority?.simulation.state.status === 'running' && !this.authority.authorityPaused
      && this.authority.playerIdByPeer.size > 0) this.ensureTicking();
    else this.stopTicking();
  }

  async webSocketMessage(socket, message) {
    if (!await this.ensureStarted()) {
      try { socket.close(1008, 'Room no longer exists'); } catch { /* already closed */ }
      return;
    }
    const attached = this.ensureSocketAttached(socket);
    if (!attached) {
      try { socket.close(1008, 'Missing room identity'); } catch { /* already closed */ }
      return;
    }
    const previousStatus = this.authority.simulation.state.status;
    const previousPersistenceRevision = this.authority.persistenceRevision;
    const wasJoined = this.authority.playerIdByPeer.has(attached.peerId);
    try {
      this.transport.receive(attached.peerId, message);
    } catch {
      this.transport.disconnectPeer(attached.peerId, 'invalid-message');
      this.syncTicking();
      if (wasJoined) await this.persistCheckpoint({ force: true });
      return;
    }
    const currentStatus = this.authority.simulation.state.status;
    const peerRecord = this.authority.peerRecords.get(attached.peerId);
    if (peerRecord?.rejected) {
      this.transport.disconnectPeer(attached.peerId, 'join-rejected');
      this.syncTicking();
      return;
    }
    const attachment = this.socketAttachment(socket);
    if (peerRecord?.helloAccepted && attachment?.helloAccepted !== true) {
      socket.serializeAttachment({ ...attachment, helloAccepted: true });
    }
    if (this.authority.playerIdByPeer.has(attached.peerId)) {
      const joinedAttachment = this.socketAttachment(socket);
      if (joinedAttachment?.joined !== true) {
        socket.serializeAttachment({ ...joinedAttachment, joined: true });
        await this.clearAlarmIfAllSocketsJoined();
      }
    }
    this.syncTicking();
    if (currentStatus !== previousStatus
      || (this.authority.playerIdByPeer.has(attached.peerId)
        && this.authority.persistenceRevision !== previousPersistenceRevision)) {
      await this.persistCheckpoint({ force: true });
    }
  }

  async webSocketClose(socket, code, reason) {
    const initialAttachment = this.socketAttachment(socket);
    if (initialAttachment?.joined !== true && !this.authority) {
      // An unauthenticated socket can expire while the room is hibernated.
      // Nothing about it is durable, so do not rebuild a floor just to forget it.
      this.transport.messageBuckets.delete(String(initialAttachment?.peerId || ''));
      await this.scheduleCleanupIfEmpty();
      try { socket.close(code, reason); } catch { /* runtime may already have closed it */ }
      return;
    }
    if (!await this.ensureStarted()) return;
    const attachment = this.socketAttachment(socket);
    const peerId = String(attachment?.peerId || '');
    const wasJoined = this.authority.playerIdByPeer.has(peerId);
    if (peerId && !this.transport.peers.has(peerId) && wasJoined) {
      this.transport.attach(peerId, socket, attachment.identity, false);
    }
    if (peerId && this.transport.peers.has(peerId)) {
      this.transport.detach(peerId, reason || `socket-${code}`);
    }
    this.syncTicking();
    if (wasJoined) await this.persistCheckpoint({ force: true });
    await this.scheduleCleanupIfEmpty();
    try { socket.close(code, reason); } catch { /* runtime may already have closed it */ }
  }

  async webSocketError(socket) {
    const initialAttachment = this.socketAttachment(socket);
    if (initialAttachment?.joined !== true && !this.authority) {
      this.transport.messageBuckets.delete(String(initialAttachment?.peerId || ''));
      await this.scheduleCleanupIfEmpty();
      return;
    }
    if (!await this.ensureStarted()) return;
    const attachment = this.socketAttachment(socket);
    const peerId = String(attachment?.peerId || '');
    const wasJoined = this.authority.playerIdByPeer.has(peerId);
    if (peerId && !this.transport.peers.has(peerId) && wasJoined) {
      this.transport.attach(peerId, socket, attachment.identity, false);
    }
    if (peerId && this.transport.peers.has(peerId)) this.transport.detach(peerId, 'socket-error');
    this.syncTicking();
    if (wasJoined) await this.persistCheckpoint({ force: true });
    await this.scheduleCleanupIfEmpty();
  }

  async alarm() {
    const sockets = this.acceptedSockets();
    const now = Date.now();
    const pending = sockets.map(socket => ({ socket, attachment: this.socketAttachment(socket) }))
      .filter(entry => entry.attachment?.joined !== true);
    if (pending.length > 0) {
      let nextDeadline = Infinity;
      pending.forEach(({ socket, attachment }) => {
        const deadline = Math.max(0, Number(attachment?.connectedAt) || 0) + SOCKET_HANDSHAKE_TIMEOUT_MS;
        if (deadline > now) {
          nextDeadline = Math.min(nextDeadline, deadline);
          return;
        }
        try { socket.close(1008, 'Multiplayer handshake timed out'); } catch { /* already closed */ }
      });
      if (Number.isFinite(nextDeadline)) await this.ctx.storage.setAlarm(nextDeadline);
      else if (sockets.length === pending.length) {
        await this.ctx.storage.setAlarm(now + ABANDONED_LOBBY_TTL_MS);
      }
      return;
    }
    if (sockets.length > 0) return;
    this.stopTicking();
    await this.ctx.storage.deleteAll();
    try { this.authority?.dispose?.(); } catch { /* best-effort in-memory cleanup */ }
    this.transport = new DurableObjectRoomTransport(this.roomCode);
    this.authority = null;
    this.startPromise = null;
    this.checkpointWrite = null;
    this.checkpointQueued = false;
    this.lastCheckpointTick = -1;
    this.lastCheckpointRevision = -1;
    this.lastIdleSweepAt = 0;
    this.lastTelemetryAt = 0;
    this.region = 'auto';
  }
}

const NOTICES = [
    {
    id: 'release-1-1',
    type: 'update',
    date: '2026-12-15',
    title: "Release 1.1",
    body: "NEO NYKE Release 1.1 is here. bug fix for particles and allies on multiplayer",
    accent: '#7ff4c4',
  },
  
  {
    id: 'release-1-0',
    type: 'update',
    date: '2026-11-12',
    title: "Release 1.0",
    body: "NEO NYKE Release 1.0 is here. Take on the dungeon, explore Survival, face the bosses in Boss Rush, or play local Co-op and PvP. Alternate-mode icons have been refreshed for clearer mode selection.",
    accent: '#7ff4c4',
  },
  {
    id: 'kiah-birthday',
    type: 'birthday',
    mmdd: '04-06',
    title: "Happy Birthday, Kiah!",
    body: "Wishing you an amazing day from everyone in the dungeon.",
    accent: '#f47ebd',
  },
  {
    id: 'christmas',
    type: 'holiday',
    mmdd: '12-25',
    title: "Merry Christmas!",
    body: "The dungeon is decorated. May your runs be merry and your loot be plentiful.",
    accent: '#4caf50',
  },
  {
    id: 'festival-of-lights',
    type: 'holiday',
    mmdd: '12-01',
    mmddEnd: '12-08',
    title: "Festival of Lights",
    body: "The halls of the dungeon glow bright. Happy Hanukkah to all!",
    accent: '#4fc3f7',
  },
  {
    id: 'update-gaming-branch',
    type: 'update',
    date: '2026-05-16',
    title: "GAMING Branch — What's New",
    body: "Birthday cards, inventory pause fix, shop affordability colours, and 2× health HUD. More to come.",
    accent: '#a8c8ff',
  },
];

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

/**
 * Build a JSON HTTP response with shared API headers.
 *
 * @param {unknown} data Payload to serialize as JSON.
 * @param {number} [status=200] HTTP status code.
 * @returns {Response} JSON response object.
 */
function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...CORS_HEADERS },
  });
}

async function readBoundedJson(request, maxBytes = MAX_ROOM_CREATE_BYTES) {
  const declaredBytes = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
    const error = new RangeError('Request body is too large');
    error.status = 413;
    throw error;
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > maxBytes) {
    const error = new RangeError('Request body is too large');
    error.status = 413;
    throw error;
  }
  if (!text.trim()) return {};
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new TypeError();
    return parsed;
  } catch {
    const error = new SyntaxError('Invalid JSON request body');
    error.status = 400;
    throw error;
  }
}

/**
 * Compute current competitive season boundaries.
 * Seasons reset weekly at Monday 00:00 UTC.
 *
 * @param {number} [now=Date.now()] Epoch milliseconds used for calculation.
 * @returns {{seasonId: string, resetAt: string}} Current season metadata.
 */
function getSeasonInfo(now = Date.now()) {
  const date = new Date(now);
  const day = date.getUTCDay();
  const daysSinceMonday = (day + 6) % 7;
  const seasonStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - daysSinceMonday, 0, 0, 0, 0);
  const resetAt = seasonStart + 7 * 24 * 60 * 60 * 1000;
  return {
    seasonId: new Date(seasonStart).toISOString().slice(0, 10),
    resetAt: new Date(resetAt).toISOString(),
  };
}

/**
 * Read current competitive seed from KV.
 * If no seed exists yet, generate and persist one.
 *
 * @param {{STORE: {get: Function, put: Function}}} env Worker environment bindings.
 * @returns {Promise<string>} Seed string.
 */
async function getSeed(env) {
  const val = await env.STORE.get('seed');
  if (val) return val;
  // First run — generate and persist a seed
  const seed = String(Math.floor(Math.random() * 1_000_000_000));
  await env.STORE.put('seed', seed);
  return seed;
}

/**
 * Load leaderboard entries from KV.
 *
 * @param {{STORE: {get: Function}}} env Worker environment bindings.
 * @returns {Promise<Array<object>>} Parsed leaderboard entries.
 */
async function getLeaderboard(env) {
  const val = await env.STORE.get('leaderboard');
  const entries = val ? JSON.parse(val) : [];
  return Array.isArray(entries) ? entries.filter(isEligibleLeaderboardEntry) : [];
}

function isEligibleLeaderboardEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  if (entry.result !== 'win') return false;
  const floorNum = Number(entry.floor);
  const timeNum = Number(entry.time);
  return Number.isInteger(floorNum)
    && floorNum >= COMPETITIVE_WIN_FLOOR
    && floorNum <= MAX_FLOOR
    && Number.isFinite(timeNum)
    && timeNum >= 0
    && timeNum <= MAX_TIME;
}

/**
 * Persist leaderboard entries to KV.
 *
 * @param {{STORE: {put: Function}}} env Worker environment bindings.
 * @param {Array<object>} leaderboard Entries sorted by ranking rules.
 * @returns {Promise<void>}
 */
async function putLeaderboard(env, leaderboard) {
  await env.STORE.put('leaderboard', JSON.stringify(leaderboard));
}

// Simple in-memory rate limiter per CF isolate (resets on cold start).
// For production-grade limiting, use Cloudflare Rate Limiting rules in the dashboard.
const hits = new Map();
let rateLimitOperations = 0;

/**
 * In-isolate request limiter keyed by route and client identifier.
 *
 * @param {string} key Rate limit bucket key.
 * @param {number} max Maximum requests allowed in the current window.
 * @param {number} windowMs Window size in milliseconds.
 * @returns {boolean} True when request is allowed.
 */
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  rateLimitOperations += 1;
  // Isolates are long-lived and client identifiers are unbounded. Periodically
  // remove expired buckets so ordinary traffic cannot become a Worker memory leak.
  if (rateLimitOperations % 256 === 0 || hits.size > 10_000) {
    hits.forEach((value, bucketKey) => {
      if (now > value.reset) hits.delete(bucketKey);
    });
    while (hits.size > 10_000) hits.delete(hits.keys().next().value);
  }
  const entry = hits.get(key) || { count: 0, reset: now + windowMs };
  if (now > entry.reset) { entry.count = 0; entry.reset = now + windowMs; }
  entry.count++;
  hits.set(key, entry);
  return entry.count <= max;
}

async function distributedRateLimit(binding, key) {
  if (typeof binding?.limit !== 'function') return true;
  try {
    const result = await binding.limit({ key: String(key || 'anonymous') });
    return result?.success === true;
  } catch {
    // A configured limiter failing must not turn into an unbounded paid path.
    // Local development has no binding and returns above before this branch.
    return false;
  }
}

function requestCookie(request, name) {
  const cookies = String(request.headers.get('Cookie') || '').split(';');
  const prefix = `${name}=`;
  const match = cookies.find(cookie => cookie.trim().startsWith(prefix));
  return match ? decodeURIComponent(match.trim().slice(prefix.length)) : '';
}

// A staging-only load token allows a controlled browser swarm to exercise the
// normal admission/WebSocket path without weakening public rate limits. The
// binding is intentionally a secret and absent in ordinary development and
// production. Browser WebSockets cannot attach custom headers, so the runner
// also supplies this token in an isolated test cookie.
function hasLoadTestBypass(request, env) {
  const expected = String(env?.MULTIPLAYER_LOAD_TEST_TOKEN || '');
  if (!expected) return false;
  const presented = request.headers.get('X-Neo-Load-Test')
    || requestCookie(request, 'neonyke_load_test');
  return String(presented || '') === expected;
}

/**
 * Main router for all API endpoints.
 *
 * @param {Request} request Incoming Worker request.
 * @param {{STORE?: {get: Function, put: Function}}} env Worker bindings.
 * @returns {Promise<Response>} Route response.
 */
async function handleRequest(request, env) {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const url = new URL(request.url);
  const ip  = request.headers.get('CF-Connecting-IP') || 'unknown';

  // Strip optional /api prefix so routes work both standalone and under Pages
  const path = url.pathname.replace(/^\/api/, '');

  // ── Multiplayer rooms ────────────────────────────────────────────────────
  if (path === '/multiplayer/health' && request.method === 'GET') {
    const available = typeof env?.MULTIPLAYER_ROOMS?.getByName === 'function';
    return json({ ok: available, multiplayer: available }, available ? 200 : 503);
  }

  if (path === '/multiplayer/rooms' && request.method === 'GET') {
    if (!env?.MULTIPLAYER_ROOMS || typeof env?.STORE?.list !== 'function') {
      return json({ error: 'Public lobby directory unavailable' }, 503);
    }
    if (!rateLimit(`room-list:${ip}`, 60, 60_000)) {
      return json({ error: 'Too many public lobby requests' }, 429);
    }
    const requestedLimit = Math.trunc(Number(url.searchParams.get('limit')) || 12);
    const limit = Math.max(1, Math.min(PUBLIC_ROOM_LIST_LIMIT, requestedLimit));
    const indexed = await env.STORE.list({
      prefix: PUBLIC_ROOM_INDEX_PREFIX,
      limit: PUBLIC_ROOM_CANDIDATE_LIMIT,
    });
    const candidates = (Array.isArray(indexed?.keys) ? indexed.keys : [])
      .map(entry => String(entry?.name || '').slice(PUBLIC_ROOM_INDEX_PREFIX.length))
      .map(normalizeRoomCode)
      .filter(Boolean);
    const roomResponses = await Promise.all(candidates.map(async roomCode => {
      try {
        const response = await getRoomStub(env, roomCode).fetch(new Request('https://room.internal/info'));
        if (!response.ok) return null;
        const room = await response.json();
        if (room.visibility !== 'public' || room.joinable !== true) return null;
        return {
          roomCode: room.roomCode,
          mode: room.mode,
          players: room.players,
          maxPlayers: room.maxPlayers,
          difficultyKey: room.difficultyKey,
          pauseMode: normalizePauseMode(room.pauseMode),
          createdAt: room.createdAt,
          visibility: 'public',
        };
      } catch {
        return null;
      }
    }));
    const rooms = roomResponses.filter(Boolean)
      .sort((first, second) => Number(second.createdAt || 0) - Number(first.createdAt || 0))
      .slice(0, limit);
    return json({ rooms, fetchedAt: Date.now() });
  }

  if (path === '/multiplayer/rooms' && request.method === 'POST') {
    if (!env?.MULTIPLAYER_ROOMS) return json({ error: 'MULTIPLAYER_ROOMS binding missing' }, 503);
    const loadTestBypass = hasLoadTestBypass(request, env);
    if (!loadTestBypass && (!rateLimit(`room-create:${ip}`, 10, 60_000)
      || !await distributedRateLimit(env.MULTIPLAYER_CREATE_LIMITER, ip))) {
      return json({ error: 'Too many room creation requests' }, 429);
    }
    let options;
    try {
      options = await readBoundedJson(request);
    } catch (error) {
      return json({ error: error?.message || 'Invalid room creation request' }, Number(error?.status) || 400);
    }
    const mode = ['rival', 'boss_rush'].includes(options.mode) ? options.mode : 'coop';
    const visibility = normalizeLobbyVisibility(options.visibility);
    const maxPlayers = Math.max(2, Math.min(MULTIPLAYER_ROOM_LIMIT, Math.trunc(Number(options.maxPlayers) || MULTIPLAYER_ROOM_LIMIT)));
    const difficulty = normalizeRoomDifficulty(options);
    const pauseMode = normalizePauseMode(options.pauseMode);
    const region = options.region == null || options.region === '' ? null : normalizeRegionHint(options.region);
    if (options.region != null && options.region !== '' && !region) {
      return json({ error: 'Unsupported multiplayer region', code: 'INVALID_REGION' }, 400);
    }

    // A host may ask for a specific code (the lobby's pencil edit). Unlike a
    // generated code we must NOT retry on collision: silently handing back a
    // different code would leave the host telling friends a code that is not
    // their room, and retrying into an existing room would drop them into a
    // stranger's lobby. Claim it or fail loudly.
    if (options.roomCode !== undefined && options.roomCode !== null && options.roomCode !== '') {
      const requested = normalizeRoomCode(options.roomCode);
      if (!requested) return json({ error: 'Invalid room code', code: 'INVALID_ROOM_CODE' }, 400);
      const stub = getRoomStub(env, requested, region);
      const initialized = await stub.fetch(new Request('https://room.internal/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode: requested, mode, maxPlayers, region, visibility, pauseMode, difficultyKey: difficulty.key, difficulty }),
      }));
      if (initialized.status === 409) return json({ error: 'That code is already in use', code: 'ROOM_CODE_TAKEN' }, 409);
      if (!initialized.ok) return json({ error: 'Could not initialize multiplayer room' }, 502);
      const created = {
        roomCode: requested,
        status: 'waiting',
        maxPlayers,
        mode,
        visibility,
        pauseMode,
        difficultyKey: difficulty.key,
        region,
        socketPath: `/api/multiplayer/rooms/${requested}/socket`,
        createdAt: Date.now(),
      };
      await registerPublicRoom(env, created);
      return json(created, 201);
    }

    for (let attempt = 0; attempt < 8; attempt += 1) {
      const roomCode = createRoomCode();
      const stub = getRoomStub(env, roomCode, region);
      const initialized = await stub.fetch(new Request('https://room.internal/initialize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode, mode, maxPlayers, region, visibility, pauseMode, difficultyKey: difficulty.key, difficulty }),
      }));
      if (initialized.status === 409) continue;
      if (!initialized.ok) return json({ error: 'Could not initialize multiplayer room' }, 502);
      const created = {
        roomCode,
        status: 'waiting',
        maxPlayers,
        mode,
        visibility,
        pauseMode,
        difficultyKey: difficulty.key,
        region,
        socketPath: `/api/multiplayer/rooms/${roomCode}/socket`,
        createdAt: Date.now(),
      };
      await registerPublicRoom(env, created);
      return json(created, 201);
    }
    return json({ error: 'Could not allocate a unique room code' }, 503);
  }

  const roomRoute = path.match(/^\/multiplayer\/rooms\/([A-Za-z0-9]+)(\/socket)?$/);
  if (roomRoute && request.method === 'GET') {
    if (!env?.MULTIPLAYER_ROOMS) return json({ error: 'MULTIPLAYER_ROOMS binding missing' }, 503);
    if (roomRoute[2] && request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      // Reject invalid upgrade traffic before invoking a billable Durable Object.
      return json({ error: 'Expected WebSocket upgrade' }, 426);
    }
    const rateKey = roomRoute[2] ? 'room-socket' : 'room-info';
    const rateMax = roomRoute[2] ? 30 : 120;
    const loadTestBypass = hasLoadTestBypass(request, env);
    const distributedAllowed = loadTestBypass || (!roomRoute[2]
      || await distributedRateLimit(env.MULTIPLAYER_SOCKET_LIMITER, ip));
    if (!distributedAllowed || (!loadTestBypass && !rateLimit(`${rateKey}:${ip}`, rateMax, 60_000))) {
      return json({ error: 'Too many multiplayer room requests' }, 429);
    }
    const roomCode = normalizeRoomCode(roomRoute[1]);
    if (!roomCode) return json({ error: 'Invalid room code' }, 400);
    const stub = getRoomStub(env, roomCode);
    if (roomRoute[2]) {
      const forwarded = new Request('https://room.internal/socket', {
        method: 'GET',
        headers: request.headers,
      });
      return stub.fetch(forwarded);
    }
    return stub.fetch(new Request('https://room.internal/info'));
  }

  // ── GET /health ──────────────────────────────────────────────────────────
  if (path === '/health' && request.method === 'GET') {
    if (!env?.STORE) return json({ ok: false, error: 'STORE binding missing' }, 503);
    try {
      await env.STORE.get('seed');
      return json({ ok: true, competitive: true, ...getSeasonInfo() });
    } catch {
      return json({ ok: false, error: 'STORE unavailable' }, 503);
    }
  }

  // ── GET /server-info-testing ────────────────────────────────────────────
  if (path === '/server-info-testing' && request.method === 'GET') {
    if (!rateLimit(`srvinfo:${ip}`, 60, 60_000)) {
      return json({ error: 'Too many requests' }, 429);
    }

    const seed = await getSeed(env);
    const leaderboard = await getLeaderboard(env);
    //const lastWeek = await env.STORE.get('lastWeek-seed');
    


    return json({
      seed,
      winnersCount: leaderboard.length,
      ...getSeasonInfo(),
    });
  }
  

  // ── GET /version ─────────────────────────────────────────────────────────
  if (path === '/version' && request.method === 'GET') {
    return json({ version: '1.0.0' });
  }

  // ── GET /notices ─────────────────────────────────────────────────────────
  if (path === '/notices' && request.method === 'GET') {
    if (!rateLimit(`notices:${ip}`, 60, 60_000)) {
      return json({ error: 'Too many requests' }, 429);
    }
    return json({ notices: NOTICES });
  }

  // ── GET /seed ─────────────────────────────────────────────────────────────
  if (path === '/seed' && request.method === 'GET') {
    if (!rateLimit(`seed:${ip}`, 60, 60_000)) {
      return json({ error: 'Too many requests' }, 429);
    }
    const seed = await getSeed(env);
    return json({ seed, ...getSeasonInfo() });
  }

  // ── GET /leaderboard ──────────────────────────────────────────────────────
  if ((path === '/leaderboard' || path === '/leadbyPage') && request.method === 'GET') {
    if (!rateLimit(`lead:${ip}`, 60, 60_000)) {
      return json({ error: 'Too many requests' }, 429);
    }
    const page      = Math.max(1, parseInt(url.searchParams.get('page')) || 1);
    const pageSize  = 10;
    const startIndex = (page - 1) * pageSize;
    const leaderboard = await getLeaderboard(env);
    const pageData  = leaderboard.slice(startIndex, startIndex + pageSize);
    return json({
      page,
      pageSize,
      totalEntries: leaderboard.length,
      hasMore: startIndex + pageSize < leaderboard.length,
      ...getSeasonInfo(),
      data: pageData,
    });
  }

  // ── POST /leaderboard ─────────────────────────────────────────────────────
  if (path === '/leaderboard' && request.method === 'POST') {
    if (!rateLimit(`submit:${ip}`, 10, 60_000)) {
      return json({ error: 'Too many requests' }, 429);
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return json({ error: 'Invalid JSON' }, 400);
    }

    const { name, floor, seed: runSeed, character, time, result } = body;

    if (!name || floor === undefined || runSeed === undefined || result === undefined) {
      return json({ error: 'Missing required fields: name, floor, seed, result' }, 400);
    }

    if (result !== 'win') {
      return json({ error: 'Only winning competitive runs can enter the leaderboard' }, 400);
    }

    const currentSeed = await getSeed(env);
    if (String(runSeed) !== String(currentSeed)) {
      return json({ error: "Invalid seed for this week's leaderboard" }, 400);
    }

    const floorNum = Number(floor);
    const timeNum  = Number(time) || 0;

    if (!Number.isInteger(floorNum) || floorNum < 1 || floorNum > MAX_FLOOR) {
      return json({ error: 'Invalid floor value' }, 400);
    }
    if (floorNum < COMPETITIVE_WIN_FLOOR) {
      return json({ error: 'Competitive leaderboard entries require a completed winning run' }, 400);
    }
    if (!Number.isFinite(timeNum) || timeNum < 0 || timeNum > MAX_TIME) {
      return json({ error: 'Invalid time value' }, 400);
    }

    const cleanName = String(name).trim().slice(0, 32);
    if (!cleanName) return json({ error: 'Name cannot be blank' }, 400);

    const cleanCharacter = String(character || '').slice(0, 32);
    if (character && !VALID_CHARACTERS.has(cleanCharacter)) {
      return json({ error: 'Invalid character' }, 400);
    }

    const leaderboard = await getLeaderboard(env);
    const entry = {
      name: cleanName,
      floor: floorNum,
      seed: String(runSeed),
      result: 'win',
      seasonId: getSeasonInfo().seasonId,
      character: cleanCharacter,
      time: timeNum,
      submittedAt: Date.now(),
    };

    leaderboard.push(entry);
    leaderboard.sort((a, b) => b.floor - a.floor || a.time - b.time);
    await putLeaderboard(env, leaderboard);

    const rank = leaderboard.indexOf(entry) + 1;
    return json({ ok: true, rank });
  }

  return json({ error: 'Not found' }, 404);
}

// Weekly seed reset — fired by Cron Trigger "0 0 * * 1"
/**
 * Scheduled weekly reset.
 * Generates a new seed and clears leaderboard standings.
 *
 * @param {{STORE: {put: Function}}} env Worker bindings.
 * @returns {Promise<void>}
 */
async function handleScheduled(env) {
  const seed = String(Math.floor(Math.random() * 1_000_000_000));
  await env.STORE.put('seed', seed);
  await env.STORE.put('leaderboard', JSON.stringify([]));

  console.log('Weekly reset: new seed', seed);
}

const SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'geolocation=(), camera=(), microphone=()',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    "connect-src 'self' https://neonyke.davidkozdra.workers.dev wss://neonyke.davidkozdra.workers.dev",
    "worker-src 'self' blob:",
    "font-src 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
};

/**
 * Merge security headers into any response returned by route handlers.
 *
 * @param {Response} response Route response.
 * @returns {Response} Cloned response with security headers.
 */
function addSecurityHeaders(response) {
  if (response.webSocket) return response;
  const res = new Response(response.body, response);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
  return res;
}

export default {
  async fetch(request, env) {
    const response = await handleRequest(request, env);
    return addSecurityHeaders(response);
  },
  async scheduled(_event, env) {
    await handleScheduled(env);
  },
};
