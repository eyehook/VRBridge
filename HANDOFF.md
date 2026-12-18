# VRBridge handoff

December 17, 2026 · `main` · `0.3.36`

## Changes in this push

Spatial casts now report the outward world-space normal of the hitbox surface when available. Cast and collision triggers can direct particle bursts along the sampled `contactNormal` while retaining the emitter’s configured spread. Includes the public API documentation and directional burst benchmark.

Added `assets/sound/gunshot.wav`, a 0.85-second mono PCM clip suitable for import into any scene. The local scene uses it for the sidearm and emits zombie impact particles along the contact normal with a 60-degree cone half-angle. The saved local scene and imported asset catalog reside in the Git-ignored `scene-data/` directory.

## Verification

All 229 tests passed with `node --test`. Regression coverage includes normals from rotated and nonuniformly scaled hitboxes, directional cast and collision bursts, missing normals and validation. Measured CPU scheduling for the existing gallery workload with and without directional bursts. Results are recorded in [particle burst measurements](benchmarks/particle-bursts.md).

Verified the gunshot WAV format and the saved sidearm and zombie-impact trigger bindings through the bridge API. The bridge was then stopped. Live Quest audio and impact rendering remain unverified.

## Remaining work

Verify directional zombie impacts and gunshot playback on Quest 3. Measure cast cost, rendering performance and input-to-display latency with contact-normal bursts.

Verify the floor in both eyes on Quest 3 after a browser refresh and measure [rendering performance](benchmarks/view.md).

Measure simultaneous relocation on Quest 3. Frequent retargeting can cancel long routes before planning completes. The local scene refreshes pursuit within 24 m and lets distant routes finish. Evaluate continued travel while planning a replacement route.

Measure tiled routing on Quest 3 with rendering active. Dense geometry can exhaust the shared column budget. Rebakes still replace the full map. Evaluate selective rebaking and route quality on complex layouts.

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
