#!/usr/bin/env node
'use strict';

// Test-only, loopback-only browser fixture host. Browser clients use the normal
// HTTP lobby API and real WebSocket messages; every outcome is resolved by the
// production LocalMultiplayerAuthority/CampaignSimulation. Fixture controls are
// in-process methods, never remotely accessible HTTP endpoints.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { WebSocketServer } = require('ws');
const { NetworkTransport } = require('../../js/multiplayer/NetworkTransport');
const { getDeliveryIntent } = require('../../js/protocol/ProtocolV1');
const { encodeMultiplayerMessage, multiplayerWireBytes } = require('../../js/protocol/WireCodec');
const { LocalMultiplayerAuthority } = require('../../js/multiplayer/LocalMultiplayerSession');
const { syncCampaignItemStats } = require('../../js/simulation/SharedItemEffectSystem');

const ROOT = path.resolve(__dirname, '../..');
const CODE_PATTERN = /^[A-HJ-NP-Z2-9]{4,8}$/;
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.ogg': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav',
  '.wasm': 'application/wasm',
};

class ItemTestSocketTransport extends NetworkTransport {
  constructor(roomCode) {
    super({ identity: { provider: 'account', id: 'cloudflare-authority', displayName: 'Item Test Authority' } });
    this.roomCode = roomCode;
    this.peers = new Map();
    this.received = [];
    this.sent = [];
  }

  async createSession(options = {}) {
    this.sessionId = String(options.sessionId || this.roomCode);
    return { sessionId: this.sessionId, authorityPeerId: this.identity.id };
  }

  attach(peerId, socket) {
    const identity = { provider: 'guest', id: peerId, displayName: peerId };
    this.peers.set(peerId, { socket, identity });
    this._emit('peerConnected', identity);
    socket.on('message', data => {
      if (data.toString() === '__neo_ping__') {
        socket.send('__neo_pong__');
        return;
      }
      try {
        const message = JSON.parse(data.toString());
        this.received.push({ peerId, message });
        if (this.received.length > 2000) this.received.shift();
        this._emit('message', peerId, message, getDeliveryIntent(message.type));
      } catch (error) {
        socket.close(1002, String(error.message).slice(0, 100));
      }
    });
    socket.on('close', () => {
      if (!this.peers.delete(peerId)) return;
      this._emit('peerDisconnected', identity, 'socket-closed');
    });
  }

  send(peerId, message) {
    const peer = this.peers.get(String(peerId));
    if (!peer || peer.socket.readyState !== 1) return { queued: false, dropped: true };
    this.sent.push({ peerId, message });
    if (this.sent.length > 2000) this.sent.shift();
    const wire = encodeMultiplayerMessage(message);
    peer.socket.send(wire);
    return { queued: true, dropped: false, wireBytes: multiplayerWireBytes(wire) };
  }

  broadcast(message) {
    return Array.from(this.peers.keys(), peerId => this.send(peerId, message));
  }

  getPeerIdentity(peerId) { return this.peers.get(String(peerId))?.identity || null; }
  disconnectPeer(peerId, reason = 'disconnected') {
    const peer = this.peers.get(String(peerId));
    if (!peer) return false;
    peer.socket.close(1000, String(reason).slice(0, 100));
    return true;
  }

  dispose() {
    for (const { socket } of this.peers.values()) socket.terminate();
    this.peers.clear();
    super.dispose();
  }
}

function json(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  let text = '';
  for await (const chunk of request) {
    text += chunk;
    if (Buffer.byteLength(text) > 16384) throw new RangeError('Request too large');
  }
  return text ? JSON.parse(text) : {};
}

function roomInfo(roomCode, room) {
  return {
    roomCode, status: room.authority.simulation.state.status, mode: room.authority.mode,
    visibility: room.authority.visibility, pauseMode: room.authority.pauseMode,
    players: room.authority.playerIdByPeer.size, maxPlayers: room.authority.maxPlayers,
    difficultyKey: room.authority.difficulty.key, createdAt: room.createdAt,
    joinable: room.authority.simulation.state.status === 'waiting',
  };
}

async function startItemAuthorityServer(options = {}) {
  const rooms = new Map();
  let peerSerial = 0;
  let roomSerial = 0;
  let baseUrl = '';
  const server = http.createServer(async (request, response) => {
    try {
      if (request.headers.host !== new URL(baseUrl).host
        || (request.headers.origin && request.headers.origin !== baseUrl)) {
        json(response, 403, { error: 'Loopback test origin required' });
        return;
      }
      const url = new URL(request.url, baseUrl);
      if (url.pathname === '/api/multiplayer/health') {
        json(response, 200, { ok: true, multiplayer: true, testOnly: true });
        return;
      }
      if (url.pathname === '/api/multiplayer/rooms' && request.method === 'POST') {
        const requested = await readJson(request);
        const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        const roomCode = String(requested.roomCode || `TEST${alphabet[roomSerial++ % alphabet.length]}`).toUpperCase();
        if (!CODE_PATTERN.test(roomCode)) return json(response, 400, { error: 'Invalid room code' });
        if (rooms.has(roomCode)) return json(response, 409, { error: 'Room exists', code: 'ROOM_CODE_TAKEN' });
        const transport = new ItemTestSocketTransport(roomCode);
        const authority = new LocalMultiplayerAuthority({
          transport, sessionId: roomCode, matchId: `item-e2e-${roomCode}`,
          matchSeed: options.matchSeed || 'item-e2e-authority', minPlayers: 2,
          maxPlayers: requested.maxPlayers || 4, mode: requested.mode,
          visibility: requested.visibility, pauseMode: requested.pauseMode,
          difficultyKey: requested.difficultyKey, difficulty: requested.difficulty,
        });
        await authority.start();
        const room = { authority, transport, createdAt: Date.now() };
        rooms.set(roomCode, room);
        json(response, 201, roomInfo(roomCode, room));
        return;
      }
      if (url.pathname === '/api/multiplayer/rooms' && request.method === 'GET') {
        json(response, 200, { rooms: Array.from(rooms, ([code, room]) => roomInfo(code, room)) });
        return;
      }
      const roomRoute = url.pathname.match(/^\/api\/multiplayer\/rooms\/([A-Z2-9]+)$/);
      if (roomRoute) {
        const room = rooms.get(roomRoute[1]);
        json(response, room ? 200 : 404, room ? roomInfo(roomRoute[1], room) : { error: 'No such room' });
        return;
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') return json(response, 405, { error: 'Method not allowed' });
      const pathname = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
      // Serve only the public game entry points and asset trees. No repository
      // configuration, test fixtures, or arbitrary filesystem paths are exposed.
      if (!/^\/(?:index\.html|game\.html|manifest\.json|sw\.js|favicon\.ico|(?:js|css|assets)\/)/.test(pathname)) {
        return json(response, 404, { error: 'Not found' });
      }
      const filename = path.resolve(ROOT, `.${pathname}`);
      if (!filename.startsWith(`${ROOT}${path.sep}`) || pathname.split('/').some(part => part.startsWith('.'))) {
        return json(response, 403, { error: 'Invalid asset path' });
      }
      const stat = await fs.promises.stat(filename).catch(() => null);
      if (!stat?.isFile()) return json(response, 404, { error: 'Not found' });
      response.writeHead(200, {
        'Content-Type': MIME[path.extname(filename).toLowerCase()] || 'application/octet-stream',
        'Content-Length': stat.size, 'Cache-Control': 'no-store',
      });
      if (request.method === 'HEAD') response.end();
      else fs.createReadStream(filename).pipe(response);
    } catch (error) {
      json(response, 500, { error: error.message });
    }
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16384 });
  server.on('upgrade', (request, socket, head) => {
    const route = new URL(request.url, baseUrl).pathname.match(/^\/api\/multiplayer\/rooms\/([A-Z2-9]+)\/socket$/);
    const room = route && rooms.get(route[1]);
    if (!room || request.headers.host !== new URL(baseUrl).host
      || (request.headers.origin && request.headers.origin !== baseUrl)) {
      socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, websocket => {
      room.transport.attach(`item-e2e-peer-${++peerSerial}`, websocket);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(Number(options.port || 0), '127.0.0.1', resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  function getRoom(roomCode) {
    const room = rooms.get(String(roomCode));
    if (!room) throw new Error(`Unknown test room: ${roomCode}`);
    return room;
  }
  return {
    baseUrl, rooms,
    read(roomCode) { return getRoom(roomCode).authority.simulation.state.snapshot(); },
    fixture(roomCode, mutate) {
      const { authority } = getRoom(roomCode);
      const state = authority.simulation.state;
      for (const player of Object.values(state.players)) {
        authority.pendingActions[player.id] = [];
        authority.pendingInputs[player.id] = { moveX: 0, moveY: 0, aimDirection: 0, buttons: 0 };
      }
      mutate(state, authority);
      // Fixture teleports and replacements invalidate historical hit-test
      // positions. Real gameplay rebuilds rewind history on subsequent ticks.
      authority.recentStateByTick.clear();
      syncCampaignItemStats(state, { currentTick: state.tick });
      authority.sendFullCorrection();
      return state.snapshot();
    },
    step(roomCode, ticks = 1) {
      const { authority } = getRoom(roomCode);
      authority.step(ticks);
      authority.sendFullCorrection();
      return authority.simulation.state.snapshot();
    },
    async close() {
      for (const { authority } of rooms.values()) authority.dispose();
      await new Promise(resolve => sockets.close(resolve));
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

module.exports = { startItemAuthorityServer };

if (require.main === module) {
  startItemAuthorityServer({ port: Number(process.argv[2] || 0) }).then(server => {
    console.log(JSON.stringify({ baseUrl: server.baseUrl, manualTicks: true, testOnly: true }));
    process.on('SIGINT', async () => { await server.close(); process.exit(0); });
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
