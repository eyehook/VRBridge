# VRBridge handoff

Last updated December 10, 2026. Branch `main`. Version `0.2.7`.

This push adds independent position, rotation, and scale tracks for managed objects and whole instance collections. Tracks evaluate relative to the authored transform. Each object can define a local pivot, and its world position locates that pivot. Use `scene.getTransform` to inspect both authored and evaluated transforms. The [animation API](API.md#transform-animation) documents keyframes, easing, looping, playback controls, and examples.

The viewer evaluates animation locally using server timing anchors. A reconnect resumes the running scene at the live playhead. A server restart restores all saved track definitions paused at time zero. Deleting a track removes it from the saved scene. Restart the bridge and reload the viewer after updating. Existing scene data remains compatible.

## Verification

- All 19 automated tests passed. Coverage includes relative transform composition, pivot edits, playback timing, viewer reconnect, restart at time zero, and a 100,000-instance collection animated without updating its instance buffer.
- In Quest, created a one-meter sphere at a confirmed mark and exercised looping vertical motion, pause, resume, and deletion. Created a clock with both hands anchored to the same center, ran separate clockwise rotations at a two-to-one speed ratio, and moved the clock one meter to its right. The user confirmed the moved clock looked good with both hands still turning.
- Git whitespace checks passed.

## Remaining work

- Check animated scale, restart and reconnect behavior, and performance with large animated collections on Quest.
- Expose headset rendering diagnostics, measure representative instance counts and mesh complexity, and exercise textured instances and geometry replacement on Quest.
- Finish Quest regression checks for the transcript toggle, spatial mark grid and cancellation, controller tracking, recentering, device-relative placement, and USB reattachment.
- Height-offset maps remain deferred.
