# VRBridge handoff

December 14, 2026 · `codex/shared-position-expressions` · `0.3.2`

## API consolidation

The [migration guide](API.md#operation-conventions-and-migration) covers breaking changes for callers and saved definitions. Positions and anchors use `ref`, spatial and collision sources use `targets`, and `scene.delete` handles group cascades. Pass an `actions` array to `action.execute` and check `result.error` for execution failures. Detach accepts a position expression. Segment casts can supply world points and share endpoint schemas with controller filters and line of sight.

The Duck Gallery and Prism examples use the new forms. Parent relationships and dependency records retain `kind`. The [point-and-go example](examples/point-and-go.json) demonstrates an offline event snapshot shared by placement, navigation and particles.

## Verification

All 194 tests passed with `node --test`. Desktop checks included controller casts, sound, shared positions and a 20 m navigation benchmark at 0.25 m resolution. Duck Gallery, Prism, Hillside and the local scene loaded and returned summaries.

## Remaining work

Complete [headset qualification](benchmarks/shared-position.md) and [navigation performance checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) before the planned 0.4.0 release.
