# Recast navigation qualification

December 18, 2026 · VRBridge 0.3.43 · Apple M2 arm64 · Node 24.24.0

Run `node benchmarks/recast.js` from the checkout. Run `node benchmarks/recast.js --browser` with Chrome installed in Applications or set CHROME to the executable. Both use an isolated in-memory scene. The browser check starts a loopback server and a temporary browser profile.

## Integrated host run

One pass in the order shown. Each case builds a new 80 × 80 m flat floor at 0.25 m spacing and uses one 0.3 m radius, 1.7 m high profile. The viewer advances 2,700 ticks at simulated 90 Hz. Opposing groups start at X ±15 m and travel at 2 m/s. A kinematic box moves every two seconds during the first half. It carves the surface and triggers replanning. All groups arrived within the 30 simulated seconds in this run.

Times in milliseconds. Bake includes worker creation, validation and in-memory publication. Each surface resource was 4,468 compressed bytes. Load includes local asset fetch, checksum, decompression, building the native mesh and crowd, and applying the snapshot. Query p95 covers 100 warm bridge calls after the first route. Tick includes viewer scene evaluation, physics and navigation. Crowd p95 includes frames without a fixed step. Obstacle p95 covers frames that performed a tile update.

| Agents | Bake | Load | Query p95 | Tick p95 | Tick p99 | Worst tick | Crowd p95 | Obstacle p95 | Peak RSS so far MiB |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 100.89 | 28.57 | 0.068 | 0.038 | 0.130 | 28.94 | 0.003 | 0.482 | 306.8 |
| 8 | 105.55 | 20.01 | 0.024 | 0.034 | 0.064 | 0.475 | 0.014 | 0.165 | 363.6 |
| 32 | 97.00 | 18.93 | 0.020 | 0.116 | 0.153 | 0.458 | 0.082 | 0.078 | 415.7 |
| 64 | 93.75 | 18.66 | 0.013 | 0.223 | 0.254 | 0.526 | 0.167 | 0.093 | 424.8 |

These samples share one Node process. Peak RSS includes the server, workers, both WASM engines, prior cases and JS allocations. Do not use it as headset memory per agent. Order, compilation and collection affect timings. The 28.94 ms worst tick exceeds an entire 90 Hz frame. Trace cold startup separately before setting headset limits. Earlier trials with full separation pressure near the destination stalled some agents near adjacent goals. The runtime now fades separation near arrival. Dense opposing traffic can still deadlock.

The headless Chrome check loads [the example](../examples/recast-pursuit.json) using local application modules, disables fetch after snapshot application and advances 720 ticks at simulated 72 Hz. Both scouts crossed the divider and followed the moving beacon. The run exercises Three.js transforms and browser WASM without a GPU draw, XR session or real network delay. The transport suite separately tests asset transfer and queries across a bridge restart.

## Eight-ball reset and pursuit

VRBridge 0.3.45, Apple M2 arm64, Node 24.24.0. The 20 × 20 m arena contains eight interior obstacles, perimeter walls and eight pursuing agents sharing a nine-tile surface at 0.15 m resolution. Every edge-to-center route succeeded (10.76–13.01 m). With fetch disabled after loading, all agents followed a moved player reference. The 180 simulated 60 Hz ticks took 46.2 ms in total, and the single tick handling a right A press and resetting all eight agents took 0.52 ms. All eight returned to their authored origins, resumed pursuit and reached holding status. Two settled agents overlapped visually because holding agents leave the crowd. The saved scene definition was unchanged by playback. This is one host run without GPU rendering or XR input. Quest 3 reset and sustained pursuit timings remain outstanding.

## Quest 3 release checks

No headset measurements are available. Record headset OS, browser, refresh rate, thermal state and rendering settings. Run the example and crossing cases with matched idle controls, at least three rotated 60-second trials each. Include an offline run, a gate held open and released, repeated map replacement and dense terrain with stacked floors. Measure surface and WASM load time, resident memory, input-to-motion and input-to-display latency, CPU/GPU frames, missed frames and collection pauses. Compare raw p95, p99 and worst intervals against the idle controls. Check both eyes, tracking loss, link landings, held pursuit, reconnect and event counts. Use navigation.stats alongside diagnostics.profile. Investigate sustained memory growth and repeatable missed frames before qualifying the limits.
