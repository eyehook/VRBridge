# VRBridge handoff

December 19, 2026 · `main` · `0.3.50`

## Changes

Added [emissive materials](api/scene.md#emissive-surfaces), including optional reuse of the base-color texture for emission. The material API, shared bindings, scene renderer, and GLB import/export support emissive color and intensity. Existing materials default to no emission.

The local Outbreak district was archived and replaced with an Earth-centered clockwork orrery in a medieval chamber. The Sun uses textured emission and a moving point light. The eight orbit arms are stacked longest at the bottom, 18 moons have animated satellite drives, and a raised perimeter gallery provides a planet-height view and spawn. Corrected coincident balcony trim surfaces live. Converted 396 decorative parts into 37 instanced collections, preserving the 27 animations and walkable/collidable surfaces. Scene definitions and assets remain Git-ignored and local.

## Verification

All 215 tests passed with `node --test`, including emissive material persistence, shared overrides, live renderer changes, and GLB round-tripping. The [desktop shader check](benchmarks/view.md#emissive-materials--0350) confirmed textured emission in complete darkness and measured a 0.4 ms median render-and-pixel-read time with emission on and off on Apple M2.

The live Quest orrery instancing batches both validated and applied successfully. All viewer assets loaded, and the saved scene contains 354 managed objects and 396 instances. In 15-second samples before and after conversion, the frame count increased from 1,039 to 1,273 against a 90 Hz target, CPU median frame time fell from 8.5 to 6.0 ms, and the last-frame draw count fell from 1,102 to 210. Viewpoints were uncontrolled, so these are observed session samples. The user confirmed that the balcony flicker was resolved and performance improved.

## Remaining work

Repeat the orrery performance comparison from a fixed viewpoint and measure Quest GPU frame time and first-use emissive shader compilation. Managed lights currently do not cast shadows.

Verify detached-part motion, contacts, respawn and renewed pursuit in Quest 3. Measure frame times, missed frames, input latency and native memory during simultaneous collapses, teleports and replanning.

Measure the A-button reset and sustained pursuit on Quest 3. Holding agents leave the crowd and can overlap after settling near the same destination. Measure gameplay frame times in the converted zombie district.

Measure collider casts and simultaneous visibility triggers on Quest 3. The current implementation scans eligible colliders and exits on the first blocker for visibility.

Run the [Quest 3 checks](benchmarks/recast.md#quest-3-release-checks). Profile cold-load stalls, including the 28.94 ms host outlier, native memory over repeated reloads, moving obstacles and crowd traffic with rendering active.

Verify A presses, stereo alignment, offline operation and sustained performance on Quest 3. See [desktop measurements and headset checks](benchmarks/physics.md).

Repeat the Quest run with the format 9-only build. Measure browser memory and GPU frame times and compare against the prior viewer under matching conditions.

Monitor Quest frame times as the scene grows toward the new object limit. The smoke tracer currently extends 18 meters even when a bullet hits closer to the muzzle.

Verify directional zombie impacts and gunshot playback on Quest 3. Measure cast cost, rendering performance and input-to-display latency with contact-normal bursts.

Verify the floor in both eyes on Quest 3 after a browser refresh and measure [rendering performance](benchmarks/view.md).

Run the [Quest 3 spawning workload](benchmarks/spawning.md) to qualify endurance, memory, frame performance and input latency before finalizing spawn limits. Phase 5 remains open for hardware qualification.

Measure humanoid playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) before the planned 0.4.0 release.
