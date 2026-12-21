# VRBridge handoff

December 20, 2026 · `main` · `0.3.53`

## Changes

Extended [baked directional shadows](api/shadows.md) with automatic projection locks, bake validation, caster opt-out, fitted coverage, atomic multi-light assignment and stale-only rebaking. Admin can preview coverage and caster membership. Added bounded softness and bias controls, usage inspection and preview-first asset cleanup.

The Git-ignored local orrery has all 27 animations restored. Its only light is the moving Sun, with medium dynamic point shadows, 20 m coverage and a 15 Hz cap. The three bronze floor rings no longer cast. All baked maps were removed from the active library after testing. The stationary baked baseline remains in the local `orrery-static-skylight` archive.

## Verification

All 224 tests passed. Tested two-light rollback, stale selection, parent locks, deletion and pruning in isolated scenes. Verified fitted coverage, the Admin overlay and soft edges through the desktop API. A single multi-light bake assigned three RGB directional maps for Earth. The author confirmed the result looked correct on Quest. See [measurements](benchmarks/baked-shadows.md).

## Remaining work

Run the [baked shadow headset checks](benchmarks/baked-shadows.md#outstanding-checks). Check stereo overlay placement, headset filter cost and offline lock behavior. The Sun still uses hard shadows. Dynamic point-light filtering would require API and renderer changes. Point-light baking and same-light hybrid shadows remain outside v1.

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
