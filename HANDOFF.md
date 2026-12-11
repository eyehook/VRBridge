# VRBridge handoff

Last updated December 11, 2026. Branch `main`. Version `0.2.16`.

Meshes, groups, and instance collections share a parent relationship that can target another group, the locomotion rig, the headset, or either controller grip. Relationships support full, yaw-only, and no orientation inheritance. Yaw holds the latest reliable heading inside a vertical dead zone. The viewer retains the last valid grip and headset poses through temporary tracking loss and hides dependent hierarchies awaiting a first valid sample. The bridge queries the viewer on demand for evaluated world transforms.

`parent.add`, `parent.remove`, and `parent.update` are the common parenting operations. Add and remove preserve world placement by default. Add also supports explicit local transforms. Managed lighting remains deferred. See [parenting](API.md#parenting) for examples and tracking status.

Start with a fresh scene, restart the bridge, and reload the viewer. The bridge writes manifest format 5 and leaves incompatible manifests intact. Saved repeat and ping-pong animations still start at zero on bridge restart. One-shot tracks load paused at zero. Viewer reconnects retain live playback state.

## Verification

- All 29 tests passed with `node --test`, including live HTTP and WebSocket transport, group scaling and pivots, path behavior, tracker loss and reacquisition, desktop headset fallback, viewer snapshot inspection, and persistence across bridge restart.
- Git whitespace checks passed.
- On Quest, verified live parenting to both controller grips, the player locomotion frame, and headset position and yaw. The user confirmed the orbit around the headset-following square, looking straight up, recovery after controller sleep, and recentering.

## Remaining work

- Exercise the elevator and compare parent-space and world-space paths on Quest. Measure headset frame performance for representative animated scenes.
- Exercise nested groups, grouped instance collections, and large animated collections on Quest.
- Check saved animation behavior across a bridge server restart on Quest.
- Expose headset rendering diagnostics, measure representative instance counts and mesh complexity, and exercise textured instances and geometry replacement on Quest.
- Finish Quest regression checks for the transcript toggle, spatial mark grid and cancellation, controller tracking, recentering, device-relative placement, and USB reattachment.
- Height-offset maps remain deferred.
