# Rigid-body CPU measurements

Run `node benchmarks/physics.mjs ../QuestLab` with a local QuestLab checkout or omit the argument to skip the baseline. Apple M2, Node 24.24.0, December 18, 2026. One run of 600 synchronous updates per phase. Rendering, server traffic and XR were excluded.

| Workload | Median ms | p95 ms | JS heap change, bytes |
|---|---:|---:|---:|
| VRBridge falling stacks | 0.031 | 0.506 | 628,280 |
| QuestLab falling stacks | 0.043 | 0.358 | 7,036,488 |
| Moving platform and CCD projectile | 0.043 | 0.073 | −1,732,664 |
| Remove and restore three bodies | 0.185 | 0.273 | 4,737,576 |

Both stacks use ten columns of ten 2 kg bricks, gravity 9.81 m/s², CCD and 60 Hz stepping. All 100 slept by the end. VRBridge includes pose synchronization and draining collision events. The first 101 bodies took 2.92 ms to create. The next phase retains those stacks and adds a sinusoidal platform, a loose box and a 100 m/s projectile. The final phase repeatedly reconciles the last three bodies. Heap differences include garbage collection and exclude native and WASM memory. These samples cannot establish retained memory or headset throughput.

## Outstanding Quest 3 checks

Repeat under identical refresh rate, viewpoint and panel visibility in both viewers. Record browser and headset versions, load time, frame interval distributions and estimated misses with diagnostics.profile. Record physics.stats step and event costs, sleeping counts, dropped steps and repeated assembly spawn and retirement costs. Check browser memory before and after sustained runs, moving-platform contact, fast impacts and stereo alignment. Verify collision actions continue with USB disconnected after loading. GPU timing remains unavailable in the Node workload.
