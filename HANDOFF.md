# VRBridge handoff

December 19, 2026 · `main` · `0.3.51`

## Changes

This push includes [emissive materials](api/scene.md#emissive-surfaces), textured emission and GLB import/export support from 0.3.50.

Added [dynamic shadows](api/scene.md#dynamic-shadows) for point and directional lights, instanced and individual geometry, captured assemblies, floor and terrain. Viewer-local maps use capped refresh and stationary reuse. Screenshots allocate independent maps. Frame profiles report shadow draws, frequency and CPU submission time.

The Git-ignored local orrery now has 216 objects, 228 placements, 27 animations, 87 casters and 25 receivers. Local edits merged architectural surfaces, simplified celestial and mechanical meshes, removed shadows from small fittings, reversed the gear size progression and removed teeth and railings. Its moving Sun uses medium quality, 20 m coverage and a 15 Hz cap. The luminous globe does not cast. All edits used validated API batches.

## Verification

All 218 tests passed. Reopened the saved orrery and checked the environment, Sun and geometry counts. Verified a desktop PNG capture and [measured the two refresh caps](benchmarks/shadows.md) on Apple M2. Before simplification, Quest 3 recorded about 82–83 FPS at a 90 Hz target with the 15 Hz shadow cap. After merging, 66 deck ray tests passed.

## Remaining work

Measure the simplified orrery from a fixed Quest 3 viewpoint at 90 Hz with shadows off and at 15 and 30 Hz. The viewer stopped responding after exiting VR. Check first-use shader cost, stereo shadows, GPU timings and memory.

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
