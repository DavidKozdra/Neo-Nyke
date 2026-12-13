# Neo Nyke multiplayer architecture

Status: playable authoritative network run, with remaining 1:1 gaps tracked in [the parity audit](multiplayer-parity-audit.md). Cloudflare rooms support 2–4 players, Co-op/Rival expeditions and Boss Rush, authored campaign enemy/boss behavior, inventory/shop/forge transactions, floor progression, down/revive, Rival PvP/respawn, shared XP/levels, reliable transitions, background-tab heartbeats, and reconnect recovery. Remaining combat variants, character/item synergies, account-level progression and complete-run browser verification prevent a claim of full campaign parity. Production deployment, Electron and Steamworks are outside the current local verification.

## Required layering

```text
Rendering / UI / device input
             │ input commands + presentation events
Shared GameSimulation + serializable GameState
             │ protocol v1 messages
Session / authority
             │ generic identity + delivery intent
NetworkTransport
     ┌───────┼──────────────┬──────────────────────────┐
 Offline  LocalLoopback  CloudflareWebSocket       Steam (later)
```

The simulation and protocol layers may not import DOM, Canvas, Web Audio, Electron, Steamworks, WebSocket, or Worker APIs. Transports carry validated protocol envelopes. They never decide combat and never accept client-authored outcomes.

Only authority and transport change by mode:

- Single-player: local browser authority plus `OfflineTransport`.
- Browser multiplayer: Cloudflare Durable Object authority plus WebSockets.
- Initial Steam multiplayer: the same Cloudflare Durable Object authority and WebSocket gameplay transport; Steam adds identity, lobbies, friends, and invitations.
- Optional later Steam networking: `SteamTransport` may be evaluated only after the Cloudflare-backed Steam version works.

## Player-facing mode boundary and feature flag

The main menu shows `CLASSIC RUN` for offline play. Networked play moved off the main menu into the Alt Modes panel, under the `MULTIPLAYER` tab (`data-tab="online"`), whose card opens the same `#multiplayerPanel` page via the unchanged `#multiplayerBtn`. Networking remains disabled by default in production through `js/config/FeatureFlags.js`. Localhost enables the development room controls automatically; opening the panel alone still does not create a session or WebSocket.

The supported local room workflow is:

```text
npm run multiplayer:dev
open http://127.0.0.1:8787 in two browser windows
Multiplayer → choose Co-op or Rival → Create Room / Join Room → Ready
```

To opt into the same development flag on another explicitly trusted development origin, use the browser console:

```js
developer_mode = true;
NeoNyke.features.setDevelopmentFlag('multiplayer', true);
```

Create Room and Join Room are active only when that flag is enabled. Create calls the Worker room route and then connects; Join validates a short code and connects to the same Durable Object. The existing same-device `coop` and `pvp` modes remain labeled Local Play and are not network multiplayer.

Room creation explicitly chooses `public` or `private` visibility and a `shared` or `vote` party-pause rule. Private is the transport/server default for older callers; the current menu presents a public-by-default earth/lock toggle. The pause rule remains an authority-backed toggle in the waiting lobby; changing it broadcasts the new rule and clears ready confirmations before the match can start. Shared pause lets any connected player pause or resume the authority, while vote pause requires a strict majority of currently connected players for either transition. Public waiting rooms are placed in a short-lived KV discovery index and `GET /api/multiplayer/rooms` rechecks each bounded candidate against its room Durable Object before returning joinable results, including the authoritative pause rule. Private rooms never enter that index and remain accessible only by invite code or invite link.

## Foundation modules

- `js/simulation/GameState.js`: versioned JSON-safe authority state, ID-keyed entity maps, and stable monotonic entity ID allocation.
- `js/simulation/RandomService.js`: explicit deterministic streams for floor generation, enemy spawning, loot, shops, combat variance, and boss patterns, including serializable stream state.
- `js/simulation/DeterministicFloorGenerator.js`: a pure seeded floor-layout proof. It is not yet a replacement for the content-rich legacy generator.
- `js/simulation/NetworkCombatSystem.js`: headless campaign combat, authored enemy behavior adapters, death/rewards, room interactions and authoritative entity/event materialization. Enemies attack through their authored moves, without walk-over contact damage.
- `js/simulation/SharedCombatContent.js`: canonical weapon stats and default primary-attack behavior shared by offline play and authority.
- `js/simulation/SharedMoveContent.js`: all 47 authored move IDs/base stats, slots, hero defaults, and alternate kits.
- `js/simulation/SharedEnemyContent.js`: all 13 standard enemies, 7 bosses, special opponents, elite powers, base stats, roles, and boss pattern names.
- `js/simulation/GameSimulation.js`: headless `updateGame(inputs, fixedDelta)` boundary. Systems receive `{state, inputs, fixedDelta, random}` and cannot reach browser globals.
- `js/simulation/FixedTickRunner.js`: initial 20 Hz accumulator shared by browser runtime and headless tests.
- `js/multiplayer/NetworkTransport.js`: platform-neutral lifecycle, identity, message, peer, and delivery-intent contract.
- `js/multiplayer/OfflineTransport.js`: asynchronous same-process delivery with no network dependency.
- `js/multiplayer/OfflineGameSession.js`: creates the local single-player session and its serializable local authority state.
- `js/multiplayer/LocalLoopbackTransport.js`: deterministic latency, jitter, packet-loss, duplicate, and disconnect simulation for local proof tests.
- `js/multiplayer/CloudflareWebSocketTransport.js`: browser HTTP room operations plus a protocol-envelope WebSocket connection to the room authority.
- `js/multiplayer/BrowserMultiplayerSession.js`: UI-facing create/join/ready/input session facade using the shared multiplayer client.
- `js/rendering/NetworkGameView.js`: browser-only presentation adapter and input sampler. It reuses the campaign floor, decoration, enemy, pickup, player, projectile, particle, audio, minimap, HUD, and camera seams while applying prediction/reconciliation and remote interpolation. It never runs in the Durable Object or offline authority.
- `js/protocol/ProtocolV1.js`: runtime message definitions and validation shared by every transport.
- `js/protocol/WireCodec.js`: lossless, independent raw-DEFLATE frames for authority gameplay output, with bounded decoding and plain-JSON control/input traffic. The generated synchronous codec is pinned to the MIT-licensed fflate 0.8.2 source shipped with Three.js; `wire-compression:check` verifies the checked-in output.

These files use a small universal wrapper because Neo Nyke has no bundler: the browser registers APIs under `globalThis.NeoNyke`, while Jest and future Worker tests can `require()` the same sources.

## Current transitional boundary

The browser's legacy `Neo` runtime still owns offline gameplay objects and several functions still read browser input or emit presentation effects directly. Headless `GameSimulation` drives network rooms, shared movement/collision, equipped combat, authored enemy/boss bodies, inventory/progression and run services. Some campaign and authority execution bodies remain separate; the parity audit distinguishes shared policies and tested behavior from remaining extraction and full-run coverage.

Offline runs now create an `OfflineGameSession`, and its serializable authority clock advances on the same 20 Hz fixed steps as the legacy local authority. This preserves the playable game while systems are extracted incrementally. It must not be represented as full campaign extraction yet.

Extraction order is static floor data, player command/movement, collision, enemy AI, projectiles/combat, items/shops/upgrades, floor transitions, bosses, and run completion. Presentation effects, audio, DOM, saving, and leaderboards consume emitted events outside authority.

## Authority pipeline

The common match authority will perform:

```text
receive validated input
→ authenticate sender and ownership
→ order/deduplicate by input sequence
→ select inputs for the next 20 Hz tick
→ updateGame(authoritativeState, inputs, 1/20)
→ emit reliable gameplay events
→ publish 10–20 snapshots per second
```

Authority owns player legality, positions, enemy AI, collisions, attacks, damage, death/revive, projectiles, drops, item ownership, shops/currency, upgrades, floor transitions, bosses, and run completion. Clients own device sampling, local presentation, prediction history, interpolation buffers, audio, visual-only particles, menus, and accessibility settings.

All gameplay entities receive stable IDs. Decorative particles do not. A client sends intent such as movement or attack aim; it never sends damage, currency, pickup success, random outcomes, or floor completion.

Projectile spawn policy is shared through `SharedProjectileSystem`: player difficulty speed, explicit/item-granted homing, Heart of the Ocean echo origins, fractional shard cadence, direct-hit flags and returning-hammer plans. A projectile created during the authority's projectile pass first updates on the next tick; its absolute expiry is anchored to that first eligible step. This also applies to its recursively created item echoes. Shard countdowns preserve fractional remainder and persist with the projectile; older absolute deadlines migrate on use. Campaign pooling resets return/catch/lightning flags on every spawn, so an ordinary recycled shot cannot inherit a hammer's behavior. Colour/status payloads survive secondary spawning. Renderer and input adapters do not decide these outcomes.

Ability activation follows the same boundary. For example, Crimson Smash sends only the equipped move ID and aim direction. The authority validates the slot/cooldown, resolves the AOE at a fixed origin, applies hits, and creates eight rock projectile entities with authoritative positions, velocities, damage, pierce count, and expiry ticks. The reliable `PLAYER_ABILITY_USED` event gives every client the resolved presentation key/origin/radius and initial projectile trajectories; subsequent snapshots reconcile the rock entities. Clients render the shockwave and rock art but never report rock behavior or hits back to the authority.

Friendly projectile status splashes use a shared payload in `SharedProjectileSystem`. Expiry and blocked/enemy impacts complete damage and destructible effects before area statuses. Static sweeps use room walls, closed doors and structure ground footprints, with shared contact points and bounce normals. Ordinary projectile expiry follows its final movement step and precedes collision damage; campaign floating-point lifetime residue is clamped at zero. Authority emits `PLAYER_PROJECTILE_SPLASH` with the actual room/contact/radius/damage/colour, and `NetworkGameView` applies its existing room visibility and event deduplication before rendering the ring and damaging shockwave. This event never asks the client to apply gameplay damage.

The sending client predicts an eligible equipped attack or ability for responsiveness, respecting its last authoritative cooldown/charge state. Accepted `PLAYER_ATTACKED` and `PLAYER_ABILITY_USED` events reconcile that prediction and drive remote presentation. Rejections cancel provisional effects; clients never resolve gameplay hits or damage. Held attacks preview the charge and wait for release before showing a strike.

All 47 authored moves have a headless-safe shared presentation definition (`kind`, campaign colour, impact style, and sound). The authority chooses the definition after validating the equipped slot and includes only the resolved key/kind/style in its event; clients with the matching content hash replay it through the campaign shockwave, particle, player, projectile, world-prop, and structure render passes. Default weapon sweeps, double-swipes, smites, volleys, beams, crosses, AOEs, supports, summons, statuses, shields, warps, and dashes therefore use one accepted event and one presentation vocabulary across every peer.

Long-lived move effects are authority entities rather than client timers. Healing Zone, Fire Circle, Floor Is Lava, Chaos Burst, Holy Turrets, and Lightning Columns synchronize their owner/room, campaign hazard kind, position/radius, pulse schedule, targets, damage/healing, and expiry. The browser maps those records back into `Neo.hazards`, so single-player and multiplayer use the same world-prop art while the server alone applies their mechanics. Server status timers also drive Zoomies/Turtle Power-Up movement, flight/Coward/Potion invulnerability, Hammer Smash stun, fire, poison, bleed, freeze, and the corresponding campaign status visuals.

Friendly Healing Zone now applies healing and contact damage every 20 Hz simulation step through `resolveCampaignHealingZoneStep`, with the caster’s healing multiplier and nearest living teammate selection. Healing feedback accumulates per recipient over 0.24-second windows and flushes at expiry, owner departure or floor transition. The underlying HP, overflow shield and healing-triggered pulse update immediately. Equipment heals, regeneration, purchases, fruit, potion pickups, kill healing, Potion Bath, Lightning Cross, Intense Biscuits and returning-hammer catches now use the campaign healing transaction with their individual scaling/minimum rules. Stored-potion consumption and Heme’s Scarf retain their campaign-specific direct HP transactions. Remaining status/kill healing gaps are tracked in the parity audit.

There is no separate multiplayer world renderer when the campaign renderer is available. `NetworkGameView` hydrates authoritative players, enemies, projectiles, pickups, interactables, hazards, statuses, rooms, and animation clocks into the campaign presentation model, then calls the same `drawWorldViewport` used by single-player. `drawWorldViewport` obtains server-backed player slots while a network view is active; otherwise its single-player behavior is unchanged. The fallback drawing code exists only for headless/minimal test environments without the campaign renderer.

## Transport contract

The current generic contract is:

```js
initialize()
createSession(options)
joinSession(sessionId)
leaveSession()
send(peerId, message, deliveryOptions)
broadcast(message, deliveryOptions)
onMessage(handler)
onPeerConnected(handler)
onPeerDisconnected(handler)
getLocalIdentity()
dispose()
```

Generic identity is `{provider: "guest" | "account" | "steam", id, displayName}`. Common game code does not interpret Steam IDs, native handles, auth tickets, or Cloudflare bindings.

Planned transports:

| Transport | Role |
| --- | --- |
| `OfflineTransport` | Offline single-player through the common session seam. |
| `LocalLoopbackTransport` | One local authority and multiple protocol clients with fault injection. |
| `CloudflareWebSocketTransport` | Browser or Electron renderer client to a room Durable Object. |
| `SteamTransport` | Optional later gameplay transport; not required for the first Steam release. |

## Cloudflare browser multiplayer

```text
Cloudflare Worker
        │ POST/GET room routes + WebSocket upgrade
        ▼
Durable Object selected by room ID
        ├── WebSocket → player 1
        ├── WebSocket → player 2
        ├── WebSocket → player 3
        └── WebSocket → player 4
```

The Worker implements room creation/lookup/socket routing. One Durable Object currently owns membership, ready state, input queues, authoritative `GameState`, 20 Hz simulation ticks, and snapshots. Clients submit normalized input and never positions. Reconnect reservations and run lifecycle transitions are implemented; complete-run verification remains open.

Implemented routes are:

```text
POST /api/multiplayer/rooms
GET  /api/multiplayer/rooms/:code
GET  /api/multiplayer/rooms/:code/socket
```

Lobby hosts can copy a same-origin invite URL in the form `?join=:code`. Opening a valid invite URL brings up the multiplayer flow and joins that authoritative room automatically. Join from Clipboard accepts either that URL or a plain room code; malformed and ambiguous room codes are ignored client-side.

D1 may store match history and leaderboard metadata. Queues may process post-match analytics. R2 may store replays/diagnostics. None of D1, Queues, or R2 may carry live movement or combat.

The room uses the Durable Object WebSocket Hibernation API. Lobby, authority-paused, and empty rooms keep no simulation interval, so the object can be evicted while accepted sockets stay connected; a 20 Hz interval exists only while an unpaused match is running and at least one peer is present. A resume request wakes the room through its socket and restarts the interval after the authority accepts the shared action or vote. Serializable socket attachments plus the persisted authority/runtime checkpoint rebuild peer ownership, input sequencing, reconnect reservations, pause state, and simulation state after a cold wake. Empty rooms receive a cleanup alarm and expire after ten minutes.

The running timer advances fixed deadlines, preserving fractional scheduler lateness across callbacks. Resetting the deadline to `now + 50` on every callback slowed a local browser run by about 5%. Early callbacks now wait for their deadline; ordinary lateness catches up, and long stalls retain the existing three-step catch-up cap while dropping excess whole steps. Resume establishes a fresh deadline without simulating paused time. Behavioral tests execute the actual Worker methods with delayed/early callbacks and pause/resume; the browser soak separately requires 19.8–20.2 authority ticks per second outside intentional interruptions.

Cost controls deliberately separate hot simulation from persistence and delivery. A running room checkpoints periodically every 15 seconds, plus forced checkpoints at lifecycle, floor and explicit durable-choice/acquisition boundaries; unchanged waiting ticks never write. Ordinary attacks, pulses, damage, healing and coin drops do not advance the immediate-save revision. Combat achievement counters still enter the complete periodic checkpoint. The behavioral Worker-timer regression runs real four-player P90/beam combat for 30 seconds, verifies two periodic writes, then verifies an immediate item-acquisition save. Input changes are sent immediately, but unchanged controls use a 250 ms heartbeat and aim-only changes are capped at 10 Hz. Snapshots send entity deltas between periodic full corrections, and each broadcast envelope is serialized once before being fanned out to sockets. These controls reduce billed active duration, incoming WebSocket messages, storage row writes, and per-peer JSON work without lowering the 20 Hz authority tick.

Snapshot builds from v42 send recursive metadata patches for existing players/enemies. `entityPatches` carries changed values, removed keys and nested object/array edits against each recipient's acknowledged baseline; packed transforms remain separate. Complete records still bootstrap entities and death transitions, and full corrections replace the client world. Signatures and room transform packing are reused only within a publication, so an in-place mutation on the next tick cannot be hidden by a persistent cache. The current compatibility identity is v49, adding slow-link cadence recovery and stronger lossless compression to the v48 shared status reactions, spread and hit-ordering rules. `ABILITY_RELEASE` travels through the same reliable ordered action stream as casts, so a sub-tick tap cannot become a full channel when the held-input sample is lost or superseded. Old builds are rejected at admission.

`SharedStatusSystem` owns reaction/spread policy; the campaign and authority supply damage, healing, target enumeration and presentation adapters. Primitive status upkeep, typed combat applications and area applications remain distinct: passive upkeep must not trigger reactions, direct applications retain status-duration/Metao bonuses, and area applications use their separate duration bonus. Ordinary hit procs resolve centrally before death, including AOE and lethal contacts, while fully absorbed hits and native-enemy attacks retain their exclusions. Reaction cooldowns use the shared 20 Hz simulation tick, including tick zero. `STATUS_REACTION` events carry presentation positions for both browsers; direct reaction damage uses its own feedback without ordinary hitstop.

Authority gameplay envelopes use independent binary compression frames when smaller than JSON; WebSockets deliver ArrayBuffers and decode synchronously in message order. Tick events share bounded `GAMEPLAY_EVENTS` envelopes (at most 256 events and below the unchanged 256 KiB protocol byte limit), retaining every event ID, payload and order. Private rejection replies split the public batch. Codec-v2 event tables group equal record schemas, store constant columns once, and encode safe integer differences and numbered IDs losslessly before DEFLATE. Decoding restores every event and independent nested JSON values, with explicit row/column and expanded-byte bounds. Floating-point values retain their exact JSON representation; snapshots keep codec-v1 frames. The client retains 1,024 events and the renderer remembers 2,048 consumed IDs so a crowded continuous-damage tick cannot overflow the former 128-event history or replay retained feedback. No compression history crosses frames, so reconnect and dropped snapshots do not require codec recovery. Client message-type diagnostics are capped at 512 entries. Wire byte metrics measure encoded frames, including compression, rather than estimates from decoded JSON.

Event history and presentation deduplication belong to a match, not a snapshot epoch. A reconnect's `INITIAL_STATE` resets movement baselines while preserving consumed event IDs, preventing retained history from repeating effects or client achievement/tutorial intents. A changed `matchId` clears the old event history and transient presentation state, including combat predictions, cooldown reservations, cached actors, particles and status notifications, before accepting the new run's events.

`npm run multiplayer:verify` and CI include sustained 100-player weapon, beam, overlapping-zone and status-cascade combat traffic/CPU gates, plus separate 30-second four-player link gates at 1 Mbps and 250 kbps for all four workloads. `multiplayer:beams` cycles all eight continuous beam types across 25 rooms, with two charges, forge upgrades and 24 live enemies per room; `multiplayer:beams-link` exercises repeated held casts through natural channel expiry and charge recovery. `multiplayer:zones` and `multiplayer:zones-link` keep 24 live enemies inside four players’ charged fields, reaching eight overlapping zones and checking actual damage and healing events. `multiplayer:statuses` and `multiplayer:statuses-link` combine Fire Staff/Smite attacks, on-hit poison, Procy spread, passive bleed and Dark Drain on 24 enemies, and require actual reactions, spreads and DoT contacts. High health and invulnerability sustain these stress fixtures; the status fixture deliberately gives enemies HP above their max-HP damage basis to survive percentage DoTs. These are not campaign balance settings. The link gates advance the virtual clock at exactly 50 ms per authority tick without draining delivery queues, check update age/gaps/backlog, then verify full state convergence and every public event. The virtual transport only supersedes packets whose transmission has not started; in-flight bytes cannot be recalled. These are repeatable local regression gates; see the audit for current measurements and limits, including the distinction from a deployed Worker/browser soak.

## Determinism, snapshots, and responsiveness

- Authority simulation begins at 20 Hz (`1/20` second); increase toward 30 only after profiling.
- Initial snapshots target 10 Hz and may be tuned within 10–20 Hz.
- Normal play and all four network clients resolve normalized first-person movement through the same camera-relative movement rule before prediction or authority submission.
- Match metadata includes `matchSeed`, `floorSeed`, `generationVersion`, and `contentVersion`.
- Static geometry may be regenerated locally only after compatibility validation. Dynamic outcomes always come from authority.
- Named RNG streams prevent a loot draw from changing floor topology or boss patterns.
- Snapshot acknowledgements drive local prediction reconciliation and a bounded client baseline history safely rebases concurrent deltas.
- Keyboard edges and render-cadence stick samples update local intent immediately; continuous network movement stays capped at 20 Hz, with immediate start/stop/button edges and the existing heartbeat. Prediction interpolates the campaign's fixed movement step instead of recalculating acceleration at each fractional render time. Direction changes retain the travel already displayed.
- Snapshot input acknowledgements represent completed simulation, not receipt. Reconciliation uses clock-adjusted snapshot transit age and bounded local input history; a first-run ping establishes the clock without enabling diagnostics. Pending movement abilities retain their local timeline until an accepted world sample arrives, while rejection, stun, down/revive, room/floor changes and reconnect clear invalid prediction.
- Remote players and enemies render from a 100 ms buffered interpolation window, followed by at most 300 ms of authority-velocity dead reckoning so sparse snapshots do not freeze and jump.
- Floor entry, respawn, spawn, movement-mode change, and corrections beyond the bounded smoothing threshold teleport rather than interpolate.

The implementation target is immediate local input response and low perceived latency, not literal zero latency. During a network run, `F8` enables the opt-in diagnostics overlay. It exposes round-trip time, jitter, correction rate, snapshot rate/size, bandwidth, presentation cost, resyncs, and authority tick. Its export is a bounded privacy-safe JSON trace with an anonymous diagnostic session ID; it excludes room codes, identities, chat, credentials, and raw input.

Normal publication targets 10 Hz. A peer whose oldest unacknowledged view becomes stale degrades independently to 5 Hz and then 2.5 Hz, while other peers remain unaffected. Recovery uses hysteresis and returns through 5 Hz before 10 Hz, preventing one ACK from immediately reflooding the same slow link. Moderate ACK delay can sustain 5 Hz but cannot keep extending the severe 2.5 Hz hold: only another severe sample restarts that 1.2-second hold. Authority gameplay frames now use DEFLATE level 6, preserving the same independent codec versions, JSON values and decode bounds. The CPU and constrained-link gates measure its additional encoding cost and reduced traffic together. Deltas are calculated from that peer's acknowledged baseline, and clients retain enough baseline history to rebase concurrent views without a sequence-gap resync. Current regression gates require under 80 KiB/player/second in the 100-player profiler, under 180 ms packed snapshot-age p95 at 100 ms RTT/1 Mbps, under 300 ms at 160 ms RTT/250 kbps, and bounded snapshot gaps/correction blending with 60 ms jitter, 8% unreliable loss, and duplicate delivery. The four 30-second combat link workloads additionally require at least four updates/second for every peer, snapshot-gap p95 below 350 ms and maximum gap below 750 ms at both 1 Mbps and 250 kbps. Continuous-motion presentation is sampled at 60 fps under both degraded remote cadences and for the local hero between 20 Hz authority/input samples; overlapping correction blends preserve the currently displayed position so a newer snapshot cannot reintroduce a visible step.

The browser capacity proof runs 40 isolated clients across ten four-player Durable Object rooms and requires every session to join, ready, render, receive authority ticks, move, and converge without page errors. Its swarm movement probe drives the browser session/WebSocket seam directly because Chromium intentionally marks most same-process pages hidden and the production input sampler correctly suppresses hidden-tab input. The active-page two-client smoke separately verifies keyboard prediction and presentation. Socket teardown is loss-tolerant: a close event racing the 20 Hz snapshot loop records a dropped stale-recipient delivery instead of aborting the room tick for the remaining players.

`npm run multiplayer:soak -- http://127.0.0.1:8787` runs four isolated Chromium contexts for three minutes against an already running local Worker. Princess, Gelleh, Thorn Knight and Metao join through the menus; bots send ordinary session inputs/actions, fight encounters, select earned upgrades and navigate rooms without authority fixtures. The check requires combat and room progress, frozen ticks during shared pause, and two socket reconnects preserving identity, inventory and the active view. It records frame intervals, snapshot age/gaps, bot work and bounded event history. `NEONYKE_SOAK_SECONDS` controls duration (30–1800 seconds). This complements active-page keyboard tests; it is not a hardware FPS certification or a deployed-service soak.

The soak also reports Chromium's graphics backend, draw cost and animation-callback delay. `--gpu=disabled` is an optional diagnostic launch flag. `--render-clients=1` isolates painting cost: all four network clients still project state and send commands, but only the host paints until the lifecycle check. The default remains four rendered clients; results from the single-renderer mode cannot certify four-renderer performance. Timing histograms retain every observation throughout a long run with bounded storage, 0.1 ms precision up to one second and explicit overflow counts/exact maxima. A percentile in the overflow bucket is reported as `null`.

`--complete-run` attempts natural victory with a default ten-minute timeout. It requires floor-ten victory, four matching results cards, a rematch waiting for every vote, reset/preserved heroes and real keyboard movement after the rematch. Defeat or timeout fails the victory gate. `--seconds` can adjust the timeout without weakening those requirements. Final bot navigation diagnostics record the target, waypoint and movement command so a bot stall can be distinguished from an authority or replication failure.

## Co-op lifecycle and safety

Initial co-op supports 2–4 players. Room location is per player: one player crossing a door never teleports the party. `player.roomId` selects that client's camera/presentation while `floorState.encounters[roomId]` retains the shared authoritative enemies, drops, clear state, and other room outcomes. Every occupied room simulates concurrently; a later visitor receives its current shared state. Discovered room IDs are currently shared on the party minimap. Suggested rules remain configurable: personal gold, shared XP, no friendly fire, no player collision, revive enabled, and an explicit co-op rule for final floor advancement.

Initial admission, deferred floor generation and rematches place all four slots near the start-room center with 52 px spacing and a wall inset. The former 300 px stride put slots three and four at or outside the east door of a 900 px room and could split an idle party on its first simulation tick. Regression coverage checks room membership, bounds and separation before and after neutral ticks.

Initial floor creation and transitions both run `decorateSharedFloorInterior` using the generated layout's seed, floor number and version metadata. Normal descent, multi-floor skips and loop resets retain the authored obstacles, destructibles, decorations and hazards; the former transition path only generated room topology. Regression comparisons check complete room records against canonical floor creation for all three transition kinds.

When a player is downed, their camera follows a living teammate by default. The spectator strip can select any connected player, including another downed player or the local player's fallen body/location, and clicking the dungeon cycles targets. Down, revive, and respawn notices are party-wide even when teammates occupy different rooms. A party wipe or completed expedition opens synchronized run results; Play Again is a rematch-ready vote and recreates the authoritative simulation in the existing room after every connected player agrees.

The pre-game co-op lobby embeds the same authority-routed party chat used during a run, so players can coordinate hero choices and the message history continues into gameplay. Pressing T focuses chat in either context. Messages are sanitized, limited to 180 characters, rate-limited by the authority, and attributed from server-owned player identity rather than client-supplied names. Opening chat during gameplay releases gameplay input and pointer lock until the form closes.

The normal multiplayer screen uses the campaign HUD rather than a separate always-on debug HUD. Escape submits the room's pause intent. In shared mode the authority pauses immediately for every player; in vote mode play continues while the vote banner shows progress, then pauses when the connected-player majority is reached. Resume is governed by the same room rule. While authority-paused, simulation ticks and gameplay commands stop, but WebSocket control, chat, reconnect, and pause-vote messages remain live. `F8` opens the opt-in diagnostics overlay without replacing gameplay presentation.

Upgrade choices never globally pause multiplayer. Treasure chests publish a personal authoritative choice in player state; the receiving player selects with 1–3 while every occupied room continues simulating. Offline single-player retains its current pause behavior.

Reconnect reservations last up to 30 minutes and bind to authenticated session identity, never only to a client-provided player ID. Background tabs defer reconnect attempts until they become visible or regain focus. Authority validates protocol/build/generation/content version, message size/type/rate, sender/room membership, sequence, movement limits, cooldowns, interaction range, item eligibility, and currency transitions. Repeatedly invalid clients are rate-limited and disconnected.

## Electron and Steam boundary

Electron begins only after a Cloudflare browser match completes a full run. The first Electron package must continue using `CloudflareWebSocketTransport`. Its renderer receives a narrow preload API with `contextIsolation: true`, `nodeIntegration: false`, and `sandbox: true`; it never receives `require`, raw IPC, arbitrary filesystem APIs, or the complete Steam native module.

The first Steam milestone adds identity, overlay, lobbies, friends, invitations, join-from-invite handling, and build compatibility. Lobby metadata points invited players to the already-created Cloudflare room. Steam publisher credentials never enter browser or Electron renderer code.

Steam Networking Sockets/SDR is a later alternate transport only. It would change authority to a player host and introduce host migration, cheating, quality, and reconnect risks, so it is outside the initial Steam release path.

## Current milestone and next gate

Milestones A–D now have a playable network-run proof: room creation/joining, selectable Co-op/Rival rules, hero choice, ready state, 2–4 authoritative players, seeded multi-floor encounters, campaign-parity door rules (ordinary combat is escapable while challenge/boss commitments lock), players splitting across persistent rooms, complete input slots, server combat/PvP, shared XP and automatic levels, exactly-once coins and relic claims, authored campaign chest/ladder presentation, party-gated stairs, down/revive or Rival respawn, run results, campaign presentation reuse, prediction/interpolation, and reconnect recovery. Automated tests cover catalog completeness, protocol validation, progression races, floor consensus, fault-injected convergence, PvP, and reconnect identity continuity.

The next gate is content fidelity and operations: port each move's hold/charge/channel rules and each catalog enemy's authored AI script; extract the full legacy relic, shop, forge, structure, hazard, challenge, and boss systems; then load-test CPU, bandwidth, snapshot size, hibernation wake/reconnect, storage cadence, and abuse limits. The current run lifecycle is real, but it must not be represented as complete legacy-campaign parity until those ports land. Electron and Steam remain out of scope until the Cloudflare run survives that gate.
