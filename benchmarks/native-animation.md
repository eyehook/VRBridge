# Three.js animation measurements

VRBridge 0.3.57, Apple M2, Node 24.24.0, Three.js 0.180.0, Blender 5.3.1. Headless CPU samples only. Each cell is p95 milliseconds per update for the whole row's workload at that count. One run used 60 warmup frames and 270 measured frames with synthetic 90 Hz time steps. The standalone mechanical rows use the shared pose evaluator. Model rows include the VRBridge player, two active clips with complementary weights, world matrices and skeleton updates.

| Workload | 1 | 10 | 25 | 50 |
| --- | ---: | ---: | ---: | ---: |
| Two-turn rotation | 0.005 | 0.011 | 0.021 | 0.028 |
| Tangent path, constant speed | 0.004 | 0.013 | 0.029 | 0.030 |
| Rigid humanoid, 29 nodes | 0.023 | 0.090 | 0.161 | 0.331 |
| Weighted 64-bone mesh and morph | 0.102 | 0.266 | 0.660 | 1.429 |
| Blender two-bone fixture | 0.007 | 0.035 | 0.056 | 0.092 |

| Model | Parse once, ms | Create and first sample 50, ms | Release 50, ms | Approximate JS heap delta, MB |
| --- | ---: | ---: | ---: | ---: |
| Rigid humanoid | 2.02 | 8.52 | 0.66 | 3.88 |
| Weighted 64-bone fixture | 5.84 | 15.40 | 1.93 | 5.35 |
| Blender fixture | 0.76 | 2.44 | 0.33 | 1.25 |

The 50-rig creation burst took longer than a 90 Hz frame budget of 11.11 ms on this Mac. Measure staggered spawning and prewarming on device. The rig is synthetic. The Blender fixture has two named armature actions and a shape-key animation. Heap deltas are noisy post-GC differences and exclude GPU allocations. Parse timing excludes file reads, server validation and networking. Each GLB was checked by the model importer first. There is no before-and-after speed claim.

## Reproduce

Run from the repository root. The benchmark always generates a 64-bone fixture. Optional arguments are untextured self-contained GLBs with two or more clips. The local rigid export is optional.

```sh
/Applications/Blender.app/Contents/MacOS/Blender --background --factory-startup --python-exit-code 1 --python benchmarks/blender-animation.py -- /tmp/vrbridge-rig.glb
node --expose-gc benchmarks/native-animation.mjs /tmp/vrbridge-rig.glb
```

## Quest 3 qualification outstanding

The Mac had no ADB device during the investigation. No immersive measurements have been collected. Use a fixed refresh rate and camera, matching lighting, recorded triangle, material, bone and texture counts, and identical paths. Capture repeated 30-second windows after warmup. Compare the same rigid workload with the previous build using separate copies of each format's fixture. Include the banked ride, mechanical rotation, 1/10/25/50 rigid and skinned characters, morph on/off, one and two active clips, masked gestures, simultaneous and staggered crossfades, and repeated spawn/despawn cycles. Repeat after disconnect.

Record CPU animation and total frame p50/p95/p99, GPU time where available, missed frames, cold and warm load time, time to first visible pose, spawn and retirement latency, draw calls, browser heap and native memory before and after repeated waves. Check both eyes for deformation, clipping, selection of masked nodes, cast shadows and route stops. Keep unavailable metrics explicitly marked.
