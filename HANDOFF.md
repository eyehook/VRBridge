# VRBridge handoff

Last updated December 13, 2026. Branch `main`. Version `0.2.57`.

## Changes in this push

- Added persistent typed scene state, browser-local state actions, on-demand inspection, and saved trigger reference validation. Ordered actions use current runtime operands. Reload initializes state from saved values.
- Added independent scene settings for thumbstick walking and smooth turning, live thumbstick inspection, and declarative directional triggers with cleanup on tracking loss and Admin entry.
- Updated the API reference and made the initial constitution read conversation-scoped in `AGENTS.md`.

## Verification

- The 73-test suite covers persistence across restart, offline state actions, ordered execution and resets, viewer inspection, movement speeds, and thumbstick entry and exit. Git whitespace checks passed.
- On an Apple M2 with Node.js 24.22.3, 256 declared keys and 16 triggers running eight state-reference additions each measured 14.29–15.00 µs median and 16.04–16.13 µs p95 per tick over three 10,000-tick runs. With the triggering timer stopped, the same setup measured 0.21–0.29 µs median and 0.25–1.88 µs p95. Timings include timer and trigger dispatch.
- On the same machine, two simulated XR controllers alternating neutral and 0.8 deflection measured 0.88–1.04 µs median and 1.00–1.50 µs p95 per input sample over three 20,000-sample runs. Button-only controllers measured 0.71–0.75 µs median and 0.75–1.25 µs p95. This workload used a simulated tracking callback.

## Remaining work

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
