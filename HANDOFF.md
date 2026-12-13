# VRBridge handoff

Last updated December 13, 2026. Branch `main`. Version `0.2.53`.

## Changes in this push

- Added saved, shadow-free hemisphere, directional, and point lights with `light.create`, `light.get`, `light.list`, `light.update`, and `light.delete`. Lights support grouping and parenting. New scenes start with one hemisphere light and one directional light.
- The bridge writes manifest format 6 and gives format 5 scenes the new default lighting when loaded.
- Reworked the Bathysphere builder to move the player rig and cabin through fixed habitats and mote bands. The gauge and water color still follow depth, and swimmers retain their local animations. The builder includes blue undersea fill and amber cabin lamps.
- Removed the Bathysphere API feedback document and its README link.
- Applied the moving-cabin conversion and lighting to the local saved Bathysphere through the public API. The slow mote sway, cyan rise, and floor-aligned control panel were subsequent edits to the Git-ignored saved scene.

## Verification

- All 64 automated tests passed, including light grouping, viewer updates, and restart persistence.
- Verified the moving cabin, depth bindings, and stationary mote bands in the saved scene and a fresh rebuild. Verified the live mote animations and panel height through the API, and the user confirmed both visually. Git whitespace checks passed.

## Remaining work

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
