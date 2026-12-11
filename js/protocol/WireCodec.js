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

  function multiplayerWireBytes(wire) {
    return typeof wire === 'string' ? compression.strToU8(wire).byteLength : wire.byteLength;
  }

  function encodeMultiplayerMessage(message, options = {}) {
    const json = JSON.stringify(message);
    // Leave admission, input, chat, credentials, and heartbeat/control traffic
    // as JSON. This codec is exclusively an authority gameplay output format.
    if (options.compress === false || !COMPRESSED_TYPES.has(message?.type) || json.length < 256) return json;
    const input = compression.strToU8(json);
    if (input.length > MAX_WIRE_DECODED_BYTES) throw new RangeError('Authority message exceeds wire size limit');
    const compressed = compression.deflateSync(input, { level: 1 });
    if (compressed.length + HEADER_BYTES >= input.length) return json;
    const wire = new Uint8Array(compressed.length + HEADER_BYTES);
    wire.set(MAGIC);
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
    if (bytes.length <= HEADER_BYTES || !MAGIC.every((value, index) => bytes[index] === value)) {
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
    return JSON.parse(compression.strFromU8(decoded));
  }

  return { encodeMultiplayerMessage, decodeMultiplayerMessage, multiplayerWireBytes, MAX_WIRE_DECODED_BYTES };
});
