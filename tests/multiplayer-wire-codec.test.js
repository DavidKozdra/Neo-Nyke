const fs = require('node:fs');
const vm = require('node:vm');
const { inflateRawSync } = require('node:zlib');
const {
  encodeMultiplayerMessage, decodeMultiplayerMessage, multiplayerWireBytes, MAX_WIRE_DECODED_BYTES,
} = require('../js/protocol/WireCodec');

function snapshot() {
  return {
    protocolVersion: 1, type: 'WORLD_SNAPSHOT', sequence: 32, tick: 120,
    payload: {
      full: false, baselineSequence: 10,
      entities: { projectiles: Object.fromEntries(Array.from({ length: 24 }, (_, index) => [`projectile-${index}`, {
        id: `projectile-${index}`, roomId: 'room-4-4', ownerId: 'player-1', kind: 'magenta_p90',
        x: 450 + index / 7, y: 350 - index / 3, damage: 22, expiresTick: 136, hitIds: [],
        status: { fire: null, bleed: false }, unusual: ['🗡️', '日本語', '\u0000', '\\', '"'],
      }])) },
      entityPatches: { players: { p1: { remove: ['channel'], merge: { inventory: { set: { length: 0 } } } } } },
    },
  };
}

describe('lossless multiplayer wire compression', () => {
  test('preserves every JSON value and is interoperable with standard raw DEFLATE', () => {
    const message = snapshot();
    const wire = encodeMultiplayerMessage(message);
    expect(wire).toBeInstanceOf(Uint8Array);
    expect(multiplayerWireBytes(wire)).toBeLessThan(Buffer.byteLength(JSON.stringify(message)) / 3);
    expect(decodeMultiplayerMessage(wire)).toEqual(message);
    expect(JSON.parse(inflateRawSync(wire.subarray(8)).toString('utf8'))).toEqual(message);
    // Respect typed-array offsets, as Node WebSockets return Buffer slices.
    const padded = Buffer.concat([Buffer.alloc(19), wire, Buffer.alloc(7)]);
    expect(decodeMultiplayerMessage(padded.subarray(19, -7))).toEqual(message);
  });

  test('decodes independent frames after dropped packets, duplicate delivery and a cold decoder', () => {
    const browser = vm.createContext({ Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder });
    for (const file of ['../js/vendor/fflate-sync.js', '../js/protocol/WireCodec.js']) {
      vm.runInContext(fs.readFileSync(require.resolve(file), 'utf8'), browser);
    }
    const message = snapshot();
    const first = encodeMultiplayerMessage(message);
    message.payload.entities.projectiles['projectile-0'].x = 99.125;
    const latest = encodeMultiplayerMessage(message);
    const decode = browser.NeoNyke.protocol.decodeMultiplayerMessage;
    expect(decode(latest.buffer)).toEqual(message);
    expect(decode(latest.buffer)).toEqual(message);
    expect(decode(first).payload.entities.projectiles['projectile-0'].x).toBe(450);
    expect(browser.NeoNyke.protocol.encodeMultiplayerMessage(message)).toEqual(latest);
  });

  test('keeps client intents, credentials, chat and admission as plain JSON', () => {
    for (const type of ['PLAYER_INPUT', 'CLIENT_HELLO', 'JOIN_MATCH', 'JOIN_ACCEPTED', 'CHAT_MESSAGE', 'PING']) {
      const message = { type, payload: { text: 'repeat'.repeat(200) } };
      const wire = encodeMultiplayerMessage(message);
      expect(typeof wire).toBe('string');
      expect(decodeMultiplayerMessage(wire)).toEqual(message);
    }
    expect(encodeMultiplayerMessage(snapshot(), { compress: false })).toBe(JSON.stringify(snapshot()));
  });

  test('rejects malformed and oversized binary frames before trusting the decoded length', () => {
    const wire = encodeMultiplayerMessage(snapshot());
    expect(() => decodeMultiplayerMessage(wire.subarray(0, 7))).toThrow();
    expect(() => decodeMultiplayerMessage(new Uint8Array(20))).toThrow();
    const corrupt = length => {
      const copy = wire.slice();
      new DataView(copy.buffer).setUint32(4, length, true);
      return copy;
    };
    expect(() => decodeMultiplayerMessage(corrupt(MAX_WIRE_DECODED_BYTES + 1))).toThrow(/size limit/);
    expect(() => decodeMultiplayerMessage(corrupt(0))).toThrow(/size limit/);
    expect(() => decodeMultiplayerMessage(corrupt(10))).toThrow(/decoded length/);
    expect(() => decodeMultiplayerMessage(corrupt(20000))).toThrow(/decoded length/);
    expect(() => decodeMultiplayerMessage(wire.subarray(0, wire.length - 30))).toThrow();
  });
});
