# VRBridge handoff

December 20, 2026 · `main` · `0.3.52`

## Changes

Implemented [directional shadow baking and external VRSM upload](api/shadows.md), immutable depth and bake records, assignment, saved dependency inspection, live compatibility reporting, texture sharing and independent screenshot sampling. Point lights remain dynamic or unshadowed.

The Git-ignored local orrery is stationary. The Sun retains point illumination without shadows. A directional skylight uses a 1024² baked map with 14 m half-width. The local archives `orrery-animated` and `orrery-static-point` preserve the earlier lighting and motion configurations. Copy all of scene-data when moving the current scene.

## Verification

All 222 tests passed. Exercised preview, creation, baking, assignment, dependency inspection, restart and captures through the API. Repeated baking returned identical IDs. The baked screenshot was byte-identical after restart. With one rotating caster, the 15-second desktop profile recorded 17,139 dynamic shadow draws and zero baked shadow draws. The saved scene has 217 objects, 228 placements and no animation tracks. See the [Apple M2 measurements](benchmarks/baked-shadows.md).

## Remaining work

Run the [baked shadow headset checks](benchmarks/baked-shadows.md#outstanding-checks). The previous moving Sun benchmark requires the animated archive. Point-light baking and same-light hybrid shadows remain outside v1.

Verify detached-part motion, contacts, respawn and renewed pursuit in Quest 3. Measure frame times, missed frames, input latency and native memory during simultaneous collapses, teleports and replanning.

Measure the A-button reset and sustained pursuit on Quest 3. Holding agents leave the crowd and can overlap after settling near the same destination. Measure gameplay frame times in the converted zombie district.

Measure collider casts and simultaneous visibility triggers on Quest 3. The current implementation scans eligible colliders and exits on the first blocker for visibility.

Run the [Quest 3 checks](benchmarks/recast.md#quest-3-release-checks). Profile cold-load stalls, including the 28.94 ms host outlier, native memory over repeated reloads, moving obstacles and crowd traffic with rendering active.

Verify A presses, stereo alignment, offline operation and sustained performance on Quest 3. See [desktop measurements and headset checks](benchmarks/physics.md).

Repeat the Quest run with the format 9-only build. Measure browser memory and GPU frame times and compare against the prior viewer under matching conditions.

Monitor Quest frame times as the scene grows toward the new object limit. The smoke tracer currently extends 18 meters even when a bullet hits closer to the muzzle.

Verify directional zombie impacts and gunshot playback on Quest 3. Measure cast cost, rendering performance and input-to-display latency with contact-normal bursts.

Verify the floor in both eyes on Quest 3 after a browser refresh and measure [rendering performance](benchmarks/view.md).

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) before the planned 0.4.0 release.
