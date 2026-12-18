# VRBridge handoff

December 18, 2026 · `main` · `0.3.40`

## Changes in this push

Added saved rigid bodies, colliders, gravity, collision triggers, runtime actions and diagnostics. See [the API](API.md#rigid-body-physics) and [viewer simulation](client/physics.js). Rapier 0.21.0 runs locally at 60 Hz. Dynamic bodies own their transforms. Use kinematic bodies for animated targets.

In the [brick drop example](examples/brick-drop/scene-data/scene.json), press right A in Default mode to drop a 2 kg brick. Up to 31 bricks remain until viewer reload. The active scene and the previous 507-object scene in `scene-archive/zombie` remain Git-ignored.

## Verification

All 236 tests passed with `node --test`. Simulated 31 A presses and verified all bricks settled and survived a compatible reconnect. Verified the archive byte for byte and reloaded it.

## Remaining work

Verify A presses, stereo alignment, offline operation and sustained performance on Quest 3. See [desktop measurements and headset checks](benchmarks/physics.md).

Repeat the Quest run with the format 9-only build. Measure browser memory and GPU frame times and compare against the prior viewer under matching conditions.

Monitor Quest frame times as the scene grows toward the new object limit. The smoke tracer currently extends 18 meters even when a bullet hits closer to the muzzle.

Verify directional zombie impacts and gunshot playback on Quest 3. Measure cast cost, rendering performance and input-to-display latency with contact-normal bursts.

Verify the floor in both eyes on Quest 3 after a browser refresh and measure [rendering performance](benchmarks/view.md).

Measure simultaneous relocation on Quest 3. Frequent retargeting can cancel long routes before planning completes. The local scene refreshes pursuit within 24 m and lets distant routes finish. Evaluate continued travel while planning a replacement route.

Measure tiled routing on Quest 3 with rendering active. Dense geometry can exhaust the shared column budget. Rebakes still replace the full map. Evaluate selective rebaking and route quality on complex layouts.

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
