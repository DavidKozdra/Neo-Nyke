const { createRoom } = require('../scripts/profile-multiplayer-bottlenecks');

describe('per-peer snapshot cadence recovery', () => {
  test.each([false, true])('recovers severe congestion despite moderate ACK age (new severe sample: %s)', async renewSevere => {
    const { authority, clients, clock } = await createRoom(0, 2);
    const peer = clients[0].transport.identity.id;
    const healthyPeer = clients[1].transport.identity.id;
    const start = Math.ceil(clock.now());
    let now = start;
    jest.spyOn(clock, 'now').mockImplementation(() => now);
    const observe = (elapsed, age) => {
      now = start + elapsed;
      // Supply outstanding-ACK ages at the real publication boundary. No
      // transport calls are stubbed; another peer keeps its normal cadence.
      authority.snapshotSentAtByPeer.set(peer, new Map([[authority.lastSnapshotSentByPeer.get(peer), now - age]]));
      authority.snapshotSentAtByPeer.delete(healthyPeer);
      authority._publishSnapshot(false);
    };
    observe(400, 400);
    expect(authority.snapshotCadenceByPeer.get(peer)).toBe(8);
    const recovery = start + (renewSevere ? 2000 : 1600);
    if (renewSevere) observe(800, 400);
    observe(recovery - start - 100, 250);
    expect(authority.snapshotCadenceByPeer.get(peer)).toBe(8);
    expect(authority.snapshotCadenceRecoveryAtByPeer.get(peer)).toBe(recovery);
    observe(recovery - start, 250);
    expect(authority.snapshotCadenceByPeer.get(peer)).toBe(4);
    observe(recovery - start + 700, 100);
    expect(authority.snapshotCadenceByPeer.get(peer)).toBe(4);
    observe(recovery - start + 800, 100);
    expect(authority.snapshotCadenceByPeer.has(peer)).toBe(false);
    expect(authority.snapshotCadenceByPeer.has(healthyPeer)).toBe(false);
  });
});
