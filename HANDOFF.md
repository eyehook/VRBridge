# VRBridge handoff

Last updated December 11, 2026. Branch `main`. Version `0.2.15`.

This push adds autoplay for saved looping animations and versioned Three.js caching. Saved repeat and ping-pong tracks start playing from time zero when the bridge loads a scene. One-shot tracks load paused, and reconnecting viewers keep the live playback state.

The viewer serves Three.js modules and geometry addons under URLs keyed to the installed Three.js version, with a one-year immutable cache policy. The viewer HTML and VRBridge scripts are still served with `no-store`.

Position tracks support linear and centripetal Catmull–Rom routes with constant speed, spatial speed and dwells, or distance-time keyframes. Tangent following can pitch in 3D or stay upright. World routes stay fixed as groups transform. Parent routes follow the group and convert through remove and add while retaining world placement and timing at the transition. See [path animation](API.md#path-animation).

Groups are saved scene entities with unique editable labels, configurable pivots, and independent animation. They can contain meshes, instance collections, and other groups. Adding and removing children preserve their evaluated world pivot positions. Ungroup moves direct children to the root, and subtree deletion is separate. See [object grouping](API.md#object-grouping) for operations, bounds, and transform spaces.

Groups use one positive scale factor in scene operations, saved definitions, and scale keyframes. Meshes and instance collections use three factors. This keeps nested group transforms free of shear from nonuniform parent scale.

Restart the bridge and reload the viewer after updating. The bridge writes manifest format 4. Older scenes with vector-scaled groups require a fresh test scene. Startup leaves incompatible files intact.

## Verification

- `node --test` passed all 26 tests, including bridge restart coverage for looping autoplay and HTTP checks for versioned Three.js caching. Path coverage includes physical speed and heading at the spline seam, dwell and ping-pong timing, browser and server poses under animated and scaled parents, group changes, and scene restore after a bridge restart.
- On Quest, verified the clock group moving and scaling on separate loops while the three hands kept rotating independently. The user confirmed playback resumed after reopening the viewer, and the second hand kept rotating when detached and followed the group again after reattachment.
- Git whitespace checks passed.
- The user confirmed that rebooting the Quest cleared the three-second delay, which also affected a direct stylesheet request. The experimental startup screen was removed.
- In the live railroad scene, verified that the locomotive runs on a closed Catmull–Rom route and dwells for three seconds at each station. The user confirmed that the complete Trainset resized with its base at floor level, rotated, moved ten meters to their headset-relative right, and restored to its original transform as expected.

## Remaining work

- Exercise the elevator and compare parent-space and world-space paths on Quest. Measure headset frame performance for representative animated scenes.
- Exercise nested groups, grouped instance collections, and large animated collections on Quest.
- Check saved animation behavior across a bridge server restart on Quest.
- Expose headset rendering diagnostics, measure representative instance counts and mesh complexity, and exercise textured instances and geometry replacement on Quest.
- Finish Quest regression checks for the transcript toggle, spatial mark grid and cancellation, controller tracking, recentering, device-relative placement, and USB reattachment.
- Height-offset maps remain deferred.
