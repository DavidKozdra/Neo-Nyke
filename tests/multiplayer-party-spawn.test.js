const { VirtualNetworkClock, LocalLoopbackNetwork, LocalLoopbackTransport } = require('../js/multiplayer/LocalLoopbackTransport');
const { LocalMultiplayerAuthority, LocalMultiplayerClient } = require('../js/multiplayer/LocalMultiplayerSession');

async function party(deferFloorGeneration) {
  const clock = new VirtualNetworkClock();
  const network = new LocalLoopbackNetwork({ clock });
  const transport = id => new LocalLoopbackTransport({ network, identity: { id, provider: 'guest', displayName: id } });
  const authority = new LocalMultiplayerAuthority({ transport: transport('authority'), sessionId: 'SPAWN', matchSeed: 1234, deferFloorGeneration });
  await authority.start();
  const clients = [];
  for (let index = 0; index < 4; index += 1) {
    const client = new LocalMultiplayerClient({ transport: transport(`client-${index}`) });
    await client.connect('SPAWN');
    clock.runAll();
    clients.push(client);
  }
  clients.forEach(client => client.sendReady());
  clock.runAll();
  return { authority, clients, clock };
}

function expectPartyInStartRoom(authority, clients) {
  const { floorState, players } = authority.simulation.state;
  const party = Object.values(players);
  expect(party).toHaveLength(4);
  party.forEach(player => {
    expect(player.roomId).toBe(floorState.layout.startRoomId);
    expect(player.x).toBeGreaterThan(floorState.wallThickness + player.radius);
    expect(player.x).toBeLessThan(floorState.width - floorState.wallThickness - player.radius);
    expect(player.y).toBeGreaterThan(floorState.wallThickness + player.radius);
    expect(player.y).toBeLessThan(floorState.height - floorState.wallThickness - player.radius);
    party.filter(other => other.id !== player.id).forEach(other => {
      expect(Math.hypot(player.x - other.x, player.y - other.y)).toBeGreaterThan(player.radius + other.radius);
    });
    clients.forEach(client => expect(client.state.players[player.id].roomId).toBe(player.roomId));
  });
}

test.each([false, true])('a four-player party starts inside one room (deferred generation: %s)', async deferred => {
  const { authority, clients, clock } = await party(deferred);
  expectPartyInStartRoom(authority, clients);
  authority.step(10);
  clock.runAll();
  expectPartyInStartRoom(authority, clients);
});

test('a four-player rematch starts together without an automatic door transition', async () => {
  const { authority, clients, clock } = await party(true);
  authority.simulation.state.status = 'ended';
  authority.pendingRunEnd = { result: 'defeat', reason: 'party-wiped', floorNumber: 1 };
  authority._broadcastRunEnded();
  clock.runAll();
  clients.forEach(client => client.requestRematch(true));
  clock.runAll();
  expect(authority.simulation.state.status).toBe('running');
  expectPartyInStartRoom(authority, clients);
  authority.step(10);
  clock.runAll();
  expectPartyInStartRoom(authority, clients);
});
