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

## Live character controls

VRBridge 0.3.60, Apple M2, Node 24.24.0, Three.js 0.180.0. The synthetic 64-bone model fixture plays one skin/morph clip. In the controlled condition each instance has two joint offsets, one morph override and three gaze joints following a moving point. The benchmark samples 1,200 headless CPU updates at synthetic 90 Hz after 300 warmup frames per condition. These timings cover model animation evaluation and the live overlay, including the world-matrix work required by gaze. They exclude full skeleton updates, WebGL, XR rendering, networking and audio.

| Instances | Baseline p50 / p95 (ms) | Controlled p50 / p95 (ms) |
| --- | ---: | ---: |
| 1 | 0.008 / 0.008 | 0.013 / 0.014 |
| 16 | 0.121 / 0.134 | 0.181 / 0.190 |

The same `native-animation.mjs` command reproduces the character-control rows with the generated fixture. On Quest 3, measure the full rendered Marlow scene with and without gaze, face and gesture overlays, including sustained headset tracking, tracking loss, frame timing, missed frames, clipping and input-to-visible-response latency. No immersive or GPU measurements are available yet.

## Navigation-driven Marlow locomotion

VRBridge 0.3.61, Apple M2, Node 24.24.0, Three.js 0.180.0. The saved Marlow scene has a 52-joint skinned character, 16-second idle clip, one-second in-place walk clip and four facial morphs. Its navigation surface covers a 24 × 24 m flat floor with 0.2 m cells and nine tiles. The headless scene renderer loaded the saved assets (texture decoding stubbed) and ran at synthetic 90 Hz through a pursuit, change of headset position, hold, point destination, and second walk with gaze active. The agent stopped 1.30 m from its initial target, followed a changed target, and arrived within 0.10 m horizontally of a specified point. The left ankle's evaluated height changed by 0.118 m over two walking cycles. Across 1,790 sampled updates after 30 warmup frames, scene CPU tick time was 0.017 ms median and 0.050 ms p95. This includes navigation planning, crowd updates, animation evaluation and gaze, and excludes drawing, full texture decoding, GPU skinning, immersive frame pacing and networking. Automated tests additionally exercise blending of independent idle channels and pursuit around a divider.

Quest 3 visual validation and rendered frame measurements remain outstanding. Check the gait and ground contact during starts, stops, speed changes, shallow turns, and pursuit while speaking. The baked flat navigation surface in this workload projects feet 0.05 m above the authored floor, consistent with voxel height rounding; there is no runtime foot locking or terrain-adaptive stepping.

## Quest 3 qualification outstanding

The Mac had no ADB device during the investigation. No immersive measurements have been collected. Use a fixed refresh rate and camera, matching lighting, recorded triangle, material, bone and texture counts, and identical paths. Capture repeated 30-second windows after warmup. Compare the same rigid workload with the previous build using separate copies of each format's fixture. Include the banked ride, mechanical rotation, 1/10/25/50 rigid and skinned characters, morph on/off, one and two active clips, masked gestures, simultaneous and staggered crossfades, and repeated spawn/despawn cycles. Repeat after disconnect.

Record CPU animation and total frame p50/p95/p99, GPU time where available, missed frames, cold and warm load time, time to first visible pose, spawn and retirement latency, draw calls, browser heap and native memory before and after repeated waves. Check both eyes for deformation, clipping, selection of masked nodes, cast shadows and route stops. Keep unavailable metrics explicitly marked.
