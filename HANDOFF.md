# VRBridge handoff

Last updated December 10, 2026. Branch `main`. Version `0.2.6`.

VRBridge adds native circles, rings, capsules, tori, torus knots, tetrahedra, octahedra, dodecahedra, icosahedra, rounded boxes, and teapots. Explicit dimensions and tessellation overrides use bounded geometry fields. Use `scene.update` to patch an existing primitive. See the [geometry controls](API.md#configurable-primitive-tessellation).

The project instructions now direct agents to use procedural scatter for area fills and explicit instancing for specified placements.

Set `material.doubleSided` on an uploaded mesh or instance collection to render both faces with the same geometry. Existing built-in planes remain double-sided by default.

VRBridge now provides generic procedural scatter through `scatter.create`, `scatter.update`, and `scatter.get`. A seed, rectangular area, and density determine local placements, with optional XYZ rotation and scale ranges or uniform scale. The scene saves only the versioned recipe for generated instances. The server regenerates transforms and streams them in the existing binary format. See the [scatter API](API.md#procedural-scatter).

VRBridge supports explicit instance collections. Each collection references one uploaded mesh and one material, with a world transform and stable, collection-local instance IDs. Use `instances.create`, `instances.add`, `instances.update`, `instances.remove`, and `instances.get`. Use the existing scene operations to inspect, move, and delete collections. The local binary append route accepts 40-byte transform records. See the [instancing API](API.md#explicit-mesh-instancing).

The server saves collection metadata in `scene-data/scene.json`. Each explicit collection has a packed binary asset with 44 bytes per instance, including its ID. The viewer receives full instance data on connection and binary deltas for later changes. Instance edits replace the affected collection's binary file before committing the new manifest. Collection-level edits reuse the existing file. The entire scene lives in `scene-data/`. Meshes, textures, and instance files are in its `meshes/`, `textures/`, and `instances/` subdirectories. Back up, restore, or remove the whole directory while the bridge is stopped. Screenshots remain separate.

Startup migrates legacy assets from `uploads/` and flat instance files from `scene-data/`. It verifies that the copies match and loads the scene before retiring the old files. Existing asset IDs and API URLs continue to work.

Restart the bridge and reload the viewer after updating. Existing server-saved scenes from 0.2.0 load directly. Scenes held only in a viewer from an older version are not imported automatically.

## Verification

- Migrated the local workspace while the bridge was stopped. Verified the saved scene loads with two objects and the catalogs contain five meshes and three textures before removing the legacy copies.
- All 17 automated tests passed. The native geometry checks cover rendering all eleven shapes, tessellation overrides, validation, module serving, and persistence. The scatter test verifies a recipe-only save for 10,000 instances, deterministic restart, binary reconnect, and renderer replacement as density shrinks. It also checks that double-sided material settings survive restart and can be toggled without replacing geometry. The migration test covers legacy asset IDs and payloads, removal of old copies, an empty scene after removing the data directory, and successful restoration from that directory. The instancing integration test covers two rows sharing geometry with an ordinary mesh, JSON and binary input, stable IDs, invalid data rejection, collection and instance edits, incremental frames, and deletion without losing shared geometry. A 100,000-instance collection produced a 4,400,000-byte asset and was reconstructed by the renderer after a server restart and viewer reconnect.
- In a live Quest session, created a rounded box, tetrahedron, and torus at spatial marks, raised the tetrahedron, and placed a teapot, ring, and capsule in front of the viewer. The user confirmed the three test shapes looked good and that doubling the larger torus’s tubular segments worked in place. Also created a second 10,000-blade grass field using the existing mesh and recipe.
- In a live Quest session, verified a field of 10,000 double-sided grass blades sharing one five-triangle mesh. Moved the field 25 meters ahead of the headset heading without regenerating it. The user confirmed the scene looked right.
- In a live headset session, converted the red heart into an instance collection, arranged 25 hearts in a five-by-five grid aligned to the headset heading, and randomized each heart’s heading. The user confirmed the result looked good.
- Git whitespace checks passed. Local scene data and screenshots are Git-ignored.
- The previous release was validated in a live Quest session for basic scene editing and restoration of a diamond and heart after restarting the server and browser.

## Remaining work

- Height-offset maps are deferred.
- Expose live headset rendering diagnostics. The current API has no draw-call or frame-timing operation.
- Measure Quest 3 rendering performance at representative instance counts and mesh complexity. Exercise textured instances and geometry replacement on the headset.
- Verify the transcript panel and B toggle on Quest with polling.
- Verify the floor-to-center guide, A cancellation in both phases, grip snapping, trigger holds, and loss and recovery of controller tracking.
- Verify alignment while walking, turning, and recentering, and preservation of the confirmed mark across a bridge reconnect without a viewer reload.
- Finish Quest regression checks for controller grips, fresh poses, device-relative placement, and USB reattachment.
