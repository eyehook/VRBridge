# VRBridge handoff

December 19, 2026 · `main` · `0.3.48`

## Changes

Reorganized [API.md](API.md) into an agent entry point and 14 capability guides. Updated repository links and relocated the physics documentation test to its guide. The operation schemas remain discoverable through `api.describe`.

The preceding 0.3.47 batch added the [Teleportable interface](INTERFACES.md), saved `entity.capabilities` discovery and the [entity.teleport action](api/triggers.md#teleporting-entities). Ordinary entities use a temporary pivot override. Dynamic bodies clear velocity. Navigation agents keep their heading and replan active requests. Stopped agents stay idle. Retained `navigation.reset` for restoring authored position, yaw and pursuit.

The Git-ignored local zombie district now uses `entity.teleport` followed by `navigation.start` for all ten respawns. Spawn coordinates are literal and must be updated separately if the starting positions change. Scene data and archives remain local.

## Verification

For the documentation batch, all 213 tests passed with `node --test`. Checked 221 local Markdown links and confirmed that all 107 original fenced examples are present in the guides.

For the preceding batch, all 213 tests passed with `node --test`, including offline pursuit, stopped agents, invalid destinations, dynamic pivot placement, saved trigger validation, HTTP discovery and restart. The [mixed teleport measurement](INTERFACES.md#cost-and-verification) recorded 0.320 ms median and 0.612 ms p95 for 12 actions on Apple M2. Validated all ten local spawn points against the navigation surface and verified all ten saved triggers after the atomic update. No viewer was connected during that edit.

## Remaining work

Verify zombie defeat, respawn and renewed pursuit in the updated scene. Measure Quest 3 frame times, missed frames and input latency during simultaneous teleports and replanning.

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
