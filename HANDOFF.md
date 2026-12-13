# VRBridge handoff

Last updated December 12, 2026. Branch `main`. Version `0.2.50`.

## Changes in this push

- Amended Article 4 to allow a browser joining a running single-viewer bridge to inherit temporary playback timing and emitter controls.
- Added startup warnings and viewer fallbacks for unavailable mesh, texture, and terrain assets. Recovery preserves saved references and terrain-dependent scatter recipes.
- Added `scene.summary` for saved hierarchy and behavior links, and `diagnostics.sceneLoad` for viewer load results and fallbacks.
- Updated the Bathysphere builder so all three mote layers rise on descent, fall on ascent, and hold with depth. The local saved scene was updated through the public API. It lives in the Git-ignored scene store.
- Added the optional bounded-control `playerPosition` binding for reversible rig movement between world positions. The Bathysphere still uses moving ocean layers for its dive.

## Verification

- All 63 automated tests passed, including degraded scene startup and asset recovery, API discovery, viewer diagnostics, and reversal with pressables on a moving rig.
- Verified all three mote bindings in the local saved Bathysphere and in a fresh desktop rebuild. Git whitespace checks passed.

## Remaining work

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
