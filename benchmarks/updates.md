# Frame update timing

Run `node benchmarks/updates.js`. On December 14, 2026, an Apple M2 running Node v24.22.3 evaluated 10,000 frames after 1,000 warmup frames using a simulated 90 Hz clock. Each enabled trigger adds its delta to the same state key. The nested case wraps that action in four positive-delta tests. The benchmark checks the resulting sum.

| Work per frame | Median ms | p95 ms |
| --- | ---: | ---: |
| 64 disabled triggers | 0.0005 | 0.0011 |
| 1 active trigger | 0.0005 | 0.0011 |
| 64 active triggers | 0.0108 | 0.0137 |
| 64 active triggers with nested conditions | 0.0232 | 0.0320 |
| 256 active triggers | 0.0445 | 0.0567 |

This measures viewer behavior evaluation alone. Quest browser rendering, missed frames, input latency and sustained allocation pressure with visible scene changes remain unmeasured.
