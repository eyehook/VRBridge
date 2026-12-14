# Banked ride measurements for v0.2.89

December 13, 2026. Apple M2, Node 24.22.3. Run `node benchmarks/banked-ride.js`.

The [Hillside circuit](../examples/banked-ride.json) has a closed ten-point spline, seven bank samples, variable speed, one station dwell, a two-piece car, a seat, and two triggers. The benchmark samples one traversal with a synthetic headset and two grip poses. After 1,000 warmup ticks, 10,000 timed viewer ticks took **0.0023 ms median and 0.0035 ms p95**. Timing includes scene evaluation, rig placement and updating tracked parent frames. It excludes setup, device sampling, WebGL rendering, the compositor and network operations.

## Quest verification still needed

Record headset model, browser build, refresh rate and scene contents. Use `diagnostics.profile` for a stationary baseline and repeated full circuits. Record frame-time distribution, missed frames and draw calls. Repeat with representative track geometry. Check headset and controller alignment while leaning and turning, during Admin and tracking interruptions, and after reconnect. Verify an explicit pause survives recovery. Check the two-second station hold, upright release and restart. Assess rider comfort separately during drops, bank transitions and release.
