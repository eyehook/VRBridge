# VRBridge API milestones

Review baseline · December 13, 2026 · v0.2.72

**Milestones 1 and 2 are complete. M3.01–M3.05 are implemented. Quest 3 measurements remain open.** Each checkbox is a separately reviewable task. Work down the list or pick an ID such as `M2.01`. Check it off when its acceptance criteria are met and record the verification or link the relevant commit beside it. Keep partially completed work open and note what remains.

The five highest-value outcomes from the review are actionable errors (M1.01), accurate live transforms (M1.05), atomic authoring (M2.01), assembly duplication (M2.04) and filtered inspection (M2.05).

Operation names and payloads in open tasks are proposals. [API.md](API.md) describes the current contract.

## 1. API consistency and reliability

Batch A · v0.2.74 · 109 tests passed. Discovery measured 836,766 bytes full, 16,156 summary and 99,191 for scene.create. The summary avoids repeating schema definitions. Full schemas remain self-contained for clients. Startup and status tests used simulated failures and an isolated bridge.

Batch B · v0.2.75 · 111 tests passed. Direct, draft and restored behavior validation agreed on four invalid fixtures. Group IDs and replacement names changed as described in [API migration notes](API.md#operation-conventions-and-migration). On Apple M2 with Node 24.22.3, constructing scene state with 256 manual triggers and one player.stop action each took 0.124 ms median and 0.305 ms p95 over 100 runs after 20 warmups, excluding disk I/O.

Batch C · v0.2.76 · 113 tests passed. [Live transform inspection](API.md#comparing-saved-and-live-placement) covered moving and tracked parents, pivot offsets, playback, pressables, controls and disconnection. On Apple M2 with Node 24.22.3, 10,000 in-process reads across 100 children of one group took 0.0039 ms median and 0.0053 ms p95 after 1,000 warmups. This excludes network latency and headset rendering. Quest 3 frame impact remains unmeasured.

- [x] **M1.01 — Report the exact invalid field.** In [client/operations.js](client/operations.js), preserve the relevant validation error when selecting a `oneOf` branch. With the default 10 m dimension limit, creating a box of width 17 must identify `params.geometry.width` and the limit. Creating one with `walkable: 1` must identify the boolean requirement, just as updating it does. Test unknown types and ambiguous alternatives too.

- [x] **M1.02 — Centralize HTTP error mappings.** An unknown `path.get` ID currently returns HTTP 500 with `PATH_NOT_FOUND`. Return 404 and preserve the error code. Audit [transport](server/transport.js) and [application mappings](server/application.js) together. Test that known client errors have intentional statuses and unexpected failures still return 500.

- [x] **M1.03 — Make discovery selective.** The default `api.describe` response measured 833,038 bytes for 125 operations. Support a compact index, namespace filtering and full detail for one operation. Keep the current no-argument response compatible. Test disconnected discovery and measure response sizes. Evaluate shared schema definitions where they reduce duplication without breaking clients.

- [x] **M1.04 — Expose capacity and usage.** Report effective object, instance, light, behavior, particle, request and batch limits with current usage where applicable. Include configured dimension and scale limits. Test a bridge with overridden limits and show how much capacity a proposed assembly needs.

- [x] **M1.05 — Distinguish authored, evaluated and live transforms.** [Server evaluation](server/scene.js) includes sampled pressable offsets, while [the viewer](client/scene.js) also applies local motion offsets. Add an explicit runtime inspection option with source, availability, sample time and world matrix. Verify a moving parent, animated child, displaced pressable, control-driven track and disconnected viewer. Preserve existing offline reads.

- [x] **M1.06 — Share semantic validation.** Reuse checks across [persistent edits](server/scene.js), [scene loading](server/scene-storage.js), dry runs and future imports. Exercise invalid player paths, dangling action targets, invalid seeks and conflicting control bindings through each entry point. Reject invalid saved relationships explicitly and document migration.

- [x] **M1.07 — Diagnose viewer startup.** The v0.2.72 module fix and import regression test are already complete. Add a page-level startup failure message that works before the main module initializes. Distinguish server reachability, viewer connection, version mismatch, scene readiness, immersive mode and tracking. Simulate a missing module and verify the user gets an actionable message. Report unknown viewer state explicitly.

- [x] **M1.08 — Standardize operation contracts.** Document `id` for resources, `target` for action recipients, `get` for authored state and `inspect` for runtime state. Identify patch versus full replacement semantics in discovery. Standardize group requests on `id` and full behavior replacements on `.replace`. Specify and test trigger inspection and invocation schemas. Document breaking changes.

- [x] **M1.09 — Share action execution.** Route single actions, batches and trigger lists through the same execution logic in [client/behavior.js](client/behavior.js). Preserve single-action errors, ordered partial completion, cooldowns, matched-target context and seeded random streams. Test equivalent outcomes and report the failed index, code and unapplied remainder for batches.

- [x] **M1.10 — Clarify timer scope.** Document how saved `timer.create` and `timer.delete` operations differ from identically named temporary actions. Standardize scope handling across start, stop, inspection and deletion. Test a saved ID and temporary name with the same text through reconnect and reload.

## 2. Efficient scene authoring

Completed December 13, 2026 at v0.2.81. All 121 Node tests passed in isolated fixtures. See [authoring tests](test/authoring.test.js), [transport and restart tests](test/transport.test.js) and the [API guide](API.md#assembly-authoring). The consolidated API replaces the earlier light, parenting, scatter and environment entry points. Compatibility with the former calls was waived.

- [x] **M2.01 — Commit an authoring batch atomically.** `scene.applyBatch` and `scene.validateBatch` share ordered validation and alias resolution. Verified rollback, persistence failure, restart, queued edits, binary placement consolidation and delayed texture loading. The 94-box, seven-group fixture used 101 operations and 20,769 request bytes, exceeding both former defaults. New defaults allow 256 operations and 256 KiB. On Apple M2 with Node 24.22.3, 20 in-process runs after five warmups took 5.61 ms median and 6.06 ms p95, with one disk save and one serialized publication per run. This excludes HTTP, WebSocket delivery and viewer rendering. Temporary action batches retain partial completion.
- [x] **M2.02 — Consolidate entity management.** Standard scene operations now cover lights. Tests exercise invalid patches, eight-light capacity, grouping, filtered reads, viewer rendering and restart.
- [x] **M2.03 — Reparent in one edit.** `parent.set` moves children directly between groups, references and root. [Transform tests](test/operations.test.js) cover tracking loss, inheritance, cycles and animated paths. Multi-child failure preserves the original hierarchy.
- [x] **M2.04 — Clone an object or assembly.** Verified a 3.4 m world offset beneath a scaled group, unique labels, remapped pressables, triggers and animation references, external links, independent edits and capacity rollback. See the [two-floor example](examples/floors.json).
- [x] **M2.05 — Filter scene inspection.** Verified walkable descendants, world pivot positions, field selection, direct children, light and behavior filters and revision-bound pagination. Collections stay compact.
- [x] **M2.06 — Preview dependencies and deletion.** Verified inbound and outbound typed links, stale preview rejection and matching action and definition cleanup after subtree deletion.
- [x] **M2.07 — Add reusable materials.** Verified overrides, texture dependencies, atomic updates, inline detachment, unchanged unrelated objects, format 7 reload and textured GLB export.
- [x] **M2.08 — Unify instance population.** Verified explicit and seeded population replacement, deterministic regeneration, inspection, binary rendering and restart. Generated rows are read-only. Full replacement restarts IDs.
- [x] **M2.09 — Align environment configuration.** Verified selected and full resets, rejection of invalid combined edits, hidden floor appearance, terrain independence, clear and reload.

Quest 3 checks remain open for transaction frame time, missed frames, peak memory, tracked reparenting and disconnected interaction with cloned assemblies.

## 3. Spatial infrastructure and movement

Version 0.2.83 passed 128 isolated tests. See the [verification and remaining hardware checks](benchmarks/spatial.md), [transform order](API.md#transform-ownership-and-frame-order) and [ride example](examples/shared-ride.json).

- [x] **M3.01 — Define transform ownership and ordering.** Map animation, path playback, controls, motion, pressable offsets, rides and walking to the properties they drive. Document additive offsets, incompatible combinations, interruption and resumption. Verify runtime inspection agrees with the final displayed pose.

- [x] **M3.02 — Reuse saved paths for player rides.** Allow `player.followPath` to reference a saved world path as an alternative to inline geometry. Test a vehicle and rider sharing a route, incompatible path spaces, referenced-path deletion and offline playback.

- [x] **M3.03 — Share spatial candidate selection.** Inventory bounds and transform handling in [detection](client/detection.js), [queries](client/spatial-query.js), [motion](client/motion.js), [pressables](client/pressable.js), [walking](client/surfaces.js) and [terrain](client/heightfield.js). Benchmark first. Share cached bounds and indexing where measurements justify it. Verify invalidation after reparenting, animation, visibility changes, geometry replacement and deletion. Keep direct heightfield sampling.

- [x] **M3.04 — Add segment casts and line of sight.** Define world-space inputs, eligible sets, exclusions, first-hit ordering, tie-breaking and unavailable geometry. Reuse the query implementation for live inspection and declarative triggers. Test moving occluders, self-exclusion and disconnected operation.

- [x] **M3.05 — Inspect walking support.** A proposed `player.inspectLocomotion` should report terrain or entity support, resolved foot height, smoothed display height, slope and the last blocked movement reason. Test a high step, steep face, edge, wall, low ceiling and overlapping floors. Distinguish unavailable tracking from unsupported movement.

- [ ] **M3.06 — Measure Quest 3 performance.** Compare terrain alone, the 94-piece building, dense triangle meshes and many moving query volumes. Record hardware, refresh rate, frame times, missed frames, input latency, candidate counts and memory. Repeat with the bridge disconnected. Keep desktop resolver timings separate from immersive results.

## 4. Native scene management

- [ ] **M4.01 — Catalog, save and open named scenes.** Define scene identity, naming, overwrite handling and active-scene selection. Verify opening another scene restores authored startup state and a failed open leaves the current scene available.

- [ ] **M4.02 — Duplicate a complete scene.** Reuse assembly cloning rules where appropriate. Verify hierarchy, behavior ordering, environment, locomotion settings and asset references. Editing or deleting the duplicate must leave the original usable.

- [ ] **M4.03 — Export and import portable native packages.** Include a versioned definition, asset manifest and required resources. Validate dependencies before activation and report missing resources. Round-trip on a clean installation without conversation history, authoring scripts or machine-specific paths. Keep GLB available for static geometry exchange.

- [ ] **M4.04 — Create and restore checkpoints.** Define retention, asset lifetime and recovery behavior. Restore after a destructive edit and a restart. Verify a corrupt checkpoint cannot replace the current scene and temporary viewer state never becomes authored state.

## Boundaries to preserve

- Walkability, collision, visibility and trigger membership remain independently authored. Document how effective visibility affects each runtime system.
- Groups organize assemblies. Instance collections render repeated geometry. Detection volumes can differ from displayed geometry.
- Time-based animation and reactive motion retain distinct semantics. Physical room-scale movement remains independent of artificial walking restrictions.
- The server owns persistent edits. Loaded scenes run locally without the bridge, AI or externally delivered executable logic.
- Keep public names stable where possible. Before adding an operation, check whether an existing property, relationship, query or action can express the capability clearly.

## Completion checks for each task

1. Apply the [architectural review checklist](CONSTITUTION.md#architectural-review-checklist). Identify compatibility and migration implications.
2. Update discovery, [API documentation](API.md) and examples for changed public behavior. Specify persistence, failure and partial-completion semantics.
3. Test with isolated fixtures. Exercise restart, disconnected operation and representative performance where relevant. Record unverified hardware checks explicitly.
4. Follow [project instructions](AGENTS.md) for versioning and handoff. Record the completed task ID and verification so the next session can continue.
