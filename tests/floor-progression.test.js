const { GameState } = require('../js/simulation/GameState');
const { GameSimulation } = require('../js/simulation/GameSimulation');
const { RandomService } = require('../js/simulation/RandomService');
const { createNetworkFloorState } = require('../js/multiplayer/LocalMultiplayerSession');
const {
  createFloorProgressionSystem,
  advanceToNextFloor,
  MAX_FLOOR,
} = require('../js/simulation/NetworkCombatSystem');

// Build a running match parked in its exit room with the encounter already
// cleared, so the stairs are eligible to spawn on the next tick.
function progressionHarness({ floorNumber = 1, floorsEntered = floorNumber, players } = {}) {
  const floorState = createNetworkFloorState({ matchSeed: 'prog-seed', floorSeed: `prog-seed|floor:${floorNumber}`, floorNumber });
  const exitRoomId = floorState.layout.exitRoomId;
  floorState.currentRoomId = exitRoomId;
  // Mark the exit-room encounter as already cleared.
  floorState.encounters = { [exitRoomId]: { roomId: exitRoomId, status: 'cleared', enemyIds: [], clearedTick: 0 } };
  const state = new GameState({
    matchId: 'prog-test',
    matchSeed: 'prog-seed',
    floorSeed: `prog-seed|floor:${floorNumber}`,
    floorNumber,
    floorsEntered,
    status: 'running',
    floorState,
    players: players || {
      p1: { id: 'p1', characterKey: 'thorn_knight', roomId: exitRoomId, x: floorState.width / 2, y: floorState.height / 2, radius: 18, moveSpeed: 180, maxHp: 100, hp: 100, downed: false },
    },
  });
  const random = new RandomService({ matchSeed: state.matchSeed });
  const events = [];
  const system = createFloorProgressionSystem({ emitEvent: (eventType, data) => events.push({ eventType, data }) });
  const simulation = new GameSimulation({ state, randomService: random, systems: [system] });
  return { state, simulation, events, exitRoomId };
}

function stepMany(simulation, ticks) {
  for (let i = 0; i < ticks; i += 1) simulation.updateGame({}, 1 / 20);
}

describe('floor progression, run end, and revive', () => {
  test('spawns stairs once the exit room is cleared', () => {
    const { simulation, events, exitRoomId } = progressionHarness();
    simulation.updateGame({}, 1 / 20);
    const stairs = Object.values(simulation.state.interactables).find(i => i.kind === 'stairs');
    expect(stairs).toBeTruthy();
    expect(stairs.roomId).toBe(exitRoomId);
    expect(stairs.final).toBe(false);
    expect(events.some(e => e.eventType === 'INTERACTABLE_SPAWNED')).toBe(true);
  });

  test('a player dwelling on the stairs advances to the next floor', () => {
    const { state, simulation, events } = progressionHarness({ floorNumber: 1 });
    state.floorState.rewards = { 'room-4-4': { status: 'claimed', interactableIds: ['old-chest'] } };
    stepMany(simulation, 60); // spawn stairs + fill the dwell timer
    expect(state.floorNumber).toBe(2);
    expect(state.floorsEntered).toBe(2);
    expect(Object.keys(state.interactables)).toHaveLength(0); // reset on new floor
    expect(Object.keys(state.enemies)).toHaveLength(0);
    expect(state.floorState.rewards).toEqual({});
    expect(state.players.p1.roomId).toBe(state.floorState.layout.startRoomId);
    expect(events.some(e => e.eventType === 'FLOOR_ADVANCED' && e.data.floorNumber === 2)).toBe(true);
  });

  test('clearing the god floor creates the campaign crown/loop decision', () => {
    const { state, simulation, events } = progressionHarness({ floorNumber: MAX_FLOOR });
    simulation.updateGame({}, 1 / 20);
    const crown = Object.values(state.pickups).find(pickup => pickup.type === 'crown' && pickup.endgameChoice);
    const loop = Object.values(state.pickups).find(pickup => pickup.type === 'returnGate' && pickup.endgameChoice);
    expect(crown).toBeTruthy();
    expect(loop).toBeTruthy();
    expect(events).toContainEqual(expect.objectContaining({
      eventType: 'GOD_ENDGAME_CHOICES_SPAWNED', data: expect.objectContaining({ choices: ['crown', 'returnGate'] }),
    }));
    expect(state.floorNumber).toBe(MAX_FLOOR); // did not advance past the final floor
  });

  test('advanceToNextFloor is deterministic for a given match seed', () => {
    const a = progressionHarness({ floorNumber: 1 });
    const b = progressionHarness({ floorNumber: 1 });
    advanceToNextFloor(a.state, () => {});
    advanceToNextFloor(b.state, () => {});
    expect(a.state.floorState.layout.exitRoomId).toBe(b.state.floorState.layout.exitRoomId);
    expect(a.state.floorState.layout.rooms.length).toBe(b.state.floorState.layout.rooms.length);
  });

  test.each([
    { from: 1, steps: 1, options: {}, floor: 2 },
    { from: 2, steps: 3, options: {}, floor: 5 },
    { from: MAX_FLOOR, steps: 0, options: { targetFloor: 1, runLoopIndex: 1 }, floor: 1 },
  ])('floor transition $from → $floor retains the canonical authored interiors', ({ from, steps, options, floor }) => {
    const { state } = progressionHarness({ floorNumber: from });
    advanceToNextFloor(state, () => {}, steps, options);
    const expected = createNetworkFloorState({
      matchSeed: state.matchSeed, floorSeed: state.floorSeed, floorNumber: floor,
      generationVersion: state.generationVersion, contentVersion: state.contentVersion,
      runLoopIndex: state.runLoopIndex,
    });
    expect(expected.layout.rooms.some(room => room.destructibles?.length > 0)).toBe(true);
    expect(state.floorState.layout.rooms).toEqual(expected.layout.rooms);
  });

  test('counts generated floors rather than numeric distance across skips and loops', () => {
    const skipped = progressionHarness({ floorNumber: 2, floorsEntered: 2 });
    advanceToNextFloor(skipped.state, () => {}, 3);
    expect(skipped.state).toEqual(expect.objectContaining({
      floorNumber: 5,
      floorsEntered: 3,
      runLoopIndex: 0,
    }));

    const looped = progressionHarness({ floorNumber: MAX_FLOOR, floorsEntered: MAX_FLOOR });
    advanceToNextFloor(looped.state, () => {}, 0, { targetFloor: 1, runLoopIndex: 1 });
    expect(looped.state).toEqual(expect.objectContaining({
      floorNumber: 1,
      floorsEntered: MAX_FLOOR + 1,
      runLoopIndex: 1,
    }));
  });

  test('a downed player is revived by an ally standing over them', () => {
    const floorState = createNetworkFloorState({ matchSeed: 'prog-seed', floorSeed: 'prog-seed|floor:1', floorNumber: 1 });
    const room = floorState.startRoomId;
    floorState.currentRoomId = room;
    const state = new GameState({
      matchId: 'revive-test', matchSeed: 'prog-seed', status: 'running', floorState,
      players: {
        alive: { id: 'alive', characterKey: 'thorn_knight', roomId: room, x: 300, y: 300, radius: 18, maxHp: 100, hp: 100, downed: false },
        down: { id: 'down', characterKey: 'metao', roomId: room, x: 315, y: 300, radius: 18, maxHp: 100, hp: 0, downed: true },
      },
    });
    const events = [];
    const system = createFloorProgressionSystem({ emitEvent: (t, d) => events.push({ eventType: t, data: d }) });
    const simulation = new GameSimulation({ state, systems: [system] });
    stepMany(simulation, 45);
    expect(state.players.down.downed).toBe(false);
    expect(state.players.down.hp).toBeGreaterThan(0);
    expect(events.some(e => e.eventType === 'PLAYER_REVIVED' && e.data.playerId === 'down')).toBe(true);
  });

  test('a full party wipe ends the run in defeat', () => {
    const floorState = createNetworkFloorState({ matchSeed: 'prog-seed', floorSeed: 'prog-seed|floor:1', floorNumber: 1 });
    const room = floorState.startRoomId;
    floorState.currentRoomId = room;
    const state = new GameState({
      matchId: 'wipe-test', matchSeed: 'prog-seed', status: 'running', floorState,
      players: {
        p1: { id: 'p1', characterKey: 'thorn_knight', roomId: room, x: 300, y: 300, radius: 18, maxHp: 100, hp: 0, downed: true },
        p2: { id: 'p2', characterKey: 'metao', roomId: room, x: 600, y: 300, radius: 18, maxHp: 100, hp: 0, downed: true },
      },
    });
    const events = [];
    const system = createFloorProgressionSystem({ emitEvent: (t, d) => events.push({ eventType: t, data: d }) });
    const simulation = new GameSimulation({ state, systems: [system] });
    simulation.updateGame({}, 1 / 20);
    expect(state.status).toBe('ended');
    const runEnd = events.find(e => e.eventType === 'RUN_ENDED');
    expect(runEnd?.data.result).toBe('defeat');
    expect(runEnd?.data.reason).toBe('party-wiped');
  });
});

describe('Turtle floor-entry beam growth', () => {
  test('normal descents, multi-floor warps and loops follow actual campaign generation', () => {
    const fs = require('node:fs');
    const vm = require('node:vm');
    const shared = require('../js/simulation/SharedProgressionSystem');
    const source = fs.readFileSync(require.resolve('../js/game/rooms.js'), 'utf8');
    const start = source.indexOf('  function generateFloor()');
    const prefix = source.slice(start, source.indexOf('    // Survival uses', start)) + '\n}';
    const { state } = progressionHarness({ floorNumber: 1 });
    const player = state.players.p1;
    player.characterKey = 'turtle_boy';
    state.players.p2 = { ...structuredClone(player), id: 'p2', characterKey: 'princess' };
    const Neo = { player: { character: 'turtle_boy' }, floorsEntered: 1, floor: 1 };
    const context = vm.createContext({ Neo, window: {}, NeoNyke: { simulation: shared } });
    vm.runInContext(prefix, context);
    const events = [];
    const emit = (eventType, data) => events.push({ eventType, data });
    for (const targetFloor of [2, 5, 6, 10, 1, 3, 4, 8]) {
      advanceToNextFloor(state, emit, 1, { targetFloor, runLoopIndex: targetFloor === 1 ? 1 : state.runLoopIndex });
      Neo.floor = targetFloor;
      vm.runInContext('generateFloor()', context);
      expect(state.floorsEntered).toBe(Neo.floorsEntered);
      expect(player.turtleLaserSteps || 0).toBe(Neo.player.turtleLaserSteps || 0);
      expect(state.players.p2.turtleLaserSteps).toBeUndefined();
    }
    expect(player.turtleLaserSteps).toBe(3);
    expect(events.filter(e => e.eventType === 'PLAYER_FLOOR_BONUS')).toHaveLength(3);
    expect(new GameState(JSON.parse(state.serialize())).players.p1.turtleLaserSteps).toBe(3);
  });
});
