(function initializeWireCodec(root, factory) {
  const compression = typeof require === 'function' ? require('../vendor/fflate-sync.js') : root.NeoNyke?.compression;
  const api = factory(compression);
  const namespace = root.NeoNyke = root.NeoNyke || {};
  namespace.protocol = namespace.protocol || {};
  Object.assign(namespace.protocol, api);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function createWireCodec(compression) {
  'use strict';
  const COMPRESSED_TYPES = new Set(['WORLD_SNAPSHOT', 'INITIAL_STATE', 'GAMEPLAY_EVENT', 'GAMEPLAY_EVENTS', 'FLOOR_TRANSITION']);
  const MAX_WIRE_DECODED_BYTES = 8 * 1024 * 1024;
  const HEADER_BYTES = 8;
  const MAGIC = [78, 89, 75, 1]; // NYK, codec version 1; every frame is independent.
  const EVENT_TABLE_VERSION = 2;
  const MAX_EVENT_TABLE_ROWS = 256; // Matches ProtocolV1's authority batch bound.

  function packEventColumn(values) {
    // Equal values are stored once within this frame. JSON signatures preserve
    // nested values, property order, nulls and all finite number precision.
    const first = JSON.stringify(values[0]);
    if (values.every(value => JSON.stringify(value) === first)) return [0, values[0]];
    const parts = values.map(value => typeof value === 'string' ? /^(.*?)(0|[1-9][0-9]*)$/.exec(value) : null);
    if (parts.every(part => part && part[1] === parts[0][1] && Number.isSafeInteger(Number(part[2])))) {
      const start = Number(parts[0][2]);
      if (parts.every((part, index) => Number(part[2]) === start + index)) return [1, parts[0][1], start];
      return [4, parts[0][1], parts.map(part => Number(part[2]))];
    }
    if (values.every(Number.isSafeInteger)) {
      const deltas = values.slice(1).map((value, index) => value - values[index]);
      if (deltas.every((delta, index) => Number.isSafeInteger(delta) && values[index] + delta === values[index + 1])) {
        const packed = [3, values[0], deltas];
        if (JSON.stringify(packed).length < JSON.stringify(values).length) return packed;
      }
    }
    return [2, values];
  }

  function packEventTable(message) {
    if (message.type !== 'GAMEPLAY_EVENTS' || Object.keys(message.payload || {}).join() !== 'events') return null;
    const events = message.payload.events;
    if (!Array.isArray(events) || !events.length || events.length > MAX_EVENT_TABLE_ROWS) return null;
    const groups = [];
    for (const event of events) {
      if (!event || Object.keys(event).join() !== 'eventId,eventType,data'
        || !event.data || typeof event.data !== 'object' || Array.isArray(event.data)) return null;
      const keys = Object.keys(event.data);
      if (keys.length > 256) return null;
      const signature = JSON.stringify(keys);
      let group = groups[groups.length - 1];
      if (!group || group.signature !== signature) {
        group = { keys, signature, rows: [] };
        groups.push(group);
      }
      group.rows.push([event.eventId, event.eventType, ...keys.map(key => event.data[key])]);
    }
    return [{ ...message, payload: {} }, groups.map(group => [group.rows.length, group.keys,
      group.rows[0].map((_value, index) => packEventColumn(group.rows.map(row => row[index])))])];
  }

  function unpackEventTable(table) {
    const invalid = () => { throw new Error('Invalid multiplayer event table'); };
    if (!Array.isArray(table) || table.length !== 2) invalid();
    const [envelope, groups] = table;
    if (!envelope || envelope.type !== 'GAMEPLAY_EVENTS' || !Array.isArray(groups) || !groups.length || groups.length > MAX_EVENT_TABLE_ROWS) invalid();
    const events = [];
    let expandedBytes = compression.strToU8(JSON.stringify(envelope)).length;
    for (const group of groups) {
      if (!Array.isArray(group) || group.length !== 3) invalid();
      const [count, keys, columns] = group;
      if (!Number.isInteger(count) || count < 1 || events.length + count > MAX_EVENT_TABLE_ROWS || !Array.isArray(keys)
        || keys.length > 256 || keys.some(key => typeof key !== 'string') || new Set(keys).size !== keys.length
        || !Array.isArray(columns) || columns.length !== keys.length + 2) invalid();
      expandedBytes += count * (64 + compression.strToU8(JSON.stringify(keys)).length);
      const values = columns.map(column => {
        if (!Array.isArray(column)) invalid();
        let cells;
        if (column[0] === 0 && column.length === 2) cells = Array(count).fill(column[1]);
        else if (column[0] === 1 && column.length === 3 && typeof column[1] === 'string'
          && Number.isSafeInteger(column[2]) && column[2] >= 0 && Number.isSafeInteger(column[2] + count - 1)) {
          if (expandedBytes + count * (compression.strToU8(column[1]).length + 20) > MAX_WIRE_DECODED_BYTES) {
            throw new RangeError('Authority event table exceeds wire size limit');
          }
          cells = Array.from({ length: count }, (_unused, index) => column[1] + (column[2] + index));
        } else if (column[0] === 2 && column.length === 2 && Array.isArray(column[1]) && column[1].length === count) cells = column[1];
        else if (column[0] === 3 && column.length === 3 && Number.isSafeInteger(column[1])
          && Array.isArray(column[2]) && column[2].length === count - 1 && column[2].every(Number.isSafeInteger)) {
          cells = [column[1]];
          column[2].forEach(delta => {
            const next = cells[cells.length - 1] + delta;
            if (!Number.isSafeInteger(next)) invalid();
            cells.push(next);
          });
        } else if (column[0] === 4 && column.length === 3 && typeof column[1] === 'string'
          && Array.isArray(column[2]) && column[2].length === count
          && column[2].every(value => Number.isSafeInteger(value) && value >= 0)) {
          if (expandedBytes + count * (compression.strToU8(column[1]).length + 20) > MAX_WIRE_DECODED_BYTES) {
            throw new RangeError('Authority event table exceeds wire size limit');
          }
          cells = column[2].map(value => column[1] + value);
        }
        else invalid();
        // A repeated large value must not expand a small frame into unbounded
        // JSON. Check its cost before materializing recipient event objects.
        expandedBytes += column[0] === 0 ? count * compression.strToU8(JSON.stringify(column[1])).length
          : compression.strToU8(JSON.stringify(cells)).length;
        if (expandedBytes > MAX_WIRE_DECODED_BYTES) throw new RangeError('Authority event table exceeds wire size limit');
        return cells;
      });
      for (let index = 0; index < count; index++) events.push({
        eventId: values[0][index], eventType: values[1][index],
        data: Object.fromEntries(keys.map((key, field) => [key, values[field + 2][index]])),
      });
    }
    // Restore independent JSON objects when a constant column held an object;
    // consumer mutation of one event must not change another event's payload.
    return JSON.parse(JSON.stringify({ ...envelope, payload: { events } }));
  }

  function multiplayerWireBytes(wire) {
    return typeof wire === 'string' ? compression.strToU8(wire).byteLength : wire.byteLength;
  }

  function encodeMultiplayerMessage(message, options = {}) {
    const json = JSON.stringify(message);
    // Leave admission, input, chat, credentials, and heartbeat/control traffic
    // as JSON. This codec is exclusively an authority gameplay output format.
    if (options.compress === false || !COMPRESSED_TYPES.has(message?.type) || json.length < 256) return json;
    if (compression.strToU8(json).length > MAX_WIRE_DECODED_BYTES) throw new RangeError('Authority message exceeds wire size limit');
    // Normalize first so optional undefined fields and non-finite numbers keep
    // exactly the original JSON wire semantics. Snapshot frames remain v1.
    const table = message.type === 'GAMEPLAY_EVENTS' ? packEventTable(JSON.parse(json)) : null;
    const input = compression.strToU8(table ? JSON.stringify(table) : json);
    if (input.length > MAX_WIRE_DECODED_BYTES) throw new RangeError('Authority message exceeds wire size limit');
    // Dense status timers contain many near-equal decimal values. A deeper
    // match search reduces their traffic enough for a constrained peer to
    // sustain the recovered 5 Hz cadence. Frames remain independent/lossless;
    // the combat CPU and link gates cover the compression cost together.
    const compressed = compression.deflateSync(input, { level: 6 });
    if (compressed.length + HEADER_BYTES >= input.length) return json;
    const wire = new Uint8Array(compressed.length + HEADER_BYTES);
    wire.set(MAGIC);
    if (table) wire[3] = EVENT_TABLE_VERSION;
    new DataView(wire.buffer).setUint32(4, input.length, true);
    wire.set(compressed, HEADER_BYTES);
    return wire;
  }

  function decodeMultiplayerMessage(wire) {
    if (typeof wire === 'string') {
      if (wire.length > MAX_WIRE_DECODED_BYTES) throw new RangeError('Authority message exceeds wire size limit');
      return JSON.parse(wire);
    }
    const bytes = ArrayBuffer.isView(wire)
      ? new Uint8Array(wire.buffer, wire.byteOffset, wire.byteLength)
      : new Uint8Array(wire);
    if (bytes.length <= HEADER_BYTES || !MAGIC.slice(0, 3).every((value, index) => bytes[index] === value)
      || ![MAGIC[3], EVENT_TABLE_VERSION].includes(bytes[3])) {
      throw new Error('Unknown multiplayer binary frame');
    }
    const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
    if (!length || length > MAX_WIRE_DECODED_BYTES || bytes.length > MAX_WIRE_DECODED_BYTES) {
      throw new RangeError('Authority message exceeds wire size limit');
    }
    // One extra byte detects a dishonest length even when the inflater clips
    // output to the supplied buffer. Allocation stays bounded before inflate.
    const decoded = compression.inflateSync(bytes.subarray(HEADER_BYTES), { out: new Uint8Array(length + 1) });
    if (decoded.length !== length) throw new Error('Invalid multiplayer decoded length');
    const message = JSON.parse(compression.strFromU8(decoded));
    return bytes[3] === EVENT_TABLE_VERSION ? unpackEventTable(message) : message;
  }

  return { encodeMultiplayerMessage, decodeMultiplayerMessage, multiplayerWireBytes, MAX_WIRE_DECODED_BYTES };
});
