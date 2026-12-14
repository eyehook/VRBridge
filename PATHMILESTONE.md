# Group navigation implementation milestones

December 14, 2026 · Milestones 1–6 implemented · Quest qualification pending · VRBridge 0.2.108

[PATHAPI.md](PATHAPI.md) defines the navigation contract. See the [map API](API.md#navigation-maps) for available operations. Each milestone below has an observable exit test. Complete them in order, keeping incomplete operations out of `api.describe`.

## Review and scope

The design fits the [constitution](CONSTITUTION.md#architectural-review-checklist) without an amendment. Bake static geometry once on the server, then let the viewer plan and move without a connection. The first useful deliverable is a saved map that two independent callers can query and get the same answer. Movement comes after that result is trustworthy.

Three existing mechanisms need care.

- [Walking surfaces](API.md#walkable-surfaces) supply useful triangle and terrain rules. The player checks a vertical line. A rover needs clearance across its radius, including between samples.
- The scene revision changes on unrelated edits and restarts. Record it for provenance. Determine freshness from relevant inputs so changing a sound never strands a rover.
- [Frame updates](API.md#frame-updates) already provide a local clock and ordered actions. Run navigation in the viewer's movement phase. Authors should never need a per-frame API call or a state variable per waypoint.

## 1. Establish the geometry contract

**Deliverable** — A shared, renderer-independent geometry sampler with repeatable test scenes.

- Extend the authored geometry snapshot in `server/scene.js` with the static hierarchy, asset identities and transforms needed to reconstruct world triangles. Reuse transform and terrain math. Treat the flat ground independently of decorative floor visibility.
- Classify support, static solids and movable blockers using [map inputs](PATHAPI.md#map-inputs). Include ancestor transforms and visibility. Reject unsupported moving support with the affected IDs.
- Build fixtures from the [stairs and overlapping decks](API.md#stairs-ramp-and-overlapping-decks) example. Add a narrow doorway, low beam, thin wall between samples, tilted mesh, terrain seam and asymmetric ledge. Store expected world heights and allowed crossing directions.

**Exit test** — Sample the same fixtures in Node and the viewer. Verify two distinct heights under the bridge, terrain triangle parity and opposite pass/fail results for two agent widths. A hidden ancestor removes its static geometry. Hiding the grid leaves the ground intact.

### Milestone 1 verification

Run `node --test test/navigation-geometry.test.js` and `node benchmarks/navigation-geometry.js`. The second command serves the viewer modules on loopback and launches headless Chrome with a temporary profile. Set `CHROME` to the executable path outside the default Mac installation.

The [shared sampler](client/navigation-geometry.js) accepts either the authored geometry snapshot or a viewer snapshot, decoded meshes keyed by mesh ID and the selected terrain grid. It reports candidate heights, static horizontal clearance and live blocker IDs. The [fixtures](test/navigation-fixtures.js) check both directions of the ledge using step and drop limits. Heights alone do not certify a standable footprint. Horizontal sweeps test triangle surfaces and box interiors. Full containment inside other closed solids, terrain footprint checks and linked step and ramp trajectories remain for the bake. No saved maps exist yet, so rejection of direct runtime visibility actions against baked support also awaits map integration.

On Apple M2, one 20 × 20 m pass at 0.25 m spacing ran 6,561 height queries and 6,561 horizontal sweeps with a 0.2 m radius and 1.2 m height. Node v24.24.0 took 11.9 ms and headless Chrome took 9.2 ms. Both counted 7,049 candidate heights and 175 blocked segments. These single runs exclude geometry construction. Quest timing, memory, missed frames and input latency remain unmeasured.

## 2. Bake, save and invalidate maps

**Deliverable** — `navigation.bake`, map reads and deletion, portable scene storage and compact summaries.

- Validate finite bounds, positive resolution and body dimensions, profile limits and projected sample count before allocating. Set hard limits on columns, layers, edges and encoded bytes. Report the exceeded limit and suggest a coarser resolution or smaller region.
- In a server worker, collect all eligible support heights per X/Z column, check footprint and overhead clearance, then test directed neighbor crossings. Sweep the upright body along the actual step or ramp trajectory. Reject diagonal corner cutting and unsupported gaps. Label strongly connected regions for diagnostics. Keep the graph private.
- Capture an immutable input snapshot. Hash canonical settings, relevant world geometry, flags, visibility, terrain data, blocker classification and bake format version. Recheck before committing. Stage a versioned, checksummed payload and publish its reference with the scene in one transaction. Retain the prior payload until commit succeeds.
- Integrate with `server/scene-storage.js`, scene snapshots and dependency reporting. Mark affected maps stale in the same transaction as a relevant edit, including newly introduced geometry. Treat batch previews as read-only. Keep expensive bakes outside edit batches in v1.

**Exit test** — Reload a copied scene on a clean installation. Compare map identity and counts. Inject a failed write, a concurrent geometry edit and a corrupt payload. No partial replacement becomes usable. Moving a wall into the region invalidates the map. A material color edit, a runtime blocker move and a restart leave it usable.

### Milestone 2 verification

Run `node --test` for the regression suite. [Map tests](test/navigation-maps.test.js) cover the copied-scene restart, failed publication, invalidation, conflicting edit, corrupted payload, visibility and traversal cases. [Transport tests](test/transport.test.js) exercise discovery, an uploaded mesh, active terrain and a bridge restart. The sampler now indexes dense triangles, tests enclosed bodies using outward winding and checks 16 footprint rim probes. Very small holes between probes and inconsistent mesh winding remain limitations.

Run `node benchmarks/navigation-bake.js` for the host benchmark. One Apple M2 run with Node v24.24.0 covered 20 × 20 m at 0.25 m resolution with a 0.1 m radius, 1.2 m height and 35° slope limit. Measurements include input capture, worker startup, graph construction and encoding. They exclude disk publication.

| Scene | Columns | Layers | Directed edges | Regions | Bytes | Time |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Implicit ground | 6,561 | 6,561 | 51,520 | 1 | 436,667 | 93.7 ms |
| Stairs, ramp and decks | 6,561 | 6,877 | 53,662 | 1 | 477,811 | 749.6 ms |

The limits in [API.md](API.md#navigation-maps) are initial resource guards. Host peak memory, larger scenes and Quest measurements remain open for qualification.

## 3. Prove route queries before movement

**Deliverable** — `navigation.findPath`, bounded connectivity diagnostics and a temporary debug overlay.

- Implement one pure solver shared by server queries and viewer planning. Resolve endpoints independently using the documented snap limit and validated connectors. Use directed A* with world distance cost, straight-line lower bound, stable node ordering and a fixed neighbor order. Use the same validated segments for reported length and traversal. Defer smoothing.
- Bound search work and route output. Distinguish an exhausted work budget from a proven absence of a route. Return requested and resolved points, map generation, length and ordered waypoints. Keep detailed samples and routes out of scene summaries.
- Render the selected route, endpoint connectors, reachable layers and rejected crossings on demand. Limit geometry to the selected region and release it when disabled.

**Exit test** — Compare ordered results in server and disconnected viewer across reloads, including symmetric detours, an isolated island, a one-way drop, vertically aligned decks and a destination across a thin wall. A failed snap cannot silently move to another reachable layer. Verify route length against the reported segments.

### Milestone 3 verification

Run `node --test` for the [route and overlay regression tests](test/navigation-route.test.js) and HTTP integration tests. Run `node benchmarks/navigation-geometry.js` to compare eight ordered results between Node and headless Chrome. Chrome disables further fetches after loading the map. All eight matched, including the symmetric detour, directed drop, isolated deck and thin wall. The Node tests also compare results after storage reload, check gaps, verify summed waypoint lengths, exhaust work and output budgets, and verify overlay disposal.

Run `node benchmarks/navigation-route.js` for a loaded-map solver benchmark. On Apple M2 with Node v24.24.0, the layered 20 × 20 m courtyard at 0.25 m resolution encoded to 478,675 bytes with connector geometry. Verification and router construction took 16.45 ms. After five warmups, 100 solves per request produced the following results. These measurements exclude HTTP, disk reads and overlay creation.

| Route | Waypoints | Length | Median | p95 | Worst |
| --- | ---: | ---: | ---: | ---: | ---: |
| Across courtyard, off-grid endpoints | 88 | 29.201 m | 0.509 ms | 0.843 ms | 1.056 ms |
| Stairs and ramp to upper deck | 40 | 9.164 m | 0.107 ms | 0.258 ms | 2.166 ms |

Version 0.2.104 maps require explicit replacement to supply connector geometry. [API.md](API.md#navigation-route-queries) covers snapping, limits, errors and the debug overlay. Quest latency, frame impact and visual inspection in the headset remain open.

## 4. Bind a group and move it offline

**Deliverable** — Saved binding operations, `navigation.goTo`, `navigation.stop` and `navigation.inspect`.

- Reuse behavior registration, relationship traversal, validation and batch handling. Validate ownership from both directions, including later animation, motion, pressable and parenting edits. Handle cloning, deletion previews, scene clearing and old scenes without maps.
- Load verified maps once per generation. Plan locally in bounded work slices. Identify each request by binding, map generation and request sequence. Discard obsolete results after stop, retarget, edit or reset.
- Apply the navigation pose during transform evaluation in `client/scene.js`. Advance once per full frame before spatial tests. Consume distance across multiple segments, convert foot pose to pivot pose and preserve child animation. Hold the last pose after stop or completion. Never write runtime progress to the authored group.
- Preserve progress through unrelated syncs. On binding replacement reset from the authored pose and expose the reset reason. On map invalidation cancel work and hold position.

**Exit test** — Run the courtyard example offline at 60, 72 and 90 Hz. Compare positions at equal simulated times within 1 mm on a straight route. Test pivot offset, yaw, arrival on the first frame, stop during planning, mid-route retarget, stale results, reconnect and fresh load. Confirm saved transforms remain unchanged.

### Milestone 4 verification

See [group navigation](API.md#group-navigation) and the [movement tests](test/navigation-motion.test.js). Run `node benchmarks/navigation-geometry.js` for the headless Chrome comparison. With fetches disabled after loading, three viewers followed a 4 m route at 0.8 m/s with a 0.2 m arrival radius. At equal simulated times the 60, 72 and 90 Hz runs stayed within 0.001 mm of expected positions and held at 3.8 m. The Node suite checks yaw-local offset, child animation, first-frame arrival, cancellation, retargeting, reconnect, replacement, stale maps, spatial timing and unchanged saved poses.

Run `node benchmarks/navigation-motion.js` for the host benchmark. One Apple M2 run with Node v24.24.0 used eight empty groups, a 20 × 20 m courtyard at 0.25 m resolution, 16 m straight routes, 0.8 m/s speed and 900 simulated 90 Hz frames after the first tick. Bindings shared one map download. Times measure scene ticks in milliseconds, excluding map loading and graphics submission.

| Moving groups | First tick | Subsequent p95 | Subsequent worst |
| ---: | ---: | ---: | ---: |
| 0 | 0.333 | 0.0039 | 0.033 |
| 1 | 1.238 | 0.0080 | 0.223 |
| 8 | 1.799 | 0.0112 | 1.021 |

Planning uses the shared solver with up to eight request slices per frame. A search slice yields after 64 expansions or 512 edge visits. These are work limits, not wall-clock guarantees. Quest frame time, input latency, missed frames and memory measurements remain open.

## 5. Handle blockers and expose transitions

**Deliverable** — Live clearance checks, terminal events and actionable diagnostics.

- Sample nearby movable solids from evaluated transforms once per movement phase. Sweep every proposed segment, including corners crossed in one frame. Exclude the moving assembly. Stop at the last valid pose on obstruction. Report the blocking ID or unavailable sample. Never infer that unavailable space is clear.
- Queue terminal transitions in binding creation order. Dispatch through `client/behavior.js` after timers and before update triggers. Use existing conditions, actions, cooldown and one-shot rules. A handler can request a new route for the next movement phase. No reentrant planning or event replay.
- Add source and nested-action references to `server/relationships.js`. Test destination removal, cloned references, unselected conditional branches and action failures. Show current request, progress, reason and last terminal transition through inspection.

**Exit test** — Close an animated door mid-route, reopen it and retry through a trigger. Verify one blocked event followed by one arrival on the new request. Repeat with an invalidated map, missing target, unreachable route and simultaneous arrivals. No duplicate events on reconnect or for a cancelled request.

### Milestone 5 verification

The [viewer tests](test/navigation-motion.test.js) close a 2 cm door across a 30 m/s route. A group with a 0.3 m radius stops at 1.69 m, reopens the door through a blocked handler and arrives on request 2. The tests also cover shared sampling across corners, unavailable tracking, visibility changes, cancellation, reconnect, map invalidation, failed actions, disconnected routes, simultaneous arrivals, cloning and event order. See [live blockers and navigation events](API.md#live-blockers-and-navigation-events).

Run `node benchmarks/navigation-motion.js` for the Milestone 4 workload with eight animated boxes moving above the routes. On an Apple M2 with Node v24.24.0, eight travelers shared one download. Across 900 simulated 90 Hz frames after startup, scene ticks measured 0.053 ms p95 and 1.162 ms worst with the boxes, versus 0.013 ms p95 and 0.853 ms worst without them. This measures transform sampling and bounds rejection. Dense mesh contact cost, graphics submission, Quest timing and memory remain unmeasured.

## 6. Qualify the first release

**Deliverable** — Public schemas, API examples, automated regression tests and a reproducible performance report.

- Exercise save, restart, transfer, disconnect and reconnect through the real bridge. Compare `api.describe`, validation, saved data and viewer diagnostics. Run the full Node test suite. Publish a minimal courtyard scene and troubleshooting steps.
- Benchmark a 20 × 20 m courtyard at 0.25 m spacing and an 80 × 80 m layered scene at 0.25 and 0.5 m. Compare navigation disabled, one moving agent, eight simultaneous requests and repeated door closures. Record actual layer, edge and triangle counts.
- Record host bake time, peak memory and bytes on disk. On Quest record device, browser, refresh rate, map load cost, memory, route latency, p95 and worst frame time, missed frames and input latency against the same scene with navigation disabled. Measure at least three 60-second runs per case.
- Use the measurements to set public limits and per-frame work budgets. At 90 Hz the entire frame has 11.1 ms. Investigate any repeatable increase in missed frames or input latency before release. Mark Quest qualification pending if hardware is unavailable. No figures above are measured results.

**Exit test** — Archive results, limits and known failure cases with the benchmark. Confirm the [architectural checklist](CONSTITUTION.md#architectural-review-checklist) against the offline demo, public operations, portable scene, compact summaries, reusable fixtures, diagnostics and hardware results.

### Milestone 6 verification

See the [release report and architectural review](benchmarks/navigation-release.md), [demo](API.md#try-the-courtyard) and [portable bridge test](test/transport.test.js). The host run covers all twelve cases three times each, with 60 seconds of simulated movement per case. The report separates host measurements from the outstanding headset runs. Use `api.capacity` to read map, query and viewer work limits. Quest qualification remains pending because ADB reported no attached device.

## Deferred work

Continuous pursuit, automatic replanning, agent avoidance, moving support, elevators, traversal costs and designer-authored links need separate proposals. Keep authored path animation and player locomotion unchanged.
