const vm = require('node:vm');
const { installNetworkProbe } = require('../scripts/e2e/multiplayer-network-probe');
const { LocalMultiplayerClient } = require('../js/multiplayer/LocalMultiplayerSession');

function fixture(diagnosticsEnabled = false) {
  let time = 0;
  let receive;
  const client = { buildVersion: 'deployed',
    diagnostics: { enabled: diagnosticsEnabled, diagnosticSessionId: diagnosticsEnabled ? 'existing-diagnostic-session' : null },
    authorityPeerId: 'authority', setDiagnostics: LocalMultiplayerClient.prototype.setDiagnostics,
    getDiagnostics: LocalMultiplayerClient.prototype.getDiagnostics,
    _send: jest.fn(), _onMessage: jest.fn(), lastAcknowledgedInput: -1 };
  const session = { client, status: 'running', readState: () => ({ matchId: 'production-match' }),
    transport: { onMessage: callback => { receive = callback; return () => {}; }, socket: { readyState: 1 } } };
  const soak = { metrics: { phase: 'steady' }, setPhase(phase) { this.metrics.phase = phase; } };
  const context = vm.createContext({ Neo: { gameSession: session }, __multiplayerSoak: soak,
    performance: { now: () => time, getEntriesByType: () => [] }, setInterval: () => 1, clearInterval: () => {} });
  vm.runInContext(`(${installNetworkProbe.toString()})({index: 2})`, context);
  return { client, soak, probe: context.__multiplayerNetworkProbe, at: value => { time = value; },
    receive: message => receive('authority', message) };
}

test('sends a diagnostic marker for server correlation and restores disabled diagnostics on stop', () => {
  const f = fixture();
  const id = f.probe.report().diagnosticSessionId;
  expect(id.length).toBeGreaterThanOrEqual(8);
  expect(f.client.diagnostics.enabled).toBe(true);
  f.probe.stop();
  expect(f.client._send).toHaveBeenNthCalledWith(1, 'DIAGNOSTIC_MARKER', { enabled: true, diagnosticSessionId: id });
  expect(f.client._send).toHaveBeenLastCalledWith('DIAGNOSTIC_MARKER', { enabled: false, diagnosticSessionId: id });
  expect(f.client.diagnostics.enabled).toBe(false);
});

test('preserves an existing diagnostic session when the measurement ends', () => {
  const f = fixture(true);
  expect(f.probe.report().diagnosticSessionId).toBe('existing-diagnostic-session');
  f.probe.stop();
  expect(f.client._send).not.toHaveBeenCalled();
  expect(f.client.diagnostics).toMatchObject({ enabled: true, diagnosticSessionId: 'existing-diagnostic-session' });
});

test('correlates real action replies once and separates rejection timing', () => {
  const f = fixture();
  f.at(100); f.client._send('PLAYER_ACTION', { action: 'ATTACK', inputSequence: 7 });
  f.at(220); f.receive({ type: 'GAMEPLAY_EVENT', payload: { eventType: 'PLAYER_ATTACKED', data: { predictionId: 'audit-2-7' } } });
  f.at(240); f.receive({ type: 'GAMEPLAY_EVENT', payload: { eventType: 'PLAYER_ATTACKED', data: { predictionId: 'audit-2-7' } } });
  f.at(300); f.client._send('PLAYER_ACTION', { action: 'ATTACK', inputSequence: 8 });
  f.at(380); f.receive({ type: 'GAMEPLAY_EVENT', payload: { eventType: 'ACTION_REJECTED', data: { predictionId: 'audit-2-8', reason: 'cooldown' } } });
  expect(f.probe.report().timings.actionAccepted).toMatchObject({ count: 1, p95: 120 });
  expect(f.probe.report().timings.actionRejected).toMatchObject({ count: 1, p95: 80 });
  expect(f.probe.report().rejections).toEqual({ cooldown: 1 });
});

test('uses monotonic ping/input timing and excludes deliberate interruption windows', () => {
  const f = fixture();
  f.at(10); f.client._send('PING', { nonce: 'p' });
  f.at(35); f.receive({ type: 'PONG', payload: { nonce: 'p' } });
  f.at(40); f.client._send('PLAYER_INPUT', { inputSequence: 1 });
  f.at(60); f.client._send('PLAYER_INPUT', { inputSequence: 2 });
  f.client.lastAcknowledgedInput = 2;
  f.at(140); f.receive({ type: 'WORLD_SNAPSHOT', payload: {} });
  f.at(150); f.client._send('PLAYER_ACTION', { action: 'ATTACK', inputSequence: 9 });
  f.soak.setPhase('reconnect'); f.soak.setPhase('steady');
  f.at(1200); f.receive({ type: 'GAMEPLAY_EVENT', payload: { eventType: 'PLAYER_ATTACKED', data: { predictionId: 'audit-2-9' } } });
  expect(f.probe.report().timings.rtt).toMatchObject({ count: 1, p95: 25 });
  expect(f.probe.report().timings.inputAck).toMatchObject({ count: 2, p95: 100, mean: 90 });
  expect(f.probe.report().timings.actionAccepted.count).toBe(0);
  expect(f.probe.report().counts.interruptedActions).toBe(1);
});

test('reports unresolved actions at the end instead of silently dropping them', () => {
  const f = fixture();
  f.client._send('PLAYER_ACTION', { action: 'ATTACK', inputSequence: 1 });
  f.soak.setPhase('stopped');
  expect(f.probe.report().pendingActions).toBe(1);
});

test('retains bounded slow observations for transition correlation', () => {
  const f = fixture();
  for (let i = 0; i < 60; i += 1) {
    f.at(i * 1000); f.client._send('PING', { nonce: i });
    f.at(i * 1000 + 100 + i); f.receive({ type: 'PONG', payload: { nonce: i } });
  }
  f.receive({ type: 'GAMEPLAY_EVENT', payload: { eventType: 'FLOOR_ADVANCED', data: {} } });
  const report = f.probe.report();
  expect(report.slowSamples).toHaveLength(48);
  expect(report.slowSamples[0]).toMatchObject({ kind: 'rtt', durationMs: 159 });
  expect(report.transitions[0]).toMatchObject({ eventType: 'FLOOR_ADVANCED' });
});
