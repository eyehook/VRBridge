# VRBridge handoff

December 17, 2026 · `main` · `0.3.30`

## Changes in this push

The [navigation.relocate action](API.md#navigation-actions-and-inspection) places a bound group's foot at a world position and cancels travel. It preserves yaw and pivot offset. Later actions in the same batch see the new pose. Placement skips clearance and support checks, so choose a reachable point. Reload restores the authored pose.

## Verification

All 226 tests passed with `node --test`. Coverage includes failed tracking, same-batch references, seeded placement, resumed routing and reload. In the [Apple M2 simulation](benchmarks/navigation-release.md#navigation-relocation-in-0330), ten animated groups respawned together after three seconds and reached a stationary target within 55 simulated seconds. The local game scene remains in ignored `scene-data/`.

## Remaining work

Measure simultaneous relocation on Quest 3. Frequent retargeting can cancel long routes before planning completes. The local scene refreshes pursuit within 24 m and lets distant routes finish. Evaluate continued travel while planning a replacement route.


Measure tiled routing on Quest 3 with rendering active. Dense geometry can exhaust the shared column budget. Rebakes still replace the full map. Evaluate selective rebaking and route quality on complex layouts.

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
