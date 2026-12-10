# VRBridge handoff

Last updated December 10, 2026. Branch `main`. Version `0.2.2`.

VRBridge supports explicit instance collections. Each collection references one uploaded mesh and one material, with a world transform and stable, collection-local instance IDs. Use `instances.create`, `instances.add`, `instances.update`, `instances.remove`, and `instances.get`. Use the existing scene operations to inspect, move, and delete collections. The local binary append route accepts 40-byte transform records. See the [instancing API](API.md#explicit-mesh-instancing).

The server saves collection metadata in `scene-data/scene.json`. Each collection has a packed binary asset with 44 bytes per instance, including its ID. The viewer receives full instance data on connection and binary deltas for later changes. Instance edits replace the affected collection's binary file before committing the new manifest. Collection-level edits reuse the existing file. The entire scene lives in `scene-data/`. Meshes, textures, and instance files are in its `meshes/`, `textures/`, and `instances/` subdirectories. Back up, restore, or remove the whole directory while the bridge is stopped. Screenshots remain separate.

Startup migrates legacy assets from `uploads/` and flat instance files from `scene-data/`. It verifies that the copies match and loads the scene before retiring the old files. Existing asset IDs and API URLs continue to work.

Restart the bridge and reload the viewer after updating. Existing server-saved scenes from 0.2.0 load directly. Scenes held only in a viewer from an older version are not imported automatically.

## Verification

- Migrated the local workspace while the bridge was stopped. Verified the saved scene loads with two objects and the catalogs contain five meshes and three textures before removing the legacy copies.
- All 14 automated tests passed. The migration test covers legacy asset IDs and payloads, removal of old copies, an empty scene after removing the data directory, and successful restoration from that directory. The instancing integration test covers two rows sharing geometry with an ordinary mesh, JSON and binary input, stable IDs, invalid data rejection, collection and instance edits, incremental frames, and deletion without losing shared geometry. A 100,000-instance collection produced a 4,400,000-byte asset and was reconstructed by the renderer after a server restart and viewer reconnect.
- In a live headset session, converted the red heart into an instance collection, arranged 25 hearts in a five-by-five grid aligned to the headset heading, and randomized each heart’s heading. The user confirmed the result looked good.
- Git whitespace checks passed. Local scene data and screenshots are Git-ignored.
- The previous release was validated in a live Quest session for basic scene editing and restoration of a diamond and heart after restarting the server and browser.

## Remaining work

- Measure Quest 3 rendering performance at representative instance counts and mesh complexity. Exercise textured instances and geometry replacement on the headset.
- Verify the transcript panel and B toggle on Quest with polling.
- Verify the floor-to-center guide, A cancellation in both phases, grip snapping, trigger holds, and loss and recovery of controller tracking.
- Verify alignment while walking, turning, and recentering, and preservation of the confirmed mark across a bridge reconnect without a viewer reload.
- Finish Quest regression checks for controller grips, fresh poses, device-relative placement, and USB reattachment.
