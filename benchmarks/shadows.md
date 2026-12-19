# Dynamic shadows · 0.3.51

## Architecture review

The server validates and commits geometry, light and environment fields through the existing format 9 storage and batch path. Omitted fields retain legacy behavior. Scene queries expose the authored settings without expanding instances. Captured nodes carry their own flags. No private scene identifiers, external scheduler or generated code are required.

The viewer evaluates transforms locally, including after disconnect. Map targets, timing and dirty state are viewer-local and disposable. The renderer shares instanced buffers and one map per light between eyes. The screenshot context renders isolated targets. Use `diagnostics.status` and `diagnostics.sceneLoad` for connection and asset errors, then `diagnostics.profile` for actual work. CPU submission timing cannot establish GPU cost or image correctness.

## Desktop observation · December 19, 2026

Apple M2, Codex in-app browser, fixed default desktop camera beneath the gallery, 354 objects, 396 placements, 27 looping animations. One moving Sun point light, medium resolution, 20 m coverage, 141 caster objects or collections, 163 architectural receivers. The luminous shell was excluded. Each row is a separate 15-second profile after waiting at least 17 seconds. Animation phases differed.

| Cap (Hz) | Updates/s | Frames | Frame interval median / p95 (ms) | CPU frame median / p95 (ms) | Shadow CPU median / p95 (ms) | Total shadow draws |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 15 | 13.1 | 900 | 16.7 / 17.6 | 2.8 / 5.8 | 3.1 / 3.7 | 47,286 |
| 30 | 23.1 | 900 | 16.7 / 17.2 | 2.3 / 5.2 | 2.7 / 3.3 | 80,297 |

The higher cap increased draw volume. These single samples do not establish a CPU speedup. The preview viewpoint is partially obstructed. A separate PNG capture showed shadows on the stone floor.

## Quest 3 qualification

Before scene simplification, the same 354-object workload ran in immersive mode at a 90 Hz target with the 15 Hz cap. Overlapping 15-second profile windows recorded 1,228–1,250 frames (about 82–83 FPS), 13.7–13.9 map updates/s and 46,389–47,571 shadow draws. Median CPU frame time was 6.4–6.7 ms and p95 was 9.7–10.0 ms. Median shadow CPU time was 2.6–2.9 ms and p95 was 4.9–5.2 ms. Viewpoint varied. The prior approximately 85 FPS observation predates shadow support and used an uncontrolled viewpoint. It is not a matched baseline.

At the same gallery viewpoint with a 90 Hz XR session, compare disabled shadows and the two caps above. Confirm `source:"xr"`, `refreshRateHz:90` and 228 instances for the simplified scene (216 objects, 87 casters). Warm up, then collect at least 15 seconds per condition. Record frame count, estimated missed frames, CPU and shadow timings, actual updates and draws, GPU time and memory. Check stereo agreement, moving silhouettes and cached maps after disconnect. Repeat at low quality if refresh frames miss the 11.1 ms budget.
