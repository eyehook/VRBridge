# VRBridge handoff

December 18, 2026 · `main` · `0.3.46`

## Changes

Removed the obsolete top-level spawning TODO and Recast architecture documents. The API reference and benchmark results retain their existing coverage.

Added the temporary `navigation.reset` action to restore an agent's authored pose and restart its saved navigation request. The local bricks and eight-ball pursuit scenes are archived under `scene-archive/bricks` and `scene-archive/pathfinding-test`. The active local scene is the manually converted zombie district with ten animated Recast agents, headset pursuit, automatic route retries, and fixed-position respawns. The original is preserved under `scene-archive/zombie`. Scene data and archives are Git-ignored.

Added [live collider queries](API.md#live-collider-queries), collider visibility triggers and [saved surface queries](API.md#query-saved-geometry). Detour JS omits wall distance, so the adapter searches connected polygon edges with a 2,048-polygon limit. Ray results expose XZ because the binding returns no polygon corridor. Existing volume queries remain available.

Replaced the custom grid engine with local Recast and Detour 0.44.0. See the [API](API.md#recast-navigation) and the [pursuit example](examples/recast-pursuit.json). The worker builds tiled surfaces from authored geometry and fixed colliders. The viewer runs local queries, crowd motion, off-mesh links, pursuit and moving obstacle carving. Rebuild after static edits. Old grid maps and agent definitions require manual scene conversion.

## Verification

All 209 tests passed with `node --test`, including the new controller reset test, rollback, asset retirement, HTTP restart, profile filtering, live obstacles, offline playback and assembly loading. The eight-ball arena passed saved route checks and offline pursuit and reset. Live Quest inspection confirmed all eight agents resumed headset pursuit following the addition of route retries. The converted zombie scene passed all ten route checks and offline pursuit, route failure and recovery, headshot, defeat, sound dispatch and respawn. The user confirmed the converted scene works on Quest. The brick-drop example passed scene validation. The [integrated benchmark](benchmarks/recast.md) covers 1–64 agents and records the eight-ball run. Headless Chrome completed all three offline Rapier casts and the two-agent pursuit check. See [spatial query measurements](benchmarks/spatial-queries.md).

## Remaining work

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
