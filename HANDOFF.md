# VRBridge handoff

December 17, 2026 · `main` · `0.3.37`

## Changes in this push

Raised the default managed-object authoring limit from 128 to 1,024. The launcher still accepts `VRBRIDGE_MAX_OBJECTS` to configure a lower limit. Updated the README.

The local scene also gained a sidearm smoke tracer with 21 irregularly spaced puffs along the first 18 meters of its firing ray. The puffs rise, expand and fade, and spawn jitter was reduced by 25%. This scene edit is saved in the Git-ignored `scene-data/` directory.

## Verification

All 229 tests passed with `node --test`. Verified the default limit directly through the application's limit configuration.

The user reported good performance at the current 507-object scene size and confirmed that the smoke tracer worked. Verified the reduced jitter settings through the bridge API. The full 1,024-object limit has not been measured on Quest.

## Remaining work

Monitor Quest frame times as the scene grows toward the new object limit. The smoke tracer currently extends 18 meters even when a bullet hits closer to the muzzle.

Verify directional zombie impacts and gunshot playback on Quest 3. Measure cast cost, rendering performance and input-to-display latency with contact-normal bursts.

Verify the floor in both eyes on Quest 3 after a browser refresh and measure [rendering performance](benchmarks/view.md).

Measure simultaneous relocation on Quest 3. Frequent retargeting can cancel long routes before planning completes. The local scene refreshes pursuit within 24 m and lets distant routes finish. Evaluate continued travel while planning a replacement route.

Measure tiled routing on Quest 3 with rendering active. Dense geometry can exhaust the shared column budget. Rebakes still replace the full map. Evaluate selective rebaking and route quality on complex layouts.

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
