# VRBridge handoff

December 19, 2026 · `main` · `0.3.49`

## Changes

Added [releasable physics bodies](api/physics.md#releasable-bodies) and atomic `physics.release` / `physics.restore` actions. Attached bodies follow evaluated animation with disabled collision participation. Release preserves the current world pose and enables simulation. Restore reuses the existing body and returns the part to its hierarchy. Added mode diagnostics and typed relationships for release targets.

The Git-ignored local Outbreak district now has 150 fitted body colliders across its ten zombies and a fixed ground collider. Every defeat releases all 15 parts after walking stops. The existing three-second respawn timer teleports the zombie, restores its parts and health, re-enables hitboxes and resumes navigation. Scene data remains local.

## Verification

All 214 tests passed with `node --test`, including the releasable-body regression covering current pose, casts, gravity, repeated restore, reconnect, fresh startup, and dependency cleanup. Validated and applied one 172-operation scene batch, then read back all 151 physics definitions and all ten pairs of saved triggers. The [headless district workload](benchmarks/physics.md#releasable-body-workload) ran three offline defeat/respawn cycles for all ten zombies, including navigation and real saved timers. Physics step time was 0.543 ms median and 0.895 ms p95 across 360 frames on Apple M2.

## Remaining work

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
