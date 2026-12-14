# Spatial measurements for v0.2.83

December 13, 2026. Apple M2, Node 24.22.3. Run `node benchmarks/spatial.js`. Each row uses 300 warmups and 1,000 timed calls. Times are median and p95 milliseconds per call. These CPU measurements exclude scene loading, index construction, network, rendering, XR tracking and display latency. The query fixture reads synthetic matrices directly.

| Workload | Before | After | After inspection or query detail |
| --- | --- | --- | --- |
| Flat 64 × 64 heightfield | 0.0010 / 0.0019 | 0.0008 / 0.0017 | 0 mesh candidates |
| 94 spaced boxes | 0.0094 / 0.0251 | 0.0074 / 0.0092 | 1 mesh candidate |
| 8,192-triangle plane | 0.4682 / 0.5153 | 0.0059 / 0.0079 | 1 mesh candidate |
| 94 panels matching the authoring fixture | — | 0.0101 / 0.0115 | 4 candidates, inspection 0.0098 / 0.0134 |
| 256 moving spheres | — | 0.0169 / 0.0204 | 2 overlap tests |
| 256 static spheres, segment cast | — | 0.0086 / 0.0110 | 9 segment tests |
| 1,024 static spheres | 0.0302 / 0.0390 | 0.0298 / 0.0330 | 2 overlap tests |
| 1,024 moving spheres | 0.0498 / 0.0620 | 0.0615 / 0.0724 | 2 overlap tests |

Walking takes a 2 cm step with 1.7 m clearance. Inspection probes the resulting support. The moving workload alternates every center by 10 cm. The 1,024-volume stress case exceeds the public 256-volume limit. Moving queries cost more in this sample, including singular-transform checks on refreshed bounds. Recheck on Quest before adding another dynamic index.

## Candidate selection

- Detection refits a bounds tree for large sets of box targets. Point and small target sets retain direct tests. Queries and sight share volume bounds keyed by definition and evaluated matrix. A replacement or deletion discards old entries. Current tracking is checked on every sample.
- Motion samples enabled colliders and sweeps in relative coordinates. Pressables transform the tracked hand tips into each resting box before contact testing. Both require previous-frame state. Neither uses render visibility as an eligibility filter.
- Walking checks effective visibility and world bounds per input sample. Meshes with at least 256 triangles reuse the detection tree builder over local chunks of 16 triangles. The inverse world transform maps the swept region into that tree. Geometry identity controls reuse across groups and replacements. Exact tests still use world triangles. Terrain height and slope sample the grid directly.

## M3.06 remains open

ADB listed no attached headset. On Quest 3 run terrain alone, the 94-panel building, the dense plane and 256 moving query volumes. Repeat each from the same position and input sequence with the bridge disconnected after load. Record headset and browser versions, refresh rate, 15-second median/p95/worst frame intervals, CPU frame times, estimated missed frames, input latency, candidate counts and peak memory. Use the Admin Debug snapshot for disconnected frame timing. Record viewer processing latency separately from physical input-to-display latency. Use local device profiling for memory. Check tracking loss, return from Admin, ride interruption, sight transitions, walking clearance and seated offsets. No immersive results have been collected.
