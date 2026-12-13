# VRBridge handoff

Last updated December 12, 2026. Branch `main`. Version `0.2.38`.

## Changes in this push

- Physical pressables attach to managed entities and groups. The viewer applies capsule-driven travel from the evaluated resting pose. Existing triggers bind contact, press, release, and cancellation. The [three-button panel](examples/pressable-panel.json) demonstrates partial touch, activation, angled placement, and cleanup.
- `player.teleport` sets the rig origin in world space. `player.followPath` uses the existing motion profiles on an inline 3D path and suspends thumbstick walking and turning during playback. Rides preserve tracked orientation and pause in Admin or during XR tracking loss. `player.stop` holds the last position.
- `scene.setFloorVisibility` saves whether the flat floor and grid render. Floor appearance and heightmap terrain have separate controls. The local underwater scene has the floor hidden and no active heightmap.

## Verification

- All 57 tests passed with `node --test`, including loopback coverage for pressable and floor persistence, cancellation and transform composition with simulated tracking, and player path timing and interruption.
- Headless Chrome verified trigger teleport, desktop camera offset, path playback with elevation changes, and interruption by teleport.
- The local API confirmed the saved hidden floor setting and the absence of a heightmap. Git whitespace checks passed.

## Remaining work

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
