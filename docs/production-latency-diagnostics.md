# Production latency correlation

The 2026-12-13 production sample measured about 41 ms mean application RTT, 80 ms mean accepted-action confirmation and 104 ms mean snapshot input acknowledgement. Its 391 ms action and 571 ms acknowledgement tails remain unexplained. Local movement prediction was much faster (26 ms median to observed movement). Startup/UI improvements are separate from these network timings.

The Worker now emits bounded structured events when a connected client enables the existing diagnostic marker:

- `multiplayer.checkpoint`: checkpoint tick, start/completion timestamps, `put()` resolution interval, serialized character count, persistence revision, periodic/forced status, and success. `completionKind: write-buffer` identifies its scope. This does **not** measure disk flush or CPU time.
- `multiplayer.checkpoint-flush`: the same checkpoint identity and the interval through `storage.sync()` completion. This includes preparation, scheduling and durable flush completion; it is not pure disk or CPU time. Only diagnostic sessions request this observation. Gameplay does not await it, and storage output gates remain enabled.
- `multiplayer.tick-delay`: a callback at least 50 ms behind its deadline, with the expected timestamp, authority tick and any pending checkpoint's tick/age.

Each event type is capped at 30 records per room per minute. Room and diagnostic identifiers use the same hash as existing telemetry. No input payloads, saved game contents, chat or player names are logged. Ordinary clients do not enable these event logs or the additional flush observation. Analytics Engine double 20 retains the maximum `put()` resolution interval; use the new flush event for durability timing. Simulation remains 20 Hz, normal snapshots remain 10 Hz, and storage output-gate behavior is unchanged.

Workers Logs are enabled with invocation logging disabled; traces are sampled at 1%. The initial diagnostic deployment was Worker version `073fa87a-7578-4361-96b4-ee9b7fdf69f7`. The corrected flush observation is deployed as `7862e801-f441-42cf-a285-791611b5a3ef`, with public manifest `375cfaf2f5ccdb20`. All 336 public URL checks matched after this deployment. The browser network probe explicitly enables the existing diagnostic marker, includes its identifier in the report, and restores disabled diagnostics when stopped; simply collecting browser timing samples had not previously enabled server logs.

## Reading the evidence correctly

Cloudflare's [production timers](https://developers.cloudflare.com/workers/runtime-apis/performance/) advance across I/O, not synchronous CPU work. Existing `tickWorkMs` measurements are useful locally, but zero in production does not establish CPU headroom. Use a production CPU profile for that question. Checkpoint completion intervals and callback lateness can correlate stalls without proving their cause.

Cloudflare's [storage output gates](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/) can hold outgoing traffic until writes complete. A checkpoint interval overlapping a multi-client latency burst is evidence to investigate that path; it is not sufficient reason to disable persistence guarantees.

Cloudflare documents that `put()` commonly resolves after buffering the write, while [`sync()` waits for pending writes to reach disk](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/#sync). The earlier zero-valued checkpoint records therefore cannot rule out output-gate delays. Retain them as buffer-resolution observations, not durability measurements.

## Next controlled production run

1. Deploy the reviewed build and retain the resulting Worker version identifier and bundle digest. The public asset gate does not attest private Worker bytecode.
2. Run `node scripts/verify-production-version.js https://neonyke.davidkozdra.workers.dev /tmp/neonyke-version-before.json`. Stop if any asset differs or the local manifest is stale.
3. Capture Worker logs, filtering the three event names above. Enable diagnostics through the existing network-profile option:

   ```sh
   node scripts/soak-browser-multiplayer.js https://neonyke.davidkozdra.workers.dev --network-profile --render-clients=1 --seconds=180 --require-workspace-version
   ```

4. Correlate the report's slow inputs/actions with authority ticks and checkpoint windows. Browser and server wall clocks may differ: use authority ticks as well as timestamps. A common four-client burst with no corresponding server stall still requires transport/client-scheduler investigation.
5. Repeat the real keyboard/mouse test and natural campaign run, retaining unmet gates. Repeat the full asset gate after the workloads.

Do not report a latency improvement from diagnostics alone. Compare matching gameplay/network conditions, distinguish visible response from authoritative confirmation, and retain p95/p99/max alongside averages. Separate physical devices and client networks are still required to assess broader launch readiness.

## Completed final deployment measurement

The final version-gated campaign passed 9/10 gates (natural victory unmet), with pooled action confirmation 129.2 ms and input acknowledgement 165.1 ms. The final tail captured 128 durable-flush observations: median 30 ms, p95 38 ms, maximum 43 ms; no failed timing event or delayed-tick event at the 50 ms threshold appeared. Some client maxima were near checkpoint ticks, but the recorded flush intervals alone do not explain the large client tails. All 265 complete invocation records were outcome `ok`, nontruncated and from the final deployed Worker. Bounded logging and diagnostic overhead remain limitations. See the [complete result and evidence](production-performance-retest-2026-12-14.md).
