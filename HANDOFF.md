# VRBridge handoff

December 21, 2026 · `main` · `0.3.58`

## Changes

Git now ignores the root `assets/` directory. Removed the gunshot audio file from Git tracking while keeping the local copy. Existing and future source assets in this directory stay local.

## Verification

Verified Git ignores both the local gunshot WAV and robot GLB, both files exist on disk, and no files under `assets/` remain tracked. `git diff --check` passed. Runtime tests were not rerun for this repository housekeeping change.

## Remaining work

Run the animation benchmark matrix on Quest 3, including visual checks, GPU timings where available, missed frames and memory across repeated spawn cycles.


Compare both filters on Quest at zero and positive softness with matching animation and refresh settings. Inspect cube face seams in motion. Run the [baked shadow headset checks](benchmarks/baked-shadows.md#outstanding-checks). Check stereo overlay placement, headset filter cost and offline lock behavior. Point-light baking and same-light hybrid shadows remain outside v1.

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
