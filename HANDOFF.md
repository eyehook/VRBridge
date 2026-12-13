# VRBridge handoff

Last updated December 13, 2026. Branch `main`. Version `0.2.60`.

## Changes in this push

- Position tracks support world direction, speed, and optional duration. Finite one-shot animations can dispatch completion triggers.
- Spatial triggers accept ordered 3D target lists, report the latest match, and support matched-entity visibility actions. Larger box-heavy target sets use an internal world-space bounding volume tree.
- Numeric scene state supports rising, falling, and either-direction threshold triggers. The viewer samples final values after timers and dispatches crossings in trigger creation order.
- Updated the API reference and added coverage for persistence, target validation and cleanup, world-space translation, viewer-local trigger behavior, and dispatch ordering.

## Verification

- All 77 tests passed, including the loopback transport suite. Git whitespace checks passed.

- On Apple M2 with Node.js 24.22.3, 128 threshold triggers measured 2.00–2.08 µs median and 2.17–2.25 µs p95 per synthetic frame with a state write and no crossing. With all 128 triggers crossing and each running one state addition, the same workload measured 24.29–24.37 µs median and 29.38–30.54 µs p95. Idle thresholds measured 0.63–0.67 µs median and 0.67–0.71 µs p95. Three 5,000-frame runs per case excluded the initiating API write, rendering, and XR.
- On Apple M2 with Node.js 24.22.3, a sphere checked against a 512-box 3D lattice with one moving box. In three 5,000-frame synthetic runs, direct exact checks took 66.50–66.62 µs median and 85.83–98.67 µs p95. Tree refit and filter plus exact checks and per-target history took 29.83–29.92 µs median and 35.08–35.42 µs p95, averaging 8.3 exact checks per frame instead of 512. The equivalent point-only workload was cheaper to scan directly, so point-only sets bypass the tree. These timings exclude scene transform evaluation, rendering, and trigger actions.
- On Apple M2 with Node.js 24.22.3, sampling 256 parented translations and 256 completion deadline checks measured 14.96–15.04 µs median and 15.88–16.37 µs p95 per synthetic frame over three 10,000-frame runs. Sampling the same base transforms without tracks or completion checks measured 3.50–4.58 µs median and 4.42–5.33 µs p95. This CPU benchmark excludes trigger actions, rendering, and XR.

## Remaining work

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
