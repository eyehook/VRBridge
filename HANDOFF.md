# VRBridge handoff

December 17, 2026 · `main` · `0.3.39`

## Changes in this push

Shared animation samples across tracks and assembly templates while preserving independent playback. Format 9 stores compressed, content-addressed files in `scene-data/clips/`. Viewer updates include each required sequence once. Removed older scene readers, asset migration and inline animation messages. Copy the entire scene directory when moving a scene.

Converted four bundled examples. The active scene and five archives were also converted locally and remain Git-ignored.

## Verification

All 231 tests passed with `node --test`. Verified server initialization for all ten scenes. The 507-object scene went from 5,290,983 bytes inline to 360,138 bytes of manifest plus 290,661 bytes of animation files. The format 9 benchmark verified a save and reload.

On Quest 3, the 0.3.38 shared viewer recorded 1,347 frames and four estimated misses in 15 seconds at 90 Hz. See [animation measurements](benchmarks/animation-assets.md).

## Remaining work

Repeat the Quest run with the format 9-only build. Measure browser memory and GPU frame times and compare against the prior viewer under matching conditions.

Monitor Quest frame times as the scene grows toward the new object limit. The smoke tracer currently extends 18 meters even when a bullet hits closer to the muzzle.

Verify directional zombie impacts and gunshot playback on Quest 3. Measure cast cost, rendering performance and input-to-display latency with contact-normal bursts.

Verify the floor in both eyes on Quest 3 after a browser refresh and measure [rendering performance](benchmarks/view.md).

Measure simultaneous relocation on Quest 3. Frequent retargeting can cancel long routes before planning completes. The local scene refreshes pursuit within 24 m and lets distant routes finish. Evaluate continued travel while planning a replacement route.

Measure tiled routing on Quest 3 with rendering active. Dense geometry can exhaust the shared column budget. Rebakes still replace the full map. Evaluate selective rebaking and route quality on complex layouts.

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
