# Group navigation qualification

VRBridge 0.2.108 · December 14, 2026 · Apple M2 · Node v24.24.0

**Quest qualification is pending.** ADB listed no device. The host passed the offline and transfer checks. The 80 m fine grid produced occasional host ticks above 11.1 ms. Start with 0.5 m spacing for this layout and verify connectivity before increasing density.

## Reproduce

Run these from the project root with the installed dependencies. The [workload](navigation-release.js) uses disposable scene directories and a separate child process per bake. The Chrome check uses the Mac Chrome executable or the `CHROME` environment variable.

```sh
node --test
node benchmarks/navigation-geometry.js
node benchmarks/navigation-release.js > /tmp/navigation-release.json
node benchmarks/navigation-release.js 80 0.25 --trace
```

The [raw results](navigation-release.json) contain three independent runs per layout, plus separate follow-up measurements. To reproduce the [baseline](navigation-baseline.json), use the same benchmark script in a checkout of `c19f97a`. Timing depends on process scheduling, compilation, garbage collection and disk cache. Compare the same case and run order.

The full suite passed 187 tests. The [transport test](../test/transport.test.js) executes the [courtyard example](../examples/navigation-courtyard.json) over HTTP, checks parameters and responses against discovered schemas, restarts the bridge, then copies only the saved scene directory to a clean installation. It connects a Three.js renderer over WebSocket, downloads the map, disconnects, finishes the trip locally and reconnects. A return trip runs with the server stopped. The test verifies one map download, no event replay and byte-identical scene manifests. Headless Chrome matched eight offline routes and held the expected pose within 1 mm at 60, 72 and 90 simulated Hz.

## Bake and storage

Static support is implicit flat ground. Each 80 m case adds four 10 × 10 m collidable walkable decks at Y = 3, centered at every combination of X and Z = ±20. These give overlapping layers without connecting decks to ground. Routes exercise ground travel. The profile has radius 0.3 m, height 1.2 m, slope 30°, step 0.2 m and drop 0.3 m. All cases include eight box bodies and one animated box door. Triangle counts cover managed meshes with static bake inputs shown separately. The implicit ground contributes no triangles.

| Side / spacing (m) | Columns | Layers | Directed edges | Mesh / static triangles | Bake ms | Peak MiB | Map bytes |
|---|---:|---:|---:|---:|---:|---:|---:|
| 20 / 0.25 | 6,561 | 6,561 | 51,520 | 108 / 0 | 97.33 | 132.5 | 436,700 |
| 80 / 0.25 | 103,041 | 108,517 | 862,528 | 156 / 48 | 6,380.85 | 384.5 | 8,480,415 |
| 80 / 0.50 | 25,921 | 27,365 | 216,096 | 156 / 48 | 1,662.45 | 197.9 | 2,037,202 |

Bake time is the median elapsed time through worker startup, sampling, encoding and storage publication. Peak is the largest process high-water RSS through bake completion, including Node, scene setup and worker memory. Map bytes are the logical file length on disk, verified against the public summary. Scene manifests and filesystem overhead are excluded.

## Viewer simulation

Each child loads fresh viewers in the order shown. Each runs 5,400 scene ticks over 60 simulated seconds at 90 Hz. All four scenes contain the same meshes, paused door animation and saved map. Off has no bindings. The other runs start one or eight simultaneous 16 m trips every ten seconds for six alternating traversals at 2 m/s. The doors case closes the door at second three of each cycle, verifies all eight blocks, reopens at second five and retries. Each run checks 48 blocks and 48 arrivals. Fetches are disabled after loading.

Times below are milliseconds. Load is median total snapshot application including local asset reads, verification and router creation. Later cases benefit from warm caches. Tick p95 is the median of three run percentiles. Worst is the largest individual tick. Plan is the maximum sum of tick CPU-side elapsed times from a request batch until all agents move. It includes the first movement and excludes interframe waits. Timings omit HTTP transfer, action submission between frames, GPU rendering, input and display presentation.

| Side / spacing (m) | Case | Load | Tick p95 | Worst | Plan |
|---|---|---:|---:|---:|---:|
| 20 / 0.25 | Off | 3.17 | 0.0071 | 0.492 | — |
| | One | 22.28 | 0.0087 | 1.537 | 2.181 |
| | Eight | 11.27 | 0.0113 | 1.545 | 1.817 |
| | Doors | 6.93 | 0.0103 | 4.628 | 1.645 |
| 80 / 0.25 | Off | 2.89 | 0.0077 | 0.892 | — |
| | One | 134.20 | 0.0094 | 13.648 | 2.091 |
| | Eight | 111.50 | 0.0116 | 2.124 | 1.850 |
| | Doors | 114.29 | 0.0111 | 2.866 | 2.266 |
| 80 / 0.50 | Off | 2.90 | 0.0071 | 0.547 | — |
| | One | 54.69 | 0.0094 | 1.334 | 1.334 |
| | Eight | 32.18 | 0.0159 | 3.578 | 1.467 |
| | Doors | 25.16 | 0.0107 | 3.822 | 0.636 |

## Investigation and limits

The initial door runs peaked at 12.964, 14.363 and 11.689 ms respectively. For level axis-parallel movement past an axis-aligned box the viewer now computes contact directly, including the circular footprint at corners. Other orientations and slopes retain the triangle sweep. [Regression tests](../test/navigation-blockers.test.js) compare both methods. Search now stores only visited nodes, avoiding two map-sized arrays for each simultaneous request. With both changes the worst door tick stayed below 4.63 ms across the primary runs.

One of three additional fine-grid runs reproduced the single-agent spike at 14.403 ms. The primary 13.648 ms tick exceeded the entire planning batch cost. Three further runs with `--trace` used Node performance entries to measure garbage collection overlap. Their worst single-agent ticks lasted 2.786, 2.729 and 3.195 ms, with 2.775, 2.707 and 3.147 ms of collection overlap. All occurred outside planning. This identifies a source of variability but does not establish the cause of either longer untraced spike. See `followUp` and `trace` in the archive. Reproduce each series with three independent invocations of the fine-grid command, omitting `--trace` for the first series.

**Budget decision.** Retain the eight-slice round-robin planner. The eight-agent batches took at most 1.851 ms of cumulative tick time without doors and 2.266 ms including retries on this host. Keep the yield intervals at 64 expansions, 512 edge visits, 512 bends per edge, 512 endpoint scans and four connector attempts. Cap travel delta at 0.1 s. Collision checks and memory management can still exceed the available time. Eight slices do not guarantee a frame deadline or cap the number of moving groups.

At 0.25 m the large map already cost 384.5 MiB of host peak RSS. Retain the public resource guards of 32 maps, 131,072 columns, 262,144 layers, 1,600,000 directed edges, 300,000 bake triangles and 32 MiB per encoded map. The tests establish a measured range through 103,041 columns and 108,517 layers with simple geometry. They do not qualify every allowed combination, dense moving meshes or 32 resident maps. Use [API capacity and troubleshooting](../API.md#try-the-courtyard) and the [query budgets](../API.md#navigation-route-queries). A budget error leaves reachability unknown. Static queries omit live doors. Unavailable blocker poses stop travel. Disconnected decks, thin support gaps between probes, inconsistent mesh winding and stale payloads require author attention.

## Optional path smoothing

On an arm64 Mac, 100 warm in-process route queries per mode on the laser chase map (1,653 layers at 0.25 m resolution) took 0.37 ms median and 0.51 ms p95 with smoothing off, and 0.58 ms median and 0.67 ms p95 with smoothing on. The obstacle route went from 33 waypoints and 8.94 m to five waypoints and 8.12 m. Smoothing yields after every four shortcut attempts and tries at most 64 per route. Quest frame and route latency measurements for smoothing remain open.

## Quest procedure and release gate

1. Use a disposable checkout, the same dimensions, geometry, bindings and schedule in [the workload](navigation-release.js), and a single immersive viewer. Record headset model, OS, browser build, actual refresh rate, power settings and thermal state. Keep rendering settings, camera, controller task and background load identical between modes.
2. Run each of the 12 cases at least three times for 60 real seconds each, rotating case order. Measure cold snapshot-to-ready time, map transfer bytes, browser process memory before load and peak memory during load and travel. Record accepted request to first moving pose and first rendered pose in a browser performance trace. Separate cold and warm loads.
3. Capture frame intervals, CPU and GPU times, dropped frames, allocation and collection pauses from the device trace. Cross-check `diagnostics.profile` every 15 seconds in XR with Admin Settings closed. Keep raw windows and aggregate raw frame intervals for p95 and worst. Avoid averaging percentiles. Use the same controller press and visible response in each case. Measure input-to-action with viewer timestamps and input-to-display with synchronized high-speed capture.
4. Compare each run with its disabled control and retain the traces. A full frame at 90 Hz has 11.1 ms including graphics and input. Investigate repeatable increases in missed frames or input latency before qualifying release. All headset measurements remain open.

## Architectural review

- **Offline and portable.** The transferred demo completes both directions without authoring traffic. Only the saved scene and its resources are needed for a clean load.
- **Declarative and reusable.** Public operations describe the example. Server validation and saved definitions govern the viewer. The same solver, profile and trigger sources serve other groups without scene-specific runtime logic.
- **Compact and inspectable.** Summary and capacity calls expose counts and limits. Graphs remain separate assets. Waypoints and bounded diagnostics are opt-in. Saved bindings, live progress and trigger failures have distinct inspection paths.
- **Target cost.** Host data and browser parity are recorded above. Quest timing, missed frames, memory, route latency and input latency remain release gates.

### Large map comparison, 0.3.29

Run `node benchmarks/navigation-tiles.js`. One Apple M2 run with Node v24.24.0 used a 500 × 500 m ground plane and one low step near the center. The unsmoothed route went from (−249, 0, −249) to (249, 0, 177). Both routes measured 677.28 m. Load includes decoding, validation and router creation. Peak RSS is the cumulative process high-water mark across the two cases, including the worker.

| Requested spacing | Columns | Asset bytes | Bake | Load | Query | Peak RSS so far |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 m uniform | 63,001 | 4,793,137 | 3,079 ms | 79 ms | 18 ms | 287,248 KiB |
| 0.25 m adaptive | 65,353 | 5,110,116 | 3,025 ms | 152 ms | 7 ms | 413,136 KiB |

These single samples establish feasibility on a mostly open map. Measure viewer memory, startup, request-to-movement latency and missed frames with rendering active on Quest 3. Include repeated trips through dense obstacles, disconnected floors and one-way crossings.

### Navigation relocation in 0.3.30

On December 17, 2026, a headless Node viewer on Apple M2 replayed a local 250 × 250 m scene with 30 solid buildings, 87,601 navigation columns, ten animated humanoids, and 15 damage volumes per humanoid. All ten groups reached zero HP together. After three seconds, saved timers relocated all ten to seeded perimeter positions, restored HP and volumes, and restarted staggered pursuit at 4 m/s. All ten reached the stationary target's arrival radii within 55 simulated seconds.

One run measured 4,320 viewer ticks at simulated 72 Hz using the host monotonic clock. Median CPU wall time per tick was 0.129 ms, p95 was 0.237 ms and p99 was 0.423 ms. The simultaneous respawn tick took 1.343 ms including all trigger actions. This measures scene evaluation without WebGL, headset tracking or display synchronization. Quest 3 frame times, missed frames and input latency remain unmeasured.

A one-second pursuit timer could repeatedly cancel unfinished long routes. The scene lets distant routes finish and resumes frequent targeting within 24 m. A distant traveler can therefore continue toward an earlier player position until arrival or proximity. Consider supporting replacement planning while following the existing route.
