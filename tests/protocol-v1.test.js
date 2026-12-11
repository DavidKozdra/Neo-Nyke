const {
  CLIENT_TO_AUTHORITY,
  AUTHORITY_TO_CLIENT,
  CLIENT_MESSAGE_TYPES,
  AUTHORITY_MESSAGE_TYPES,
  MESSAGE_DEFINITIONS,
  MAX_CLIENT_MESSAGE_BYTES,
  createEnvelope,
  getDeliveryIntent,
  validateEnvelope,
} = require('../js/protocol/ProtocolV1');

describe('gameplay protocol v1 runtime validation', () => {
  test('validates each event in a bounded authority-only batch', () => {
    const payload = { events: [{ eventId: 'e1', eventType: 'PLAYER_ATTACKED', data: { tick: 20 } }] };
    const message = createEnvelope('GAMEPLAY_EVENTS', 2, 20, payload);
    expect(validateEnvelope(message, { direction: AUTHORITY_TO_CLIENT }).ok).toBe(true);
    expect(validateEnvelope(message, { direction: CLIENT_TO_AUTHORITY }).ok).toBe(false);
    expect(() => createEnvelope('GAMEPLAY_EVENTS', 2, 20, { events: [] })).toThrow();
    expect(() => createEnvelope('GAMEPLAY_EVENTS', 2, 20, { events: Array(256).fill(payload.events[0]) })).not.toThrow();
    expect(() => createEnvelope('GAMEPLAY_EVENTS', 2, 20, { events: Array(257).fill(payload.events[0]) })).toThrow();
    for (const event of [null, {}, { ...payload.events[0], data: [] }, { ...payload.events[0], injected: true }]) {
      expect(validateEnvelope({ ...message, payload: { events: [event] } }).ok).toBe(false);
    }
  });

  test('accepts authority-routed scroll discard requests', () => {
    const command = createEnvelope('GAME_COMMAND', 1, 0, {
      command: 'SCROLL_DISCARD', arguments: { scrollKey: 'scroll_ego' },
    });
    expect(validateEnvelope(command, { direction: CLIENT_TO_AUTHORITY })).toEqual({ ok: true, errors: [] });
  });

  test('defines a directional schema and delivery intent for every v1 message', () => {
    expect(Object.keys(MESSAGE_DEFINITIONS).sort()).toEqual(
      [...CLIENT_MESSAGE_TYPES, ...AUTHORITY_MESSAGE_TYPES].sort(),
    );
    CLIENT_MESSAGE_TYPES.forEach(type => {
      expect(MESSAGE_DEFINITIONS[type].direction).toBe(CLIENT_TO_AUTHORITY);
      expect(getDeliveryIntent(type)).toEqual(expect.objectContaining({
        reliability: expect.stringMatching(/^(reliable|unreliable)$/),
        channel: expect.any(String),
        replaceable: expect.any(Boolean),
      }));
    });
    AUTHORITY_MESSAGE_TYPES.forEach(type => {
      expect(MESSAGE_DEFINITIONS[type].direction).toBe(AUTHORITY_TO_CLIENT);
    });
  });

  test('accepts a legal player input and rejects client-authored outcomes', () => {
    const input = createEnvelope('PLAYER_INPUT', 12, 30, {
      inputSequence: 11,
      moveX: 0.5,
      moveY: -0.5,
      aimDirection: 1.2,
      buttons: 1,
    });
    expect(validateEnvelope(input, { direction: CLIENT_TO_AUTHORITY })).toEqual({ ok: true, errors: [] });

    expect(validateEnvelope({
      protocolVersion: 1,
      type: 'DAMAGE_ENEMY',
      sequence: 13,
      tick: 30,
      payload: { enemyId: 'enemy-1', damage: 99999 },
    }, { direction: CLIENT_TO_AUTHORITY })).toEqual(expect.objectContaining({ ok: false }));
  });

  test('accepts bounded client presentation correlation on an action intent', () => {
    const action = createEnvelope('PLAYER_ACTION', 13, 30, {
      action: 'ATTACK', inputSequence: 12, aimDirection: 1.2,
      predictionId: 'predicted:attack-12', originServerTick: 28,
    });
    expect(validateEnvelope(action, { direction: CLIENT_TO_AUTHORITY })).toEqual({ ok: true, errors: [] });
  });

  test('accepts a bounded movement-first dash direction separately from aim', () => {
    const dash = createEnvelope('PLAYER_ACTION', 14, 30, {
      action: 'DASH', inputSequence: 13, aimDirection: Math.PI,
      abilityId: 'dash', dashMoveX: 1, dashMoveY: 0, targetX: 450, targetY: 350,
    });
    expect(validateEnvelope(dash, { direction: CLIENT_TO_AUTHORITY })).toEqual({ ok: true, errors: [] });
    expect(validateEnvelope({ ...dash, payload: { ...dash.payload, dashMoveX: 2 } }, {
      direction: CLIENT_TO_AUTHORITY,
    }).errors).toContain('payload.dashMoveX is above maximum');
  });

  test('defines reliable snapshot acknowledgement and recovery control messages', () => {
    const acknowledgement = createEnvelope('SNAPSHOT_ACK', 14, 30, {
      snapshotSequence: 12, serverTick: 30,
    });
    const resync = createEnvelope('SNAPSHOT_RESYNC_REQUEST', 15, 30, {
      expectedSequence: 13, receivedSequence: 15,
    });
    expect(validateEnvelope(acknowledgement, { direction: CLIENT_TO_AUTHORITY })).toEqual({ ok: true, errors: [] });
    expect(validateEnvelope(resync, { direction: CLIENT_TO_AUTHORITY })).toEqual({ ok: true, errors: [] });
    expect(getDeliveryIntent('SNAPSHOT_ACK')).toEqual({ reliability: 'reliable', channel: 'control', replaceable: false });
  });

  test('accepts only bounded opt-in diagnostic correlation markers', () => {
    const marker = createEnvelope('DIAGNOSTIC_MARKER', 16, 30, {
      diagnosticSessionId: 'diag-session-1234',
      enabled: true,
    });
    expect(validateEnvelope(marker, { direction: CLIENT_TO_AUTHORITY })).toEqual({ ok: true, errors: [] });
    expect(getDeliveryIntent('DIAGNOSTIC_MARKER')).toEqual({
      reliability: 'reliable', channel: 'control', replaceable: false,
    });
  });

  test('validates authority-controlled multiplayer character choices', () => {
    const selection = createEnvelope('PLAYER_CHARACTER', 3, 0, { characterKey: 'sarge' });
    expect(validateEnvelope(selection, { direction: CLIENT_TO_AUTHORITY })).toEqual({ ok: true, errors: [] });
    expect(validateEnvelope({
      ...selection,
      payload: { characterKey: 'unreleased_secret_character' },
    }, { direction: CLIENT_TO_AUTHORITY }).errors).toContain('payload.characterKey has an unsupported value');
  });

  test('accepts optional alt-kit choices and rejects malformed kit payloads', () => {
    const withKit = createEnvelope('PLAYER_CHARACTER', 4, 0, {
      characterKey: 'sarge',
      kitChoices: { laser: 'lightning_cross' },
    });
    expect(validateEnvelope(withKit, { direction: CLIENT_TO_AUTHORITY })).toEqual({ ok: true, errors: [] });
    expect(validateEnvelope({
      ...withKit,
      payload: { characterKey: 'sarge', kitChoices: ['lightning_cross'] },
    }, { direction: CLIENT_TO_AUTHORITY }).errors).toContain('payload.kitChoices must be object');
  });

  test('validates bounded chat and rematch messages in both directions', () => {
    expect(validateEnvelope(createEnvelope('CHAT_SEND', 5, 20, { text: 'Need a revive!' }), {
      direction: CLIENT_TO_AUTHORITY,
    })).toEqual({ ok: true, errors: [] });
    expect(validateEnvelope(createEnvelope('REMATCH_REQUEST', 6, 20, { ready: true }), {
      direction: CLIENT_TO_AUTHORITY,
    })).toEqual({ ok: true, errors: [] });
    expect(validateEnvelope(createEnvelope('CHAT_MESSAGE', 7, 20, {
      messageId: 'chat-1', playerId: 'p1', displayName: 'Player 1', text: 'Need a revive!', sentAtTick: 20,
    }), { direction: AUTHORITY_TO_CLIENT })).toEqual({ ok: true, errors: [] });

    const oversizedChat = createEnvelope('CHAT_SEND', 8, 20, { text: 'x' });
    oversizedChat.payload.text = 'x'.repeat(181);
    expect(validateEnvelope(oversizedChat, { direction: CLIENT_TO_AUTHORITY }).errors)
      .toContain('payload.text is too long');
  });

  test('validates authority-routed party pause requests and vote state', () => {
    expect(validateEnvelope(createEnvelope('LOBBY_PAUSE_MODE', 8, 0, { pauseMode: 'vote' }), {
      direction: CLIENT_TO_AUTHORITY,
    })).toEqual({ ok: true, errors: [] });
    expect(validateEnvelope(createEnvelope('PAUSE_REQUEST', 9, 24, { paused: true }), {
      direction: CLIENT_TO_AUTHORITY,
    })).toEqual({ ok: true, errors: [] });
    expect(validateEnvelope(createEnvelope('PAUSE_STATE', 10, 24, {
      pauseMode: 'vote', paused: false, target: 'pause', votes: ['p1'], requiredVotes: 2,
    }), { direction: AUTHORITY_TO_CLIENT })).toEqual({ ok: true, errors: [] });
    expect(getDeliveryIntent('PAUSE_REQUEST')).toEqual({
      reliability: 'reliable', channel: 'control', replaceable: false,
    });
    expect(getDeliveryIntent('LOBBY_PAUSE_MODE')).toEqual({
      reliability: 'reliable', channel: 'control', replaceable: false,
    });
    expect(() => createEnvelope('PAUSE_STATE', 11, 24, {
      pauseMode: 'host-only', paused: false, votes: [], requiredVotes: 2,
    })).toThrow(/pauseMode/);
  });

  test('validates enriched player departure notices', () => {
    expect(validateEnvelope(createEnvelope('PLAYER_DISCONNECTED', 8, 20, {
      playerId: 'player-2',
      displayName: 'Player 2',
      slotIndex: 1,
      intentional: true,
      reason: 'left',
    }), { direction: AUTHORITY_TO_CLIENT })).toEqual({ ok: true, errors: [] });
  });

  test('requires snapshots to carry a valid authoritative beam-struggle map', () => {
    const snapshot = createEnvelope('WORLD_SNAPSHOT', 9, 40, {
      snapshotSequence: 3,
      baselineSequence: 2,
      serverTick: 40,
      full: false,
      lastProcessedInput: {},
      entities: {},
      removedEntityIds: [],
      beamStruggles: {
        p1: { playerId: 'p1', enemyId: 'enemy-1', progress: 0.6 },
      },
      floorState: null,
      bossState: null,
      bossStateChanged: false,
    });
    expect(validateEnvelope(snapshot, { direction: AUTHORITY_TO_CLIENT })).toEqual({ ok: true, errors: [] });
    const withoutBeamStruggles = { ...snapshot.payload };
    delete withoutBeamStruggles.beamStruggles;
    expect(validateEnvelope({ ...snapshot, payload: withoutBeamStruggles }, {
      direction: AUTHORITY_TO_CLIENT,
    }).errors).toContain('payload.beamStruggles is required');
    expect(validateEnvelope({ ...snapshot, payload: { ...snapshot.payload, beamStruggles: [] } }, {
      direction: AUTHORITY_TO_CLIENT,
    }).errors).toContain('payload.beamStruggles must be object');
  });

  test('rejects wrong direction, unknown fields, invalid movement, and oversized messages', () => {
    const input = createEnvelope('PLAYER_INPUT', 1, 1, {
      inputSequence: 1,
      moveX: 0,
      moveY: 0,
      aimDirection: 0,
    });
    expect(validateEnvelope(input, { direction: AUTHORITY_TO_CLIENT }).errors).toContain('message direction is invalid');

    const unknownField = { ...input, payload: { ...input.payload, damage: 10 } };
    expect(validateEnvelope(unknownField, { direction: CLIENT_TO_AUTHORITY }).errors)
      .toContain('payload.damage is not allowed');

    const invalidMovement = { ...input, payload: { ...input.payload, moveX: 4 } };
    expect(validateEnvelope(invalidMovement, { direction: CLIENT_TO_AUTHORITY }).errors)
      .toContain('payload.moveX is above maximum');

    const oversized = {
      protocolVersion: 1,
      type: 'AUTHENTICATE',
      sequence: 2,
      tick: 0,
      payload: { provider: 'guest', credential: 'x'.repeat(MAX_CLIENT_MESSAGE_BYTES) },
    };
    expect(validateEnvelope(oversized, { direction: CLIENT_TO_AUTHORITY }).errors)
      .toContain('message exceeds byte limit');
  });
});
