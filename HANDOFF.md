# VRBridge handoff

December 15, 2026 · `codex/shared-position-expressions` · `0.3.11`

## Changes in this push

- Navigation queries and saved bindings accept `smoothPath:true`. The router skips grid waypoints when shortcuts pass the footprint and support checks. It reserves part of its shortcut budget for the finish so an early detour cannot consume every check.
- `scene.setLocomotion` accepts an optional world XYZ `spawn` for the next immersive session. It overrides the terrain spawn. Setting only `spawn` to null restores the default spawn and preserves the walking and turning settings.
- The local laser chase scene uses smoothing, a walkable bridge offset from spawn, and laser hits on the deck, ramps and ground. The scene data is Git-ignored and stays local.

## Verification

All 198 tests passed with `node --test`. Coverage includes direct shortcuts, obstacle detours, vertical steps, the final-stretch budget regression, and spawn validation and persistence across restart. Local API queries verified navigation over and under the bridge. A simulated controller hit the deck, both ramps and the ground underneath. Host smoothing measurements are recorded in [the navigation benchmark](benchmarks/navigation-release.md#optional-path-smoothing).

## Remaining work

Verify the optional spawn and bridge walking on Quest. Complete [headset qualification](benchmarks/shared-position.md) and the [navigation release checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
