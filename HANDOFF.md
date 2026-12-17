# VRBridge handoff

December 17, 2026 · `main` · `0.3.29`

## Changes in this push

Oversized navigation bakes now use variable-resolution tiles behind one map ID. Tiles share boundary samples. The planner searches a directed tile graph, then routes inside the chosen corridor and retries across the full graph if needed. Existing bindings and actions work offline without a map switch. See the [API](API.md) for local snap distances and limits.

## Verification

All 225 tests passed with `node --test`, including loopback transport, offline movement, reload, mixed-resolution detours and one-way drops. The [Apple M2 benchmark](benchmarks/navigation-release.md#large-map-comparison-0329) baked 65,353 columns for a mostly open 500 × 500 m map at 0.25 m requested spacing in 3.03 seconds. The route query took 7.2 ms.

## Remaining work

Measure tiled routing on Quest 3 with rendering active. Dense geometry can exhaust the shared column budget. Rebakes still replace the full map. Evaluate selective rebaking and route quality on complex layouts.

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
