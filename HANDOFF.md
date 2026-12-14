# VRBridge handoff

Last updated December 13, 2026. Branch `main`. Version `0.2.82`.

## Changes in this push

- Completed all nine [Milestone 2 tasks](MILESTONES.md#2-efficient-scene-authoring) in four batches. Atomic editing, consolidated entity and environment operations, material resources, selective reads, dependency previews and assembly cloning are documented in [API.md](API.md#assembly-authoring).
- Use `scene.create`, `scene.update`, `scene.list`, `scene.get` and `scene.delete` for lights. Use `environment.get/update/reset`, `parent.set` and `instances.create/replace/get`. Removed the redundant operations and migrated tests, examples and project instructions.
- Saves now write manifest format 7. The loader accepts formats 5 and 6. The default JSON request limit is 256 KiB. Atomic batches accept up to 256 authoring operations. See the [floor example](examples/floors.json).

## Verification

- All 121 Node tests passed with isolated fixtures. Git whitespace checks passed. The live scene was untouched.
- The v0.2.82 handoff records a separate disk check. An unrelated create and a collection move preserved both instance files, including names, inodes and modification times. Appending a placement replaced only the edited collection’s file.
- On Apple M2 with Node 24.22.3 the 101-edit building fixture took 5.61 ms median and 6.06 ms p95 over 20 runs after five warmups. Each run saved once and serialized one viewer transaction. Network and headset rendering were excluded.

## Remaining work

- Next is M3.01, transform ownership and ordering. Measure live diagnostic costs and verify tracking transitions on Quest 3.
- On Quest 3, measure frame times, missed frames and peak memory for large batches, material fan-out and cloned collections. Check direct controller reparenting and disconnected cloned panel behavior.

- On Quest 3, verify walking comfort, head clearance, seated offsets, turning and disconnected operation on the two-level example. Measure frame times and missed frames with dense meshes and many surfaces.

- On Quest 3, measure frame timings and missed frames for bursts of random actions and queries. Include large query sets with animated parents. Use those measurements to decide whether to add spatial indexing for large sets.
- Add segment casts and line-of-sight triggers as a follow-up to object queries.

- On Quest 3, verify Prism with real thumbstick input and the bridge disconnected. Measure missed frames, frame times and input latency during play. Compare the default board with denser collision workloads.

- On Quest 3, measure immersive frame timings and missed frames with parented translations, dense and sparse 3D target sets, moving targets, and bursts of threshold crossings.
- On Quest 3, verify animation completion, spatial matches, and state threshold actions after disconnecting the bridge.

- On Quest 3, compare immersive frame timings and missed frames with bursts of state actions and with idle declarations.
- On Quest 3, verify thumbstick mapping and tracking interruption, and measure WebXR pose sampling cost and immersive frame timing.
- On Quest 3, compare frame times and timer dispatch latency with idle saved timers, staggered repeating timers, and many expirations on the same frame. Compare against the same scene with timers stopped.
- Visually verify the Bathysphere bubble plume from the porthole on Quest 3.

- On Quest 3, compare frame timings and estimated missed frames from the same viewpoint with the two default lights, then with several overlapping point lights and a moving grouped lamp. Measure the eight-light ceiling with representative geometry before tuning the scene limit.

- On Quest 3, verify a player-bound control with cabin-mounted pressables through descent, reversal, hold, tracking loss, and Admin transitions. Confirm headset and controller offsets stay aligned with the cabin.

- Repeat Quest profiling during the Bathysphere descent and reversal. Compare activation and first-change timestamps, check for visible band recycling near the porthole edges, and review the cyan mote layer that replaced the searchlight glow.

- On Quest, verify a pressable-triggered ride with elevation changes, entering Admin mid-ride, and teleporting to end a ride. Check position and controller parenting during motion, followed by terrain walking.

- On Quest, exercise the physical panel with shallow and angled presses, two hands, and interruption through Admin settings and tracking loss. Sample frame timings with several pressables amid unrelated objects.

- On Quest, compare a single vertex-colored fir collection with the original trunk, needle, and snow collections from the same view. Check appearance and record draw counts and frame timings.

- On Quest, run a lead vehicle and two followers around a closed circuit with a station dwell. Check orientation and spacing across the seam and observe frame timing.

- On Quest, check panorama seams and sharpness and floor texture appearance while walking across recenter boundaries. Measure frame timing across terrain LOD transitions and check the seated offset while walking uphill and downhill on Quest.

- On Quest, exercise an automatic door and parented vision cone. Verify Admin entry while a press action is active and measure frame time with a small number of enabled trigger pairs amid many unrelated scene objects.
- On Quest, verify disable and re-enable with a dissipating plume, then test the fountain, animated smoke, and rotating sprinkler. Measure frame time, draw calls, buffer uploads, and memory stability while varying particle size, blending, and overlapping emitter count.
- Exercise the elevator and compare parent-space and world-space paths on Quest. Measure headset frame performance for representative animated scenes.
- Exercise nested groups, grouped instance collections, and large animated collections on Quest.
- Check saved animation behavior across a bridge server restart on Quest.
- On Quest, compare 15-second profiler samples from the same viewpoint. Check reported refresh rate, frozen Debug values, reset, and resume. Measure representative instance counts and mesh complexity, and exercise textured instances and geometry replacement.
- On Quest, verify the Admin B toggle, tab ray targets, Console readability, and a full slider drag while seated. Confirm the height applies only after closing the panel. Check reported poses, a controller-parented object, marking, locomotion, recentering, browser restart, and USB reattachment.
