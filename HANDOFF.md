# VRBridge handoff

December 17, 2026 · `main` · `0.3.32`

## Changes in this push

The flat floor now scales with draw distance so its edge stays beyond the fog range. Texture tiles remain anchored to the world. The one-meter grid spans up to 1,024 m to bound the line count.

## Verification

All 228 tests passed with `node --test`. The new regression test covers resizing, texture alignment, grid spacing and automatic clipping. With a 100 m draw distance and fog from 75 to 95 m, desktop WebGL showed floor color at 70 m, blended color at 85 m, full fog at 97 m and clipping at 105 m.

## Remaining work

Verify the floor in both eyes on Quest 3 after a browser refresh and measure [rendering performance](benchmarks/view.md).

Measure simultaneous relocation on Quest 3. Frequent retargeting can cancel long routes before planning completes. The local scene refreshes pursuit within 24 m and lets distant routes finish. Evaluate continued travel while planning a replacement route.

Measure tiled routing on Quest 3 with rendering active. Dense geometry can exhaust the shared column budget. Rebakes still replace the full map. Evaluate selective rebaking and route quality on complex layouts.

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
