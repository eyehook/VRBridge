# VRBridge handoff

December 17, 2026 · `main` · `0.3.28`

## Changes in this push

- Brought shared position expressions, controller casts, navigation improvements, player spawn settings, animation clips, articulated assemblies and animated GLB import and export to main.

- Added group-owned state, volume ownership and typed controller hit routing.
- Added revisioned assembly capture and replacement, viewer-local spawning and retirement, saved budgets and offline waves.
- Preserved live copies across compatible reconnects and added lifecycle diagnostics. See [the API](API.md#viewer-local-spawning-and-retirement) and [phase log](SPAWNING_TODO.md).

## Verification

All 222 tests passed with `node --test` including loopback transport. Tests covered offline waves, reconnects, dependency changes, shared audio and 70 revision changes. The Apple M2 desktop benchmark returned registrations to baseline after every one of 500 measured waves. Post-GC heap rose about 61 kB over the final 250 waves.

## Remaining work

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
