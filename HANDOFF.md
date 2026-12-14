# VRBridge handoff

Last updated December 14, 2026. Branch `main`. Version `0.2.97`.

## Particle bursts

- [Particle bursts](API.md#particle-bursts) accept a literal world position or the sampled contact on a cast-filtered controller or motion collision trigger. Saved actions require a world emitter with enough capacity. Runtime bursts reuse expired slots and report skipped births without evicting live particles.
- Inspect `particles.stats.lastBurst` and `trigger.inspect.last.bursts` for positions and counts. The [gallery example](examples/duck-gallery/scene-data/scene.json) includes the positional ping asset and one shared emitter for all ten bindings. The local gallery was migrated separately. The bridge is stopped.

## Verification and remaining work

- All 145 Node test entries passed, including offline gallery restore, collision contacts, simultaneous casts, saturation, validation and loopback diagnostics. Git whitespace checks passed.
- [Measurements](benchmarks/particle-bursts.md) include Apple M2 scheduling and Quest profiling at 90 Hz. An immersive batch requested 84 particles, spawned 64 and skipped 20 with no increase in estimated missed frames during the check.
- Trigger-to-visible latency still needs synchronized input and display measurements.
