# Production E2E performance retest — verified v49

Target: https://neonyke.davidkozdra.workers.dev/ — 2026-12-13.

This retest uses the deployed Cloudflare authority and real browser/WebSocket clients. It does not substitute a local authority or synthetic simulation clock. The earlier [production audit](production-performance-audit-2026-12-13.md) measured v42; these results identify and verify the newer deployment explicitly.

**Assessment:** the tested production multiplayer flow works and has low typical latency. This is not an unconditional launch-ready or no-stutter sign-off: a natural floor-ten victory was not reached, later-game frame p95 rose to 33.3 ms, shared input-acknowledgement tails reached 571 ms, and physical devices/distributed client networks remain untested. The evidence supports a broader controlled production playtest, with those gaps still open.

## Mandatory version gate

Before performance testing, SHA-256 comparisons passed for **all 299 manifest entries plus `sw.js`** against the current workspace. This includes HTML, JavaScript, CSS, fonts, images and optional audio. The workspace manifest was also regenerated in memory and compared with the checked-in manifest to detect a stale local reference. Ordinary public URLs were used, without cache-busting query parameters.

| Identity | Expected and observed |
| --- | --- |
| Client/authority compatibility build | `1.0.0-campaign-parity-v49` |
| Content | `shared-neo-campaign-parity-v30` |
| Generation | `1` |
| Service-worker manifest | `dd55c15bbf63d8b2` |
| Public file hashes | **300/300 match** |
| Edge serving those checks | MIA |

The full comparison passed again after every workload finished, at **22:34:36 UTC: 300/300 hashes still matched**. All **14** gameplay client/authority handshake checks passed across the keyboard/mouse, three-minute, natural-expedition and four-window runs. The deployment remained consistent across the measurement period.

Each test's `--require-workspace-version` option repeats the service-worker and key-asset comparisons before launching its browser workload. Gameplay tests additionally capture the real `SERVER_HELLO` and compare the authority's build/content/generation with both the browser client and workspace **before readying the party**. A missing or mismatching handshake prevents play. The authority advertises 20 Hz simulation and 10 Hz snapshots.

This proves public asset identity and the authority's advertised compatibility identity. The application does not expose a deployed Worker bundle digest; the gate does not claim byte-level attestation of private server code. Four focused gate tests cover stale manifests, stale application code despite a matching manifest, binary image matching, and missing/mismatched authority identities. The gate/probe/navigation/histogram checks total **14 passing tests**.

## Three-minute four-player production run

The 180-second run passed **all nine existing functional gates**. It reached **floor five**, **25–26 rooms per client**, and **81 enemy defeats**; every hero used accepted primary attacks and abilities. Shared pause froze all four peers at tick 726. Both interrupted sockets recovered in **1,297 ms / 1,356 ms**. No browser/protocol/bot errors, resynchronization requests or browser long tasks were recorded.

All four clients stayed connected and projected authoritative state; only the host painted during this isolation run. The host had CPU sampling enabled. Ranges below are per-client statistics, not pooled percentiles.

| Measurement | Median | p95 | p99 / maximum |
| --- | ---: | ---: | ---: |
| Application PING/PONG, 186 observations/client | 23.8–27.5 ms | 35.7–40.3 ms | p99 47.1–131.5 ms; max 161.0 ms |
| Correlated accepted-action confirmation, 106–357 observations/client | 62.1–70.2 ms | 93.4–108.2 ms | p99 115.6–202.4 ms; max 204.0 ms |
| Input → snapshot acknowledgement, 4,656–5,074 observations/client | 86.3–88.2 ms | 139.0–143.8 ms | p99 182.8–209.3 ms; max 419.8 ms |
| Snapshot arrival interval, 1,753–1,763 observations/client | 98.7–99.2 ms | 114.1–117.3 ms | max 365.3 ms |
| Host animation-frame interval, 10,248 observations | 16.7 ms | 16.8 ms | p99 33.4 ms; max 133.4 ms |
| Host JavaScript draw call | 2.2 ms | 3.9 ms | max 18.1 ms |
| Decoded client-message handler | 0.1 ms | 1.5–1.6 ms | max 4.7 ms |

Authority cadence was **19.995–20.007 Hz** outside deliberate interruptions. Ordinary play is responsive on this measured route; it is not literally zero latency. Short tails remain: an input acknowledgement reached 420 ms and a rendered frame reached 133 ms. The largest acknowledgement occurred approximately eight seconds before the next floor-advance event, so floor generation alone cannot explain it.

The bot's aggressive ability cadence elicited 261 `COOLDOWN_OR_INVALID` rejections, measured separately from accepted actions. Gelleh had eight unmatched diagnostic action IDs at shutdown, with 15 cleared across intentional interruption windows; charge results do not always echo those IDs. Two other clients each had one action still pending at shutdown. These counts do not establish packet loss. Per-client WebSocket payload totals were 4.46–4.63 MB received and 1.32–1.50 MB sent, including admission/interruption traffic and excluding transport framing overhead.

Compared with the earlier v42 three-minute sample, accepted-action p95 was 104–173 ms then and 93–108 ms now; snapshot-gap maximum was 426 ms then and 365 ms now. These are separate random campaigns with different combat/progression and network conditions. They demonstrate current behavior, not a controlled causal estimate of improvement.

## Natural production expedition and rematch

The bounded full-run attempt ended naturally after **344 simulation seconds**, on **floor seven**, with **156 enemy defeats, 21 room clears, 26 player downs and 22 revives** observed by the host. All four peers received the same defeat summary and four-player results. A single rematch vote correctly waited for the other players; all four votes restarted floor one with the same heroes, healthy level-one players, and functioning real keyboard movement.

**Nine of ten gates passed.** `naturalVictory` failed because the party lost on floor seven, so this is evidence for the natural defeat/results/rematch path, not floor-ten victory. The harness exits nonzero for that unmet requirement; it was not hidden or relaxed. No browser/protocol/bot errors or snapshot resynchronization requests were reported. Both deliberate socket recoveries completed in 1,327 / 1,275 ms. Version and live-authority gates passed on all four peers before play.

This longer run had one painted canvas, four active network clients and no CPU profiler. Its observed authority cadence remained **19.986–19.992 Hz** outside interruptions.

| Longer-run measurement | Median | p95 | Worst observed |
| --- | ---: | ---: | ---: |
| Application RTT, 359 observations/client | 34.7–39.9 ms | 48.5–73.4 ms | 382.5 ms |
| Accepted-action confirmation, 234–647 observations/client | 74.6–79.8 ms | 105.0–128.3 ms | 390.5 ms |
| Snapshot acknowledgement of input | 94.0–102.4 ms | 152.4–162.6 ms | 570.8 ms |
| Snapshot arrival gap | 99.1–99.4 ms | 112.7–122.9 ms | 305.2 ms |
| Host animation-frame interval, 19,051 observations | 16.7 ms | 33.3 ms | 100.1 ms |

The long run exposes a stronger tail than the initial three-minute sample: all four peers acknowledged delayed inputs around **22:27:14.11 UTC**, tick **2,944**, on floor five, with **560.5–570.8 ms** elapsed since those inputs were sent. A normal-looking average tick rate does not erase this shared burst. Separate authority input-receipt, tick, snapshot-publication and persistence timings are needed to identify the cause. Browser long-task counts remained zero, but that does not rule out rendering/compositor or network scheduling delays.

That shared acknowledgement arrived approximately 5.5 seconds after the preceding floor-change event. It did not coincide with the floor-change notification. Diagnostic action IDs also remained unmatched for 31 Gelleh actions at shutdown; held-charge results and interruption windows prevent treating that count as a transport-loss measurement.

Host frame p95 rose from 16.8 ms in the shorter run to 33.3 ms over the later-game expedition. That is material to perceived smoothness and prevents a claim of uniformly sustained 60 FPS from these measurements. All browser rendering here is software-backed; physical-device profiling is still required to determine representative player frame times.

## Four rendered clients on the same machine

A separate **90-second** run painted all four clients. It passed all nine functional gates, reached floor four, and recorded 51 enemy defeats on the host. Pause and both reconnects passed, with recovery in 1,255 / 1,370 ms. All asset and live-authority version checks passed. No browser/protocol/bot errors or snapshot resynchronization requests were reported.

| Four-window measurement | Observed range across clients |
| --- | ---: |
| Frame interval median | 66.6 ms |
| Frame interval p95 | 100.0–116.6 ms |
| Frame interval maximum | 200.0 ms |
| JavaScript draw-call p95 | 4.4–4.8 ms |
| Application RTT median / p95 | 27.8–30.7 ms / 118.7–127.6 ms |
| Accepted-action confirmation p95 | 136.5–181.7 ms |
| Snapshot-gap p95 / maximum | 142.9–158.2 ms / 535.6 ms |
| Authority cadence | 19.957–19.981 Hz |

Chromium reported SwiftShader and software Canvas/compositing. These timings expose substantial shared-machine rendering/scheduling contention while authority cadence remains near 20 Hz. They are not a prediction that four players on four independent GPU-equipped machines will each see these frame intervals. They also demonstrate why functional gates alone cannot certify rendering readiness, and why application PING/PONG tails include browser scheduling rather than only Internet transit time.

## Real keyboard/mouse response

A separate two-player production party exercised 32 real keyboard movements and 32 real mouse primary attacks with one painted canvas. Both clients and live authorities passed the version gate. Every attack received a correlated accepted event; none was rejected. There were no page errors.

| Measurement | Median | p95 | Maximum |
| --- | ---: | ---: | ---: |
| Key event → first observed projected movement | 26.1 ms | 32.5 ms | 73.8 ms |
| Pointer event → prediction handler completed | 0.2 ms | 0.4 ms | 1.2 ms |
| Attack send → authoritative confirmation | 65.0 ms | 89.2 ms | 93.4 ms |
| Input send → snapshot acknowledgement | 97.0 ms | 144.2 ms | 198.5 ms |
| Frame interval | 16.7 ms | 16.7 ms | 16.8 ms |

Movement uses a 0.5-pixel projected-position threshold sampled by animation frame. Prediction-handler completion is not physical display-to-photon latency. Snapshot acknowledgement includes the publication cadence and must not be mistaken for the delay before the character starts moving. Automated campaign drivers send normal client commands; this separate test covers the actual keyboard/mouse path.

## Loading and the deployed credits fix

Two fresh-browser checks measured **1.87 MB of page resource transfer**, versus **4.68 MB** in the earlier v42 check: approximately **60% less**. No credits image was requested by the page or service worker before opening credits. Opening the panel loaded all six images successfully. Smudge was exactly **9,562 bytes**, and its browser-received SHA-256 matched the workspace WebP. The original JPEG was never requested. An offline reload after opening credits displayed the cached WebP successfully.

| Startup observation | Fresh browser | Service-worker-controlled return |
| --- | ---: | ---: |
| Boot completion / menu readiness, two visits each | 1.00–1.14 s | 0.25–0.30 s |
| Page resource transfer | 1.87 MB | 0 reported bytes |
| Credits requests before opening | 0 | 0 |

Service-worker control arrived around 4.91–4.95 seconds, after menu readiness, with the expected manifest and 239 cached critical entries. Zero reported page transfer on a cached return does not certify zero background traffic.

A separate fresh-context Chrome trace recorded TTFB **117 ms**, LCP **282 ms**, boot completion **982 ms**, and CLS effectively **0**. LCP was the loading-screen logo, so it is not a game-ready measurement. The trace recorded approximately **1.95 MB** of document-thread transfer and **6.58 MB** of worker-thread transfer, **8.53 MB total** during capture, compared with the earlier 11.33 MB trace. Encoded trace counters and page Resource Timing totals have different scopes. Background offline installation still fetches large promotional/source artwork; the credits fix does not eliminate that remaining 6.58 MB cost.

Ten warm HTTP samples per endpoint all returned 200. Root response-header time was **34 ms median / 74 ms maximum**; multiplayer health was **26 ms median / 94 ms maximum**. These measurements do not replace WebSocket gameplay timings.

## Scope of the readiness evidence

- **Verified:** exact public deployment assets, advertised live-authority compatibility, private-party creation/join, hero selection, accepted combat, seven-floor progression, downs/revives, shared pause, socket recovery, consistent natural-defeat results, unanimous rematch, real keyboard movement in the rematch, and deferred/cached credits delivery.
- **Measured with limitations:** one client-machine/network route entering Cloudflare MIA; software-rendered Chromium; automated normal-command campaign drivers plus a separate 32-input keyboard/mouse sample. Deliberate pause/reconnect windows are excluded from steady latency distributions. Percentile ranges are per-client statistics. CPU sampling was enabled only in the three-minute isolation run.
- **Not established:** floor-ten victory, sustained 60 FPS on representative physical devices, multiple real geographical/client networks, mobile-radio/congested-link behavior, 100-player production capacity, long-term availability, or private authority CPU/storage headroom. The 180-second host CPU profile is retained for investigation, but it cannot measure server or GPU capacity.

The next useful checks are to correlate the timestamped slow acknowledgements with authority/persistence telemetry, reproduce frame-time tails on physical devices, and run the victory path with clients on separate real networks. Do not replace those missing measurements with local synthetic benchmark results.

## Reproduction

Run the workloads sequentially to avoid competing renderers contaminating the samples. The full initial gate must pass; each browser command also enforces its own immediate gate.

```sh
node scripts/verify-production-version.js https://neonyke.davidkozdra.workers.dev /tmp/neonyke-production-v49-version-gate.json
node scripts/profile-browser-startup.js https://neonyke.davidkozdra.workers.dev /tmp/neonyke-production-v49-startup.json --require-workspace-version --check-credits
node scripts/profile-browser-multiplayer-input.js https://neonyke.davidkozdra.workers.dev /tmp/neonyke-production-v49-input.json --require-workspace-version
node scripts/soak-browser-multiplayer.js https://neonyke.davidkozdra.workers.dev --network-profile --render-clients=1 --require-workspace-version
node scripts/soak-browser-multiplayer.js https://neonyke.davidkozdra.workers.dev --network-profile --render-clients=1 --complete-run --seconds=600 --require-workspace-version
node scripts/soak-browser-multiplayer.js https://neonyke.davidkozdra.workers.dev --network-profile --seconds=90 --require-workspace-version
node scripts/profile-production-http.js https://neonyke.davidkozdra.workers.dev /tmp/neonyke-production-v49-http.json --require-workspace-version
node scripts/verify-production-version.js https://neonyke.davidkozdra.workers.dev /tmp/neonyke-production-v49-version-gate-after.json
```

The [retained machine-readable evidence](performance/production-v49-2026-12-13.json) includes both complete asset gates, per-client timing distributions and slow samples, functional gates, startup/credits checks, HTTP samples, and the CPU summary. Full raw traces and profiles use `/tmp/neonyke-production-v49-*`. Production content and configuration were not changed by this retest.
