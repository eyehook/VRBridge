# Particle burst measurements

December 14, 2026 · VRBridge 0.2.97

## Quest gallery

The connected immersive viewer reported current tracking and a loaded scene. The shared point emitter had 64 slots. Its latest event spawned all 12 requested sparks and cumulative skips were zero. A 15-second `diagnostics.profile` window covered 1,350 frames at 90 Hz. Median and p95 frame intervals were 11.119 and 11.597 ms. CPU frame times were 1.5 and 2.2 ms, with zero estimated missed frames. This is a whole-scene observation. It cannot isolate the cost of a single hit.

A separate seven-action preview at the latest contact requested 84 births in one batch. The first five bursts each spawned 12, the sixth spawned four and the seventh spawned zero. `particles.stats` confirmed 64 submitted slots and 20 skipped births. The viewer reported desktop mode by the post-batch sample, so this run verifies saturation behavior only.

A second seven-action preview ran with immersive mode confirmed before and after the batch. The same 64 particles spawned and 20 were skipped. The 90 Hz window grew from 723 to 775 frames over the check. Estimated missed frames stayed at seven, all present before the batch. The final window had a median frame interval of 11.116 ms and p95 of 11.836 ms. CPU frame times were 1.6 and 2.3 ms. These rolling statistics cover the surrounding frames as well as the burst.

Trigger-to-visible latency still needs a synchronized input and display measurement. Action timestamps alone do not measure display latency.

## CPU scheduling

Run `node benchmarks/particle-bursts.js`. Apple M2, Node 24.22.3. Each timed call requests 12 particles and ticks the renderer once with the saved gallery configuration. Each row measures 10,000 calls after 2,000 warmups. Intervals use a synthetic clock. These measurements exclude casts, transport, GPU uploads and drawing.

| Interval | Median ms | p95 ms | Skipped of 120,000 |
| --- | ---: | ---: | ---: |
| 350 ms | 0.002375 | 0.002958 | 0 |
| 1/90 second | 0.000958 | 0.001875 | 87,006 |

The saturated case does less work because it samples only successful births. A world emitter uses an additional 16 CPU bytes per slot to index expiration times, or 1,024 bytes for this emitter. A full buffer is detected at the root. Reusing a scattered free slot takes at most 16 tree levels at the supported capacity limit. Local emitters allocate no index.

## Contact-normal direction

December 17, 2026 · Apple M2, Node 24.24.0. Repeated the 12-particle gallery workload using `node benchmarks/particle-bursts.js` and `node benchmarks/particle-bursts.js --contact-normal`. Each burst and renderer tick was timed on the CPU after 2,000 warmups, with 10,000 measured calls per row.

| Interval | Direction | Median ms | p95 ms | Skipped |
| --- | --- | ---: | ---: | ---: |
| 350 ms | Emitter | 0.0027 | 0.0066 | 0 |
| 350 ms | Contact normal | 0.0050 | 0.0055 | 0 |
| 1/90 second | Emitter | 0.0012 | 0.0030 | 87,006 |
| 1/90 second | Contact normal | 0.0023 | 0.0042 | 87,006 |

These timings exclude cast and rendering costs. The cast uses the existing local intersection and inverse transform to derive a normal for each new nearest hit. The directional burst adds one quaternion per burst and rotates each spawned velocity without adding particle attributes. Measure actual cast workloads, GPU rendering, frame intervals and input-to-display latency on Quest 3 when connected.
