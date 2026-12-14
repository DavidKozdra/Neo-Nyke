'use strict';

// Evaluated in the browser. Only ordinary PINGs and action correlation IDs are
// added; no authority state, inventory, damage or simulation clocks are edited.
function installNetworkProbe({ index = 0 } = {}) {
  const session = globalThis.Neo.gameSession;
  const client = session.client;
  const diagnosticsAlreadyEnabled = client.diagnostics?.enabled === true;
  if (!diagnosticsAlreadyEnabled) {
    // Enable the existing protocol marker so production Worker timing logs can
    // be correlated with this browser. This does not display the debug overlay.
    client.setDiagnostics(true, globalThis.crypto?.randomUUID?.() || `audit-${index}-${Date.now()}`);
  }
  const soak = globalThis.__multiplayerSoak;
  const now = () => performance.now();
  const startedAt = Date.now();
  const startedMono = now();
  const slowSamples = [];
  const transitions = [];
  const samples = Object.fromEntries(['rtt', 'inputAck', 'actionAccepted', 'actionRejected', 'clientMessage', 'longTask']
    .map(key => [key, { bins: new Uint32Array(10002), count: 0, sum: 0, max: 0 }]));
  const push = (key, value) => {
    if (!Number.isFinite(value) || value < 0) return;
    const sample = samples[key];
    sample.bins[value > 1000 ? 10001 : Math.round(value * 10)] += 1;
    sample.count += 1; sample.sum += value; sample.max = Math.max(sample.max, value);
    const threshold = { rtt: 100, inputAck: 250, actionAccepted: 150, clientMessage: 20, longTask: 50 }[key];
    if (threshold != null && value >= threshold) {
      const state = session.readState();
      slowSamples.push({ kind: key, durationMs: Number(value.toFixed(1)),
        atEpochMs: startedAt + now() - startedMono, tick: state?.tick, floorNumber: state?.floorNumber });
      slowSamples.sort((a, b) => b.durationMs - a.durationMs);
      if (slowSamples.length > 48) slowSamples.length = 48;
    }
  };
  const distribution = sample => {
    const percentile = fraction => {
      if (!sample.count) return null;
      const target = Math.ceil(sample.count * fraction);
      let count = 0;
      for (let i = 0; i < sample.bins.length; i += 1) {
        count += sample.bins[i];
        if (count >= target) return i === 10001 ? null : i / 10;
      }
      return null;
    };
    return { count: sample.count, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99),
      max: sample.max, mean: sample.count ? sample.sum / sample.count : null, over1000Ms: sample.bins[10001] };
  };
  let stopped = false;
  const steady = () => !stopped && soak.metrics.phase === 'steady' && session.status === 'running';
  const inputs = new Map();
  const actions = new Map();
  const pings = new Map();
  const counts = { actionSent: 0, accepted: 0, rejected: 0, interruptedActions: 0, inputSent: 0, pingsSent: 0, messages: 0 };
  const rejections = {};
  const originalSend = client._send;
  client._send = function(type, originalPayload) {
    let payload = originalPayload;
    if (steady()) {
      if (type === 'PLAYER_INPUT') {
        inputs.set(payload.inputSequence, now()); counts.inputSent += 1;
        if (inputs.size > 512) inputs.delete(inputs.keys().next().value);
      }
      if (type === 'PLAYER_ACTION' && payload.action !== 'ABILITY_RELEASE') {
        payload = { ...payload, predictionId: payload.predictionId || `audit-${index}-${payload.inputSequence}` };
        actions.set(payload.predictionId, now()); counts.actionSent += 1;
        if (actions.size > 512) actions.delete(actions.keys().next().value);
      }
      if (type === 'PING') {
        pings.set(payload.nonce, now()); counts.pingsSent += 1;
        if (pings.size > 512) pings.delete(pings.keys().next().value);
      }
    }
    return originalSend.call(this, type, payload);
  };
  const originalOnMessage = client._onMessage;
  client._onMessage = function(...args) {
    const started = now();
    try { return originalOnMessage.apply(this, args); }
    finally { if (steady()) { push('clientMessage', now() - started); counts.messages += 1; } }
  };
  const unsubscribe = session.transport.onMessage((_peerId, message) => {
    if (!steady()) return;
    const receivedAt = now();
    if (message.type === 'PONG' && pings.has(message.payload.nonce)) {
      push('rtt', receivedAt - pings.get(message.payload.nonce)); pings.delete(message.payload.nonce);
    }
    if (message.type === 'WORLD_SNAPSHOT') {
      const ack = client.lastAcknowledgedInput;
      for (const [sequence, sentAt] of inputs) if (sequence <= ack) {
        push('inputAck', receivedAt - sentAt); inputs.delete(sequence);
      }
    }
    const events = message.type === 'GAMEPLAY_EVENTS' ? message.payload.events
      : message.type === 'GAMEPLAY_EVENT' ? [message.payload] : [];
    for (const event of events) {
      if (['FLOOR_ADVANCED', 'ROOM_CLEARED', 'PLAYER_RECONNECTED'].includes(event.eventType)) {
        transitions.push({ eventType: event.eventType, atEpochMs: startedAt + receivedAt - startedMono,
          tick: session.readState()?.tick, floorNumber: session.readState()?.floorNumber });
        if (transitions.length > 48) transitions.shift();
      }
      const id = event.data?.predictionId;
      if (!id || !actions.has(id)) continue;
      const rejected = event.eventType === 'ACTION_REJECTED';
      push(rejected ? 'actionRejected' : 'actionAccepted', receivedAt - actions.get(id));
      counts[rejected ? 'rejected' : 'accepted'] += 1;
      if (rejected) {
        const reason = event.data.reason || event.data.code || 'unspecified';
        rejections[reason] = (rejections[reason] || 0) + 1;
      }
      actions.delete(id);
    }
  });
  const originalSetPhase = soak.setPhase;
  soak.setPhase = function(phase) {
    // Timings crossing a deliberate pause/socket interruption are separate
    // recovery measurements, not ordinary network latency samples.
    if (phase !== 'stopped') {
      counts.interruptedActions += actions.size;
      inputs.clear(); actions.clear(); pings.clear();
    }
    return originalSetPhase.call(this, phase);
  };
  const observer = typeof PerformanceObserver === 'function' ? new PerformanceObserver(list => {
    if (steady()) for (const entry of list.getEntries()) push('longTask', entry.duration);
  }) : null;
  if (globalThis.PerformanceObserver?.supportedEntryTypes?.includes('longtask')) observer?.observe({ type: 'longtask' });
  const timer = setInterval(() => {
    if (steady() && session.transport.socket?.readyState === 1) {
      try { client.ping(`audit-${index}-${Math.trunc(now())}`); } catch { /* normal reconnect owns errors */ }
    }
  }, 1000);
  globalThis.__multiplayerNetworkProbe = {
    report() {
      return { buildVersion: client.buildVersion, contentHash: client.contentHash,
        startedAt, slowSamples, transitions,
        matchId: session.readState()?.matchId, diagnosticSessionId: client.diagnostics?.diagnosticSessionId,
        counts, rejections, pendingActions: actions.size, pendingInputs: inputs.size,
        timings: Object.fromEntries(Object.entries(samples).map(([key, sample]) => [key, distribution(sample)])),
        diagnostics: { ...client.diagnostics, trace: undefined },
        resources: performance.getEntriesByType('resource').length,
        memory: performance.memory ? { usedJSHeapSize: performance.memory.usedJSHeapSize,
          totalJSHeapSize: performance.memory.totalJSHeapSize } : null };
    },
    stop() {
      stopped = true; clearInterval(timer); observer?.disconnect(); unsubscribe?.();
      client._send = originalSend; client._onMessage = originalOnMessage; soak.setPhase = originalSetPhase;
      if (!diagnosticsAlreadyEnabled) client.setDiagnostics(false);
    },
  };
}

module.exports = { installNetworkProbe };
