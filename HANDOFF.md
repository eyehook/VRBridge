# VRBridge handoff

Last updated December 14, 2026. Branch `main`. Version `0.2.94`.

## Duck gallery

- The [saved gallery](examples/duck-gallery/scene-data/scene.json) runs offline. See [FEEDBACK.md](FEEDBACK.md) for setup, controls, limitations and possible future extensions.
- Controller triggers can filter by the nearest volume on a segment. Matching filters share a query per event phase. Admin entry and session reset evaluate release filters using available poses. Use an unfiltered release for unconditional cleanup.
- Inspect saved links through `scene.summary` and `scene.dependencies`. Use `trigger.inspect` for the latest cast and last successful match. The server validates set membership and cleans up dependent triggers on deletion.
- Cone geometry supports 3–96 radial segments. Older scenes retain the default of 24.

## Verification and remaining work

- All 134 Node tests passed, including offline gallery playback, synthetic releases, tracking loss and loopback transport. Git whitespace checks passed.
- On Apple M2, Node 24.22.3, `node benchmarks/controller-casts.js` measured 0.0045 ms median and 0.0070 ms p95 CPU time per release across five filters and nine volumes.
- The author confirmed satisfactory Quest testing. Numeric Quest frame times and input-to-flash latency remain unrecorded. The brief visual effect still follows the grip during its lifetime.
