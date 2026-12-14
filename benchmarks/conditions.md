# Conditional action timing

Run `node benchmarks/conditions.js`. On December 14, 2026, an Apple M2 running Node v24.22.3 evaluated 32 controller triggers per simulated press. Each selected path adds one to the same state key. After 1,000 warmup presses the benchmark timed 10,000 calls to the viewer's behavior evaluator, including dispatch and outcome recording.

| Work per trigger | Median ms per press | p95 ms per press |
| --- | ---: | ---: |
| State action alone | 0.0060 | 0.0079 |
| One numeric comparison and branch | 0.0083 | 0.0112 |
| Four nested branches, 64 condition nodes, maximum depth eight | 0.0385 | 0.0492 |

These timings exclude rendering, transport and authoring validation. Quest browser measurements of frame times, missed frames, allocation pressure and input latency remain open.
