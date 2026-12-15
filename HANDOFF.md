# VRBridge handoff

December 15, 2026 · `codex/shared-position-expressions` · `0.3.8`

## Changes in this push

- Ray–plane position expressions accept the controller grip pose. The `entity.setSegment` action stretches a noncollidable root box from a controller grip to a resolved endpoint.
- Navigation queries and bindings accept `destinationFallback: "nearestReachable"`. For an unreachable destination, the planner selects the reachable node with the smallest 3D distance to the requested point. Route results and live inspection report the selected `fallbackDestination`.
- The [API guide](API.md) documents the new fields and action. The local laser chase scene uses them and sends its final visible dot to navigation on trigger release. The local scene is stored in Git-ignored `scene-data/`.

## Verification

All 196 tests passed with `node --test`. Coverage includes simulated controller grip and beam endpoints, fallback routes for blocked and out-of-bounds destinations, and a disconnected region. The local scene was checked through the API, including an out-of-bounds route using the saved binding's fallback mode.

## Remaining work

Complete [headset qualification](benchmarks/shared-position.md) and [navigation performance checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
