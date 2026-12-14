# VRBridge handoff

Last updated December 14, 2026. Branch `main`. Version `0.2.100`.

## Conditional actions

Added trigger conditions and nested `flow.if` actions with typed state comparisons, logical operators, offline execution, validation of both branches, dependency tracking and branch diagnostics. See [API.md](API.md#conditional-actions-and-trigger-conditions) for the contract.

## Verification and remaining work

All 149 tests passed with `node --test`, including restart, offline execution, cloning and deletion. The [Apple M2 benchmark](benchmarks/conditions.md) measured 32 simultaneous triggers. Quest frame times, missed frames, allocation pressure and input latency remain to be measured.
