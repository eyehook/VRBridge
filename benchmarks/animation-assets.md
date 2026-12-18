# Shared animation assets

December 17, 2026 · VRBridge 0.3.38 · Apple M2 · Node 24.24.0

Run `node --expose-gc benchmarks/animation-assets.js` from the repository root with the current format 9 workload. The benchmark compares packed messages against expanded in-memory data. The inline storage results below were measured before the old reader was removed and are retained for reference. The script copies the manifest and associated storage into a temporary directory, saves once, reopens and compares the tracks, templates and clip definitions. The local walker scene contains 507 objects, 120 tracks, 12 distinct keyframe sequences and three clip definitions.

| Measurement | Inline | Shared |
| --- | ---: | ---: |
| Manifest bytes | 5,290,983 | 360,138 |
| Manifest plus animation files, bytes | 5,290,983 | 650,799 |
| Median storage open, ms | 120.96 | 109.51 |
| Tracks and templates message, bytes | 4,557,299 | 469,895 |
| Median parse, resolve and reconnect signatures, ms | 25.73 | 1.34 |
| Approximate retained JS heap for that message and signatures, bytes | 12,393,648 | 860,848 |

Times are medians of 11 warm filesystem or in-memory trials. These historical storage timings include checks for the retired map format and exclude full server startup. The message benchmark uses saved tracks and templates as a proxy for a viewer snapshot. Heap is one post-GC Node heap delta, excluding the input string, other scene data and graphics resources. Browser startup, peak allocation and Quest heap remain unmeasured.

The 15 gzip files occupy 290,661 bytes in total. Lossless JSON preserves doubles, color strings and optional fields without a second interpolation format. Compiled tracks remain independent of symbolic clips because binding can transform values and source clips can be removed. Different sequences still carry their own timestamps. Consider packed channels if larger workloads show a decode or memory bottleneck.

## Quest 3

With the updated bridge serving the original inline scene through the shared snapshot protocol, `diagnostics.sceneLoad` reported all 507 objects loaded. A 15-second `diagnostics.profile` XR window after startup at 90 Hz recorded 1,347 frames and four estimated misses. Median, p95 and worst intervals were 11.12, 11.93 and 33.66 ms. CPU frame times were 3.8, 4.8 and 28 ms. The last frame had 220 draw calls and 5,068 triangles.

This is one live observation. Estimated misses use rounded callback intervals. No GPU timings or pre-change headset baseline were captured. For a comparison, repeat three 15-second windows on each revision at the same refresh rate, viewpoint and motion, with a fresh page load and warmup. Record browser memory separately.
