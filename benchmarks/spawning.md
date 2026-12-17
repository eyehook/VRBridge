# Spawn lifecycle qualification

## Desktop observations, December 17, 2026

Run `node --expose-gc benchmarks/spawning.mjs` on Node 24. The test loads the shooting gallery, captures both targets, then runs ten warmup waves and 500 measured waves. Each wave creates eight batches of four alternating between the two templates, ticks once at 32 live copies, and retires eight batches of four. This CPU test uses the viewer registry directly. It excludes bridge traffic, controller input, GPU rendering and defeat playback.

Apple M2, Node v24.24.0, about four seconds elapsed. All 500 measured waves returned to baseline.

| Viewer work | Samples | p50 ms | p95 ms | p99 ms |
| --- | ---: | ---: | ---: | ---: |
| Create four | 4,000 | 0.524 | 0.763 | 1.911 |
| Idle tick with 32 live | 500 | 0.014 | 0.022 | 0.031 |
| Retire four | 4,000 | 0.324 | 0.536 | 0.684 |

| Registrations | Between waves | Peak |
| --- | ---: | ---: |
| Managed nodes | 9 | 137 |
| Animation tracks | 2 | 34 |
| Triggers | 4 | 36 |
| Volumes | 7 | 103 |
| Timers | 0 | 0 |

After forced GC at warmup and every 50 waves, V8 heap used in decimal MB was 12.812, 12.936, 12.986, 12.995, 12.990, 13.005, 13.013, 13.008, 13.054, 13.053 and 13.066. The last 250 waves added about 61 kB. This short run cannot establish long-term stability or headset memory use. Timing arrays are preallocated.

## Quest 3 procedure

Hardware qualification remains open. No local bridge answered on port 8080 and ADB was unavailable. Keep the 32 live, 16 per assembly and four per frame defaults provisional.

1. Use an empty disposable scene with the same build on the bridge and viewer. Record build, Quest model, OS, browser version, battery, thermal state, requested and actual refresh rate and render scale. Run `./start.sh` with USB forwarding, enter immersive Default mode and check `diagnostics.status` and `diagnostics.sceneLoad`. Record a 60-second empty-scene baseline.
2. Run `node benchmarks/spawn-endurance.mjs` to print one public request. Submit its params to `scene.validateBatch`, then apply the printed request once. The generator reuses the shooting gallery and puts both prototypes below the floor. Eight timers create four targets each at half-second intervals. Each copy retires after 12 seconds. Every 18 seconds the cycle repeats, leaving about 2.5 seconds empty. The peak is 32 live targets across two templates. Each has three hit volumes, health, a defeat track, two triggers and a cleanup timer.
3. Warm up for five minutes. Measure 30 minutes at each tested refresh rate. Alternate five-minute idle and active blocks. In active blocks shoot the nearest standing head once per second, alternating controllers. Record actual shots and scores. Use video to count the peak simultaneously visible defeated bodies. Record `spawn.stats` at 5 and 16.5 seconds into sampled cycles, including first and last. Compare registrations between empty intervals and check failures, peak and retirements. A delayed frame may combine deadlines and exhaust the frame budget.
4. During one active block interrupt only the bridge connection for two minutes, keeping the browser and XR session running. Leave the scene unmonitored. Confirm waves and shots continue. Restore the same bridge connection without reloading. Compare score, IDs of surviving copies, revisions and remaining timer times. Check for replay or duplicate waves. Separately reload and verify authored score and initial wave timing.
5. Collect nonoverlapping `diagnostics.profile` windows of up to 15 seconds. Record frame interval median, p95, worst, actual refresh rate and estimated missed frames. Use a browser XR frame trace for p99 and compositor counters for observed misses when available. Keep estimates separate. Record per-copy p50/p95/p99 from fresh `spawn.stats` creation and retirement samples. Avoid counting overlapping windows twice. For at least 30 successful shots use synchronized high-speed footage of trigger movement and first visible target rotation. Record camera rate, sample count, median and p95 latency.
6. In a separate profiling pass sample browser process memory and post-GC JS heap during empty intervals every five minutes. Record GPU memory where available. Compare retained objects and registrations with the first warm empty interval. Check for increasing retained copies, buffers, timers and listeners. Repeat with diagnostics detached to check observer overhead.
7. Archive raw measurements and report each run's actual duration and workload, missing observations and failures. Compare frame times against 1,000 divided by measured Hz, missed frames and latency against baseline, and memory against successive empty intervals. Repeat with smaller populations and batches if needed. Choose final limits only after repeatable runs with stable retained memory, baseline registrations, correct offline behavior and acceptable headset frame and latency measurements.
