# VRBridge handoff

Last updated December 10, 2026. Branch `main`. Version `0.2.0`.

This release makes the server the owner of the managed scene. It saves scene edits and stable object IDs to the Git-ignored `scene-data/scene.json`. A connecting viewer receives a full scene snapshot followed by ordered changes. Scene reads and edits with absolute positions work while the viewer is disconnected. Relative placement still uses live viewer tracking or the current mark. `scene.clear` saves an empty scene.

The browser fetches the transcript when the panel opens and refreshes it once a second while open. Closing the panel cancels polling and any in-flight request. The bridge reads the transcript on request.

Restart the bridge and reload the viewer after updating. Scenes held only in a viewer from an older release are not imported automatically.

## Verification

- All 13 automated tests passed. Coverage includes offline edits, the initial snapshot and later changes, mark-relative placement, restoration after a server restart, a clear that stays empty after restart, concurrent scene writes, and the transcript polling lifecycle.
- In the live Quest session, VRBridge saved a two-meter diamond and red heart at spatial marks. The user confirmed basic functionality and scene restoration after restarting both the server and browser.
- Git whitespace checks passed. Git ignores `scene-data/scene.json`.

## Remaining work

- Verify the transcript panel and B toggle on Quest with the new polling behavior.
- Exercise mesh geometry replacement and textured meshes on Quest. GLB import and GPU instancing are future work.
- Verify the floor-to-center guide, A cancellation in both phases, grip snapping, trigger holds, and loss and recovery of controller tracking.
- Verify alignment while walking, turning, and recentering, and preservation of the confirmed mark across a bridge reconnect without a viewer reload.
- Finish Quest regression checks for controller grips, fresh poses, device-relative placement, and USB reattachment.
