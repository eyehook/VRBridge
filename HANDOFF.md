# VRBridge handoff

December 14, 2026 · `codex/shared-position-expressions` · `0.3.1`

## Changes in this push

Shared world position expressions work in entity placement, navigation, teleports and particle bursts. Controller plane filters capture one hit for all actions. Temporary pivot overrides respect parenting and transform ownership. See the [API guide](API.md#shared-position-expressions) and [point-and-go example](examples/point-and-go.json).

Migrate entity destinations in saved `navigation.goTo` actions from `{"kind":"entity","id":"<ID>"}` to `{"ref":"entityPosition","target":"<ID>"}`. Navigation binding startup destinations retain their existing format.

## Verification

All 192 tests passed with `node --test`, including simulated offline controller input, navigation, reconnects and HTTP transport. The Apple M2 CPU benchmark measured 0.017 ms median and 0.020 ms p95 for 32 placements per simulated tick.

## Remaining work

No Quest was attached. Complete [headset qualification](benchmarks/shared-position.md) before the planned 0.4.0 release. The [navigation performance checks](benchmarks/navigation-release.md#quest-procedure-and-release-gate) also remain open.
