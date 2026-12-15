# Shared position qualification

Run `node benchmarks/shared-position.mjs`. On Apple M2 with Node v24.24.0, 10,000 simulated viewer ticks after 1,000 warmup ticks took 0.017 ms median and 0.019 ms p95 per tick. Each tick injected a left primary press, intersected one target ray with the floor, placed a group at the captured point and moved 31 more groups via chained pivot reads. The clock advanced at 72 Hz. This measures CPU time without WebXR pose acquisition, GPU drawing, navigation or network traffic.

## Remaining Quest checks

1. Load [point and go](../examples/point-and-go.json) on the default floor, record headset model and refresh rate, and wait for the navigation map to load.
2. In Default mode press X aiming at several points inside the map. Verify marker, burst and cube arrival agree. Aim above the horizon and check that a miss leaves the previous destination intact.
3. Disconnect the bridge and repeat. Confirm the interaction continues, including while a route is active. Check tracking loss and reacquisition, then reconnect and inspect the marker and trigger.
4. Compare idle and repeated placement under the same rendering workload. Record median and p95 frame time, missed frames, and press-to-visible latency. Repeat with 32 placements per press. These measurements remain open because no USB headset was attached during desktop verification.
