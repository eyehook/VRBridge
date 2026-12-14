# VRBridge handoff

Last updated December 14, 2026. Branch `main`. Version `0.2.108`.

## Group navigation

This push includes [milestones 1–6](PATHMILESTONE.md) of [group navigation](PATHAPI.md). The bridge samples geometry, bakes and saves layered maps, detects stale inputs and answers deterministic route queries. The viewer loads verified maps, displays optional overlays and moves bound groups offline. Live blockers stop travel. Arrival, blockage and unreachable events run after timers and before update triggers.

Start with the [courtyard demo and troubleshooting guide](API.md#try-the-courtyard). Check `api.capacity` for map, query and frame limits. The final milestone reduces allocations for short searches and speeds up axis-aligned box contact checks.

## Verification

All 187 tests passed with `node --test`. The real bridge test covers discovery, validation, restart, transfer to a clean installation, offline arrival and reconnection without replay. Headless Chrome matched eight offline routes and expected movement at 60, 72 and 90 simulated Hz.

The [Apple M2 qualification report](benchmarks/navigation-release.md) archives three 60-second simulations per case across 12 cases, follow-up traces and the [architectural review](CONSTITUTION.md#architectural-review-checklist). The worst door-case tick fell from 14.36 ms to 4.63 ms across the primary runs.

## Remaining work

Quest qualification is pending. ADB listed no attached device. Follow the report's headset procedure to measure load time, memory, route latency, frame timing, missed frames and input latency against disabled controls. Investigate occasional single-agent host ticks above 11.1 ms on the 80 m map at 0.25 m spacing. Traced runs showed garbage collection overlap but did not reproduce the longest spikes.
