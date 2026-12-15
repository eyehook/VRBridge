# VRBridge handoff

December 15, 2026 · `codex/shared-position-expressions` · `0.3.18`

## Changes in this push

- Added shared transform clips, reusable clip assets that bind to named joints in existing groups, and assembly templates for creating independent rigs.
- Added route-driven clip phases, cadence in meters per cycle, dwell poses, masked layer fades, and viewer-side playback inspection.
- Added the portable three-humanoid example, authoring feedback, and API documentation. The example requires only its saved scene manifest.

## Verification

All 201 tests passed with `node --test`. Coverage includes asset reuse across existing groups, atomic assembly creation, route retiming, cadence and stop poses, saved crossfade triggers, live inspection, and playback after reload. The portable example reopened with 89 managed entities and three playing clips. The viewer evaluated 960 frames from its saved snapshot without server updates.

## Remaining work

Measure playback quality and performance on Quest 3. Foot locking and inverse kinematics are deferred. Complete the outstanding [headset qualification](benchmarks/shared-position.md) and [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
