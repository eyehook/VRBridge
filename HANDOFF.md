# VRBridge handoff

December 15, 2026 · `codex/shared-position-expressions` · `0.3.21`

## Changes in this push

- Added baked and in-place transform animation modes to GLB export. Static export remains the default.
- Added server-side GLB import for rigid mesh hierarchies, materials, embedded textures, and reusable transform clips. The scene saves native assets and definitions.
- Updated the API reference and added round-trip coverage for animated and textured assets.

## Verification

All 201 tests passed with `node --test`. The round-trip tests verified native asset reuse, embedded texture conversion, and playback after removing the source GLB and restarting the bridge. All three humanoid clips played in a separate round-trip test. The user confirmed the newly imported humanoid scene works. The local scene and exported GLB are Git-ignored.

## Remaining work

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
