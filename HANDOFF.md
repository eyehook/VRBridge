# VRBridge handoff

Last updated December 12, 2026. Branch `main`. Version `0.2.43`.

## Changes in this push

- [Orpheus](examples/bathysphere/README.md) is a seated bathysphere with physical controls, an analog gauge, four marine habitats and a four-minute dive. The local installation uses the standard launcher. On a new checkout, generate the scene once against an empty bridge using the example instructions. Scene storage stays local.
- A saved bounded control integrates signed pressable rates and drives 25 tracks in the viewer. The 22 swimmers and schools rise at a steady rate with staggered arrivals. This replaces the early checkpoint workaround. See [API feedback](BATHYSPHERE_API_FEEDBACK.md).
- [Control inspection](API.md#bounded-controls-and-reversible-playback) exposes input and first-change timing. Trigger lists and action batches share a clock sample and update affected playback entries directly.

## Verification

- All 62 tests passed with `node --test`. Coverage includes two-hand cancellation, reversal, clamping, tracking loss, timing across flat segments, batch failure and swimmer motion.
- A fresh build produced 87 objects and 87 tracks. The local API verified all 22 staggered tracks and their control membership. Earlier desktop captures verified gauge and habitat changes after restart.
- The initial Quest sample recorded 90 Hz without estimated missed frames. That measurement predates the new control and staggered passes.

## Remaining work

- Repeat Quest profiling during descent and reversal. Compare activation and first-change timestamps, and check for visible recycling near the porthole edges.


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
