# Production performance retest — 2026-12-14

Status: audit, deployment and production measurements completed. Functional fixes are verified; consistent low-latency readiness is not established.

## Final deployed result

The authorized fixes are deployed as public manifest **`375cfaf2f5ccdb20`**, Worker **`7862e801-f441-42cf-a285-791611b5a3ef`**. All **336 URL checks matched the workspace before and after the production workloads**; every gameplay client also passed the live compatibility gate before play. The Worker dry-run digest is `f0f053ce5489f8e39969be3a40980e0eca75a1b19df572e23ff08ad4d77b0890`. The public gate cannot hash private Worker bytecode; captured runtime records identify the same deployed Worker UUID.

This completes the production measurement and audit pass. It **does not establish consistently low-latency launch readiness**. The user explicitly chose to continue under the current machine load. Four clients shared one machine and Internet connection; one rendered the game while the other three continued state projection without painting.

### Natural four-player campaign

The final campaign ran from 20:55:13 to 21:02:57 UTC on 2026-12-14. It ended in a natural floor-8 defeat after 190 enemy defeats and 448 seconds of game time. **9/10 gates passed**. The unmet gate was natural floor-10 victory. Combat, accepted actions for every hero, progression, shared pause, two reconnects, four intact sessions, bounded history, matching results and rematch passed; there were no page errors. Reconnect recovery took 1.56 s and 1.63 s. Received authority progress averaged 19.980–19.983 ticks/s. Rematch included real keyboard movement.

| Campaign measurement | Samples | Pooled mean | Per-client p95 range | Per-client p99 range | Maximum |
| --- | ---: | ---: | ---: | ---: | ---: |
| Application RTT | 1,862 | 89.9 ms | 126.9–242.3 ms | 221.3–345.4 ms | 869.3 ms |
| Accepted-action confirmation | 1,967 | 129.2 ms | 208.1–303.8 ms | 269.8–487.2 ms | 596.8 ms |
| Snapshot input acknowledgement | 42,077 | 165.1 ms | 255.1–376.3 ms | 392.5–501.8 ms | 967.1 ms |
| Client message handling | 39,358 | 4.24 ms | 17.1–19.7 ms | 29.0–30.4 ms | 159.0 ms |

Means are weighted by sample count. Percentiles are ranges across clients, not invented pooled percentiles. These RTT measurements include application and browser scheduling, not only Internet transit. The painted client's frame p95 was **116.7 ms**, with 364 long tasks (maximum 327 ms). This is poor smoothness under the measured conditions even though the functional gates passed.

### Final real keyboard/mouse sample

The final build separately completed 32 real keyboard movements and 32 accepted attacks, without page errors. Observed projected movement was **68.1 ms mean / 48.8 ms median / 137.6 ms p95 / 588.5 ms maximum**. Predicted attack handler completion was 0.89 ms mean / 0.70 ms median / 1.60 ms p95 / 6.30 ms maximum. Handler completion is not a rendered frame, and neither measure includes physical display latency.

In that sample, action confirmation averaged 150.4 ms (p95 198.9 ms, max 297.8 ms); snapshot acknowledgement averaged 178.2 ms (p95 250.4 ms, max 348.0 ms). Application RTT averaged 125.2 ms. One 58 ms browser long task was recorded. The earlier optimized-build movement sample of 25.9 ms median / 32.9 ms p95 remains historical evidence; it must not replace these latest results.

### Worker timing correlation

The final tail contains 265 complete, nontruncated invocation records, all outcome `ok` and all identifying the final Worker UUID. It contains 146 checkpoint-buffer events and **128 durable-flush observations: 30 ms median, 38 ms p95, 43 ms maximum**, with no failed timing event. There are no captured tick-delay events at the 50 ms threshold. Event types have independent rate caps, so buffer and flush record counts need not match.

The painted client's worst action (596.8 ms) and acknowledgement (839.2 ms) were observed at tick 7056, one tick after a checkpoint with a 34 ms flush interval. Another client's 967.1 ms acknowledgement was at tick 7144, two ticks before a checkpoint with a 25 ms interval. Other client maxima were 12 and 26 ticks away from their nearest recorded flush. This is proximity evidence, not proof that persistence caused those stalls. The recorded flush durations alone do not account for the largest end-to-end delays. Bounded logs, uncertain per-event clock offsets, browser scheduling and transport prevent ruling out every unobserved source. The retained slow-sample list is limited to 48 per client and is biased toward the largest observations; it is not a complete event distribution. Diagnostic `storage.sync()` observation may itself add overhead; output gates remain enabled.

### Production Lighthouse and offline checks

Both final Lighthouse passes are retained. The initial pass reused a Chrome profile and warned that IndexedDB data might affect later navigations. The runner now starts a fresh temporary profile for each navigation; the repeat removed that warning. The host slowed sharply during the repeat (load average 12.79, CPU benchmark falling from 3,534 to 465). This prevents treating either pass alone as a stable startup guarantee or attributing the score change solely to profile isolation.

| Navigation | Initial score | Initial CPU benchmark | Fresh-profile score | Fresh-profile CPU benchmark | Fresh-profile TBT |
| --- | ---: | ---: | ---: | ---: | ---: |
| home-desktop | 98 | 3508 | 97 | 3534 | 0.0 ms |
| home-mobile | 96 | 3511 | 35 | 465 | 23,111.5 ms |
| redirect-desktop | 99 | 3501.5 | 55 | 582 | 1,454.5 ms |
| redirect-mobile | 93 | 3517.5 | 39 | 314 | 6,897.0 ms |

Accessibility, best practices and SEO scored **100 on every final navigation**. Lighthouse uses simulated desktop/mobile network and CPU throttling; these are lab startup measurements, not field INP or gameplay latency. The home URL `/index.html` and `/game.html` intentionally resolve to `/`, and Lighthouse retains the redirect warning. The runner records requested native GPU mode, not independent confirmation of Lighthouse GPU acceleration. The gameplay runner separately verified native graphics capability.

Actual offline startup, Spanish/English switching and practice movement passed on desktop and mobile browser profiles against the final build, after a 336-URL local build gate. An uncached network request failed while offline; 239 critical entries were cached. Mobile emulation does not replace hardware testing.

### What improved, and what remains unproven

The profile-guided change removes two redundant snapshot copies while preserving isolated baseline history. An interleaved local benchmark measured 49–50% less time in those paths, with identical resulting states. Real production client-message handling improved in the retained native-GPU comparison, but network RTT and encounters changed too: the end-to-end gains are not a controlled causal estimate. Lobby buttons now retain keyboard focus during peer and local selection updates. Worker telemetry now distinguishes write buffering from durable completion.

The broader audit covered 154 unique UI states with zero automated accessibility violations in the latest result for each state, all five local tool pages, and 53 combat/item/multiplayer scenarios. The full unit suite passed 262 suites / 2,511 tests before the final focused changes. After those changes, the affected multiplayer browser suite passed 33/33, the final focused checks passed 50 tests, and PWA checks passed 14. The full 2,511-test suite was not rerun after the final focused changes.

For the original latency question: visible feedback can be quicker than a server round trip because movement and attacks are predicted locally. Authority remains 20 Hz and ordinary snapshots 10 Hz; server confirmation still pays network and scheduling time. We measured useful client-processing savings, but **did not reproduce consistently lower averages than the original lower-load 40.9 ms RTT / 79.9 ms action / 104.1 ms acknowledgement baseline**. This report therefore does not claim the original 391/571 ms tails are solved. Stable-host and separate-device/network measurements remain needed for a broader release decision; the current results already establish that uniformly smooth play under this host load is unproven.

[Retained machine-readable evidence](performance/production-audit-2026-12-14.json) includes all final browser reports, both Lighthouse passes, before/after gates, sanitized Worker records and computed summaries. Earlier failed runs and intermediate improvements below are historical evidence, not substitutes for the final build's measurements.

## Earlier run history

### Initial deployment gate

- User authorized deployment of manifest `178d3dd47bca59b0`.
- Worker version: `073fa87a-7578-4361-96b4-ee9b7fdf69f7`; the initial attempt failed before upload because Cloudflare authentication had expired. Deployment succeeded after login renewal.
- All 300 public-file hashes matched the workspace after deployment. The real-input test also passed both live authority/client compatibility gates before starting the match. Live timing records identify the deployed Worker version.
- Source Worker dry-run bundle SHA-256: `35bf6c1638653fefbc7d2b2e1ac5a9ca32e73d476430609372bd76c0ba95d9ff`. The public-file gate does not hash private Worker bytecode.

## Real keyboard/mouse sample

Two real production clients, one painting, 32 keyboard movements and 32 accepted attacks; no page errors. The test lasted from 15:15:55 to 15:16:53 UTC.

| Measurement | Mean | Median | p95 | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Input event to observed projected movement | 129.2 ms | 84.8 ms | 417.1 ms | 491.6 ms |
| Predicted attack handler completion | 1.9 ms | 1.4 ms | 5.0 ms | 9.8 ms |
| Application RTT, 22 samples | 102.3 ms | 67.6 ms | 171.0 ms | 499.9 ms |
| Accepted-action confirmation, 32 samples | 128.8 ms | 112.6 ms | 266.6 ms | 470.5 ms |
| Snapshot input acknowledgement, 173 samples | 186.0 ms | 151.8 ms | 397.2 ms | 892.8 ms |

The movement p95 above uses the sorted 32-sample observation at index 30, matching the preceding analysis; histogram percentiles use the probe's nearest-rank calculation. The predicted handler measurement is not a rendered-frame or physical display measurement.

The browser recorded 33 long tasks, maximum 358 ms. Its message handler averaged 11.0 ms (p95 32.5 ms). Host load and Lighthouse CPU benchmarks also deteriorated substantially compared with the earlier runs. These measurements show poor response under the current test-host conditions, but cannot establish a deployment regression or isolate Internet transport time. Retain the results and repeat under comparable execution conditions.

Raw evidence: `/tmp/neonyke-production-input-2026-12-14.json`; deployment gate: `/tmp/neonyke-production-version-deployed-2026-12-14.json`.

## Four-client soak under host load

The 180-second run completed **8/9 gates**, reached floor four, and passed combat, four intact sessions, room progression, shared pause, two reconnects, bounded history and no-error checks. Reconnects took 2.58 s and 1.63 s. All four live authority/client compatibility checks passed before play.

The cadence gate failed: the painted client's received-state observations averaged 19.710 ticks/s; the three nonpainting clients observed 19.962–20.080. The painted client recorded 846 long tasks (maximum 472 ms), frame p95 466.7 ms, and input acknowledgement maximum 4,305.8 ms. Its RTT and acknowledgement p95 exceeded the histogram's 1,000 ms range, so the report correctly returns null and overflow counts instead of an invented percentile. The nonpainting clients' acknowledgement p95 values were 370.4–381.9 ms, with maxima 674.1–979.2 ms. These are severe responsiveness problems under the measured host conditions; they do not establish a 4.3-second authority stall.

Pooled means were 166.9 ms application RTT (711 samples), 274.7 ms action confirmation (510 samples), and 216.1 ms input acknowledgement (12,558 samples). They are not comparable estimates of an optimization against the earlier low-load baseline.

The live tail captured 48 checkpoint timing records across the input test and soak, all from the deployed Worker version, with no failed checkpoint or tick-delay event at the 50 ms threshold. All captured invocations had outcome `ok`, with no truncated records. Reported checkpoint completion intervals were zero; Cloudflare's frozen CPU-time clocks and storage buffering prevent interpreting that as zero persistence or CPU cost. The filtered log subset cannot prove an absence of other server/transport delays. The concentration of multi-second spikes in the painted client, alongside hundreds of browser long tasks, supports further client profiling.

The user chose to continue under the current load. Subsequent tests are stress measurements, not a quiet-host comparison. [Retained production evidence](performance/production-audit-2026-12-14.json) includes both browser reports, version checks and sanitized timing records. The subsequent profiling and final-build measurements are retained below and in the final-result section above.

## Profile-guided snapshot optimization

The 90-second production profile attributed 23.8% of self CPU samples to `GameState.cloneSerializable`, with 18.3% of inclusive samples in browser-session notification. Sampling gaps reached 3.23 s, so weighted sample time is not treated as precise CPU time under this load. The diagnostic run completed 7/9 gates; real-combat coverage and received-state cadence failed its short stressed workload. It is retained as profiling evidence, not a passing release check.

Two redundant client copies were removed: the constructor already detaches cached baseline fields, and an omitted floor update can retain the client's existing detached floor state. History records still capture independent copies. An interleaved synthetic comparison produced identical resulting states and reduced these processing paths by 49–50%. Five regression suites (77 tests), 14 PWA checks and 33 browser multiplayer scenarios passed. The browser suite initially exposed fixture timing errors; the retained failures and corrections document frozen-authority dash prediction, camera settling and stale rewind history after fixture teleports. Production gameplay was not changed to accommodate those fixtures.

The optimization was deployed as Worker `d55c8969-0a0a-4eb6-88c9-bb47264f9d5f`, manifest `499bdbee08bc42d2`. The full gate was expanded beyond precached assets to all files copied into the public build: 335 files plus the root-page alias, **336 URL checks**, all matching.

Full Chromium was verified to use AMD hardware acceleration. With the same native-GPU runner settings and the user's existing app load, the 180-second comparison was:

| Measurement | Before optimization | After optimization |
| --- | ---: | ---: |
| Functional gates | 9/9 | 9/9 |
| Application RTT, pooled mean | 151.2 ms | 88.2 ms |
| Accepted-action confirmation, pooled mean | 189.9 ms | 126.2 ms |
| Snapshot input acknowledgement, pooled mean | 243.9 ms | 157.3 ms |
| Client message handling, pooled mean | 6.08 ms | 4.88 ms |
| Action-confirmation p95 across clients | 238.7–600.5 ms | 173.8–250.5 ms |
| Input-acknowledgement p95 across clients | 321.5–660.4 ms | 256.1–279.2 ms |
| Action-confirmation maximum | 1,087.8 ms | 549.0 ms |
| Input-acknowledgement maximum | 1,566.4 ms | 844.5 ms |
| Painted-client frame p95 | 116.7 ms | 116.7 ms |

The post-change run included 16,993 input acknowledgements, 720 accepted actions and 731 RTT samples, reached floor four, and reconnected peers in 1.64 s and 1.91 s. Network RTT changed substantially, and campaigns had different generated encounters; the observed confirmation improvements cannot be attributed entirely to the code change. The frame tail still shows poor smoothness on the shared stressed host.

A separate two-client real keyboard/mouse sample on the optimized build observed 32 movements at 25.9 ms median / 32.9 ms p95, zero browser long tasks, and client message handling p95 1.0 ms. All 32 attacks were accepted. Action-confirmation mean was 144.8 ms and acknowledgement mean 180.6 ms. This early-game input sample does not establish frame behavior throughout a four-player campaign or physical display latency.

## Final lobby and telemetry corrections

The first longer-campaign attempt timed out before play because concurrent lobby updates replaced an already selected hero button during interaction. The picker now updates existing buttons when the roster is unchanged, preserving focus across peer changes and local keyboard selection. The runner confirms all authoritative hero selections before readying the party. All 33 multiplayer browser scenarios passed, including explicit focus checks.

The zero-valued storage observations were also corrected: `put()` can resolve after buffering, so a diagnostic-only `storage.sync()` observation now records the durable completion interval. Neither normal gameplay nor checkpoint scheduling awaits that observation, and output gates remain enabled. See [measurement semantics](production-latency-diagnostics.md).

These corrections passed 50 focused unit checks and 14 PWA checks, and were deployed as Worker `7862e801-f441-42cf-a285-791611b5a3ef`, manifest `375cfaf2f5ccdb20`. Worker dry-run SHA-256: `f0f053ce5489f8e39969be3a40980e0eca75a1b19df572e23ff08ad4d77b0890`. All 336 public URL checks passed before the final campaign workload.
