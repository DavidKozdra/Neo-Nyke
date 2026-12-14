const fs = require('node:fs');

// Run the actual room methods with a controlled scheduler and pending storage
// promise. This verifies attribution/lifetime; Cloudflare output gates still
// require a matching production run and are not simulated by this adapter.
function harness(diagnostics = true) {
  const source = fs.readFileSync(require.resolve('../server/server.js'), 'utf8');
  const hash = source.slice(source.indexOf('function telemetryIndex('), source.indexOf('class DurableObjectRoomTransport'));
  const persistence = source.slice(source.indexOf('  recordTiming('), source.indexOf('  restoreAcceptedSockets()'));
  const ticking = source.slice(source.indexOf('  ensureTicking() {'), source.indexOf('  disconnectIdlePlayers('));
  let now = 1000, callback;
  const RoomMethods = new Function('Date', 'performance', 'setInterval', `
    const CHECKPOINT_INTERVAL_TICKS=300, ROOM_TICK_INTERVAL_MS=50;
    const MAX_ACTIVE_MATCH_SECONDS=14400, MAX_TICK_CATCH_UP_STEPS=3;
    ${hash}
    return class { ${persistence} ${ticking} };
  `)({ now:()=>now }, { now:()=>now }, fn => { callback=fn; return 1; });
  const writes = [];
  const state = { tick:300, status:'running', elapsedSeconds:15, floorNumber:1 };
  const room = Object.assign(new RoomMethods(), {
    roomCode:'ABCDEF', lastCheckpointTick:-1, lastCheckpointRevision:-1, tickTimer:null,
    authority: {
      diagnosticSessionByPeer:new Map(diagnostics ? [['peer','private-diagnostic-id']] : []),
      playerIdByPeer:new Map([['peer','player']]), persistenceRevision:1,
      simulation:{ state, serialize:()=>JSON.stringify(state) },
      exportRuntimeCheckpoint:()=>({ persistenceRevision:1 }),
      step(count) { state.tick+=count; },
    },
    tickMetrics:{ ticks:0, maxDriftMs:0, catchUpTicks:0, overruns:0, tickWorkMs:0, maxTickWorkMs:0, tickWorkSamples:0, checkpointFailures:0, maxCheckpointCompletionMs:0 },
    ctx:{ storage:{ put:jest.fn((key,value) => new Promise((resolve,reject)=>writes.push({ key,value,resolve,reject }))) },waitUntil() {} },
    disconnectIdlePlayers:()=>0, flushTelemetry() {}, stopTicking() {},
  });
  return { room,writes,advance(ms,tick=false) { now+=ms; if(tick) callback(); } };
}

afterEach(()=>jest.restoreAllMocks());

test('checkpoint bookkeeping waits for put without opting out of storage output gates', async()=>{
  const log=jest.spyOn(console,'log').mockImplementation(()=>{});
  const { room,writes,advance }=harness(false);
  const pending=room.persistCheckpoint({ force:true });
  expect(room.lastCheckpointTick).toBe(-1);
  expect(room.ctx.storage.put.mock.calls[0]).toHaveLength(2);
  advance(180); writes[0].resolve();
  await expect(pending).resolves.toBe(true);
  expect(room.lastCheckpointTick).toBe(300);
  expect(room.tickMetrics.maxCheckpointCompletionMs).toBe(180);
  expect(room.checkpointWrite).toBeNull();
  expect(log).not.toHaveBeenCalled();
});

test('late authority ticks correlate with the pending checkpoint and hashed diagnostic session', async()=>{
  const log=jest.spyOn(console,'log').mockImplementation(()=>{});
  const { room,writes,advance }=harness();
  const pending=room.persistCheckpoint({ force:true });
  room.ensureTicking(); advance(200,true);
  writes[0].resolve(); await pending;
  const events=log.mock.calls.map(([line])=>JSON.parse(line));
  expect(events.find(e=>e.event==='multiplayer.tick-delay')).toMatchObject({
    tick:300, expectedAt:1050, driftMs:150, checkpointPending:true, checkpointTick:300, checkpointPendingMs:200,
  });
  expect(events.find(e=>e.event==='multiplayer.checkpoint')).toMatchObject({ tick:300,startedAt:1000,at:1200,completionMs:200,succeeded:true });
  expect(writes).toHaveLength(1);
  expect(JSON.stringify(events)).not.toContain('ABCDEF');
  expect(JSON.stringify(events)).not.toContain('private-diagnostic-id');
});

test('diagnostic logging is bounded separately for each event type',()=>{
  const log=jest.spyOn(console,'log').mockImplementation(()=>{});
  const { room,advance }=harness();
  for(let n=0;n<100;n++) { room.recordTiming('checkpoint'); room.recordTiming('tick-delay'); }
  expect(log).toHaveBeenCalledTimes(60);
  advance(60000); room.recordTiming('checkpoint');
  expect(log).toHaveBeenCalledTimes(61);
});

test('failed persistence stays failed even when the diagnostic logger throws',async()=>{
  jest.spyOn(console,'log').mockImplementation(()=>{ throw new Error('logger unavailable'); });
  const { room,writes,advance }=harness();
  const pending=room.persistCheckpoint({ force:true });
  advance(250); writes[0].reject(new Error('storage unavailable'));
  await expect(pending).rejects.toThrow('storage unavailable');
  expect(room.lastCheckpointTick).toBe(-1);
  expect(room.tickMetrics.checkpointFailures).toBe(1);
  expect(room.tickMetrics.maxCheckpointCompletionMs).toBe(250);
  expect(room.checkpointWrite).toBeNull();
});

test('diagnostic flush timing waits for disk completion after put has already resolved', async () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  const { room, writes, advance } = harness();
  let finishFlush;
  room.ctx.storage.sync = jest.fn(() => new Promise(resolve => { finishFlush = resolve; }));
  room.ctx.waitUntil = jest.fn();
  const pending = room.persistCheckpoint({ force: true });
  writes[0].resolve();
  await pending;
  expect(room.lastCheckpointTick).toBe(300);
  expect(room.ctx.storage.put.mock.calls[0]).toHaveLength(2);
  expect(log.mock.calls.map(([line]) => JSON.parse(line).event)).not.toContain('multiplayer.checkpoint-flush');
  advance(180);
  finishFlush();
  await Promise.all(room.ctx.waitUntil.mock.calls.map(([task]) => task));
  expect(log.mock.calls.map(([line]) => JSON.parse(line))).toContainEqual(expect.objectContaining({
    event: 'multiplayer.checkpoint-flush', tick: 300, completionMs: 180, succeeded: true,
  }));
});

test('ordinary sessions do not request an extra disk flush observation', async () => {
  const { room, writes } = harness(false);
  room.ctx.storage.sync = jest.fn();
  const pending = room.persistCheckpoint();
  writes[0].resolve();
  await pending;
  expect(room.ctx.storage.sync).not.toHaveBeenCalled();
});

test('a rejected flush observation is recorded without changing the checkpoint promise', async () => {
  const log = jest.spyOn(console, 'log').mockImplementation(() => {});
  const { room, writes } = harness();
  room.ctx.storage.sync = jest.fn(async () => { throw new Error('flush failed'); });
  room.ctx.waitUntil = jest.fn();
  const pending = room.persistCheckpoint();
  writes[0].resolve();
  await expect(pending).resolves.toBe(true);
  await Promise.all(room.ctx.waitUntil.mock.calls.map(([task]) => task));
  expect(log.mock.calls.map(([line]) => JSON.parse(line))).toContainEqual(expect.objectContaining({
    event: 'multiplayer.checkpoint-flush', succeeded: false,
  }));
});
