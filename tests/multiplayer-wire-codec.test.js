const fs = require('node:fs');
const vm = require('node:vm');
const { inflateRawSync } = require('node:zlib');
const compression = require('../js/vendor/fflate-sync');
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
  function batch(events) {
    return { protocolVersion: 1, type: 'GAMEPLAY_EVENTS', sequence: 40, tick: 100, payload: { events } };
  }

  function eventTableFrame(table) {
    const input = compression.strToU8(JSON.stringify(table));
    const compressed = compression.deflateSync(input);
    const wire = new Uint8Array(compressed.length + 8);
    wire.set([78, 89, 75, 2]);
    new DataView(wire.buffer).setUint32(4, input.length, true);
    wire.set(compressed, 8);
    return wire;
  }

  test('compacts dense hit batches without losing event identities, order or exact values', () => {
    const events = Array.from({ length: 256 }, (_unused, index) => ({
      eventId: `event-${100 + index}`, eventType: 'ENEMY_HIT', data: {
        enemyId: `enemy-${index % 24}`, playerId: 'player-1', damage: 1, absorbed: 0,
        health: 10000 - Math.floor(index / 24), attackKind: 'healing_zone', crit: false, tick: 100,
      },
    }));
    const message = batch(events);
    const wire = encodeMultiplayerMessage(message);
    expect(wire[3]).toBe(2);
    const previousBytes = compression.deflateSync(compression.strToU8(JSON.stringify(message)), { level: 1 }).length + 8;
    expect(wire.length).toBeLessThan(previousBytes * 0.7);
    expect(JSON.stringify(decodeMultiplayerMessage(wire))).toBe(JSON.stringify(message));
    const browser = vm.createContext({ Uint8Array, ArrayBuffer, DataView, TextEncoder, TextDecoder });
    for (const file of ['../js/vendor/fflate-sync.js', '../js/protocol/WireCodec.js']) vm.runInContext(fs.readFileSync(require.resolve(file), 'utf8'), browser);
    // No previous frame/dictionary is required after packet loss or reconnect.
    expect(browser.NeoNyke.protocol.decodeMultiplayerMessage(wire.buffer)).toEqual(message);
    expect(browser.NeoNyke.protocol.encodeMultiplayerMessage(message)).toEqual(wire);
  });

  test('retains changing schemas, nested payloads, omitted versus null fields and numeric edge cases', () => {
    const values = [null, false, true, 0, -0, 0.1, Math.PI, Number.MAX_SAFE_INTEGER, Number.MIN_VALUE,
      '日本語 🗡️', '\u0000', [null, { value: 2 }], { nested: ['constant'] }, undefined, NaN, Infinity];
    for (let seed = 0; seed < 24; seed++) {
      const message = batch(Array.from({ length: 64 }, (_unused, index) => ({
        eventId: `event-${seed % 2 ? '00' : ''}${seed * 70 + index}`, eventType: index % 3 ? 'ENEMY_HIT' : 'PLAYER_HEALED',
        data: { value: values[(index + seed) % values.length], exact: index / 7, ...(index % 2 ? { optional: null } : {}),
          constant: { data: ['same'] }, ...JSON.parse('{"__proto__":{"retained":true}}') },
      })));
      const decoded = decodeMultiplayerMessage(encodeMultiplayerMessage(message));
      expect(JSON.stringify(decoded)).toBe(JSON.stringify(message));
      expect(Object.prototype.retained).toBeUndefined();
      decoded.payload.events[0].data.constant.data[0] = 'changed';
      expect(decoded.payload.events[1].data.constant.data[0]).toBe('same');
    }
  });

  test('rejects invalid event tables and repeated values that exceed the decoded byte budget', () => {
    const envelope = { ...batch([]), payload: {} };
    const columns = [[1, 'event-', 1], [0, 'HIT'], [0, 1]];
    for (const groups of [[], [[257, ['value'], columns]], [[1, ['value', 'value'], columns]],
      [[2, ['value'], [[2, ['e1']], [0, 'HIT'], [0, 1]]]], [[1, ['value'], [[3, 1], [0, 'HIT'], [0, 1]]]],
      [[2, ['value'], [columns[0], columns[1], [3, Number.MAX_SAFE_INTEGER, [1]]]]],
      [[2, ['value'], [columns[0], columns[1], [4, 'id-', [-1, 0]]]]]]) {
      expect(() => decodeMultiplayerMessage(eventTableFrame([envelope, groups]))).toThrow(/event table/);
    }
    for (const column of [[0, 'x'.repeat(150000)], [1, 'x'.repeat(150000), 1], [4, 'x'.repeat(150000), Array(64).fill(1)]]) {
      expect(() => decodeMultiplayerMessage(eventTableFrame([envelope, [[64, ['value'], [columns[0], columns[1], column]]]])))
        .toThrow(/size limit/);
    }
    const unknown = batch([{ eventId: 'e1', eventType: 'HIT', data: { text: 'x'.repeat(1000) }, unexpected: true }]);
    expect(decodeMultiplayerMessage(encodeMultiplayerMessage(unknown))).toEqual(unknown);
  });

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
