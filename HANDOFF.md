# VRBridge handoff

December 17, 2026 · `main` · `0.3.31`

## Changes in this push

The [environment API](API.md) saves view distance and radial fog together or independently. Null defaults preserve automatic clipping and disable fog. Desktop and XR share the fog shader for geometry, terrain, instances and particles. The sky stays clear.

## Verification

All 227 tests passed with `node --test`. Transport tests cover invalid combinations, clear, restart, snapshot and selective reset. The [Apple M2 WebGL check](benchmarks/view.md) confirmed radial fading. API readback confirmed a 50 m viewing distance and fog from 30 to 45 m in the ignored local scene.

## Remaining work

Verify visibility in both eyes and measure [Quest 3 performance](benchmarks/view.md) with the new settings. The earlier 150–200 m range had little visible geometry from spawn.

Measure simultaneous relocation on Quest 3. Frequent retargeting can cancel long routes before planning completes. The local scene refreshes pursuit within 24 m and lets distant routes finish. Evaluate continued travel while planning a replacement route.

Measure tiled routing on Quest 3 with rendering active. Dense geometry can exhaust the shared column budget. Rebakes still replace the full map. Evaluate selective rebaking and route quality on complex layouts.

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
