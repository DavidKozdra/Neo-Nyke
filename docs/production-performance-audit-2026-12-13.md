# Production performance audit — 2026-12-13

Target: https://neonyke.davidkozdra.workers.dev/

This is the retained **v42 baseline**. The subsequent [version-gated production retest](production-performance-retest-2026-12-13.md) verifies v49 against all deployed asset hashes and confirms the credits optimization is live.

The measured production path supports responsive local input and ordinary four-player authority cadence. The clearest initial-loading waste is hidden credits media and service-worker precaching of large artwork. Four software-rendered browsers on this machine substantially slow animation and also inflate application-level round-trip measurements. These results distinguish those costs; they do not establish worldwide latency or production capacity.

## Deployment and measurement scope

- Production reports `1.0.0-campaign-parity-v42`, content `shared-neo-campaign-parity-v30`. The workspace reports compatibility v49 and contains the subsequent V55 work. Public source fingerprints differ for the service worker, multiplayer session, network presentation and environment renderer. Local fixes and local benchmark results cannot be attributed to this deployment.
- All gameplay used private parties created through production menus, real deployed JavaScript and real WebSockets. No authority fixtures, injected damage, teleports, inventory grants or production configuration changes were used. The largest party was four players.
- The machine's HTTP route enters Cloudflare at **MIA (Miami), US**. This identifies the ingress location, not the Durable Object's physical location. All peers share this client machine/network; this is not a geographic or household-network diversity test.
- Chromium reported software Canvas/compositing and SwiftShader. Gameplay used 960 × 720 contexts with service workers blocked to isolate live play. The separate cold-load trace allowed the actual service worker.
- Browser timings are instrumented lab observations, not field percentiles. Intentional pause and socket-reconnect windows are excluded from steady latency distributions and reported separately. Per-client percentiles are not pooled percentiles.

## Completed four-player production run

The corrected harness completed **180 seconds**, passed **all nine gates**, and kept all four sessions running through **four floors**, **21–22 rooms per client**, and **70 enemy defeats**. All four characters had accepted attacks and abilities, with 46–78 seconds of combat exposure each. There were zero browser, protocol or bot errors. The run was recorded at 22:00–22:04 UTC.

One canvas painted while all four clients continued receiving/projecting state and sending normal commands. The host had a JavaScript CPU profile running. The table reports the range of each client's statistic; host-only painting metrics are explicitly labeled.

| Measurement | Median | p95 | p99 / worst observed |
| --- | ---: | ---: | ---: |
| Application round trip, 186 samples/client | 24.4–27.8 ms | 52.8–72.4 ms | p99 181.2–184.4 ms; maximum 189.9 ms |
| Correlated accepted action, 88–289 samples/client | 54.7–72.1 ms | 103.9–173.1 ms | p99 200.1–231.5 ms; maximum 322.9 ms |
| Snapshot acknowledgement of input, 4,586–5,078 samples/client | 83.1–87.7 ms | 149.7–173.2 ms | p99 278.7–315.7 ms; maximum 544.2 ms |
| Snapshot arrival gap, 1,737–1,751 samples/client | 99.3–99.5 ms | 114.0–122.0 ms | p99 221.3–227.3 ms; maximum 425.5 ms |
| Host animation-frame interval, 10,556 samples | 16.7 ms | 16.7 ms | p99 16.8 ms; maximum 116.6 ms |
| Host JavaScript draw call, 10,560 samples | 1.8 ms | 3.1 ms | p99 4.0 ms; maximum 16.9 ms |
| Decoded client-message handler | 0.4–0.5 ms | 1.1–1.2 ms | maximum 3.1 ms |

The authority advanced at **19.992–19.994 Hz** during approximately 176.7 seconds outside intentional interruptions. Every client froze at tick 724 during shared pause. Reconnects recovered in **1,295 ms** and **1,177 ms**, including reconnect policy and baseline recovery. No snapshot resynchronization requests or browser long tasks were recorded.

Median behavior is healthy on this route, but the tails are meaningful: snapshot acknowledgement occasionally exceeded half a second even while overall frame timing remained good. The measurements cannot yet divide those delays between shared network variation, authority work and snapshot scheduling. Do not call the production path uniformly sub-100-ms based on its median.

A second, **90-second** run without CPU sampling also passed all nine gates, reached floor two and observed 31 enemy defeats on the host. Its timestamped slow observations show all four clients acknowledging inputs delayed **397.5–401.7 ms** within approximately **6 ms of each other at 22:05:43.77 UTC**, authority tick 172, on floor one. The floor-advance event arrived around 22:06:41.89 UTC, roughly 58 seconds later. These spikes therefore cannot all be blamed on floor generation. Another group occurred around ticks 544–552. Client-handler maxima stayed below 3.1 ms, no long tasks were recorded, and host frame p95 remained 16.7 ms.

Application round trips in that repeat were 37.8–43.5 ms median and 46.0–62.7 ms p95, with no sampled RTT above 81.9 ms. A one-per-second probe can miss short spikes; these observations do not rule out transient network delay. They narrow the next investigation toward shared input/authority/snapshot timing rather than one player's rendering. Timestamped authority processing and publication telemetry is needed to assign the cause confidently.

The bot elicited 226 `COOLDOWN_OR_INVALID` action rejections; these are separate from accepted-action timings and are not transport errors. Gelleh retained seven unmatched diagnostic correlations at shutdown and ten were cleared across intentional interruptions. Older held-charge replies do not always carry the correlation ID. The human primary-attack test below provides the cleaner complete 32-of-32 confirmation sample.

Per-client WebSocket payload totals were **3.33–3.61 MB received** and **1.27–1.48 MB sent**, including admission and interruption traffic. This is a modest party workload, not a burst-capacity or constrained-bandwidth guarantee.

The 180.34-second host CPU sample attributed 20.25 seconds inclusively to drawing, 11.26 seconds to world-viewport drawing, 6.42 seconds to presentation synchronization and 5.01 seconds to HUD updating. These stacks overlap and must not be added. `cloneSerializable` accounted for 2.33 seconds of self samples. About 56% of samples were idle and 26% unattributed `(program)`; this profile does not measure whole-machine/GPU usage or server CPU. If browser optimization is needed on real devices, presentation/HUD work and cloning are evidence-backed places to profile more closely, rather than presuming WebSocket handlers dominate.

## Real keyboard and mouse response

Two production peers, one painted canvas, 32 keyboard movements and 32 ordinary primary attacks. The player remained alive and the session running; there were no page errors or rejected attacks.

| Measurement | Samples | Median | p95 | Maximum |
| --- | ---: | ---: | ---: | ---: |
| Key event → first observed projected movement | 32 | 27.0 ms | 33.2 ms | 39.2 ms |
| Pointer event → local attack prediction handler completed | 32 | 0.2 ms | 0.4 ms | 1.0 ms |
| Action send → correlated authoritative attack event | 32 | 56.2 ms | 79.6 ms | 143.2 ms |
| Input send → snapshot acknowledging that input | 160 | 86.6 ms | 137.5 ms | 220.4 ms |
| Animation-frame interval | 1,065 | 16.7 ms | 16.8 ms | 33.3 ms |

Movement is sampled through `requestAnimationFrame` from the projected player position, using a 0.5-pixel threshold. Attack prediction measures JavaScript completion, not visible pixels. Neither measures physical input-device latency or display-to-photon latency. Input acknowledgement includes the snapshot cadence, so it must not be described as the delay before the player starts moving. The attack tail is based on only 32 observations and needs a longer human-like sample before treating it as an SLO.

## Rendering isolation and test compatibility

Initial four-canvas and one-canvas runs both encountered a harness compatibility error: Gelleh's held-charge release used `ABILITY_RELEASE`, which the deployed v42 protocol rejects. The exception occurred before the bot transmitted its next movement input. This explains the stationary character; it is not evidence of network loss or an authority movement defect. Both incomplete runs are retained as failed evidence.

The harness now checks the deployed protocol's action enum. Older clients release held charges through the ordinary held-button input; newer clients retain the explicit release action. Progress reporting now includes errors from every client and fails promptly on them. Production code was not modified.

The incomplete runs still supply a useful, qualified rendering comparison:

| Observed metric | Four painted clients | One painted client, four connected/projected |
| --- | ---: | ---: |
| Frame interval median | 50.0 ms | 16.7 ms |
| Frame interval p95 | 83.4 ms | 16.8 ms |
| Active-client action confirmation p95 | 107.8–141.1 ms | 83.5–98.1 ms |
| Application PING/PONG median, per client | 40.2–44.2 ms | 25.0–29.6 ms |
| Snapshot gap p95, per client | 111.2–113.1 ms | 109.2–112.4 ms |
| Authority cadence | approximately 20 Hz | approximately 20 Hz |

Gelleh's two-action sample is excluded from the action comparison. These were separate random campaigns, and the one-canvas run also had CPU sampling enabled; they are not a perfectly controlled identical-scene benchmark. The roughly fivefold frame-p95 difference and nearly unchanged authority/snapshot cadence strongly support client rendering contention on this machine. Application PING/PONG includes client scheduling and authority handling, so its increase must not all be assigned to the Internet route. This does not predict frame rates on a physical GPU or mobile device.

## Initial loading and transfer

The isolated cold Chrome trace measured TTFB **434.7 ms**, FCP **932 ms**, LCP **949 ms**, DOMContentLoaded **1,108 ms**, load **1,400 ms**, and CLS **0.00**. The LCP element was the **boot-screen logo**, so that attractive LCP number does not certify that the game/menu was ready. The trace's render-blocking insight estimated zero FCP/LCP savings; blanket script deferral is not supported by this trace.

A separate fresh-browser/return-visit check measured boot completion directly from the loading overlay's completion class:

| Measurement | Fresh browser | Service-worker-controlled return |
| --- | ---: | ---: |
| Document TTFB | 184.6 ms | 1.4 ms |
| Boot completion / menu ready | 1,009.3 ms | 252.1 ms |
| Page Resource Timing transfer total | 4.68 MB | 0 bytes reported |

The service worker took control at approximately **4.57 seconds** on the fresh visit and had **239 cache entries**. Boot completed before installation, so cache completion is not a four-second menu lock. Zero reported page transfer on the return visit does not mean zero background update/revalidation traffic. This is one cold/warm pair, not a statistical startup SLO; the earlier cold trace's higher TTFB also shows why a single visit is insufficient.

Trace network events recorded approximately **4.77 MB across 204 document-thread requests** and another **6.56 MB across 240 worker-thread requests** during the capture. These are trace encoded-byte counters, not an HTTP bill or a complete cache-size inventory. Page Resource Timing alone misses the worker's background fetches.

| Asset / cause | Observed size | Consequence and targeted change |
| --- | ---: | --- |
| Hidden credits `smudge.jpg` | 2,625,844 decoded bytes; about 2.63 MB transferred | It downloads before credits are opened, despite a 72 × 72 display. Resize/compress it and use the credits panel's existing `data-src` loader. |
| Worker-prefetched itch background artwork | 2,284,919 decoded bytes | Review whether promotional artwork belongs in the critical offline manifest. |
| Worker-prefetched source character photograph | 592,238 decoded bytes | Review whether this full photograph is needed for offline gameplay. |
| Worker-prefetched itch cover | 310,552 decoded bytes | Separate optional promotional assets from essential game resources. |

Do not simply remove offline game assets: preserve the PWA contract and validate cold installation, update and offline startup after any manifest change. The credits change is independently justified by the observed eager download. Code inspection confirms `js/ui/credits.js` already loads `[data-src]` when the panel opens, while the Smudge element in `index.html` uses `src`.

Ten sequential HTTP samples per endpoint all returned 200. Root response-header latency was 46–135 ms (median 79 ms), with a Cloudflare cache hit on the sampled document; multiplayer health was 32–144 ms (median 40 ms). These warm HTTP measurements do not measure action latency, server tick CPU or cold connection establishment.

## What remains unmeasured

The saved Cloudflare login could not refresh and `wrangler whoami` reported not logged in. Consequently this audit has no private server CPU, storage latency, Worker errors or Analytics Engine query data. A stable 20 Hz tick rate does not prove spare server capacity. Obtaining per-tick simulation/serialization/storage durations would separate authority processing from transport and client scheduling.

There is no worldwide latency sample, mobile radio test, congested-link/loss test, long-term availability sample, 100-player production capacity test, natural floor-ten victory certification or physical-GPU frame-time result. Snapshot-age estimates depend on client clock-offset calibration and are deliberately not presented as exact one-way latency.

## Recommended next work

1. Reduce the demonstrated first-visit payload: defer and resize the 2.6 MB credits photo, then review oversized promotional/source images in the critical precache list. Validate the offline contract after changes.
2. Restore access to production telemetry and correlate the captured slow acknowledgements with input receipt, authority ticks, snapshot creation/sending and persistence. Keep measured client rendering time and RTT separate. This is the highest-value next step for the unexplained tails.
3. Verify the intended release build on production. v42 lacks subsequent workspace work; rerun these exact probes after an approved deployment rather than applying local v49/V55 performance expectations to the old deployment.
4. Repeat a bounded private-party test from genuinely different regions and on a physical desktop/mobile GPU. Measure late-game combat and a longer real-input sample before setting worldwide or device-performance promises.

## Reproduction and retained evidence

Run these sequentially so the browser workloads do not contaminate each other's measurements:

```sh
node scripts/profile-production-http.js https://neonyke.davidkozdra.workers.dev /tmp/neonyke-production-http.json
node scripts/soak-browser-multiplayer.js https://neonyke.davidkozdra.workers.dev --network-profile --render-clients=1 --cpu-profile=/tmp/neonyke-production-valid.cpuprofile > /tmp/neonyke-production-valid.json 2> /tmp/neonyke-production-valid-progress.log
node scripts/profile-browser-multiplayer-input.js https://neonyke.davidkozdra.workers.dev /tmp/neonyke-production-input.json
node scripts/profile-browser-startup.js https://neonyke.davidkozdra.workers.dev /tmp/neonyke-production-startup.json
node scripts/soak-browser-multiplayer.js https://neonyke.davidkozdra.workers.dev --network-profile --render-clients=1 --seconds=90 > /tmp/neonyke-production-tail.json 2> /tmp/neonyke-production-tail-progress.log
```

The network probe adds one diagnostic PING per second and opaque action correlation IDs. It measures decoded-message client-handler time, not total decode/render time or authority CPU. Ability results may include intentional charge duration, and older builds do not echo correlation IDs for every charged action; an unresolved diagnostic correlation is not proof of packet loss. WebSocket frame byte counts are payload bytes observed by Playwright, excluding TLS/TCP/IP and WebSocket framing overhead, and include admission and deliberate interruptions.

Raw artifacts are under `/tmp/neonyke-production-*`: cold Chrome trace, HTTP fingerprints, failed four-/one-canvas reports and progress logs, corrected soak report/profile, keyboard/mouse report/screenshot, and startup comparison. Ten focused probe/navigation/histogram tests pass. The earlier whole-game suite is documented separately in [the multiplayer parity audit](multiplayer-parity-audit.md); it was not rerun for these tooling-only additions.

The compact [retained measurement evidence](performance/production-2026-12-13.json) preserves per-client distributions, source fingerprints, startup observations, CPU summaries and timestamped slow observations in the workspace even if `/tmp` is cleared. No production code or deployment was changed during this audit.
