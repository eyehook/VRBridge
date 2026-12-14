# VRBridge handoff

Last updated December 14, 2026. Branch `main`. Version `0.2.101`.

## Frame updates

Added [update triggers and deltaTime](API.md#frame-updates) for existing state actions and conditions. Updates run locally after timers and before state thresholds. Frame deltas are capped at 0.1 seconds. Timer deltas measure actual seconds since start or the preceding expiration. Added context validation and runtime timing diagnostics.

## Verification and remaining work

All 153 tests passed with `node --test`, including timing, ordering, restart and validation checks. The [Apple M2 benchmark](benchmarks/updates.md) measured 0.0137 ms at p95 for 64 active state updates per frame. Quest frame times, missed frames, allocation pressure and input latency remain to be measured.
