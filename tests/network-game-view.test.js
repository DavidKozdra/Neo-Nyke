const fs = require('node:fs');
const path = require('node:path');
const {
  normalizeMovement,
  computeWorldTransform,
  computeCameraTransform,
  interpolatePlayers,
  predictPosition,
  deriveAbilityPresentation,
  INPUT_HEARTBEAT_MS,
  MAX_REMOTE_EXTRAPOLATION_MS,
  NetworkGameView,
  planChargedProjectilePreview,
  planPredictedDashPreview,
} = require('../js/rendering/NetworkGameView');
const { LOCAL_BUILD_VERSION, LOCAL_CONTENT_HASH } = require('../js/multiplayer/LocalMultiplayerSession');

describe('network multiplayer game view', () => {
  afterEach(() => {
    delete globalThis.NeoSettings;
    delete globalThis.NeoGamepad;
  });

  test('uses a floor-renderer compatibility identity so stale movement clients cannot join', () => {
    expect(LOCAL_BUILD_VERSION).toBe('1.0.0-campaign-parity-v49');
    expect(LOCAL_CONTENT_HASH).toBe('shared-neo-campaign-parity-v30');
  });

  test('starts the shared campaign frame loop for multiplayer visual systems', () => {
    const requestAnimationFrame = jest.fn();
    const loop = jest.fn();
    const neo = { canvas: {}, ctx: {}, loopStarted: false, loop, setGameState: jest.fn() };
    const view = new NetworkGameView({
      session: { subscribe: () => () => {}, snapshot: () => ({}) }, neo,
      canvas: neo.canvas, context: neo.ctx,
      document: { getElementById: () => null, addEventListener: () => {}, removeEventListener: () => {} },
    });
    const previous = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = requestAnimationFrame;
    try {
      view.start();
      expect(neo.loopStarted).toBe(true);
      expect(requestAnimationFrame).toHaveBeenCalledWith(loop);
      expect(view.animationFrame).toBeNull();
    } finally {
      globalThis.requestAnimationFrame = previous;
      view.stop();
    }
  });

  test('normalizes diagonal keyboard/gamepad movement', () => {
    const movement = normalizeMovement(1, 1);
    expect(Math.hypot(movement.moveX, movement.moveY)).toBeCloseTo(1);
    expect(normalizeMovement(0.5, 0)).toEqual({ moveX: 0.5, moveY: 0 });
  });

  test.each([0, 14])('renders a %i-damage authoritative status splash at its impact point', damage => {
    const neo = { spawnAoeShockwave: jest.fn(), ringBurst: jest.fn() };
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo });
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'r1' } }, floorState: { currentRoomId: 'r1' } } };
    const event = { eventId: 'cold-burst', eventType: 'PLAYER_PROJECTILE_SPLASH', tick: 4,
      data: { playerId: 'p1', roomId: 'r1', x: 36, y: 350, radius: 48, damage, color: '#9fe8ff' } };
    view._consumeGameplayEvents([event]);
    view._consumeGameplayEvents([event]);
    expect(neo.ringBurst).toHaveBeenCalledTimes(1);
    expect(neo.ringBurst).toHaveBeenCalledWith(36, 350, 48, '#9fe8ff', 0.4);
    expect(neo.spawnAoeShockwave).toHaveBeenCalledTimes(damage > 0 ? 1 : 0);
    view._consumeGameplayEvents([{ ...event, eventId: 'other-room', data: { ...event.data, roomId: 'r2' } }]);
    expect(neo.ringBurst).toHaveBeenCalledTimes(1);
  });

  test.each([
    ['knave_blade', 'campaign_knave_blade'], ['slash', 'campaign_slash'],
    ['fire_balls', 'fireball_volley'], ['narwal_fight', 'sweep_projectile'],
  ])('predicts the equipped unarmed %s instead of the previous action or starter weapon', (moveKey, mode) => {
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo: {} });
    view.localPredictedPlayer = {
      id: 'p1', characterKey: 'princess', roomId: 'r1', x: 100, y: 200,
      equippedWeapon: null, equippedMoves: { melee: moveKey }, actionKind: 'crimson_smash',
    };
    view._predictCombatEvent = jest.fn();
    view._predictLocalAttack();
    expect(view._predictCombatEvent).toHaveBeenCalledWith('PLAYER_ATTACKED', expect.objectContaining({
      weaponKey: moveKey, attackKind: moveKey, attackMode: mode,
    }));
  });

  test('reads direct session metadata without cloning a game snapshot in render hot paths', () => {
    const snapshot = jest.fn(() => ({ playerId: 'p1', status: 'running' }));
    const session = { playerId: 'p1', status: 'running', snapshot };
    const view = new NetworkGameView({ session, neo: {} });
    view.currentSample = {
      tick: 1,
      receivedAt: 100,
      state: { players: { p1: { id: 'p1', x: 10, y: 20 } } },
    };
    view.previousSample = view.currentSample;
    view.localPredictedPlayer = { id: 'p1', x: 10, y: 20 };

    expect(view._renderedPlayers(116).p1).toEqual(expect.objectContaining({ x: 10, y: 20 }));
    expect(snapshot).not.toHaveBeenCalled();
  });

  test('advances the local hero every presentation frame between 20 Hz input samples', () => {
    const view = new NetworkGameView({
      session: { playerId: 'p1', status: 'running' },
      neo: {},
    });
    const player = {
      id: 'p1', roomId: 'r1', x: 450, y: 350, vx: 0, vy: 0,
      radius: 18, moveSpeed: 228,
    };
    view.currentSample = {
      tick: 20,
      receivedAt: 1_000,
      state: {
        players: { p1: player },
        floorState: { width: 900, height: 700, wallThickness: 28 },
      },
    };
    view.previousSample = view.currentSample;
    view.localPredictedPlayer = { ...player };
    view.localPredictedPlayerId = 'p1';
    view.localPredictionTick = 20;
    view.lastLocalPredictionAt = 1_000;
    view.keys.add('KeyD');
    view.lastLocalPredictionInput = { moveX: 1, moveY: 0, aimDirection: 0, buttons: 0 };

    const positions = [1_016, 1_032, 1_048].map(now => view._renderedPlayers(now).p1.x);

    expect(positions[0]).toBeGreaterThan(450);
    expect(positions[1]).toBeGreaterThan(positions[0]);
    expect(positions[2]).toBeGreaterThan(positions[1]);
    expect(Math.max(
      positions[0] - 450,
      positions[1] - positions[0],
      positions[2] - positions[1],
    )).toBeLessThan(6);
  });

  test('preserves the displayed local position when correction blends overlap', () => {
    const originalPerformance = globalThis.performance;
    globalThis.performance = { now: () => 1_000 };
    try {
      const view = new NetworkGameView({
        session: { playerId: 'p1', status: 'running' },
        neo: {},
      });
      view.currentSample = {
        tick: 9,
        receivedAt: 900,
        state: {
          tick: 9,
          players: { p1: { id: 'p1', roomId: 'r1', x: 120, y: 350, vx: 0, vy: 0, radius: 18 } },
          floorState: { width: 900, height: 700, wallThickness: 28, transitionsByPlayer: {} },
        },
      };
      view.previousSample = view.currentSample;
      view.localPredictedPlayer = { id: 'p1', roomId: 'r1', x: 120, y: 350, vx: 0, vy: 0, radius: 18 };
      view.localPredictedPlayerId = 'p1';
      view.localPredictionTick = 9;
      view.lastLocalPredictionAt = 1_000;
      view.reconciliationOffset = {
        x: 20,
        y: 0,
        startedAt: 900,
        durationMs: 200,
      };

      view._onSnapshot({
        playerId: 'p1',
        lastAcknowledgedInput: -1,
        gameState: {
          tick: 10,
          floorNumber: 1,
          players: { p1: { id: 'p1', roomId: 'r1', x: 100, y: 350, vx: 0, vy: 0, radius: 18 } },
          floorState: { width: 900, height: 700, wallThickness: 28, transitionsByPlayer: {} },
        },
      });

      expect(view._renderedPlayers(1_000).p1.x).toBeCloseTo(130);
    } finally {
      globalThis.performance = originalPerformance;
    }
  });

  test('does not reconcile local movement again for metadata at the same snapshot sequence', () => {
    const originalPerformance = globalThis.performance;
    globalThis.performance = { now: () => 1_000 };
    try {
      const view = new NetworkGameView({ session: { playerId: 'p1', status: 'running' }, neo: {} });
      const gameState = {
        tick: 10,
        floorNumber: 1,
        players: { p1: { id: 'p1', roomId: 'r1', x: 450, y: 350, vx: 0, vy: 0, radius: 18 } },
        floorState: { width: 900, height: 700, wallThickness: 28, transitionsByPlayer: {} },
      };
      view._onSnapshot({
        playerId: 'p1', stateEpoch: 1, snapshotSequence: 0, lastAcknowledgedInput: -1, gameState,
      });
      view.localPredictedPlayer.x = 500;

      view._onSnapshot({
        playerId: 'p1', stateEpoch: 1, snapshotSequence: 0, lastAcknowledgedInput: -1, gameState,
        gameplayEvents: [{ eventId: 'event-1', eventType: 'ROOM_CLEARED', data: {} }],
      });

      expect(view.localPredictedPlayer.x).toBe(500);
      expect(view.reconciliationOffset).toBeNull();
      expect(view.seenGameplayEvents.has('event-1')).toBe(true);
    } finally {
      globalThis.performance = originalPerformance;
    }
  });


  test('reconnecting to the same match does not replay consumed status feedback', () => {
    const neo = { pushStatusToast: jest.fn() };
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo });
    const gameState = { matchId: 'first-run', tick: 40,
      players: { p1: { id: 'p1', roomId: 'r1', x: 100, y: 200 } } };
    const event = { eventId: 'downed-1', eventType: 'PLAYER_DOWNED', data: { playerId: 'p1' } };
    view._onSnapshot({ stateEpoch: 1, playerId: 'p1', gameState, gameplayEvents: [event] });
    view._onSnapshot({ stateEpoch: 2, playerId: 'p1', gameState, gameplayEvents: [event] });
    expect(neo.pushStatusToast).toHaveBeenCalledTimes(1);
    view._onSnapshot({ stateEpoch: 2, playerId: 'p1', gameState, gameplayEvents: [event,
      { eventId: 'revived-2', eventType: 'PLAYER_REVIVED', data: { playerId: 'p1' } }] });
    expect(neo.pushStatusToast).toHaveBeenCalledTimes(2);
  });

  test('a rematch drops previous-run effects and cooldown reservations without losing new events', () => {
    const stack = { replaceChildren: jest.fn() };
    const neo = { particles: [], pushStatusToast: jest.fn() };
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo,
      document: { getElementById: id => id === 'statusToastStack' ? stack : null } });
    const gameState = { matchId: 'first-run', tick: 40,
      players: { p1: { id: 'p1', roomId: 'r1', x: 100, y: 200 } } };
    view._onSnapshot({ stateEpoch: 1, playerId: 'p1', gameState });
    neo.particles.push({ text: 'OLD HIT', life: 3 });
    view.combatEffects.push({ eventId: 'old-hit', eventType: 'PLAYER_HIT', startedAt: performance.now() });
    view.predictedProjectiles.push({ expiresAt: performance.now() + 10000 });
    view.actionAvailabilityByKey.set('melee', { readyTick: 100 });
    stack.replaceChildren.mockClear();
    view._onSnapshot({ stateEpoch: 2, playerId: 'p1', gameState: { ...gameState, matchId: 'rematch', tick: 0 },
      gameplayEvents: [{ eventId: 'new-event', eventType: 'PLAYER_REVIVED', data: { playerId: 'p1' } }] });
    expect(neo.particles).toEqual([]);
    expect(view.combatEffects).toEqual([]);
    expect(view.predictedProjectiles).toEqual([]);
    expect(view.actionAvailabilityByKey.size).toBe(0);
    expect(stack.replaceChildren).toHaveBeenCalledTimes(1);
    expect(neo.pushStatusToast).toHaveBeenCalledTimes(1);
  });

  test('advances prediction in authority-sized steps and preserves a 200 ms active-frame gap', () => {
    const view = new NetworkGameView({ session: { playerId: 'p1', status: 'running' }, neo: {} });
    const floorState = { width: 900, height: 700, wallThickness: 28 };
    const player = {
      id: 'p1', roomId: 'r1', x: 100, y: 350, vx: 0, vy: 0, radius: 18, moveSpeed: 228,
    };
    const input = { moveX: 1, moveY: 0, aimDirection: 0, buttons: 0 };
    view.currentSample = { tick: 10, state: { tick: 10, floorState, players: { p1: player } } };
    view.localPredictedPlayer = { ...player };
    view.localPredictedPlayerId = 'p1';
    view.localPredictionTick = 10;
    view.lastLocalPredictionAt = 1_000;
    view.lastLocalPredictionInput = input;
    view.lastMovementInputSequence = 3;

    view._advanceLocalPrediction(1_200);

    let expected = { ...player };
    for (let tick = 10; tick < 14; tick += 1) {
      expected = predictPosition(expected, input, 0.05, floorState, tick);
    }
    expect(view.localPredictedPlayer.x).toBeCloseTo(expected.x);
    expect(view.localPredictedPlayer.vx).toBeCloseTo(expected.vx);
    expect(view.localPredictionTick).toBe(14);
    expect(view.pendingInputHistory.map(entry => entry.predictionTick)).toEqual([11, 12, 13, 14]);
    expect(view.pendingInputHistory.every(entry => entry.sequence === 3)).toBe(true);
  });

  test('matches the authority stun boundary and disables predicted dash movement', () => {
    const player = {
      id: 'p1', roomId: 'r1', x: 450, y: 350, vx: 100, vy: 0, radius: 18, moveSpeed: 228,
      stunnedUntilTick: 11, dashUntilTick: 20, dashVx: 500, dashVy: 0,
    };
    const floorState = { width: 900, height: 700, wallThickness: 28 };

    const stunned = predictPosition(player, { moveX: 1, moveY: 0 }, 0.05, floorState, 10);
    const recovered = predictPosition(stunned, { moveX: 1, moveY: 0 }, 0.05, floorState, 11);

    expect(stunned.vx).toBeCloseTo(100 * Math.pow(0.84, 3));
    expect(stunned.x).toBeCloseTo(450 + stunned.vx * 0.05);
    expect(stunned.dashUntilTick).toBe(0);
    expect(recovered.x).toBeGreaterThan(stunned.x);
  });

  test('uses the campaign exponential camera smoothing', () => {
    const view = new NetworkGameView({
      session: {},
      neo: {},
      canvas: { width: 900, height: 700 },
      context: {},
    });
    view.camera = { x: 0, y: 0, roomId: 'r1' };

    view._updateCamera({ x: 550, y: 350, vx: 0, vy: 0, roomId: 'r1' }, 0.05);

    expect(view.camera.x).toBeCloseTo(100 * (1 - Math.exp(-0.4)));
    expect(view.camera.y).toBeCloseTo(0);
  });

  test('predicts with the same status speed and responsive velocity used by authority', () => {
    const base = { id: 'p1', x: 450, y: 350, vx: 0, vy: 0, radius: 18, moveSpeed: 200, statuses: { slow: { stacks: 2 } } };
    const predicted = predictPosition(base, { moveX: 1, moveY: 0 }, 0.05, { width: 900, height: 700 }, 10);
    expect(predicted.vx).toBeGreaterThan(0);
    expect(predicted.vx).toBeLessThan(200);
    expect(predicted.x).toBeCloseTo(450 + predicted.vx * 0.05 * 0.8);
  });

  test('maps network movement and aim to the first-person camera direction', () => {
    const sent = [];
    const neo = { getFirstPersonYaw: () => 0 };
    const session = {
      snapshot: () => ({ status: 'running' }),
      sendInput: input => sent.push(input),
    };
    const view = new NetworkGameView({ session, neo });
    view.active = true;
    view.keys.add('KeyW');
    expect(view._readMovement()).toEqual({ moveX: 1, moveY: 0 });
    view.localPredictedPlayer = { id: 'p1', x: 100, y: 100, radius: 18, moveSpeed: 180 };
    view._sendInput();
    expect(sent).toEqual([expect.objectContaining({ moveX: 1, moveY: 0, aimDirection: 0 })]);
  });

  test('honors remapped keyboard movement, combat, and equipment controls online', () => {
    const sent = [];
    const noteInputMode = jest.fn();
    globalThis.NeoSettings = {
      noteInputMode,
      getBindings: () => ({
        up: 'z', down: 's', left: 'a', right: 'd', slash: 'q', laser: 'f',
        smash: 'g', dash: 'h', interact: 'x', ascend: 'c', activateAll: 'b',
        tool1: 'v',
      }),
    };
    const session = {
      snapshot: () => ({ status: 'running', playerId: 'p1' }),
      sendAction: (...args) => sent.push(['action', ...args]),
      sendAbility: (...args) => sent.push(['ability', ...args]),
      sendDash: (...args) => sent.push(['dash', ...args]),
      sendGameCommand: (...args) => sent.push(['command', ...args]),
    };
    const view = new NetworkGameView({ session, neo: {} });
    view.active = true;
    view.localPredictedPlayer = {
      id: 'p1', equippedMoves: { laser: 'blood_beam', smash: 'crimson_smash', dash: 'dash' },
    };
    view.currentSample = {
      state: { players: { p1: { id: 'p1', equipmentSlots: ['panic_button'] } }, interactables: {} },
    };
    const keyEvent = (key, code) => ({ key, code, repeat: false, preventDefault: jest.fn() });

    const forward = keyEvent('z', 'KeyZ');
    view._onKey(forward, true);
    expect(view._readMovement()).toEqual({ moveX: 0, moveY: -1 });
    view._onKey(forward, false);
    expect(view._readMovement()).toEqual({ moveX: 0, moveY: 0 });

    view._onKey(keyEvent('q', 'KeyQ'), true);
    view._onKey(keyEvent('g', 'KeyG'), true);
    view._onKey(keyEvent('h', 'KeyH'), true);
    view._onKey(keyEvent('f', 'KeyF'), true);
    expect(view.keyboardLaserHeld).toBe(true);
    view._onKey(keyEvent('f', 'KeyF'), false);
    expect(view.keyboardLaserHeld).toBe(false);
    view._onKey(keyEvent('v', 'KeyV'), true);

    expect(sent).toEqual([
      ['action', 'ATTACK', 0],
      ['ability', 'crimson_smash', 0],
      ['dash', 'dash', 0],
      ['ability', 'blood_beam', 0],
      ['command', 'ACTIVATE_EQUIPMENT', { itemKey: 'panic_button' }],
    ]);
    expect(noteInputMode).toHaveBeenCalledWith('keyboard');
  });

  test('sends movement-first dash intent while retaining aim as the stationary fallback', () => {
    const sendDash = jest.fn();
    const session = {
      combatPredictionCorrelation: true,
      snapshot: () => ({ status: 'running', playerId: 'p1' }),
      sendDash,
    };
    const view = new NetworkGameView({ session, neo: { getFirstPersonYaw: () => 0 } });
    view.active = true;
    view.keys.add('KeyW');
    view.localPredictedPlayer = {
      id: 'p1', x: 100, y: 100, radius: 18, moveSpeed: 180,
      equippedMoves: { dash: 'dash' },
    };
    view.currentSample = {
      tick: 10,
      state: { floorState: { width: 900, height: 700, wallThickness: 28 }, players: { p1: view.localPredictedPlayer } },
    };

    view._useSlot('dash');

    expect(sendDash).toHaveBeenCalledWith('dash', 0, expect.objectContaining({
      dashMoveX: 1,
      dashMoveY: 0,
      originServerTick: 10,
    }));
  });

  test('uses normalized controller movement and remapped action queues online', () => {
    const sent = [];
    const queued = new Set(['slash', 'laser', 'smash', 'dash', 'interact', 'tool1']);
    globalThis.NeoGamepad = [{
      active: true, connected: true, moveX: 0, moveY: -1, hasAim: false,
      slash: false, laser: false, smash: false, dash: false,
    }];
    globalThis.NeoGamepad.consumeAction = (_slot, action) => queued.delete(action);
    const session = {
      snapshot: () => ({ status: 'running', playerId: 'p1' }),
      sendAction: (...args) => sent.push(['action', ...args]),
      sendAbility: (...args) => sent.push(['ability', ...args]),
      sendDash: (...args) => sent.push(['dash', ...args]),
      sendInteract: (...args) => sent.push(['interact', ...args]),
      sendGameCommand: (...args) => sent.push(['command', ...args]),
    };
    const view = new NetworkGameView({ session, neo: { getFirstPersonYaw: () => 0 } });
    view.active = true;
    view.localPredictedPlayer = {
      id: 'p1', equippedMoves: { laser: 'blood_beam', smash: 'crimson_smash', dash: 'dash' },
    };
    view.currentSample = {
      state: {
        players: { p1: { id: 'p1', x: 100, y: 100, radius: 18, roomId: 'r1', equipmentSlots: ['panic_button'] } },
        interactables: { chest: { id: 'chest', x: 105, y: 100, radius: 20, roomId: 'r1' } },
      },
    };

    expect(view._readMovement()).toEqual({ moveX: 1, moveY: 0 });
    view._syncGamepadActions();

    expect(sent).toEqual([
      ['action', 'ATTACK', 0],
      ['ability', 'blood_beam', 0],
      ['ability', 'crimson_smash', 0],
      ['dash', 'dash', 0],
      ['interact', 'chest'],
      ['command', 'ACTIVATE_EQUIPMENT', { itemKey: 'panic_button' }],
    ]);
    expect(queued.size).toBe(0);
  });

  test('transmits input changes immediately without resending identical 20 Hz samples', () => {
    const sent = [];
    const session = {
      snapshot: () => ({ status: 'running' }),
      sendInput: input => sent.push(input),
    };
    const view = new NetworkGameView({ session, neo: {} });
    view.active = true;
    view._sendInput();
    view._sendInput();
    expect(sent).toHaveLength(1);

    view.keys.add('KeyD');
    view._sendInput();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(expect.objectContaining({ moveX: 1, moveY: 0 }));
  });

  test('keeps a visible blurred controller neutral until authority acknowledgement', () => {
    expect(INPUT_HEARTBEAT_MS).toBe(250);
    const originalPerformance = globalThis.performance;
    let now = 1_000;
    globalThis.performance = { now: () => now };
    const sent = [];
    const queued = new Set();
    const sendAbility = jest.fn();
    const document = { hidden: false, visibilityState: 'visible', getElementById: () => null };
    globalThis.NeoGamepad = [{
      active: true, connected: true, moveX: 1, moveY: 0, hasAim: false,
      slash: false, laser: true, smash: false, dash: false,
    }];
    globalThis.NeoGamepad.consumeAction = (_slot, action) => queued.delete(action);
    globalThis.NeoGamepad.clearQueuedActions = jest.fn(() => queued.clear());
    const neo = {
      mouse: { down: true, right: true, downQueued: true, rightQueued: true },
      isMouseActionHeld: action => action === 'slash' && neo.mouse.down,
    };
    const view = new NetworkGameView({
      session: {
        status: 'running',
        sendAbility,
        sendInput: input => {
          sent.push(input);
          return sent.length - 1;
        },
      },
      neo,
      document,
    });
    view.active = true;
    view.aimDirection = 0.75;
    view.previousGamepadActions = {
      slash: false, laser: true, smash: false, dash: false,
    };

    try {
      view._sendInput();
      expect(sent[0]).toEqual(expect.objectContaining({
        moveX: 1, moveY: 0, aimDirection: 0.75, buttons: 9,
      }));

      view.boundBlur();
      expect(view.inputSuspended).toBe(true);
      expect(document.visibilityState).toBe('visible');
      expect(sent[1]).toEqual(expect.objectContaining({
        moveX: 0, moveY: 0, aimDirection: 0.75, buttons: 0,
      }));
      const neutralSequence = view.pendingNeutralInputSequence;
      expect(view.lastMovementInputSequence).toBe(neutralSequence);
      // The authority is still acknowledging only the pre-blur held sample,
      // modeling loss of the first unreliable neutral packet.
      view._onSnapshot({ lastAcknowledgedInput: neutralSequence - 1 });
      expect(view.pendingNeutralInputSequence).toBe(neutralSequence);

      // Movement remains physically deflected and a new action is queued while
      // unfocused. Neither may be reconstructed by the ordinary 20 Hz poll.
      globalThis.NeoGamepad[0].smash = true;
      queued.add('smash');
      now += 100;
      view._sendInput();
      expect(sent).toHaveLength(2);
      now += 150;
      view._sendInput();
      expect(sent).toHaveLength(3);
      expect(sent[2]).toEqual(expect.objectContaining({
        moveX: 0, moveY: 0, aimDirection: 0.75, buttons: 0,
      }));
      expect(view.pendingNeutralInputSequence).toBe(neutralSequence);
      expect(view.lastMovementInputSequence).toBe(neutralSequence);
      expect(view.lastLocalPredictionInput).toEqual(expect.objectContaining({
        moveX: 0, moveY: 0, aimDirection: 0.75, buttons: 0,
      }));

      // Consume the same metadata BrowserMultiplayerSession publishes from the
      // authority WORLD_SNAPSHOT after the retry, not the dropped first neutral.
      view._onSnapshot({ lastAcknowledgedInput: sent.length - 1 });
      expect(view.pendingNeutralInputSequence).toBeNull();
      now += INPUT_HEARTBEAT_MS;
      view._sendInput();
      expect(sent).toHaveLength(3);

      view.boundFocus();
      expect(view.inputSuspended).toBe(false);
      expect(queued.size).toBe(0);
      view._sendInput();
      expect(sendAbility).not.toHaveBeenCalled();
      expect(sent[3]).toEqual(expect.objectContaining({ moveX: 1, moveY: 0 }));
      expect(neo.mouse).toEqual({
        down: false, right: false, downQueued: false, rightQueued: false,
      });
    } finally {
      globalThis.performance = originalPerformance;
    }
  });

  test('bounds unacknowledged neutral retries while hidden', () => {
    const originalPerformance = globalThis.performance;
    let now = 1_000;
    globalThis.performance = { now: () => now };
    const sent = [];
    const document = { hidden: false, visibilityState: 'visible', getElementById: () => null };
    const view = new NetworkGameView({
      session: {
        status: 'running',
        sendInput: input => {
          sent.push(input);
          return sent.length - 1;
        },
      },
      neo: {},
      document,
    });
    view.active = true;
    view.keys.add('KeyD');

    try {
      view._sendInput();
      document.hidden = true;
      document.visibilityState = 'hidden';
      view.boundVisibilityChange();
      for (let attempt = 0; attempt < 20; attempt += 1) {
        now += INPUT_HEARTBEAT_MS;
        view._sendInput();
      }

      expect(sent).toHaveLength(9);
      expect(sent.slice(1)).toHaveLength(8);
      expect(sent.slice(1).every(input => (
        input.moveX === 0 && input.moveY === 0 && input.buttons === 0
      ))).toBe(true);
    } finally {
      globalThis.performance = originalPerformance;
    }
  });

  describe('touch movement', () => {
    afterEach(() => { delete globalThis.NeoTouch; });

    function touchView() {
      const view = new NetworkGameView({ session: {}, neo: {} });
      view.active = true;
      return view;
    }

    test('reads the on-screen joystick so mobile can move in a network run', () => {
      globalThis.NeoTouch = { active: true, moveX: 1, moveY: 0 };
      expect(touchView()._readMovement()).toEqual({ moveX: 1, moveY: 0 });
    });

    test('applies a deadzone to resting-thumb drift', () => {
      globalThis.NeoTouch = { active: true, moveX: 0.05, moveY: -0.04 };
      expect(touchView()._readMovement()).toEqual({ moveX: 0, moveY: 0 });
    });

    test('ignores the stick while touch controls are inactive', () => {
      globalThis.NeoTouch = { active: false, moveX: 1, moveY: 1 };
      expect(touchView()._readMovement()).toEqual({ moveX: 0, moveY: 0 });
    });

    test('keeps working when NeoTouch is absent entirely', () => {
      const view = touchView();
      view.keys.add('KeyW');
      // No getFirstPersonYaw on this neo stub, so the vector stays unrotated:
      // KeyW is world-up, i.e. negative Y.
      expect(view._readMovement()).toEqual({ moveX: 0, moveY: -1 });
    });

    test('diagonal touch input is normalized like keyboard diagonals', () => {
      globalThis.NeoTouch = { active: true, moveX: 1, moveY: 1 };
      const movement = touchView()._readMovement();
      expect(Math.hypot(movement.moveX, movement.moveY)).toBeCloseTo(1);
    });

    test('routes touch combat buttons into network actions and holds the beam bit', () => {
      const calls = [];
      const session = {
        snapshot: () => ({ status: 'running' }),
        sendAction: action => calls.push(action),
        sendAbility: ability => calls.push(`ability:${ability}`),
        sendDash: ability => calls.push(`dash:${ability}`),
      };
      const view = new NetworkGameView({ session, neo: {} });
      view.active = true;
      view.localPredictedPlayer = {
        id: 'p1', equippedMoves: { laser: 'blood_beam', smash: 'crimson_smash', dash: 'dash' },
      };
      globalThis.NeoTouch = { active: true, slash: true, laser: true, smash: true, dash: true, lastAimX: 0, lastAimY: 1 };
      view._syncTouchActions();
      expect(calls).toEqual(['ATTACK', 'ability:blood_beam', 'ability:crimson_smash', 'dash:dash']);
      expect(view.touchLaserHeld).toBe(true);
      expect(view.aimDirection).toBeCloseTo(Math.PI / 2);
      view._syncTouchActions();
      expect(calls).toHaveLength(4); // held buttons do not resend edge-triggered actions
    });

    test('does not lose a quick touch tap between network input samples', () => {
      const sendAction = jest.fn();
      const view = new NetworkGameView({
        session: { snapshot: () => ({ status: 'running' }), sendAction },
        neo: {},
      });
      view.active = true;
      view.localPredictedPlayer = { id: 'p1', equippedMoves: {} };
      globalThis.NeoTouch = {
        active: true,
        slash: false,
        queuedActions: { slash: true },
      };

      view._syncTouchActions();

      expect(sendAction).toHaveBeenCalledWith('ATTACK', 0);
      expect(globalThis.NeoTouch.queuedActions).toEqual({});
    });
  });

  test('enters campaign play presentation without advancing a second browser simulation', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'js/core/update.js'), 'utf8');
    const states = [];
    const view = new NetworkGameView({
      session: { subscribe: () => () => {}, snapshot: () => ({}) },
      neo: {
        canvas: {}, ctx: {}, gameState: 'menu', loopStarted: true,
        setGameState: state => states.push(state),
      },
      canvas: {}, context: {}, document: { getElementById: () => null, addEventListener: () => {} },
    });
    view.start();
    expect(states).toContain('play');
    expect(source).toContain('!Neo.multiplayerGameView?.active');
    view.stop();
  });

  test('keeps legacy HUD layers hidden while preserving contextual network widgets', () => {
    const hudLayerIds = [
      'hud', 'hudLower', 'actionBar', 'equipmentSlots', 'playerStats',
      'coinDisplay', 'centerDisplay', 'objectiveTracker', 'entityDialogueLayer',
      'interactPrompt', 'endlessHud', 'bossRushHud', 'practicePanel',
    ];
    const persistentNetworkLayerDisplays = {
      actionBar: '',
      equipmentSlots: '',
      playerStats: '',
      coinDisplay: 'flex',
      centerDisplay: '',
    };
    const makeElement = () => {
      const classes = new Set(['hidden']);
      const attributes = new Map([['aria-hidden', 'true']]);
      return {
        classList: {
          add: name => classes.add(name),
          remove: (...names) => names.forEach(name => classes.delete(name)),
          contains: name => classes.has(name),
          toggle: (name, force) => (force === false ? classes.delete(name) : classes.add(name)),
        },
        style: { display: 'none' },
        setAttribute: (name, value) => attributes.set(name, String(value)),
        getAttribute: name => attributes.get(name) ?? null,
        removeAttribute: name => attributes.delete(name),
        addEventListener: jest.fn(),
        removeEventListener: jest.fn(),
      };
    };
    const elements = Object.fromEntries(hudLayerIds.map(id => [id, makeElement()]));
    elements.start = makeElement();
    elements.c3d = makeElement();
    const fakeDocument = {
      getElementById: id => elements[id] || null,
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
    };
    const updateHud = jest.fn(() => {
      // Model a campaign refresh trying to expose the retired layer while
      // independently owned contextual prompt and dialogue layers are visible.
      elements.hud.classList.remove('hidden');
      elements.hud.style.display = 'flex';
      elements.interactPrompt.classList.remove('hidden');
      elements.interactPrompt.setAttribute('aria-hidden', 'false');
      elements.entityDialogueLayer.classList.remove('hidden');
      elements.entityDialogueLayer.style.display = 'block';
      elements.entityDialogueLayer.setAttribute('aria-hidden', 'false');
    });
    const view = new NetworkGameView({
      session: {
        playerId: 'p1',
        subscribe: () => () => {},
        snapshot: () => ({}),
      },
      neo: {
        canvas: {},
        ctx: {},
        gameState: 'menu',
        loopStarted: true,
        setGameState: jest.fn(),
        updateHud,
      },
      canvas: {},
      context: {},
      document: fakeDocument,
    });

    view.start();
    expect(elements.hud.classList.contains('hidden')).toBe(true);
    expect(elements.hud.style.display).toBe('none');
    Object.entries(persistentNetworkLayerDisplays).forEach(([id, display]) => {
      expect(elements[id].classList.contains('hidden')).toBe(false);
      expect(elements[id].style.display).toBe(display);
    });

    view._updateHud({}, { p1: {} });
    view._updateHud({}, { p1: {} });

    expect(updateHud).toHaveBeenCalledTimes(2);
    expect(elements.hud.classList.contains('hidden')).toBe(true);
    expect(elements.hud.style.display).toBe('none');
    expect(elements.hud.getAttribute('aria-hidden')).toBe('true');
    expect(elements.objectiveTracker.classList.contains('hidden')).toBe(true);
    expect(elements.objectiveTracker.style.display).toBe('none');
    expect(elements.interactPrompt.classList.contains('hidden')).toBe(false);
    expect(elements.interactPrompt.style.display).toBe('');
    expect(elements.entityDialogueLayer.classList.contains('hidden')).toBe(false);
    expect(elements.entityDialogueLayer.style.display).toBe('');
    expect(elements.entityDialogueLayer.getAttribute('aria-hidden')).toBe('false');

    view.stop();

    hudLayerIds.forEach(id => {
      expect(elements[id].classList.contains('hidden')).toBe(true);
      expect(elements[id].style.display).toBe('none');
      expect(elements[id].getAttribute('aria-hidden')).toBe('true');
    });
    expect(elements.start.classList.contains('hidden')).toBe(false);
  });

  test('lets the campaign key handler route Escape into one network pause toggle', () => {
    const preventDefault = jest.fn();
    const pauseGame = jest.fn();
    const panelSource = fs.readFileSync(path.join(__dirname, '..', 'js/ui/panels.js'), 'utf8');
    const view = new NetworkGameView({ session: {}, neo: { gameState: 'play', pauseGame } });
    view.active = true;

    view._onKey({ code: 'Escape', preventDefault }, true);

    expect(preventDefault).not.toHaveBeenCalled();
    expect(pauseGame).not.toHaveBeenCalled();
    expect(view.paused).toBe(false);
    expect(panelSource).toContain('Neo.multiplayerGameView.togglePause?.()');

    view.togglePause();
    expect(view.paused).toBe(true);
    expect(pauseGame).toHaveBeenCalledTimes(1);
  });

  test('routes blur and controller pause through the authority and keeps inventory live', () => {
    const inputSource = fs.readFileSync(path.join(__dirname, '..', 'js/ui/input.js'), 'utf8');
    const updateSource = fs.readFileSync(path.join(__dirname, '..', 'js/core/update.js'), 'utf8');
    const panelSource = fs.readFileSync(path.join(__dirname, '..', 'js/ui/panels.js'), 'utf8');

    expect(inputSource).toContain('Neo.multiplayerGameView.togglePause?.(true)');
    expect(updateSource).toContain('Neo.multiplayerGameView.togglePause?.()');
    expect(panelSource).toContain("&& !Neo.multiplayerGameView?.active");
  });

  test('waits for authoritative shared pause state before pausing the local view', () => {
    const requestPause = jest.fn();
    const pauseGame = jest.fn();
    const resumeGame = jest.fn();
    const view = new NetworkGameView({
      session: { playerId: 'p1', status: 'running', requestPause },
      neo: { gameState: 'play', pauseGame, resumeGame },
    });
    view.active = true;

    expect(view.togglePause(true)).toBe(true);
    expect(requestPause).toHaveBeenCalledWith(true);
    expect(view.paused).toBe(false);

    view._syncPauseState({ pauseMode: 'shared', paused: true, votes: [], requiredVotes: 2 });
    expect(view.paused).toBe(true);
    expect(pauseGame).toHaveBeenCalledTimes(1);

    expect(view.togglePause(false)).toBe(true);
    expect(requestPause).toHaveBeenLastCalledWith(false);
    expect(view.paused).toBe(true);

    view._syncPauseState({ pauseMode: 'shared', paused: false, votes: [], requiredVotes: 2 });
    expect(view.paused).toBe(false);
    expect(resumeGame).toHaveBeenCalledTimes(1);
  });

  // The shop/anvil/special-room panels are toggled by the campaign's global
  // keydown handler (panels.js), which runs in multiplayer too. _interact used to
  // toggle them as well, so one E press fired both listeners — open then instantly
  // close, the shop panel "flickering off right away".
  test('does not toggle the shop panel itself — that is the campaign handler\'s job', () => {
    const toggleShopPanel = jest.fn();
    const toggleAnvilPanel = jest.fn();
    const toggleSpecialRoomPanel = jest.fn();
    const sendInteract = jest.fn();
    const view = new NetworkGameView({
      session: {
        snapshot: () => ({ playerId: 'p1' }),
        sendInteract,
      },
      neo: {
        currentRoom: { type: 'shop' },
        toggleShopPanel,
        toggleAnvilPanel,
        toggleSpecialRoomPanel,
        isSpecialRoom: () => false,
      },
    });
    view.active = true;
    view.currentSample = { state: { players: { p1: { x: 450, y: 350, radius: 18 } }, interactables: {} } };

    view._interact();

    expect(toggleShopPanel).not.toHaveBeenCalled();
    expect(toggleAnvilPanel).not.toHaveBeenCalled();
    expect(toggleSpecialRoomPanel).not.toHaveBeenCalled();
  });

  test('still sends an INTERACT command for a nearby chest — the one job the campaign handler cannot do', () => {
    const sendInteract = jest.fn();
    const view = new NetworkGameView({
      session: { snapshot: () => ({ playerId: 'p1' }), sendInteract },
      neo: { currentRoom: { type: 'combat' }, isSpecialRoom: () => false },
    });
    view.active = true;
    view.currentSample = {
      state: {
        players: { p1: { x: 450, y: 350, radius: 18, roomId: 'r1' } },
        interactables: {
          chest1: { id: 'chest1', x: 455, y: 352, radius: 20, roomId: 'r1', opened: false },
        },
      },
    };

    view._interact();

    expect(sendInteract).toHaveBeenCalledWith('chest1');
  });

  test('sends lasers along campaign FPS yaw instead of overwriting aim with a top-down click angle', () => {
    const sent = [];
    const canvas = {
      width: 960,
      height: 640,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 960, height: 640 }),
    };
    const updatePointerAimWorld = jest.fn(() => 1.75);
    const view = new NetworkGameView({
      canvas,
      neo: { updatePointerAimWorld },
      session: {
        snapshot: () => ({ status: 'running' }),
        sendAbility: (...args) => sent.push(args),
      },
    });
    view.active = true;
    view.localPredictedPlayer = {
      x: 450,
      y: 350,
      equippedMoves: { laser: 'blood_beam' },
    };

    view._onPointerDown({
      button: 2,
      target: canvas,
      clientX: 900,
      clientY: 40,
      preventDefault: jest.fn(),
    });

    expect(view.aimDirection).toBe(1.75);
    expect(sent).toEqual([['blood_beam', 1.75]]);
    expect(updatePointerAimWorld).toHaveBeenCalledWith(expect.objectContaining({
      canvasX: 900,
      canvasY: 40,
      player: expect.objectContaining({ x: 450, y: 350 }),
    }));
  });

  test('uses the campaign third-person floor projection for network laser aim', () => {
    const canvas = {
      width: 960,
      height: 640,
      getBoundingClientRect: () => ({ left: 10, top: 20, width: 480, height: 320 }),
    };
    const updatePointerAimWorld = jest.fn(() => Math.PI / 2);
    const view = new NetworkGameView({
      canvas,
      neo: { updatePointerAimWorld },
      session: {},
    });
    view.active = true;
    view.localPredictedPlayer = { x: 100, y: 100 };

    view._onPointerMove({ clientX: 250, clientY: 180 });

    expect(updatePointerAimWorld).toHaveBeenCalledWith(expect.objectContaining({ canvasX: 480, canvasY: 320 }));
    expect(view.aimDirection).toBeCloseTo(Math.PI / 2);
  });

  test('fits the authority room into the Neo Nyke canvas', () => {
    expect(computeWorldTransform(960, 640, 900, 700)).toEqual({
      scale: 640 / 700,
      offsetX: (960 - 900 * (640 / 700)) / 2,
      offsetY: 0,
      roomWidth: 900,
      roomHeight: 700,
    });
    const croppedViewport = computeWorldTransform(960, 640, 900, 700, {
      left: 0,
      top: 50,
      right: 960,
      bottom: 590,
    });
    expect(croppedViewport.scale).toBeCloseTo(540 / 700);
    expect(croppedViewport.offsetY).toBe(50);
    expect(croppedViewport.offsetX).toBeCloseTo((960 - 900 * (540 / 700)) / 2);
  });

  test('uses the same unscaled camera translation as the campaign renderer', () => {
    expect(computeCameraTransform(960, 640, { x: -30, y: 30 })).toEqual({
      scale: 1,
      offsetX: 30,
      offsetY: -30,
      roomWidth: 960,
      roomHeight: 640,
    });
  });

  test('interpolates remote players and bounds local prediction inside walls', () => {
    const players = interpolatePlayers(
      { p1: { id: 'p1', x: 100, y: 200 } },
      { p1: { id: 'p1', x: 200, y: 300 } },
      0.5,
    );
    expect(players.p1).toEqual({ id: 'p1', x: 150, y: 250 });
    expect(interpolatePlayers(
      { p1: { id: 'p1', roomId: 'room-a', x: 850, y: 350 } },
      { p1: { id: 'p1', roomId: 'room-b', x: 64, y: 350 } },
      0.5,
    ).p1).toEqual({ id: 'p1', roomId: 'room-b', x: 64, y: 350 });

    const predicted = predictPosition(
      { id: 'p1', x: 50, y: 50, radius: 18, moveSpeed: 180 },
      { moveX: -1, moveY: -1, aimDirection: 1 },
      1,
      { width: 900, height: 700, wallThickness: 28 },
    );
    expect(predicted.x).toBe(46);
    expect(predicted.y).toBe(46);
    expect(predicted.aimDirection).toBe(1);
  });

  test('briefly extrapolates remote actors instead of freezing between sparse snapshots', () => {
    expect(MAX_REMOTE_EXTRAPOLATION_MS).toBe(300);
    const moving = interpolatePlayers(
      { p2: { id: 'p2', x: 100, y: 200, vx: 200, vy: -40 } },
      { p2: { id: 'p2', x: 140, y: 192, vx: 200, vy: -40 } },
      1.75,
      { extrapolationSeconds: 0.15 },
    );
    expect(moving.p2.x).toBeCloseTo(170);
    expect(moving.p2.y).toBeCloseTo(186);

    const capped = interpolatePlayers(
      { p2: { id: 'p2', x: 100, y: 200, vx: 200, vy: 0 } },
      { p2: { id: 'p2', x: 140, y: 200, vx: 200, vy: 0 } },
      4,
      { extrapolationSeconds: 1 },
    );
    expect(capped.p2.x).toBeCloseTo(200);

    const transitioned = interpolatePlayers(
      { p2: { id: 'p2', roomId: 'a', x: 850, y: 300, vx: 200, vy: 0 } },
      { p2: { id: 'p2', roomId: 'b', x: 64, y: 300, vx: 200, vy: 0 } },
      2,
      { extrapolationSeconds: 0.2 },
    );
    expect(transitioned.p2.x).toBe(64);
  });

  test('keeps sparse remote presentation continuous when the first sample timestamp is zero', () => {
    const view = new NetworkGameView({
      session: { playerId: 'p1', status: 'running' },
      neo: {},
    });
    view.previousSample = {
      tick: 0,
      receivedAt: 0,
      state: { players: { p2: { id: 'p2', roomId: 'a', x: 0, y: 0, vx: 200, vy: 0 } } },
    };
    view.currentSample = {
      tick: 4,
      receivedAt: 200,
      state: { players: { p2: { id: 'p2', roomId: 'a', x: 40, y: 0, vx: 200, vy: 0 } } },
    };

    expect(view._renderedPlayers(300).p2.x).toBeCloseTo(40);
    expect(view._renderedPlayers(350).p2.x).toBeCloseTo(50);
  });

  test('adapts authoritative chests and stairs into the campaign render entities', () => {
    const neo = {};
    const view = new NetworkGameView({ session: {}, neo });
    const floorState = {
      currentRoomId: 'treasure-room',
      visitedRoomIds: ['treasure-room'],
      rewards: { 'treasure-room': { status: 'claimed' } },
      layout: { floorNumber: 2, rooms: [{ id: 'treasure-room', type: 'treasure' }] },
    };
    view._syncNeoPresentationFloor(floorState, {}, {}, {
      floorSeed: 'floor-2',
      interactables: {
        chest: { id: 'chest', kind: 'relic_chest', roomId: 'treasure-room', x: 300, y: 280, activated: true },
        stairs: { id: 'stairs', kind: 'stairs', roomId: 'treasure-room', x: 450, y: 350 },
      },
    });

    expect(neo.chests).toEqual([expect.objectContaining({ id: 'chest', x: 300, y: 280, open: true })]);
    expect(neo.pickups).toContainEqual(expect.objectContaining({ id: 'stairs', type: 'ladder', networkExit: true }));
    expect(neo.currentRoom.cleared).toBe(true);
  });

  test('projects an unused Portal Chamber through the campaign pictured-choice preparation API', () => {
    const prepareSpecialRoom = jest.fn(room => {
      room.pickups = (room.pickups || []).filter(pickup => pickup.type !== 'specialChoice');
      if (room.type !== 'portal') return false;
      if (!room.serviceUsed) {
        room.pickups.push(
          { x: 312, y: 392, type: 'specialChoice', serviceType: 'portal', choiceId: 'threshold' },
          { x: 450, y: 322, type: 'specialChoice', serviceType: 'portal', choiceId: 'vault' },
          { x: 588, y: 392, type: 'specialChoice', serviceType: 'portal', choiceId: 'descend' },
        );
      }
      return true;
    });
    const sendGameCommand = jest.fn();
    const neo = { prepareSpecialRoom };
    const view = new NetworkGameView({ session: { sendGameCommand }, neo });
    const floorState = {
      currentRoomId: 'portal-room',
      visitedRoomIds: ['portal-room'],
      layout: {
        floorNumber: 4,
        rooms: [{ id: 'portal-room', type: 'portal', serviceUsed: false }],
      },
    };

    view._syncNeoPresentationFloor(floorState, {}, {}, { interactables: {}, abilityEntities: {} });

    const choices = neo.pickups.filter(pickup => pickup.type === 'specialChoice');
    expect(prepareSpecialRoom).toHaveBeenCalledWith(neo.currentRoom);
    expect(choices).toHaveLength(3);
    expect(choices).toEqual(expect.arrayContaining([
      expect.objectContaining({
        roomId: 'portal-room', x: 450, y: 322, serviceType: 'portal', choiceId: 'vault',
      }),
    ]));
    expect(new Set(choices.map(choice => choice.id))).toHaveProperty('size', 3);
    expect(sendGameCommand).not.toHaveBeenCalled();
  });

  test('drops client choice anchors on room change and does not restore a consumed room', () => {
    const prepareSpecialRoom = jest.fn(room => {
      room.pickups = (room.pickups || []).filter(pickup => pickup.type !== 'specialChoice');
      if (room.type !== 'portal') return false;
      if (!room.serviceUsed) {
        room.pickups.push(
          { x: 312, y: 392, type: 'specialChoice', serviceType: 'portal', choiceId: 'threshold' },
          { x: 450, y: 322, type: 'specialChoice', serviceType: 'portal', choiceId: 'vault' },
          { x: 588, y: 392, type: 'specialChoice', serviceType: 'portal', choiceId: 'descend' },
        );
      }
      return true;
    });
    const neo = { prepareSpecialRoom };
    const view = new NetworkGameView({ session: {}, neo });
    const portal = { id: 'portal-room', type: 'portal', serviceUsed: false };
    const ordinary = { id: 'combat-room', type: 'combat' };
    const floorState = {
      currentRoomId: portal.id,
      visitedRoomIds: [portal.id, ordinary.id],
      layout: { floorNumber: 4, rooms: [portal, ordinary] },
    };

    view._syncNeoPresentationFloor(floorState, {}, {}, { interactables: {}, abilityEntities: {} });
    expect(neo.pickups.filter(pickup => pickup.type === 'specialChoice')).toHaveLength(3);

    floorState.currentRoomId = ordinary.id;
    view._syncNeoPresentationFloor(floorState, {}, {}, { interactables: {}, abilityEntities: {} });
    expect(neo.pickups.filter(pickup => pickup.type === 'specialChoice')).toEqual([]);

    portal.serviceUsed = true;
    floorState.currentRoomId = portal.id;
    view._syncNeoPresentationFloor(floorState, {}, {}, { interactables: {}, abilityEntities: {} });
    expect(neo.currentRoom.serviceUsed).toBe(true);
    expect(neo.pickups.filter(pickup => pickup.type === 'specialChoice')).toEqual([]);
  });

  // The protocol never sends vx/vy, but every movement animation in
  // drawActorSprite is gated on hypot(vx, vy). Without a derived velocity,
  // networked heroes slide across the floor in a permanent idle pose.
  describe('derives networked player velocity from interpolated position deltas', () => {
    const step = (view, actor, x, y, frameDelta) => {
      const derived = view._deriveActorVelocity(actor, { x, y }, frameDelta);
      return { x, y, ...derived };
    };

    test('converges on the authoritative move speed and decays back to idle', () => {
      const view = new NetworkGameView({ session: {}, neo: {} });
      const frameDelta = 1 / 60;
      // Walk right at the authority's 228px/s (CampaignSimulation moveSpeed).
      let actor = { x: 100, y: 100, vx: 0, vy: 0 };
      for (let frame = 0; frame < 60; frame += 1) {
        actor = step(view, actor, actor.x + 228 * frameDelta, 100, frameDelta);
      }
      expect(Math.hypot(actor.vx, actor.vy)).toBeCloseTo(228, 0);

      // Standing still has to fall back under the `moving` threshold of 8px/s,
      // or the walk cycle would keep animating in place.
      for (let frame = 0; frame < 30; frame += 1) actor = step(view, actor, actor.x, 100, frameDelta);
      expect(Math.hypot(actor.vx, actor.vy)).toBeLessThan(8);
    });

    test('is framerate independent', () => {
      const view = new NetworkGameView({ session: {}, neo: {} });
      const settle = fps => {
        let actor = { x: 0, y: 0, vx: 0, vy: 0 };
        for (let frame = 0; frame < fps; frame += 1) actor = step(view, actor, actor.x + 228 / fps, 0, 1 / fps);
        return Math.hypot(actor.vx, actor.vy);
      };
      expect(settle(144)).toBeCloseTo(settle(60), 0);
    });

    test('ignores teleports so room changes do not spike into a sprint', () => {
      const view = new NetworkGameView({ session: {}, neo: {} });
      expect(view._deriveActorVelocity({ x: 100, y: 100, vx: 50, vy: 0 }, { x: 800, y: 600 }, 1 / 60))
        .toEqual({ vx: 0, vy: 0 });
    });

    test('holds the last velocity when a frame reports no elapsed time', () => {
      const view = new NetworkGameView({ session: {}, neo: {} });
      expect(view._deriveActorVelocity({ x: 10, y: 10, vx: 42, vy: -7 }, { x: 12, y: 10 }, 0))
        .toEqual({ vx: 42, vy: -7 });
    });
  });

  test('advances the multiplayer presentation clock every frame without rewinding behind authority', () => {
    const neo = {};
    const view = new NetworkGameView({ session: {}, neo });

    expect(view._advancePresentationClock(4, 1 / 60)).toBe(4);
    expect(view._advancePresentationClock(4, 0.05)).toBeCloseTo(4.05);
    expect(view._advancePresentationClock(5, 0.05)).toBe(5);
    expect(view._advancePresentationClock(4.9, 0.05)).toBeCloseTo(5.05);
    expect(neo.gameElapsedTime).toBeCloseTo(5.05);
  });

  test('keeps network action timelines stable while presentation advances between snapshots', () => {
    const neo = { gameElapsedTime: 10, ATTACKS: { melee: { active: 0.17 } } };
    const view = new NetworkGameView({ session: {}, neo });
    const player = {
      id: 'p1', x: 10, y: 10, characterKey: 'thorn_knight',
      action: 'ability', actionMode: 'smash', actionKind: 'crimson_smash', actionTick: 100,
      aimDirection: 0,
    };
    const state = { tick: 100 };

    view._syncCampaignPresentationEntities({ p1: player }, {}, 'p1', state, 1 / 60);
    const actor = view.presentationPlayerSlots[0].getEntity();
    const startedAt = actor.spriteActionStartedAt;
    expect(actor.spriteAction).toBe('smash');

    neo.gameElapsedTime += 0.1;
    view._syncCampaignPresentationEntities({ p1: player }, {}, 'p1', state, 1 / 60);
    expect(actor.spriteActionStartedAt).toBe(startedAt);
    expect(actor.spriteActionUntil - neo.gameElapsedTime).toBeCloseTo(0.5);

    player.action = 'attack';
    player.actionKind = 'slash';
    player.actionMode = 'campaign_slash';
    neo.gameElapsedTime = 20;
    view._syncCampaignPresentationEntities({ p1: player }, {}, 'p1', state, 1 / 60);
    const recoilUntil = actor.armRecoilUntil;
    const firstSwing = actor.swing;
    neo.gameElapsedTime += 0.08;
    view._syncCampaignPresentationEntities({ p1: player }, {}, 'p1', state, 1 / 60);
    expect(actor.swing).toBeLessThan(firstSwing);
    expect(actor.swing).toBeCloseTo(0.09);
    expect(actor.armRecoilUntil).toBe(recoilUntil);
  });

  test('renders Metao fireball volleys with recoil and without a melee swing', () => {
    const neo = { gameElapsedTime: 10, ATTACKS: { melee: { active: 0.17 } } };
    const view = new NetworkGameView({ session: {}, neo });
    const player = {
      id: 'p1', x: 10, y: 10, characterKey: 'metao', equippedWeapon: 'metao_fire_staff',
      action: 'attack', actionMode: 'volley', actionKind: 'metao_fire_staff', actionTick: 100,
      aimDirection: 0,
    };

    view._syncCampaignPresentationEntities({ p1: player }, {}, 'p1', { tick: 100 }, 1 / 60);
    const actor = view.presentationPlayerSlots[0].getEntity();
    expect(actor.swing).toBe(0);
    expect(actor.armRecoilUntil).toBeCloseTo(10.16);

    neo.gameElapsedTime = 11;
    Object.assign(player, {
      characterKey: 'thorn_knight', equippedWeapon: 'thorns_bleed_blade',
      actionMode: 'sweep', actionKind: 'thorns_bleed_blade', actionTick: 101,
    });
    view._syncCampaignPresentationEntities({ p1: player }, {}, 'p1', { tick: 101 }, 1 / 60);
    expect(actor.swing).toBeCloseTo(0.17);
  });

  // These render fields used to be derived only for the local player, so
  // teammates never showed that they were burning, poisoned or dashing.
  test('derives status, dash and flight render fields for remote players too', () => {
    const neo = {};
    const view = new NetworkGameView({ session: { snapshot: () => ({ playerId: 'p1' }) }, neo });
    const burning = { fire: { stacks: 3, duration: 2, tick: 0 } };
    view._syncCampaignPresentationEntities({
      p1: { id: 'p1', x: 10, y: 10, action: 'idle' },
      p2: {
        id: 'p2', x: 50, y: 50, action: 'dash', actionTick: 100,
        statuses: burning, statusUntilTick: { flying_unhitable: 140, mooggy_zoomies: 120 },
        items: { dragon_orb: 2 }, equipmentEffects: { el_bartos_cape: { time: 1 } },
        invulnerableUntilTick: 110, stunnedUntilTick: 120, godUntilTick: 140,
        barrier: 24, maxHp: 120,
      },
    }, {}, 'p1', { tick: 100 }, 1 / 60);

    const remote = view.presentationPlayerSlots.find(slot => slot.id === 'p2').getEntity();
    expect(remote.statuses).toEqual(burning);
    expect(remote.dashTime).toBe(0.2);
    expect(remote.princessFlightTime).toBeCloseTo(2);
    expect(remote.mooggyZoomiesTime).toBeCloseTo(1);
    expect(remote.r).toBe(14);
    expect(remote.items).toEqual({ dragon_orb: 2 });
    expect(remote.equipmentEffects).toEqual({ el_bartos_cape: { time: 1 } });
    expect(remote.inv).toBe(1);
    expect(remote.stun).toBeCloseTo(1);
    expect(remote.godTimer).toBeCloseTo(2);
    expect(remote.overhealBarrier).toBe(24);

    // The local hero keeps the values the HUD block used to set by hand.
    const local = view.presentationPlayerSlots.find(slot => slot.id === 'p1').getEntity();
    expect(local.dashTime).toBe(0);
    expect(local.princessFlightTime).toBe(0);
    // A player the authority sent no statuses for still gets a zeroed map, so
    // drawPlayer's getStatusStacks reads never hit an undefined.
    expect(Object.values(local.statuses).every(state => state.stacks === 0)).toBe(true);
  });

  test('publishes every connected player to the minimap across room changes', () => {
    const neo = {};
    const view = new NetworkGameView({ session: {}, neo });
    const players = {
      p1: { id: 'p1', roomId: 'r1', x: 10, y: 10, action: 'idle' },
      p2: { id: 'p2', roomId: 'r2', x: 50, y: 50, action: 'idle', color: '#58a6ff' },
    };

    view._syncCampaignPresentationEntities(players, {}, 'p1', { tick: 1 }, 1 / 60, 'r1');

    expect(view.presentationPlayerSlots.map(slot => slot.id)).toEqual(['p1']);
    expect(neo.multiplayerMapPlayerSlots.map(slot => slot.id)).toEqual(['p1', 'p2']);
    expect(neo.multiplayerMapPlayerSlots.find(slot => slot.id === 'p2').getEntity().roomId).toBe('r2');

    players.p2.roomId = 'r3';
    view._syncCampaignPresentationEntities(players, {}, 'p1', { tick: 2 }, 1 / 60, 'r1');
    expect(neo.multiplayerMapPlayerSlots.find(slot => slot.id === 'p2').getEntity().roomId).toBe('r3');

    players.p2.disconnected = true;
    view._syncCampaignPresentationEntities(players, {}, 'p1', { tick: 3 }, 1 / 60, 'r1');
    expect(neo.multiplayerMapPlayerSlots.map(slot => slot.id)).toEqual(['p1']);

    delete players.p2;
    view._syncCampaignPresentationEntities(players, {}, 'p1', { tick: 4 }, 1 / 60, 'r1');
    expect(neo.multiplayerMapPlayerSlots.map(slot => slot.id)).toEqual(['p1']);
  });

  test('projects the authoritative held charge into the existing local charge meter', () => {
    const neo = { DEATH_BALL_MAX_CHARGE: 5 };
    const view = new NetworkGameView({ session: {}, neo });
    view.currentSample = { receivedAt: 1_000, state: { tick: 150 } };

    view._syncHeldChargePresentation({
      heldCharge: { moveKey: 'death_ball', startTick: 100, maxChargeTicks: 100 },
    }, { tick: 150 }, 1_000);

    expect(neo.deathBallCharging).toBe(true);
    expect(neo.deathBallChargeTime).toBeCloseTo(2.5);

    // The next authority snapshot has no hold, so the preview cannot linger
    // after releasing the button.
    view._syncHeldChargePresentation({}, { tick: 151 }, 1_050);
    expect(neo.deathBallCharging).toBe(false);
    expect(neo.deathBallChargeTime).toBe(0);
  });

  test('projects authority-owned shop stock into the normal campaign shop UI state', () => {
    const shopPanel = {};
    const neo = {
      ui: { shopPanel },
      isPanelOpen: jest.fn(() => true),
      setShopPanelOpen: jest.fn(),
      markShopPanelDirty: jest.fn(),
      renderShopPanel: jest.fn(),
    };
    const view = new NetworkGameView({ session: {}, neo });
    const offers = [
      { id: 'shop:item:0', type: 'item', key: 'neo_knife', cost: 36, bought: false },
      { id: 'shop:potion', type: 'potion', cost: 20, bought: false },
    ];
    const moveOffers = [{ id: 'shop:move:0', type: 'move', key: 'dash', cost: 509, bought: false }];
    const weaponOffers = [{ id: 'shop:weapon:0', type: 'weapon', key: 'neo_blade', cost: 887, bought: false }];
    const tradeOffer = {
      id: 'shop:trade',
      type: 'trade',
      key: 'iron_lung',
      costKeys: ['neo_knife', 'tough_bandaid'],
      bought: false,
    };
    const floorState = {
      currentRoomId: 'shop-room',
      visitedRoomIds: ['shop-room'],
      layout: {
        floorNumber: 1,
        rooms: [{
          id: 'shop-room',
          type: 'shop',
          shopOffers: offers,
          shopMoveOffers: moveOffers,
          shopWeaponOffers: weaponOffers,
          shopTradeOffer: tradeOffer,
        }],
      },
    };

    view._syncNeoPresentationFloor(floorState, {}, {}, { interactables: {}, abilityEntities: {} });

    expect(neo.currentRoom.type).toBe('shop');
    expect(neo.shopOffers).toBe(offers);
    expect(neo.currentRoom.shopOffers).toBe(offers);
    expect(neo.currentRoom.shopMoveOffers).toBe(moveOffers);
    expect(neo.currentRoom.shopWeaponOffers).toBe(weaponOffers);
    expect(neo.currentRoom.shopTradeOffer).toBe(tradeOffer);
    expect(neo.currentRoom.shopOffers[0].cost).toBe(36);
    expect(neo.currentRoom.shopMoveOffers[0].cost).toBe(509);
    expect(neo.currentRoom.shopWeaponOffers[0].cost).toBe(887);
    expect(neo.setShopPanelOpen).not.toHaveBeenCalled();
    expect(neo.markShopPanelDirty).toHaveBeenCalledTimes(1);
    expect(neo.renderShopPanel).toHaveBeenCalledTimes(1);
  });

  test('closes the prior shop panel and clears displayed stock when authority changes rooms', () => {
    const shopPanel = {};
    const neo = {
      ui: { shopPanel },
      isPanelOpen: jest.fn(() => true),
      setShopPanelOpen: jest.fn(),
      markShopPanelDirty: jest.fn(),
      renderShopPanel: jest.fn(),
    };
    const view = new NetworkGameView({ session: {}, neo });
    const offers = [{ id: 'shop:item:0', type: 'item', key: 'neo_knife', cost: 36, bought: false }];
    const state = { interactables: {}, abilityEntities: {} };

    view._syncNeoPresentationFloor({
      currentRoomId: 'shop-room',
      layout: {
        floorNumber: 1,
        rooms: [
          { id: 'shop-room', type: 'shop', shopOffers: offers },
          { id: 'combat-room', type: 'combat' },
        ],
      },
    }, {}, {}, state);
    neo.setShopPanelOpen.mockClear();
    neo.markShopPanelDirty.mockClear();
    neo.renderShopPanel.mockClear();

    view._syncNeoPresentationFloor({
      currentRoomId: 'combat-room',
      layout: {
        floorNumber: 1,
        rooms: [
          { id: 'shop-room', type: 'shop', shopOffers: offers },
          { id: 'combat-room', type: 'combat' },
        ],
      },
    }, {}, {}, state);

    expect(neo.currentRoom.id).toBe('combat-room');
    expect(neo.shopOffers).toEqual([]);
    expect(neo.setShopPanelOpen).toHaveBeenCalledWith(false, { animateClose: false });
    expect(neo.markShopPanelDirty).not.toHaveBeenCalled();
    expect(neo.renderShopPanel).not.toHaveBeenCalled();
  });

  test('clears omitted shop state when an authority snapshot reuses a presentation room', () => {
    const shopPanel = {};
    const neo = {
      ui: { shopPanel },
      isPanelOpen: jest.fn(() => true),
      setShopPanelOpen: jest.fn(),
      markShopPanelDirty: jest.fn(),
      renderShopPanel: jest.fn(),
    };
    const view = new NetworkGameView({ session: {}, neo });
    const offers = [{ id: 'arena:item:0', type: 'item', key: 'iron_lung', cost: 80, bought: false }];
    const moveOffers = [{ id: 'arena:move:0', key: 'dash', cost: 20, bought: false }];
    const weaponOffers = [{ id: 'arena:weapon:0', key: 'neo_blade', cost: 30, bought: false }];
    const tradeOffer = { id: 'arena:trade', key: 'neo_knife', costKeys: ['iron_lung'], bought: false };
    const state = { interactables: {}, abilityEntities: {} };

    view._syncNeoPresentationFloor({
      currentRoomId: 'arena',
      layout: {
        floorNumber: 1,
        rooms: [{
          id: 'arena',
          type: 'combat',
          endlessIntermission: true,
          shopStocked: true,
          shopOffers: offers,
          shopMoveOffers: moveOffers,
          shopWeaponOffers: weaponOffers,
          shopTradeOffer: tradeOffer,
        }],
      },
    }, {}, {}, state);
    const presentationRoom = neo.currentRoom;

    expect(neo.shopOffers).toBe(offers);
    expect(neo.markShopPanelDirty).toHaveBeenCalledTimes(1);
    expect(neo.renderShopPanel).toHaveBeenCalledTimes(1);
    neo.setShopPanelOpen.mockClear();

    view._syncNeoPresentationFloor({
      currentRoomId: 'arena',
      layout: { floorNumber: 1, rooms: [{ id: 'arena', type: 'combat' }] },
    }, {}, {}, state);

    expect(neo.currentRoom).toBe(presentationRoom);
    expect(neo.shopOffers).toEqual([]);
    expect(neo.currentRoom).toEqual(expect.objectContaining({
      shopOffers: [],
      shopMoveOffers: [],
      shopWeaponOffers: [],
      shopTradeOffer: null,
      shopStocked: false,
      endlessIntermission: false,
      bossRushIntermission: false,
    }));
    expect(neo.endlessIntermission).toBe(false);
    expect(neo.bossRushIntermission).toBe(false);
    expect(neo.setShopPanelOpen).toHaveBeenCalledWith(false, { animateClose: false });
  });

  test('adapts server-owned persistent abilities into campaign hazards', () => {
    const neo = {};
    const view = new NetworkGameView({ session: {}, neo });
    const floorState = {
      currentRoomId: 'room-a', visitedRoomIds: ['room-a'],
      layout: { floorNumber: 1, rooms: [{ id: 'room-a', type: 'combat' }] },
    };
    view._syncNeoPresentationFloor(floorState, {}, {}, {
      tick: 20,
      interactables: {},
      abilityEntities: {
        zone: {
          id: 'zone', kind: 'healing_zone', roomId: 'room-a', x: 320, y: 280,
          radius: 130, expiresTick: 80,
        },
        remote: { id: 'remote', kind: 'fire_circle', roomId: 'room-b', x: 1, y: 1, radius: 100, expiresTick: 80 },
      },
    });

    expect(neo.hazards).toEqual([
      expect.objectContaining({ id: 'zone', kind: 'healing_zone', x: 320, y: 280, r: 130, ttl: 3 }),
    ]);
    const firstZone = neo.hazards[0];
    view._syncNeoPresentationFloor(floorState, {}, {}, {
      tick: 21,
      interactables: {},
      abilityEntities: {
        zone: { id: 'zone', kind: 'healing_zone', roomId: 'room-a', x: 325, y: 280, radius: 130, expiresTick: 80 },
      },
    });
    expect(neo.hazards[0]).toBe(firstZone);
    expect(firstZone.x).toBe(325);
  });

  test('keeps live allies in the visible room and refreshes an open roster on authority updates', () => {
    const neo = {
      activeInvTab: 'allies', ui: { invPanel: {} }, isPanelOpen: () => true,
      renderInventoryPanel: jest.fn(), emitAllyAttackFx: jest.fn(), spawnParticle: jest.fn(),
    };
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo });
    const floor = { currentRoomId: 'arena', layout: { rooms: [{ id: 'arena', type: 'combat' }] } };
    const ally = { id: 'a1', name: 'Storm', roomId: 'arena', ownerId: 'p1', status: 'active', x: 10, y: 50, health: 65, maxHealth: 65 };
    const enemy = { id: 'e1', roomId: 'arena', x: 60, y: 50, health: 80, maxHealth: 80 };
    const players = { p1: { id: 'p1', roomId: 'arena', x: 10, y: 40, hp: 100, maxHp: 100 } };
    const sync = (tick, allies) => {
      const state = { tick, allies, players };
      view._syncNeoPresentationFloor(floor, { e1: enemy }, {}, state);
      view._syncCampaignPresentationEntities(players, {}, 'p1', state);
    };
    sync(2, { a1: ally, a2: { ...ally, id: 'a2', roomId: 'shop' } });
    expect(Object.keys(neo.allies)).toEqual(['a1']);
    const actor = neo.allies.a1;
    const events = [
      { eventId: 'buy', eventType: 'SHOP_PURCHASED', data: { playerId: 'p1', kind: 'ally', ally } },
      { eventId: 'attack', eventType: 'ALLY_ATTACKED', data: { allyId: 'a1', targetId: 'e1' } },
      { eventId: 'cast', eventType: 'ALLY_MOVE_USED', data: { allyId: 'a1', targetId: 'e1', moveKey: 'warp' } },
    ];
    view._consumeGameplayEvents(events);
    view._consumeGameplayEvents(events);
    expect(neo.spawnParticle).toHaveBeenCalledWith(expect.objectContaining({ text: 'STORM JOINS' }));
    expect(neo.emitAllyAttackFx).toHaveBeenCalledTimes(2);
    expect(neo.emitAllyAttackFx).toHaveBeenCalledWith(actor, neo.enemies[0], 'warp');

    sync(4, { a1: { ...ally, x: 30, health: 40, transferredMove: { key: 'dash' } } });
    expect(neo.allies.a1).toBe(actor);
    expect(actor).toMatchObject({ x: 30, hp: 40, max: 65, transferredMove: { key: 'dash' } });
    expect(neo.renderInventoryPanel).toHaveBeenCalledTimes(2);
    view._consumeGameplayEvents([{ eventId: 'down', eventType: 'ALLY_DIED', data: { allyId: 'a1' } }]);
    expect(neo.spawnParticle).toHaveBeenCalledWith(expect.objectContaining({ x: 30, text: 'ALLY DOWN' }));
    sync(6, { a1: { ...ally, status: 'dead' } });
    expect(neo.allies).toEqual({});
    expect(view.presentationAllyActors.size).toBe(0);
  });

  test('keeps enemies and projectiles stable for normal renderer animation pools', () => {
    const neo = { ensureStatuses: jest.fn() };
    const view = new NetworkGameView({ session: {}, neo });
    const floorState = {
      currentRoomId: 'room-a', visitedRoomIds: ['room-a'],
      layout: { floorNumber: 1, rooms: [{ id: 'room-a', type: 'combat' }] },
    };
    const enemy = { id: 'e1', roomId: 'room-a', x: 20, y: 30, health: 50, maxHealth: 50, radius: 18 };
    view._syncNeoPresentationFloor(floorState, { e1: enemy }, {}, { tick: 1, interactables: {}, abilityEntities: {} });
    view._syncCampaignPresentationEntities({}, { shot: { id: 'shot', x: 1, y: 2, radius: 4, expiresTick: 20 } }, '', { tick: 1 });
    const firstEnemy = neo.enemies[0];
    const firstProjectile = neo.projectiles[0];

    enemy.x = 25;
    view._syncNeoPresentationFloor(floorState, { e1: enemy }, {}, { tick: 2, interactables: {}, abilityEntities: {} });
    view._syncCampaignPresentationEntities({}, { shot: { id: 'shot', x: 3, y: 2, radius: 4, expiresTick: 20 } }, '', { tick: 2 });

    expect(neo.enemies[0]).toBe(firstEnemy);
    expect(firstEnemy.x).toBe(25);
    expect(neo.projectiles[0]).toBe(firstProjectile);
    expect(firstProjectile.x).toBe(3);
  });

  test('passes boss and rival projectile identities to the campaign renderer', () => {
    const neo = {};
    const view = new NetworkGameView({ session: {}, neo });
    view._syncCampaignPresentationEntities({}, {
      fireball: {
        id: 'fireball', type: 'fireball', ownerId: 'metao-rival', hostile: true,
        x: 100, y: 200, vx: 560, vy: 0, radius: 8, expiresTick: 40,
      },
      sword: {
        id: 'sword', type: 'god_sword', ownerId: 'god', hostile: true,
        x: 300, y: 200, vx: -300, vy: 0, radius: 8, expiresTick: 40,
      },
    }, '', {
      tick: 20,
      enemies: {
        'metao-rival': { id: 'metao-rival', type: 'rival' },
        god: { id: 'god', type: 'god', boss: true },
      },
    });

    expect(neo.projectiles).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'fireball', kind: 'fireball', fromRival: true, enemy: true }),
      expect.objectContaining({ id: 'sword', kind: 'god_sword', fromRival: false, enemy: true }),
    ]));
  });

  test('uses packed enemy hp/maxHp for the shared health-bar renderer after a full bootstrap', () => {
    const neo = { ensureStatuses: jest.fn() };
    const view = new NetworkGameView({ session: {}, neo });
    const floorState = {
      currentRoomId: 'room-a', visitedRoomIds: ['room-a'],
      layout: { floorNumber: 1, rooms: [{ id: 'room-a', type: 'combat' }] },
    };
    // A full snapshot left these old aliases on the client; the compact delta
    // must win because it carries the current health for the normal renderer.
    view._syncNeoPresentationFloor(floorState, {
      e1: { id: 'e1', roomId: 'room-a', health: 80, maxHealth: 80, hp: 31, maxHp: 100, radius: 18 },
    }, {}, { tick: 20, interactables: {}, abilityEntities: {} });

    expect(neo.enemies[0]).toEqual(expect.objectContaining({ hp: 31, max: 100 }));
  });

  test('keeps multiplayer corpse physics in the shared campaign core loop', () => {
    const updateSource = fs.readFileSync(path.join(__dirname, '..', 'js', 'core', 'update.js'), 'utf8');
    expect(updateSource).toContain("if (Neo.gameState === 'play' && Neo.multiplayerGameView?.active) {");
    expect(updateSource).toContain('Neo.updateDeadBodies(dt);');
    expect(updateSource).toContain('Neo.updateParticles(dt);');
    expect(updateSource).toContain('Neo.lavaAnimTime += dt;');
    expect(fs.readFileSync(path.join(__dirname, '..', 'js', 'rendering', 'NetworkGameView.js'), 'utf8'))
      .not.toContain('this.neo.updateDeadBodies?.(frameDelta);');
    expect(fs.readFileSync(path.join(__dirname, '..', 'js', 'rendering', 'NetworkGameView.js'), 'utf8'))
      .not.toContain('this.neo.updateParticles?.(frameDelta);');
  });

  test('projects authoritative beam channels as ordinary client presentation effects', () => {
    const neo = {};
    // The authority's live channel state drives the beam — angle updates every
    // tick as the caster steers, instead of freezing at the cast direction.
    const actor = {
      id: 'p1', equippedMoves: { laser: 'turtle_wave' }, items: {},
      beamChannel: { moveKey: 'turtle_wave', angle: 1.25, startTick: 40, untilTick: 67, sweepDirection: 0 },
    };
    const view = new NetworkGameView({ session: {}, neo });
    view.currentSample = { tick: 45, state: { tick: 45 } };
    view.presentationPlayerSlots = [{ id: 'p1', getEntity: () => actor, getDead: () => false }];

    const effects = view._projectActivePlayerEffects();

    expect(effects).toEqual([expect.objectContaining({
      player: actor,
      laserActive: true,
      laserMode: 'turtle_wave',
      laserAngle: 1.25,
      laserTime: (67 - 45) / 20,
    })]);
  });

  test('projects authored Blade Justice, Titan Hammer, and Excalibur visuals', () => {
    const neo = { projectiles: [] };
    const actor = { id: 'p1', x: 300, y: 350, aimDirection: 0 };
    const view = new NetworkGameView({ session: {}, neo });
    view.presentationPlayerSlots = [{ id: 'p1', getEntity: () => actor, getDead: () => false }];
    const now = performance.now();
    view.combatEffects = [
      { eventId: 'blade-event', eventType: 'PLAYER_ABILITY_USED', startedAt: now - 200, data: { playerId: 'p1', abilityId: 'blade_justice', aimDirection: 0 } },
      { eventId: 'hammer-event', eventType: 'PLAYER_ABILITY_USED', startedAt: now - 200, data: { playerId: 'p1', abilityId: 'titan_hammer', aimDirection: 0, effectRadius: 120 } },
      { eventId: 'sword-event', eventType: 'PLAYER_ABILITY_USED', startedAt: now - 200, data: { playerId: 'p1', abilityId: 'excalibur_strike', aimDirection: 0, originX: 400, originY: 350 } },
    ];

    view._syncSpecialMovePresentation(now);

    expect(neo.justiceBlades).toHaveLength(3);
    expect(neo.titanHammer).toEqual(expect.objectContaining({ ownerId: 'p1', x: 420, y: 350 }));
    expect(neo.skySwords).toHaveLength(5);
    expect(neo.skySwords[0]).toEqual(expect.objectContaining({ x: 400, y: 350 }));
  });

  test('uses the authoritative live Titan Hammer transform over the cast-event fallback', () => {
    const neo = { projectiles: [] };
    const actor = { id: 'p1', x: 300, y: 350, aimDirection: 0 };
    const view = new NetworkGameView({ session: {}, neo });
    view.presentationPlayerSlots = [{ id: 'p1', getEntity: () => actor, getDead: () => false }];
    view.currentSample = { tick: 50, state: { tick: 50, abilityEntities: {
      hammer: {
        id: 'hammer', kind: 'titan_hammer', ownerId: 'p1', x: 425, y: 410, angle: 1.2,
        radius: 98, swinging: 0.75, swingsLeft: 1, expiresTick: 120, swingCooldownUntilTick: 65,
      },
    } } };
    const now = performance.now();
    view.combatEffects = [{ eventId: 'old-hammer', eventType: 'PLAYER_ABILITY_USED', startedAt: now - 200, data: { playerId: 'p1', abilityId: 'titan_hammer', aimDirection: 0 } }];

    view._syncSpecialMovePresentation(now);

    expect(neo.titanHammer).toEqual(expect.objectContaining({
      id: 'hammer', x: 425, y: 410, angle: 1.2, radius: 98, swinging: 0.75, swingsLeft: 1,
    }));
    expect(neo.titanHammer.life).toBe(3.5);
  });

  test('uses authoritative live Blade Justice transforms over its cast-event fallback', () => {
    const neo = { projectiles: [] };
    const actor = { id: 'p1', x: 300, y: 350, aimDirection: 0 };
    const view = new NetworkGameView({ session: {}, neo });
    view.presentationPlayerSlots = [{ id: 'p1', getEntity: () => actor, getDead: () => false }];
    view.currentSample = { tick: 50, state: { tick: 50, abilityEntities: {
      blade: {
        id: 'blade', kind: 'blade_justice', ownerId: 'p1', x: 410, y: 470, angle: 1.2,
        radius: 16, expiresTick: 82, justiceEffect: { durationSeconds: 2.1 },
      },
    } } };
    const now = performance.now();
    view.combatEffects = [{ eventId: 'old-blade', eventType: 'PLAYER_ABILITY_USED', startedAt: now - 200, data: { playerId: 'p1', abilityId: 'blade_justice', aimDirection: 0 } }];

    view._syncSpecialMovePresentation(now);

    expect(neo.justiceBlades).toEqual([expect.objectContaining({
      id: 'blade', x: 410, y: 470, angle: 1.2, radius: 16, life: 1.6,
    })]);
  });

  test('uses authoritative Excalibur phase and spin over its cast-event fallback', () => {
    const neo = { projectiles: [] };
    const actor = { id: 'p1', x: 300, y: 350, aimDirection: 0 };
    const view = new NetworkGameView({ session: {}, neo });
    view.presentationPlayerSlots = [{ id: 'p1', getEntity: () => actor, getDead: () => false }];
    view.currentSample = { tick: 50, state: { tick: 50, abilityEntities: {
      sword: {
        id: 'sword', kind: 'excalibur_strike', ownerId: 'p1', x: 425, y: 410,
        radius: 95, phase: 'hover', angle: 1.2, spin: -6.5,
        delayUntilTick: 44, impactTick: 47, hoverUntilTick: 60, fadeUntilTick: 66, expiresTick: 66,
      },
    } } };
    const now = performance.now();
    view.combatEffects = [{ eventId: 'old-sword', eventType: 'PLAYER_ABILITY_USED', startedAt: now - 200, data: { playerId: 'p1', abilityId: 'excalibur_strike', originX: 400, originY: 350 } }];

    view._syncSpecialMovePresentation(now);

    expect(neo.skySwords).toEqual([expect.objectContaining({
      id: 'sword', x: 425, y: 410, radius: 95, phase: 'hover', angle: 1.2, spin: -6.5, hoverTime: 0.5,
    })]);
  });

  test('preserves the shared enemy spawn window from authority ticks', () => {
    const neo = { ensureStatuses: jest.fn() };
    const view = new NetworkGameView({ session: {}, neo });
    const floorState = {
      currentRoomId: 'room-a', visitedRoomIds: ['room-a'],
      layout: { floorNumber: 1, rooms: [{ id: 'room-a', type: 'combat' }] },
    };
    const enemy = { id: 'e1', roomId: 'room-a', health: 10, maxHealth: 10, radius: 18, spawnTick: 20 };
    view._syncNeoPresentationFloor(floorState, { e1: enemy }, {}, { tick: 20, interactables: {}, abilityEntities: {} });
    expect(neo.enemies[0].spawnT).toBeCloseTo(0.72);
    view._syncNeoPresentationFloor(floorState, { e1: enemy }, {}, { tick: 35, interactables: {}, abilityEntities: {} });
    expect(neo.enemies[0].spawnT).toBe(0);
  });

  test('keeps projected player actors stable for the shared 3D renderer', () => {
    const neo = { ATTACKS: { melee: { active: 0.17 } }, cooldowns: {} };
    const view = new NetworkGameView({ session: {}, neo });
    const state = { tick: 10 };
    const players = {
      p1: { id: 'p1', x: 10, y: 20, hp: 100, maxHp: 100, characterKey: 'princess' },
      p2: { id: 'p2', x: 30, y: 40, hp: 100, maxHp: 100, characterKey: 'metao' },
    };

    view._syncCampaignPresentationEntities(players, {}, 'p1', state);
    const firstRemoteActor = view.presentationPlayerSlots.find(slot => slot.id === 'p2').getEntity();
    players.p2.x = 55;
    view._syncCampaignPresentationEntities(players, {}, 'p1', { tick: 11 });

    expect(view.presentationPlayerSlots.find(slot => slot.id === 'p2').getEntity()).toBe(firstRemoteActor);
    expect(firstRemoteActor.x).toBe(55);
  });

  test('restores single-player presentation state after leaving a network match', () => {
    const originalPlayer = { id: 'single-player' };
    const originalEnemies = [{ id: 'campaign-enemy' }];
    const originalAllies = { recruit: { id: 'recruit' } };
    const neo = { player: originalPlayer, enemies: originalEnemies, allies: originalAllies };
    const view = new NetworkGameView({ session: {}, neo });
    view._captureCampaignPresentationState();
    neo.player = { id: 'network-player' };
    neo.enemies = [{ id: 'network-enemy' }];
    neo.allies = {};
    neo.hazards = [{ id: 'network-hazard' }];

    view._restoreCampaignPresentationState();

    expect(neo.player).toBe(originalPlayer);
    expect(neo.enemies).toBe(originalEnemies);
    expect(neo.allies).toBe(originalAllies);
    expect(neo).not.toHaveProperty('hazards');
  });

  test('adapts server upgrade offers into campaign dwell-choice pickups', () => {
    const sent = [];
    const session = {
      snapshot: () => ({ playerId: 'p1' }),
      sendUpgrade: (...args) => sent.push(args),
    };
    const view = new NetworkGameView({ session, neo: { AB_CHEST_DWELL_SECONDS: 2.2, AB_CHEST_DWELL_RADIUS: 44 } });
    const state = {
      players: {
        p1: {
          pendingUpgrade: {
            selectionEventId: 'chest-1', sourceEntityId: 'chest-1',
            options: [
              { id: 'titan_heart' },
              { id: 'attack_servo' },
            ],
          },
        },
      },
      interactables: { 'chest-1': { id: 'chest-1', roomId: 'treasure', x: 450, y: 300 } },
    };

    const choices = view._upgradePresentationPickups(state);
    expect(choices).toHaveLength(2);
    expect(choices[0]).toEqual(expect.objectContaining({
      type: 'rewardChoice', dwellMode: true, x: 378, y: 296, side: 'left', picksRemaining: 1,
      itemPresentation: expect.objectContaining({ id: 'titan_heart' }),
    }));
    expect(choices[1]).toEqual(expect.objectContaining({ x: 522, y: 296, side: 'right' }));
    view._updateUpgradeDwell({ x: choices[0].x, y: choices[0].y }, state, 2.2);
    expect(sent).toEqual([['chest-1', 'titan_heart']]);
  });

  test('lays out the Boss Rush five-of-ten starter draft without a chest source', () => {
    const sent = [];
    const session = {
      playerId: 'p1',
      snapshot: () => ({ playerId: 'p1' }),
      sendUpgrade: (...args) => sent.push(args),
    };
    const view = new NetworkGameView({ session, neo: { AB_CHEST_DWELL_SECONDS: 2.2, AB_CHEST_DWELL_RADIUS: 44 } });
    const optionIds = Array.from({ length: 10 }, (_, index) => `relic_${index}`);
    const state = {
      players: {
        p1: {
          roomId: 'arena',
          pendingUpgrade: {
            kind: 'boss_rush_starter',
            selectionEventId: 'boss-rush:starter:p1',
            optionIds,
            options: optionIds.map((id, slotIndex) => ({ id, slotIndex })),
            picksRemaining: 5,
            choiceTotal: 10,
            sourceX: 450,
            sourceY: 350,
          },
        },
      },
      interactables: {},
    };

    const choices = view._upgradePresentationPickups(state);
    expect(choices).toHaveLength(10);
    expect(choices[0]).toEqual(expect.objectContaining({ x: 170, y: 268, picksRemaining: 5, choiceTotal: 10 }));
    expect(choices[9]).toEqual(expect.objectContaining({ x: 730, y: 418, picksRemaining: 5, choiceTotal: 10 }));
    view._updateUpgradeDwell({ x: choices[0].x, y: choices[0].y }, state, 2.2);
    expect(sent).toEqual([['boss-rush:starter:p1', 'relic_0']]);
  });

  test('requests authority chest activation at the same proximity as single player', () => {
    const sent = [];
    const view = new NetworkGameView({
      session: { sendInteract: id => sent.push(id) },
      neo: {},
    });
    const state = {
      interactables: {
        chest: { id: 'chest', kind: 'relic_chest', roomId: 'treasure', x: 200, y: 200 },
      },
    };
    view._syncAutomaticChestInteraction({ roomId: 'treasure', x: 235, y: 200 }, state);
    view._syncAutomaticChestInteraction({ roomId: 'treasure', x: 234, y: 200 }, state);
    view._syncAutomaticChestInteraction({ roomId: 'treasure', x: 234, y: 200 }, state);
    expect(sent).toEqual(['chest']);
  });

  test('uses the campaign item notification for authoritative item pickups', () => {
    const pushItemNotification = jest.fn();
    const view = new NetworkGameView({
      session: { snapshot: () => ({ playerId: 'p1' }) },
      neo: { pushItemNotification, playSfx: jest.fn() },
    });
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'room-a' } } } };
    view._consumeGameplayEvents([{
      eventId: 'pickup-1', eventType: 'PICKUP_COLLECTED',
      data: { playerId: 'p1', roomId: 'room-a', pickupType: 'item', itemKey: 'titan_heart', amount: 1 },
    }]);
    expect(pushItemNotification).toHaveBeenCalledWith('titan_heart', 1);
  });

  test('uses the same campaign item notification for A/B chest selection rewards', () => {
    const pushItemNotification = jest.fn();
    const view = new NetworkGameView({
      session: { snapshot: () => ({ playerId: 'p1' }) },
      neo: { pushItemNotification, playSfx: jest.fn() },
    });
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'room-a' } } } };
    view._consumeGameplayEvents([{
      eventId: 'upgrade-1', eventType: 'UPGRADE_APPLIED',
      data: { playerId: 'p1', roomId: 'room-a', itemKey: 'neo_knife', amount: 1 },
    }]);
    expect(pushItemNotification).toHaveBeenCalledWith('neo_knife', 1);
  });

  test('shows the awarded item from Dark Covenant and Ascend special-room choices', () => {
    const pushItemNotification = jest.fn();
    const view = new NetworkGameView({
      session: { snapshot: () => ({ playerId: 'p1' }) },
      neo: { pushItemNotification, playSfx: jest.fn() },
    });
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'shrine' } } } };
    view._consumeGameplayEvents([{
      eventId: 'special-reward-1', eventType: 'SPECIAL_ROOM_CHOICE_APPLIED',
      data: { playerId: 'p1', roomId: 'shrine', roomType: 'shrine', choiceId: 'covenant', rewardKey: 'titan_heart' },
    }]);

    expect(pushItemNotification).toHaveBeenCalledWith('titan_heart', 1);
  });

  test('does not show another player\'s acquisition as the local player\'s item card', () => {
    const pushItemNotification = jest.fn();
    const view = new NetworkGameView({
      session: { snapshot: () => ({ playerId: 'p1' }) },
      neo: { pushItemNotification, playSfx: jest.fn() },
    });
    view.currentSample = { state: { players: {
      p1: { id: 'p1', roomId: 'room-a' }, p2: { id: 'p2', roomId: 'room-a' },
    } } };
    view._consumeGameplayEvents([{
      eventId: 'pickup-p2', eventType: 'PICKUP_COLLECTED',
      data: { playerId: 'p2', roomId: 'room-a', itemKey: 'titan_heart', amount: 1 },
    }]);
    expect(pushItemNotification).not.toHaveBeenCalled();
  });

  test('shows downed-player notices even when the teammate is in another room', () => {
    const pushStatusToast = jest.fn();
    const view = new NetworkGameView({
      session: { snapshot: () => ({ playerId: 'p1', lobbyState: { members: [{ playerId: 'p2', displayName: 'Client B' }] } }) },
      neo: { pushStatusToast },
    });
    view.currentSample = { state: { players: {
      p1: { id: 'p1', roomId: 'room-a' },
      p2: { id: 'p2', roomId: 'room-b', displayName: 'Client B' },
    } } };

    view._consumeGameplayEvents([{
      eventId: 'down-p2', eventType: 'PLAYER_DOWNED',
      data: { playerId: 'p2', roomId: 'room-b' },
    }]);

    expect(pushStatusToast).toHaveBeenCalledWith(expect.objectContaining({
      label: 'DOWNED', text: 'Client B is down',
    }));
  });

  test('downed clients default to a living teammate and can cycle back to their own body', () => {
    const state = { players: {
      p1: { id: 'p1', slotIndex: 0, downed: true, roomId: 'room-a' },
      p2: { id: 'p2', slotIndex: 1, downed: false, roomId: 'room-b' },
    } };
    const view = new NetworkGameView({ session: { snapshot: () => ({ playerId: 'p1' }) }, neo: {} });
    view.currentSample = { state };

    view._syncSpectatorState(state, 'p1');
    expect(view.spectatorPlayerId).toBe('p2');
    expect(view._viewpointPlayerId(state, 'p1')).toBe('p2');

    view._cycleSpectatorTarget();
    expect(view.spectatorPlayerId).toBe('p1');
    expect(view._viewpointPlayerId(state, 'p1')).toBe('p1');
  });

  test('keeps normal room pillars and chamber geometry in network presentation', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'js/rendering/NetworkGameView.js'), 'utf8');
    expect(source).not.toContain('_hydrateRoomDecor');
    expect(source).not.toContain('decorateRoomData(room)');
    expect(source).toContain('Object.assign(room, source');
    expect(source).toContain('this.neo.structures = this.neo.currentRoom?.structures || []');
    expect(source).toContain('this.neo.destructibles = this.neo.currentRoom?.destructibles || []');
  });

  test('derives campaign-authored ability presentation locally from ability identity', () => {
    expect(deriveAbilityPresentation({ abilityId: 'crimson_smash', slot: 'smash' })).toEqual(expect.objectContaining({
      kind: 'aoe', color: '#ff3048', style: 'heavy', sound: 'aoe',
    }));
    expect(deriveAbilityPresentation({ abilityId: 'healing_zone', mode: 'support' })).toEqual(expect.objectContaining({
      kind: 'support', color: '#35ff6f', style: 'light', sound: 'aoe',
    }));
  });

  test('plays the canonical coin pickup sound without a multiplayer-only ring AOE', () => {
    const playSfx = jest.fn();
    const ringBurst = jest.fn();
    const view = new NetworkGameView({ session: {}, neo: { playSfx, ringBurst } });
    view.currentSample = { state: { players: { p1: { id: 'p1', x: 240, y: 310 } } } };

    view._spawnGameplayEventEffect({
      eventType: 'PICKUP_COLLECTED',
      data: { playerId: 'p1', pickupType: 'coin' },
    });

    expect(playSfx).toHaveBeenCalledWith('coin');
    expect(ringBurst).not.toHaveBeenCalled();
  });

  test('replays an accepted AOE through the campaign effect hooks at server coordinates', () => {
    const calls = [];
    const neo = {
      spawnAoeShockwave: (...args) => calls.push(['shockwave', ...args]),
      ringBurst: (...args) => calls.push(['ring', ...args]),
      addTrauma: (...args) => calls.push(['trauma', ...args]),
      addHitstop: (...args) => calls.push(['hitstop', ...args]),
    };
    const view = new NetworkGameView({ session: {}, neo });
    view.currentSample = { state: { players: { p1: { id: 'p1', x: 700, y: 600 } } } };

    view._spawnGameplayEventEffect({
      eventType: 'PLAYER_ABILITY_USED',
      data: {
        playerId: 'p1', abilityId: 'crimson_smash',
        originX: 240, originY: 310, effectRadius: 140,
      },
    });

    expect(calls).toContainEqual(['shockwave', 240, 310, 140, '#ff3048', 'heavy']);
    expect(calls).toContainEqual(['ring', 240, 310, 116, '#ff3048', 0.44]);
  });

  test('replays authority-owned persistent pulses without simulating their hits', () => {
    const calls = [];
    const neo = {
      ringBurst: (...args) => calls.push(['ring', ...args]),
      spawnAoeShockwave: (...args) => calls.push(['shockwave', ...args]),
    };
    const view = new NetworkGameView({ session: {}, neo });
    view.currentSample = { state: { players: { p1: { id: 'p1', x: 0, y: 0 } } } };

    view._spawnGameplayEventEffect({
      eventType: 'ABILITY_ENTITY_PULSED',
      data: { playerId: 'p1', abilityId: 'holy_turrets', x: 440, y: 260, radius: 56 },
    });

    expect(calls).toContainEqual(['ring', 440, 260, 30.800000000000004, '#fff1b0', 0.32]);
    expect(calls).toContainEqual(['shockwave', 440, 260, 56, '#fff1b0', 'light']);
  });

  test('sends combat commands without locally puppeting the player', () => {
    const sent = [];
    const session = {
      snapshot: () => ({ status: 'running' }),
      sendAction: (...args) => sent.push(['action', ...args]),
      sendAbility: (...args) => sent.push(['ability', ...args]),
    };
    const view = new NetworkGameView({ session, neo: {} });
    view.active = true;
    view.localPredictedPlayer = {
      action: 'idle',
      equippedMoves: { smash: 'crimson_smash' },
    };
    view.aimDirection = 1.25;

    view._attack();
    view._useSlot('smash');

    expect(sent).toEqual([
      ['action', 'ATTACK', 1.25],
      ['ability', 'crimson_smash', 1.25],
    ]);
    expect(view.localPredictedPlayer).toEqual({
      action: 'idle',
      equippedMoves: { smash: 'crimson_smash' },
    });
  });

  test('holds Mooggy Swipe without predicting an instant primary attack, then predicts its release', () => {
    const sent = [];
    const session = {
      combatPredictionCorrelation: true,
      snapshot: () => ({ status: 'running', playerId: 'p1' }),
      sendInput: input => sent.push(['input', input]),
      sendAction: (...args) => sent.push(['action', ...args]),
    };
    const view = new NetworkGameView({ session, neo: {} });
    view.active = true;
    view.localPredictedPlayer = {
      id: 'p1', roomId: 'r1', x: 100, y: 200, equippedWeapon: null,
      equippedMoves: { melee: 'mooggy_swipe' }, itemStats: {},
    };

    view._attack();
    expect(view.pendingCombatPredictions).toHaveLength(0);
    expect(view.pendingHeldCharge).toEqual(expect.objectContaining({ abilityId: 'mooggy_swipe', slot: 'melee' }));
    expect(sent).toEqual([
      ['input', expect.objectContaining({ buttons: 8 })],
      ['action', 'ATTACK', 0, expect.objectContaining({ predictionId: 'predicted:1' })],
    ]);

    view.pendingHeldCharge.startAt -= 2500;
    view._releasePredictedHeldCharge();
    expect(view.pendingCombatPredictions).toHaveLength(1);
    const release = view.pendingCombatPredictions[0].event;
    expect(release.eventId).toBe('predicted:1');
    expect(release.eventType).toBe('PLAYER_ATTACKED');
    expect(release.data.attackKind).toBe('mooggy_swipe');
    expect(release.data.chargeRatio).toBeCloseTo(0.5, 2);
  });

  test('starts local combat presentation immediately and replaces it with the authority event', () => {
    const sent = [];
    const sounds = [];
    const session = {
      snapshot: () => ({ status: 'running', playerId: 'p1' }),
      sendAbility: (...args) => sent.push(args),
    };
    const view = new NetworkGameView({ session, neo: { playSfx: sound => sounds.push(sound) } });
    view.active = true;
    view.localPredictedPlayer = {
      id: 'p1', roomId: 'r1', x: 240, y: 310,
      equippedMoves: { smash: 'crimson_smash' },
    };
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'r1', x: 240, y: 310 } } } };

    view._useSlot('smash');

    expect(sent).toEqual([['crimson_smash', 0]]);
    expect(sounds).toEqual(['aoe']);
    expect(view.pendingCombatPredictions).toHaveLength(1);
    expect(view.combatEffects).toHaveLength(1);
    const predictedStart = view.combatEffects[0].startedAt;

    view._consumeGameplayEvents([{
      eventId: 'authority-smash', eventType: 'PLAYER_ABILITY_USED',
      data: {
        playerId: 'p1', roomId: 'r1', slot: 'smash', abilityId: 'crimson_smash',
        originX: 240, originY: 310, effectRadius: 140,
      },
    }]);

    expect(view.pendingCombatPredictions).toHaveLength(0);
    expect(view.combatEffects).toEqual([expect.objectContaining({
      eventId: 'authority-smash', startedAt: predictedStart,
    })]);
    expect(sounds).toEqual(['aoe']);
  });

  test('drops stale remote combat cues and bounds the remaining decode delay', () => {
    const sounds = [];
    const session = { snapshot: () => ({ status: 'running', playerId: 'p1' }) };
    const view = new NetworkGameView({ session, neo: { playSfx: (...args) => sounds.push(args) } });

    view._consumeGameplayEvents([{
      eventId: 'late-remote-attack', eventType: 'PLAYER_ATTACKED',
      data: { playerId: 'p2', weaponKey: 'sword', tick: 10 },
    }], 20);
    view._consumeGameplayEvents([{
      eventId: 'fresh-remote-attack', eventType: 'PLAYER_ATTACKED',
      data: { playerId: 'p2', weaponKey: 'sword', tick: 20 },
    }], 20);

    expect(sounds).toEqual([['sword_swing', { maxStartDelayMs: 120 }]]);
  });

  test('does not stack speculative casts while one local action awaits authority', () => {
    const sent = [];
    const session = {
      snapshot: () => ({ status: 'running', playerId: 'p1' }),
      sendAction: (...args) => sent.push(args),
    };
    const view = new NetworkGameView({ session, neo: {} });
    view.active = true;
    view.localPredictedPlayer = { id: 'p1', roomId: 'r1', x: 100, y: 200 };
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'r1', x: 100, y: 200 } } } };

    view._attack();
    view._attack();

    expect(sent).toEqual([['ATTACK', 0]]);
    expect(view.pendingCombatPredictions).toHaveLength(1);
  });

  test('does not spend a spare laser pip while its previous beam is still active', () => {
    const view = new NetworkGameView({ session: { snapshot: () => ({ playerId: 'p1', status: 'running' }) }, neo: {} });
    view.localPredictedPlayer = { id: 'p1', equippedMoves: { laser: 'blood_beam' },
      moveStackOverrides: { blood_beam: 2 }, beamChannel: { moveKey: 'blood_beam' } };
    expect(view._localAbilityReady('blood_beam')).toBe(false);
    view.localPredictedPlayer.beamChannel = null;
    expect(view._localAbilityReady('blood_beam')).toBe(true);
  });

  test('does not replay a confirmed primary attack during its authoritative cooldown', () => {
    const sent = [];
    const session = {
      playerId: 'p1',
      status: 'running',
      combatPredictionCorrelation: true,
      sendAction: (...args) => sent.push(args),
    };
    const view = new NetworkGameView({ session, neo: {} });
    const player = {
      id: 'p1', roomId: 'r1', x: 100, y: 200,
      equippedWeapon: 'thorns_bleed_blade', equippedMoves: { melee: 'slash' },
      attackCooldownUntilTick: 0,
    };
    view.active = true;
    view.localPredictedPlayer = { ...player };
    view.currentSample = { tick: 100, receivedAt: performance.now(), state: { tick: 100, players: { p1: player } } };

    view._attack();
    const predictionId = sent[0][2].predictionId;
    view._consumeGameplayEvents([{
      eventId: 'accepted-attack',
      eventType: 'PLAYER_ATTACKED',
      data: {
        playerId: 'p1', roomId: 'r1', weaponKey: 'thorns_bleed_blade',
        predictionId, tick: 101, attackCooldownUntilTick: 108,
      },
    }], 101);
    view._attack();

    expect(sent).toHaveLength(1);
    expect(view.pendingCombatPredictions).toHaveLength(0);
    expect(view.combatEffects.map(effect => effect.eventId)).toEqual(['accepted-attack']);

    // A newer snapshot clears the event reservation, but its cooldown still
    // prohibits a speculative swing until the weapon is actually ready.
    const coolingPlayer = { ...player, attackCooldownUntilTick: 108 };
    view.currentSample = { tick: 102, receivedAt: performance.now(), state: { tick: 102, players: { p1: coolingPlayer } } };
    view._attack();
    expect(sent).toHaveLength(1);

    const readyPlayer = { ...player, attackCooldownUntilTick: 108 };
    view.currentSample = { tick: 108, receivedAt: performance.now(), state: { tick: 108, players: { p1: readyPlayer } } };
    view._attack();
    expect(sent).toHaveLength(2);
  });

  test('allows each campaign weapon charge once, then suppresses speculative attack spam', () => {
    const sent = [];
    const session = {
      playerId: 'p1',
      status: 'running',
      combatPredictionCorrelation: true,
      sendAction: (...args) => sent.push(args),
    };
    const view = new NetworkGameView({ session, neo: {} });
    const player = {
      id: 'p1', roomId: 'r1', x: 100, y: 200,
      equippedWeapon: 'metao_fire_staff', equippedMoves: { melee: 'slash' },
      attackCooldownUntilTick: 0,
    };
    view.active = true;
    view.localPredictedPlayer = { ...player };
    view.currentSample = { tick: 100, receivedAt: performance.now(), state: { tick: 100, players: { p1: player } } };

    view._attack();
    view._consumeGameplayEvents([{
      eventId: 'accepted-fireball-1',
      eventType: 'PLAYER_ATTACKED',
      data: {
        playerId: 'p1', roomId: 'r1', weaponKey: 'metao_fire_staff',
        predictionId: sent[0][2].predictionId, tick: 101,
        weaponChargeState: { charges: 1, maxCharges: 2, timers: [136] },
      },
    }], 101);
    view._attack();
    view._consumeGameplayEvents([{
      eventId: 'accepted-fireball-2',
      eventType: 'PLAYER_ATTACKED',
      data: {
        playerId: 'p1', roomId: 'r1', weaponKey: 'metao_fire_staff',
        predictionId: sent[1][2].predictionId, tick: 102,
        weaponChargeState: { charges: 0, maxCharges: 2, timers: [136, 137] },
      },
    }], 102);
    view._attack();

    expect(sent).toHaveLength(2);
    expect(view.pendingCombatPredictions).toHaveLength(0);
    expect(view.combatEffects.map(effect => effect.eventId)).toEqual([
      'accepted-fireball-1',
      'accepted-fireball-2',
    ]);
  });

  test('does not replay a confirmed ability until an authoritative charge is ready', () => {
    const sent = [];
    const session = {
      playerId: 'p1',
      status: 'running',
      combatPredictionCorrelation: true,
      sendAbility: (...args) => sent.push(args),
    };
    const view = new NetworkGameView({ session, neo: {} });
    const player = {
      id: 'p1', roomId: 'r1', x: 100, y: 200,
      equippedMoves: { smash: 'crimson_smash' },
      moveChargeState: {},
    };
    view.active = true;
    view.localPredictedPlayer = { ...player };
    view.currentSample = { tick: 100, receivedAt: performance.now(), state: { tick: 100, players: { p1: player } } };

    view._useSlot('smash');
    view._consumeGameplayEvents([{
      eventId: 'accepted-smash',
      eventType: 'PLAYER_ABILITY_USED',
      data: {
        playerId: 'p1', roomId: 'r1', slot: 'smash', abilityId: 'crimson_smash',
        predictionId: sent[0][2].predictionId, tick: 101,
        moveChargeState: { charges: 0, maxCharges: 1, timers: [145] },
      },
    }], 101);
    view._useSlot('smash');

    expect(sent).toHaveLength(1);
    expect(view.pendingCombatPredictions).toHaveLength(0);
  });

  test('shows a held charge before the authority has sent its first snapshot', () => {
    const neo = { DEATH_BALL_MAX_CHARGE: 5 };
    const view = new NetworkGameView({ session: {}, neo });
    view.currentSample = { receivedAt: 1_000, state: { tick: 150 } };
    view.pendingHeldCharge = {
      abilityId: 'death_ball', moveKey: 'death_ball', slot: 'smash', button: 2, startAt: -1_500, maxChargeTicks: 100,
    };

    view._syncHeldChargePresentation({}, { tick: 150 }, 1_000);

    expect(neo.deathBallCharging).toBe(true);
    expect(neo.deathBallChargeTime).toBeCloseTo(2.5);
  });

  test('draws a provisional ability projectile until its authoritative projectile arrives', () => {
    const view = new NetworkGameView({ session: {}, neo: {} });
    view.localPredictedPlayer = { id: 'p1', roomId: 'r1', x: 100, y: 200 };
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'r1', x: 100, y: 200 } } } };

    view._predictLocalAbility('death_ball', 'smash', { chargeRatio: 0.5 });

    expect(view.predictedProjectiles).toHaveLength(1);
    const projectile = view._projectPredictedProjectiles(view.predictedProjectiles[0].createdAt + 100)[0];
    expect(projectile.kind).toBe('death_ball');
    expect(projectile.x).toBeGreaterThan(100);
    expect(projectile.r).toBeCloseTo(33);
  });

  test('uses the shared Mooggy Hairball AOE descriptor for provisional ability radius', () => {
    const view = new NetworkGameView({ session: {}, neo: {} });
    view.localPredictedPlayer = {
      id: 'p1', roomId: 'r1', x: 100, y: 200, characterKey: 'mooggy',
      itemStats: { aoeRadiusMultiplier: 1.25, aoeDamageMultiplier: 1.5 },
    };
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'r1', x: 100, y: 200 } } } };

    const prediction = view._predictLocalAbility('mooggy_hairball', 'smash');
    expect(prediction.event.data.effectRadius).toBe(165);
  });

  test('uses the shared ground-smash descriptor for provisional Crimson Smash radius', () => {
    const view = new NetworkGameView({ session: {}, neo: {} });
    view.localPredictedPlayer = { id: 'p1', roomId: 'r1', x: 100, y: 200, itemStats: { aoeRadiusMultiplier: 1.25 } };
    view.currentSample = { state: { tick: 20, players: { p1: { id: 'p1', roomId: 'r1', x: 100, y: 200 } } } };

    expect(view._predictLocalAbility('crimson_smash', 'smash').event.data.effectRadius).toBe(185);
  });

  test('uses the shared charged-projectile policies for provisional visuals', () => {
    const player = { itemStats: { damageMultiplier: 1.2, beamDamageMultiplier: 1.5, aoeRadiusMultiplier: 1.25, projectileSpeedMultiplier: 1.1 } };
    const origin = { originX: 0, originY: 0, targetX: 1000, targetY: 0 };

    const deathBall = planChargedProjectilePreview('death_ball', player, origin, 1);
    expect(deathBall).toEqual(expect.objectContaining({
      kind: 'death_ball', radius: 62.5, damage: 125, speed: 320,
    }));
    expect(deathBall.lifeSeconds).toBeCloseTo(2.4);
    const loveBomb = planChargedProjectilePreview('love_bomb_laser', player, origin, 1);
    expect(loveBomb).toEqual(expect.objectContaining({
      kind: 'love_bomb', radius: 16, damage: 135, aoeRadius: 112.5,
    }));
    expect(loveBomb.speed).toBeCloseTo(506);
    expect(planChargedProjectilePreview('ghost_ball', player, origin, 1)).toEqual(expect.objectContaining({
      kind: 'ghost_ball', radius: 50, damage: 112, speed: 300,
    }));
  });

  test('predicts a dash destination immediately, then leaves final reconciliation to authority', () => {
    const session = { snapshot: () => ({ playerId: 'p1' }) };
    const view = new NetworkGameView({ session, neo: {} });
    view.localPredictedPlayer = { id: 'p1', roomId: 'r1', x: 100, y: 200, radius: 18 };
    view.currentSample = {
      state: {
        players: { p1: { id: 'p1', roomId: 'r1', x: 100, y: 200 } },
        floorState: { width: 900, height: 700, wallThickness: 28 },
      },
    };

    view._predictLocalAbility('warp', 'dash');

    expect(view.localPredictedPlayer.x).toBeCloseTo(400);
    expect(view.localPredictedPlayer.y).toBeCloseTo(200);
  });

  test('uses shared dash, safe-landing, and chain policies for immediate movement prediction', () => {
    const player = {
      id: 'p1', roomId: 'r1', x: 100, y: 200, radius: 18, attackSpeed: 1,
      itemStats: { attackSpeedMultiplier: 1.25 }, level: 7,
    };
    const state = {
      tick: 20,
      floorState: {
        width: 900, height: 700, wallThickness: 28,
        layout: { rooms: [{ id: 'r1', structures: [{ id: 'pillar', x: 400, y: 200, r: 24 }], destructibles: [] }] },
      },
      enemies: {
        cursor: { id: 'cursor', roomId: 'r1', x: 420, y: 200, radius: 20, health: 100 },
        chain: { id: 'chain', roomId: 'r1', x: 620, y: 200, radius: 20, health: 100 },
      },
    };
    const dash = planPredictedDashPreview({ abilityId: 'dash', player, state, aimDirection: 0 });
    expect(dash).toEqual(expect.objectContaining({ kind: 'glide', speed: 555, vx: 555, vy: 0 }));

    const warp = planPredictedDashPreview({ abilityId: 'warp', player, state, targetX: 400, targetY: 200, aimDirection: 0 });
    // The shared safe-landing spiral must move the client preview out of the
    // pillar, rather than showing a blink the authority will reject/adjust.
    expect(warp).toEqual(expect.objectContaining({ kind: 'blink', destinationY: 200 }));
    expect(warp.destinationX).toBeGreaterThan(400);

    const zip = planPredictedDashPreview({ abilityId: 'zip_lightning', player, state, targetX: 400, targetY: 200, aimDirection: 0 });
    expect(zip.plan.hops.map(hop => hop.targetId)).toEqual(['cursor', 'chain']);
    expect(zip.destinationX).toBeCloseTo(zip.plan.hops[1].x);
    expect(zip.destinationY).toBeCloseTo(zip.plan.hops[1].y);
  });

  test('projects a local beam before its authoritative channel snapshot arrives', () => {
    const session = { snapshot: () => ({ playerId: 'p1' }) };
    const view = new NetworkGameView({ session, neo: {} });
    view.currentSample = {
      receivedAt: 1_000,
      state: { tick: 20, players: { p1: { id: 'p1', x: 100, y: 200 } } },
    };
    view.localPredictedPlayer = { id: 'p1', x: 100, y: 200 };
    view.pendingBeamPresentation = { moveKey: 'blood_beam', angle: 0.75, startAt: 900, untilAt: 2_000 };

    const rendered = view._renderedPlayers(1_100).p1;

    expect(rendered.beamChannel).toEqual(expect.objectContaining({ moveKey: 'blood_beam', angle: 0.75 }));
  });

  test('preserves every current held bit in the Death Ball prime packet', () => {
    const sent = [];
    const session = {
      snapshot: () => ({ status: 'running' }),
      sendInput: input => sent.push(['input', input]),
      sendAbility: (...args) => sent.push(['ability', ...args]),
    };
    const view = new NetworkGameView({ session, neo: {} });
    view.active = true;
    view.localPredictedPlayer = { equippedMoves: { smash: 'death_ball' } };
    view.aimDirection = 0.75;
    view.keyboardLaserHeld = true;

    view._useSlot('smash');

    expect(sent).toEqual([
      ['input', expect.objectContaining({ aimDirection: 0.75, buttons: 3 })],
      ['ability', 'death_ball', 0.75],
    ]);
  });

  test('runtime uses campaign world, beam, and HUD presentation for multiplayer', () => {
    const root = path.join(__dirname, '..');
    const main = fs.readFileSync(path.join(root, 'js/main.js'), 'utf8');
    const environment = fs.readFileSync(path.join(root, 'js/draw/environment.js'), 'utf8');
    expect(main).toContain("import './rendering/NetworkGameView.js'");
    expect(environment).toContain('Neo.multiplayerGameView.syncPresentation();');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).toContain('requestAnimationFrame?.(this.boundRenderFrame)');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).toContain('_syncNeoPresentationFloor(floorState, enemies, pickups, state, allies)');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).toContain('_syncCampaignPresentationEntities(players, projectiles, localPlayerId, state, frameDelta, visibleRoomId)');
    expect(fs.readFileSync(path.join(root, 'js/draw/environment.js'), 'utf8')).toContain('Neo.threeRenderer?.render?.()');
    expect(fs.readFileSync(path.join(root, 'js/draw/environment.js'), 'utf8')).toContain('Neo.drawWorldViewport(Neo.camera');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).not.toContain('this.neo.decorateRoomData(room)');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).toContain('this.neo.updateHud?.()');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).not.toContain('this.neo.uiController?.setHudValues');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).not.toContain('_drawAbilityEffects');
    expect(fs.readFileSync(path.join(root, 'js/draw/viewport.js'), 'utf8')).toContain('Neo.drawActivePlayerEffects?.()');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).not.toContain("ctx.font = '700 16px VT323, monospace'");
    expect(fs.readFileSync(path.join(root, 'js/draw/viewport.js'), 'utf8')).toContain('Neo.presentationPlayerSlots');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).not.toContain('_renderLegacyFallback');
    expect(fs.readFileSync(path.join(root, 'js/rendering/NetworkGameView.js'), 'utf8')).not.toContain('_drawPlayer(');
  });

  describe('predicted combat presentation', () => {
    const runningSession = () => ({
      snapshot: () => ({ status: 'running', playerId: 'p1' }),
      sendInput: () => {},
      sendAbility: () => {},
      sendDash: () => {},
      sendAction: () => {},
    });

    test('takes hold-to-charge profiles from the authority instead of a client copy', () => {
      const { HOLD_TO_CHARGE_MOVES } = require('../js/simulation/NetworkCombatSystem');
      const view = new NetworkGameView({ session: runningSession(), neo: {} });
      view.localPredictedPlayer = { id: 'p1', x: 0, y: 0 };

      // death_ball charges over 100 ticks on the authority. A client-side copy
      // that drifts (e.g. back to 25) would release at the wrong charge ratio.
      view._startPredictedHeldCharge('death_ball', 'smash', 2);
      expect(view.pendingHeldCharge.maxChargeTicks).toBe(HOLD_TO_CHARGE_MOVES.death_ball.maxChargeTicks);
      expect(view.pendingHeldCharge.maxChargeTicks).toBe(100);

      view.pendingHeldCharge = null;
      view._startPredictedHeldCharge('healing_zone', 'smash', 2);
      expect(view.pendingHeldCharge.maxChargeTicks).toBe(HOLD_TO_CHARGE_MOVES.healing_zone.maxChargeTicks);
      expect(view.pendingHeldCharge.maxChargeTicks).toBe(25);
    });

    test('never blanks an authoritative beam channel after a local beam release', () => {
      const view = new NetworkGameView({ session: runningSession(), neo: {} });
      const now = 1000;
      view.currentSample = { receivedAt: now, state: { tick: 10, players: { p1: { id: 'p1', x: 0, y: 0 } } } };
      view.previousSample = view.currentSample;
      view.localPredictedPlayer = { id: 'p1', x: 0, y: 0 };

      // Releasing the beam button latches the "stop predicting" flag.
      view.localBeamReleaseRequested = true;
      // The authority then applies a beam the player did not cast — an enemy
      // channel or a beam struggle. Presentation must show it.
      view.localPredictedPlayer.beamChannel = { moveKey: 'blood_beam', angle: 0, startTick: 10, untilTick: 40 };

      const players = view._renderedPlayers(now);
      expect(players.p1.beamChannel).toEqual(expect.objectContaining({ moveKey: 'blood_beam' }));
    });

    test('still suppresses only the predicted beam once the button comes up', () => {
      const view = new NetworkGameView({ session: runningSession(), neo: {} });
      const now = 1000;
      view.currentSample = { receivedAt: now, state: { tick: 10, players: { p1: { id: 'p1', x: 0, y: 0 } } } };
      view.previousSample = view.currentSample;
      view.localPredictedPlayer = { id: 'p1', x: 0, y: 0 };

      view.pendingBeamPresentation = { moveKey: 'turtle_wave', startAt: now, untilAt: now + 1000, angle: 0 };
      expect(view._renderedPlayers(now).p1.beamChannel).toEqual(expect.objectContaining({ moveKey: 'turtle_wave' }));

      view.localBeamReleaseRequested = true;
      expect(view._renderedPlayers(now).p1.beamChannel).toBeFalsy();
    });
  });
});

describe('authority healing and health-cost feedback', () => {
  test('reaction feedback is consumed once without ordinary hit trauma or siphon popups', () => {
    const neo = { spawnDamagePopup: jest.fn(), spawnHealPopup: jest.fn(), spawnParticle: jest.fn(),
      spawnAoeShockwave: jest.fn(), ringBurst: jest.fn(), addTrauma: jest.fn(), addHitstop: jest.fn() };
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo });
    view.currentSample = { state: { enemies: { e1: { id: 'e1', x: 80, y: 30, radius: 12, maxHealth: 10, roomId: 'r1' } },
      players: { p1: { id: 'p1', x: 20, y: 30, hp: 50, roomId: 'r1' } } } };
    view.camera = { roomId: 'r1' };
    const events = [
      { eventId: 'direct', eventType: 'ENEMY_HIT', data: { enemyId: 'e1', damage: 40, reaction: true, label: 'TOXIC', color: '#aaff67' } },
      { eventId: 'splash', eventType: 'STATUS_REACTION', data: { enemyId: 'e1', kind: 'toxic_burst', x: 80, y: 30, radius: 46, color: '#aaff67' } },
      { eventId: 'spread', eventType: 'STATUS_REACTION', data: { enemyId: 'e1', kind: 'spread', x: 80, y: 30, radius: 12 } },
      { eventId: 'siphon', eventType: 'PLAYER_HEALED', data: { playerId: 'p1', healedAmount: 1.3, showHealPopup: false } },
    ];
    view._consumeGameplayEvents(events); view._consumeGameplayEvents(events);
    expect(neo.spawnDamagePopup).toHaveBeenCalledTimes(1);
    expect(neo.spawnAoeShockwave).toHaveBeenCalledWith(80, 30, 46, '#aaff67', 'explosion');
    expect(neo.spawnParticle).toHaveBeenCalledWith(expect.objectContaining({ text: 'SPREAD' }));
    expect(neo.spawnHealPopup).not.toHaveBeenCalled();
    expect(neo.addTrauma).not.toHaveBeenCalled();
    expect(neo.addHitstop).not.toHaveBeenCalled();
  });

  test('status ticks use campaign feedback without ordinary impact trauma and enemy drain healing is visible', () => {
    const neo = { spawnDamagePopup: jest.fn(), spawnHealPopup: jest.fn(), spawnParticle: jest.fn(),
      spawnBleedSpray: jest.fn(), ringBurst: jest.fn(), addTrauma: jest.fn(), addHitstop: jest.fn(),
      STATUS_STYLES: { bleed: { color: '#123456', textColor: '#654321' }, dark_drain: { textColor: '#c98dff' } } };
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo });
    view.currentSample = { state: { enemies: { e1: { id: 'e1', x: 80, y: 30, radius: 12, maxHealth: 10, roomId: 'r1' } },
      players: { p1: { id: 'p1', x: 20, y: 30, hp: 50, roomId: 'r1' } } } };
    view.camera = { roomId: 'r1' };
    view._consumeGameplayEvents([
      { eventId: 'dot', eventType: 'ENEMY_HIT', data: { enemyId: 'e1', playerId: 'p1', statusTick: true,
        damage: 50, attackKind: 'bleed', stacks: 3, crit: true } },
      { eventId: 'heal', eventType: 'ENEMY_HEALED', data: { enemyId: 'e1', amount: 4, source: 'dark_drain' } },
      { eventId: 'tiny', eventType: 'PLAYER_HEALED', data: { playerId: 'p1', healedAmount: 0.1, source: 'dark_drain' } },
    ]);
    expect(neo.spawnDamagePopup).toHaveBeenCalledWith(80, 20, 50, { color: '#654321', size: 18, crit: true });
    expect(neo.spawnBleedSpray).toHaveBeenCalledWith(expect.objectContaining({ id: 'e1', r: 12 }), 3, 0.7);
    expect(neo.spawnHealPopup).toHaveBeenCalledTimes(1);
    expect(neo.spawnHealPopup).toHaveBeenCalledWith(80, 8, 4, { color: '#c98dff', size: 11 });
    expect(neo.addTrauma).not.toHaveBeenCalled();
    expect(neo.addHitstop).not.toHaveBeenCalled();
    expect(neo.ringBurst).not.toHaveBeenCalled();
  });

  test('consumes a dense retained event history once across repeated browser snapshots', () => {
    const neo = { spawnHealPopup: jest.fn() };
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo });
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'r1', x: 20, y: 30, hp: 50 } } } };
    view.camera = { roomId: 'r1', x: 0, y: 0 };
    const events = Array.from({ length: 1024 }, (_unused, index) => ({ eventId: `event-${index}`, eventType: 'PLAYER_HEALED',
      data: { playerId: 'p1', roomId: 'r1', healedAmount: 1, source: 'healing_zone' } }));
    view._consumeGameplayEvents(events);
    view._consumeGameplayEvents(events);
    expect(neo.spawnHealPopup).toHaveBeenCalledTimes(1024);
    for (let index = 1024; index < 4096; index++) view._consumeGameplayEvents([{ ...events[0], eventId: `event-${index}` }]);
    expect(view.seenGameplayEvents.size).toBe(2048);
    expect(neo.spawnHealPopup).toHaveBeenCalledTimes(4096);
  });

  test('holds floor-bonus feedback for the destination snapshot and presents it once', () => {
    const neo = { spawnParticle: jest.fn(), ringBurst: jest.fn(), playSfx: jest.fn() };
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo });
    const player = { id: 'p1', roomId: 'old-room', x: 20, y: 30, hp: 50 };
    view._onSnapshot({ playerId: 'p1', gameState: { tick: 10, floorNumber: 2, players: { p1: player } } });
    const event = { eventId: 'floor-bonus', eventType: 'PLAYER_FLOOR_BONUS',
      data: { tick: 11, playerId: 'p1', roomId: 'new-room', kind: 'turtle_laser', steps: 1 } };
    view._consumeGameplayEvents([event]);
    view._consumeGameplayEvents([event]);
    expect(neo.spawnParticle).not.toHaveBeenCalled();
    view._onSnapshot({ playerId: 'p1', gameState: { tick: 11, floorNumber: 3,
      players: { p1: { ...player, roomId: 'new-room', x: 450, y: 350 } } } });
    view._consumeGameplayEvents([event]);
    expect(neo.spawnParticle).toHaveBeenCalledTimes(1);
    expect(neo.spawnParticle).toHaveBeenCalledWith(expect.objectContaining({ text: 'LASER +', x: 450, y: 322 }));
    expect(view.pendingFloorBonusEvents.size).toBe(0);
  });

  test('shows healing, full-health drain and health costs once without local HP mutation', () => {
    const neo = { spawnHealPopup: jest.fn(), spawnDamagePopup: jest.fn(), spawnParticle: jest.fn(), playSfx: jest.fn() };
    const view = new NetworkGameView({ session: { playerId: 'p1' }, neo });
    view.currentSample = { state: { players: { p1: { id: 'p1', roomId: 'r1', x: 20, y: 30, hp: 50 } },
      enemies: { e1: { id: 'e1', roomId: 'r1', x: 80, y: 30, radius: 12 } } } };
    view.camera = { roomId: 'r1', x: 0, y: 0 };
    const events = [
      { eventId: 'heal', eventType: 'PLAYER_HEALED', data: { playerId: 'p1', roomId: 'r1', healedAmount: 1.5, source: 'tooth_of_thorn' } },
      { eventId: 'drain', eventType: 'ITEM_DAMAGE_EFFECT', data: { playerId: 'p1', enemyId: 'e1', roomId: 'r1', kind: 'drain' } },
      { eventId: 'cost', eventType: 'PLAYER_HEALTH_SPENT', data: { playerId: 'p1', roomId: 'r1', amount: 2 } },
    ];
    view._consumeGameplayEvents(events);
    view._consumeGameplayEvents(events);
    expect(neo.spawnHealPopup).toHaveBeenCalledTimes(1);
    expect(neo.spawnHealPopup).toHaveBeenCalledWith(20, 8, 1.5, expect.any(Object));
    expect(neo.spawnDamagePopup).toHaveBeenCalledTimes(1);
    expect(neo.spawnParticle).toHaveBeenCalledWith(expect.objectContaining({ text: 'DRAIN', x: 80 }));
    expect(view.currentSample.state.players.p1.hp).toBe(50);
  });
});
