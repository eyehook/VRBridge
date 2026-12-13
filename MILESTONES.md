# VRBridge API milestones

Review baseline · December 13, 2026 · v0.2.72

**Milestone 1 is complete. Next up is M2.01.** Each checkbox is a separately reviewable task. Work down the list or pick an ID such as `M2.01`. Check it off when its acceptance criteria are met and record the verification or link the relevant commit beside it. Keep partially completed work open and note what remains.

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

- [ ] **M2.01 — Commit an authoring batch atomically.** Extend [batch validation](server/scene-validation.js) with a proposed `scene.applyBatch`. Resolve aliases once, validate the complete draft, persist once and publish one consistent change. Return created IDs by alias. A bad operation or persistence failure must leave the saved scene and viewer unchanged. Test rollback, restart and concurrent edits. Keep temporary `action.executeBatch` semantics separate.

  The three-story building required 94 boxes and seven groups. Use an isolated equivalent fixture to evaluate the current 64-operation and 16 KiB default request limits. Define a bounded way to commit all 101 creates together and measure save count and latency.

  Example proposed request

  ```json
  {
    "operation": "scene.applyBatch",
    "params": {
      "operations": [
        {"operation":"scene.create","as":"step","params":{"type":"box","walkable":true}},
        {"operation":"group.create","params":{"label":"Staircase","children":[{"$ref":"step"}]}}
      ]
    }
  }
  ```

- [ ] **M2.02 — Consolidate entity management.** Lights already share creation, update and deletion code with ordinary entities. Define a canonical scene interface for light creation, property edits and filtered reads. Retain typed light operations as compatible entry points. Test equivalent validation, hierarchy, light limits, saved data and results through both interfaces.

- [ ] **M2.03 — Reparent in one edit.** Support moving children directly between groups, tracked references and the root. Specify world preservation and explicit local transforms. Reuse hierarchy checks for group creation and parenting. Test cycles, unavailable tracking, nonrepresentable transforms and failure halfway through a multi-child request. No intermediate detached state may persist.

- [ ] **M2.04 — Clone an object or assembly.** Duplicate a floor with a 3.4 m world offset. Allocate fresh IDs and unique group labels, share immutable assets and preserve local pivots. Define optional behavior and animation copying, internal reference remapping and external reference handling. Verify that changing the clone leaves the original intact and capacity failure creates nothing.

- [ ] **M2.05 — Filter scene inspection.** Support subtree, recursive, type, name, visibility, material, mesh, walkability, collision and behavior filters. Add field selection and stable pagination while preserving existing `scene.list` defaults. Retrieve only walkable descendants of one building with their IDs, names and positions. Identify the coordinate space and avoid expanding instance rows.

- [ ] **M2.06 — Preview dependencies and deletion.** Show inbound and outbound links for groups, animations, controls, triggers, pressables, volumes, motions and assets. Preview which definitions and individual actions would be removed or rewritten by cascading cleanup. Compare the preview with an actual deletion in an isolated fixture.

- [ ] **M2.07 — Add reusable materials.** Allow optional shared materials alongside inline definitions. Specify override precedence and deletion rules. Change one concrete material across an assembly, verify unrelated materials stay unchanged and test reload, export and texture dependencies.

- [ ] **M2.08 — Unify instance population.** Treat explicit placement and seeded scatter as ways to populate the same collection. Document whether generated rows may be edited and how regeneration affects IDs. Verify existing scatter recipes, seeds, inspection and rendering survive round trips. Defer new grid, radial and path generators until separately needed.

- [ ] **M2.09 — Align environment configuration.** Review floor appearance, floor visibility, terrain and sky together. Provide a consistent overview and reset semantics. Verify hiding the floor retains its appearance, terrain remains independent and `scene.clear` preserves documented settings. Keep existing operations compatible.

## 3. Spatial infrastructure and movement

- [ ] **M3.01 — Define transform ownership and ordering.** Map animation, path playback, controls, motion, pressable offsets, rides and walking to the properties they drive. Document additive offsets, incompatible combinations, interruption and resumption. Verify runtime inspection agrees with the final displayed pose.

- [ ] **M3.02 — Reuse saved paths for player rides.** Allow `player.followPath` to reference a saved world path as an alternative to inline geometry. Test a vehicle and rider sharing a route, incompatible path spaces, referenced-path deletion and offline playback.

- [ ] **M3.03 — Share spatial candidate selection.** Inventory bounds and transform handling in [detection](client/detection.js), [queries](client/spatial-query.js), [motion](client/motion.js), [pressables](client/pressable.js), [walking](client/surfaces.js) and [terrain](client/heightfield.js). Benchmark first. Share cached bounds and indexing where measurements justify it. Verify invalidation after reparenting, animation, visibility changes, geometry replacement and deletion. Keep direct heightfield sampling.

- [ ] **M3.04 — Add segment casts and line of sight.** Define world-space inputs, eligible sets, exclusions, first-hit ordering, tie-breaking and unavailable geometry. Reuse the query implementation for live inspection and declarative triggers. Test moving occluders, self-exclusion and disconnected operation.

- [ ] **M3.05 — Inspect walking support.** A proposed `player.inspectLocomotion` should report terrain or entity support, resolved foot height, smoothed display height, slope and the last blocked movement reason. Test a high step, steep face, edge, wall, low ceiling and overlapping floors. Distinguish unavailable tracking from unsupported movement.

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
