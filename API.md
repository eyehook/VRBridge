# VRBridge API

Send requests to the loopback URL printed by the launcher. The default is `http://localhost:8080`.

| Method and path | Purpose |
| --- | --- |
| `GET /state` | Returns `{"connected":true}` when an application has the active WebSocket. |
| `POST /execute` | Executes a registered operation. |
| `GET /pose` | Compatibility shortcut for an immersive headset-only pose. Use `player.getPose` for headset and controllers. |
| `GET /sounds/<soundId>` | Serves the original WAV or MP3 bytes to the same-origin viewer. |
| `GET /assets/<id>` | Serves the raw PNG or JPEG bytes for a registered texture. |
| `POST /mesh/uploads` | Registers raw VRBM mesh bytes and returns a reusable `meshId`. |
| `GET /mesh/uploads/<meshId>` | Downloads the original bytes of a registered mesh. |
| `POST /instances/<id>/transforms` | Appends packed binary transforms to an instance collection. |

## Operation protocol

Send JSON with `operation` and optional `params`, which defaults to `{}`. Use `api.describe` to discover the server's API, including each operation's `name`, `description`, `parameters`, and `response` JSON Schemas. Discovery works with or without a connected viewer. Browser operations still require a connected viewer.

The viewer reports its page version during session bootstrap and WebSocket connection. The server rejects a mismatch with HTTP 409. Reload the viewer to load the running server's version.

```json
{"operation":"scene.update","params":{"id":"object-1","material":{"metalness":0.75}}}
```

For operations that query the viewer over WebSocket, the bridge adds a unique `requestId` and a relative `timeoutMs` budget. The application uses the same ID in its reply. The HTTP response contains that reply.

```json
{"requestId":"809cee42-b330-4386-bb41-8c8aaaf3cad4","success":true,"result":{"id":"object-1","deleted":true,"deletedIds":["object-1"]}}
```

```json
{"requestId":"47bc54a6-b587-4b1a-a169-d8d3d58513d0","success":false,"error":{"code":"OBJECT_NOT_FOUND","message":"No managed object has that ID. Use scene.list to find IDs."}}
```

HTTP validation failures before dispatch have a null request ID. A timeout or interruption means the bridge could not confirm the outcome. Inspect the application state before retrying a mutation. The bridge never automatically replays operations.

| HTTP status | Example codes |
| --- | --- |
| 400 | `INVALID_REQUEST`, `INVALID_PARAMETERS` |
| 403 | `FORBIDDEN` |
| 404 | `UNKNOWN_OPERATION`, `OBJECT_NOT_FOUND`, `CAPTURE_NOT_FOUND`, `TEXTURE_NOT_FOUND`, `PATH_NOT_FOUND` |
| 409 | `OBJECT_LIMIT`, `TEXTURE_NAME_EXISTS`, `NAVIGATION_CONFLICT`, `NAVIGATION_UNAVAILABLE`, `NAVIGATION_STALE` |
| 413 | `PAYLOAD_TOO_LARGE`, `NAVIGATION_LIMIT`, `NAVIGATION_BUDGET` |
| 415 | `UNSUPPORTED_CONTENT_TYPE` |
| 500 | `EXECUTION_FAILED`, `INTERNAL_ERROR` |
| 502 | `INVALID_RESPONSE` |
| 503 | `DISCONNECTED`, `INTERRUPTED`, `BUSY`, `TRACKING_UNAVAILABLE`, `MARK_UNAVAILABLE` |
| 504 | `TIMEOUT` |

### Operation conventions and migration

Use `id` to identify an existing resource, `key` for a state variable and `target` for an action recipient. A group ID can also be a label where documented. `get` reads an authored resource and `inspect` samples runtime state. Explicit player and input queries such as `player.getPose` are live. Animation reads also include playback information.

Use `list` for collections, `create` for new definitions, `update` for patches, `replace` for complete definitions, `delete` for removal and `reset` to restore initial or default settings.

**Migration to 0.3.2** applies to saved definitions, API requests and dry runs. Convert affected files before loading them.

- Replace `relativeTo` with `ref`. Use `{"ref":"entity","id":"<ID>"}` for entity anchors, entity positions and navigation destinations. Use `{"ref":"headset"}` for a device anchor. Parent relationships and dependency records retain `kind`.
- Put spatial and collision source targets in `targets`, even for a single entry. Remove `preserveWorld` from detach actions.
- Replace `group.delete` with `scene.delete` and `cascade:true`. Preview first and pass the returned revision for guarded deletion.
- Replace `action.executeBatch` and single-action requests with `action.execute` and `{"actions":[...]}`. Check `result.error` for execution failures. Read completed particle results from `result.bursts`.

### Discovery, limits and readiness

`api.describe` accepts optional filters. Use `{"detail":"summary"}` for names and descriptions, `{"namespace":"scene"}` for one family or `{"operation":"scene.create"}` for one complete schema. Filters intersect. Unmatched filters give an empty list. The default detail is `full`. Validation errors identify invalid fields and numeric limits when the operation can identify a unique schema branch.

`api.capacity` reads the saved scene without a viewer. Each of `objects`, `instances`, `navigationMaps`, `lights`, `particles` (reserved capacity) and the individual `behaviors` categories reports `used`, `limit` and `remaining`. Groups and lights count toward objects. A 94-box building with seven groups needs 101 available objects. Check `maxDimension`, `maxScale`, `maxRequestBytes` (JSON), `maxBatchOperations` (validation and apply) and `maxBatchActions` (viewer actions) separately. Counts are a snapshot and reserve no capacity.

`diagnostics.status` returns `serverVersion`, `connected`, `viewerVersion`, `sceneLoaded`, `immersive`, `trackingAvailable` and `lastError`. A response confirms server reachability. Disconnected viewer fields are null. With a connected viewer it samples current readiness without waiting for asset loading. Tracking describes headset pose availability during XR and is null before sampling or outside XR. Scene readiness means a snapshot was applied. Inspect individual resource failures through `diagnostics.sceneLoad`. A failed status probe records its error code in `lastError`. A scene synchronization failure records its reason there. Startup failures before connection appear on the page, including an explicit reload prompt on version mismatch.

## Scene operations

The server owns one scene and saves its metadata, instance transforms, meshes, textures and sounds in the Git-ignored `scene-data/` directory. Authored reads and local edits work without a viewer. A world-space edit under a tracked parent requires a viewer snapshot. Device and mark targets resolve to world coordinates and convert to the entity’s parent frame.

A viewer receives the full scene when it connects or reconnects, then receives changes in order. A successful scene write confirms the server saved the change. The viewer loads any referenced assets separately. The viewer connection indicator reports objects that could not load.

Call `scene.summary` without parameters for an overview of the saved scene, available without a viewer. It lists top-level entities, nested groups and collections, direct group child counts, and instance counts. It also links volumes to anchors, pressables to targets, triggers to their sources and ordered action targets, controls to pressables, thumbstick axes and tracks, and motions and animations to their targets. Use `group.get`, `scene.get`, and the behavior-specific reads for details.

Call `diagnostics.sceneLoad` without parameters for the connected viewer’s load report after queued scene updates. Each object and configured environment component reports its status and any asset IDs and failure reasons. `loaded` describes successful loading regardless of visibility. `fallback` indicates the viewer substituted an appearance or the flat floor, `unavailable` indicates an object or its placements could not load, and `default` indicates no custom environment setting. A viewer without an applied snapshot returns `available:false` and a reason. A disconnected viewer returns `DISCONNECTED`.

### Export geometry and animations to GLB

Call `scene.exportGlb` through `POST /execute`. It works without a connected viewer and reads the saved geometry, materials, and authored animation definitions.

Set `filename` and optionally pass managed object or group IDs in `ids`. A group includes all descendants. Repeated IDs and overlapping group selections include each entity once. A selection can include independent objects and groups together. Omit `ids` to export the entire scene. An empty list or an unknown ID fails before a file is written. Selected children keep their world transforms when their parent is outside the selection.

```json
{"operation":"scene.exportGlb","params":{"ids":["object-7"],"filename":"handle.glb"}}
```

```json
{"operation":"scene.exportGlb","params":{"ids":["object-7","object-12"],"filename":"hardware"}}
```

```json
{"operation":"scene.exportGlb","params":{"ids":["object-18"],"filename":"Door assembly.glb"}}
```

```json
{"operation":"scene.exportGlb","params":{"filename":"full-scene.glb"}}
```

Files go to the server checkout’s `exports/` directory, which is created automatically. The filename may be up to 120 characters and must start with an ASCII letter or digit. The stem can also contain spaces, underscores and hyphens. A trailing space, path separator or other extension is invalid. The server adds or normalizes the `.glb` extension and returns `EXPORT_EXISTS` if the resulting name is taken.

The result includes `filename`, the absolute server `path`, `meshCount`, `groupCount`, `sizeBytes`, and an array of `warnings`. When the selection contains no exportable mesh geometry, `NO_EXPORTABLE_GEOMETRY` includes available omission details.

The GLB includes individually editable primitives, uploaded meshes, and available instance or scatter placements. Each exported collection has a group node and each placement counts as a mesh object. The export preserves names, nested groups, meter units, transforms, normals, UV mapping, vertex colors, base color, roughness, metalness, opacity, and double-sided materials. Supported uploaded PNG and JPEG base-color textures are embedded when UVs are available. A missing texture leaves the base material and adds a warning.

Set `animations` to select the export mode.

- `none` exports the authored startup pose and is the default.
- `baked` samples finite transform tracks at 30 frames per second from their authored start through one forward traversal. Each synchronized clip or standalone track becomes a GLB animation. Routes, easing, and route-driven phases are evaluated into position, rotation, and scale keyframes.
- `in-place` uses the same sampling and excludes path-driven transforms and continuous translation tracks. Limb motion still uses the route's authored timing and distance phases. Explicit position offsets such as hip bob and keyed rotations such as a turn at a stop are included.

```json
{"operation":"scene.exportGlb","params":{"ids":["object-32"],"filename":"walk-in-place.glb","animations":"in-place"}}
```

Animated requests also return `animationCount`. Sampling uses authored layer weights. GLB clips represent a single traversal, and the receiving application controls looping and transitions. Material color animation and indefinite translations in baked mode produce omission warnings. Exports are bounded to one million samples across animated nodes and clips.

Terrain, the authored floor, and entities that require a tracked parent pose are omitted with warnings. Saved hidden nodes are included as visible with warnings. Behaviors, live playback overrides, lighting, particles, and viewer helpers are outside the GLB export.

### Import GLB as native scene data

Call `scene.importGlb` with the absolute path to a self-contained glTF 2.0 GLB on the Mac. Supply an optional unique group `label` and an optional zero-based `clip` index. The first animation binds by default when present. Use `clip:null` to import the model and save the animations as assets without binding one.

```json
{"operation":"scene.importGlb","params":{"path":"/absolute/path/humanoid-in-place.glb","label":"Humanoid","clip":1}}
```

The result includes the imported root group `id`, a `nodes` map from symbolic node keys to native entity IDs, a `clips` list with each reusable asset's ID, original name and binding keys, and any conversion warnings. `clipId` identifies the optionally bound clip. The binding initially pauses at zero. Call `animation.play` with its `syncId` for immediate playback. On bridge restart, the bound repeat clip starts at zero and plays automatically.

To use a different imported animation on the same rig, delete the current binding with `animation.deleteClip` and call `clip.bind` with the new asset ID, the imported root group ID, and bindings from the returned `nodes` map. To layer compatible transforms, bind the additional asset with a distinct layer order. Asset definitions stay available through `clip.list` and `clip.get`.

VRBridge converts triangle geometry to reusable VRBM meshes and embedded base-color PNG or JPEG images to native texture assets. It stores the group hierarchy, material properties and linear or step node-transform clips in the scene manifest. The saved scene can load and animate after the source GLB is moved or deleted. Import adds a group to the current scene and commits it atomically after validation. Content-identical mesh and image data are reused.

The importer uses the default glTF scene and accepts files up to 32 MiB. Native scene capacity and transform limits apply. Groups require positive, uniform scale. The importer supports rigid node animation with up to 2,048 distinct sample times per clip. Skins, morph targets, cubic spline animation, alpha cutouts, external resource URLs, and required glTF extensions produce errors. Lighting, cameras, extra material maps, and texture sampling settings may produce conversion warnings.

### Lighting

New scenes start with one hemisphere and one directional light. Format 5 scenes receive those same defaults when loaded. Lights are saved managed entities. Use `scene.list` with `{"filter":{"type":"light"}}` to discover IDs, `scene.get` to read one light, `scene.update` to patch its transform or the fields in its `light` object, and `scene.delete` to remove it. A light’s kind is fixed after creation. `scene.clear` removes lights along with other managed entities. An empty light collection stays empty after restart.

Supply `type:"light"` and a `light` object to `scene.create`.

| Kind | Required fields |
| --- | --- |
| `hemisphere` | `skyColor`, `groundColor`, and `intensity`. The sky direction is world up. |
| `directional` | `color`, `intensity`, and a nonzero XYZ `direction` pointing along the rays. The direction follows the light’s evaluated orientation. |
| `point` | `color`, `intensity`, and a positive `range` in world meters. The light falls off with distance. |

```json
{"operation":"scene.create","params":{"type":"light","name":"Cabin lamp","position":[0,1.4,-0.5],"light":{"kind":"point","color":"#ffe1b0","intensity":8,"range":4}}}
```

Add the returned ID to a group through `group.create` or `parent.set`, or supply `parent` at creation. The evaluated transform moves the bulb with its group. Group scale changes its placement and leaves its intensity and range unchanged. A hidden light or hidden ancestor disables its illumination. Position on create is parent-local when parented. `scene.update` uses world coordinates by default and accepts `positionSpace:"local"`.

This milestone supports up to eight lights per scene. All three kinds are shadow-free.

### Validate a planned scene update

Send `scene.validateBatch` with 1 to 256 ordered authoring operations under `params.operations`. The server runs them against a copy of the current scene with the same asset, hierarchy, animation, and capacity checks used by live writes. Successful operations accumulate in the copy, so later steps can depend on earlier ones. The saved scene and viewer stay untouched. The bridge can read tracking during validation when a placement needs it.

Use `as` on a create operation that returns an ID. Refer to that earlier successful create by putting `{"$ref":"alias"}` anywhere its ID belongs in a later operation's parameters. Aliases are local to one batch.

```json
{
  "operation": "scene.validateBatch",
  "params": {
    "operations": [
      {"operation":"scene.create","as":"lens","params":{"type":"sphere","name":"Signal lens"}},
      {"operation":"group.create","params":{"label":"Signal","children":[{"$ref":"lens"}]}},
      {"operation":"animation.create","params":{"targetId":{"$ref":"lens"},"property":"color","easing":"step","keyframes":[{"time":0,"value":"#ff0000"},{"time":2,"value":"#00ff00"}]}}
    ]
  }
}
```

Read `result.valid` to check the entire plan and `result.results` for each operation's zero-based `index`, `operation`, and `success`. Failed rows carry an `error` with a code and message. Later steps can still be checked after a failure. A reference to an earlier failed create reports `UNRESOLVED_ALIAS`.

Supported operations cover scene edits (including cloning), assembly templates and instantiation, `spawn.setLimits`, reusable clip assets and bindings, material, group, parent, instance, environment, path, animation, volume, trigger, motion, physics, state, pressable, control, timer and navigation binding changes. Use `as` on create operations that return an ID, including `timer.create`. Upload assets before validation. Playback controls, live actions, reads, and nested batches return `UNSUPPORTED_BATCH_OPERATION`.

Change only the outer operation to `scene.applyBatch` to commit. Both accept up to 256 edits within the configured request limit (default 256 KiB). Edits must be valid in order. The server serializes edits, resolves aliases once and saves a changed draft once. Success returns `{aliases,revision}`. On failure no edit takes effect. Operation errors identify the failing zero-based index. Persistence failure leaves both the previous scene and viewer intact. A timeout can leave the outcome unknown. Inspect before retrying.

The bridge sends one transaction with any binary placements. The viewer preloads resources before applying changes together. A successful write confirms persistence. Check `diagnostics.sceneLoad` for asset failures. A lost connection recovers from a snapshot. Temporary `action.execute` still allows ordered partial completion.

### Assembly authoring

See the [floor example](examples/floors.json) for a complete request. These operations use the saved definition and work offline unless a tracked transform is required. The manifest stores shared materials and their per-object overrides. Callers should migrate to the scene interface for lights, `environment` for appearance and terrain, `parent.set` for hierarchy changes and `instances` for both population modes.

#### Shared materials

Create a named resource with `material.create` using `{"name":"Concrete","material":{"color":"#919190"}}`. Read through `material.list` or `material.get` with an ID. Patch a name or selected properties with `material.update` using the same fields and `id`. A missing texture or incompatible mesh rejects the edit for all users.

On a mesh, primitive or collection, pass `materialId` and optionally an inline `material`. Resolution applies defaults, shared properties and then inline overrides. Reads expose the resolved `material`, reference and `overrides`. A new binding starts a fresh override set. Patch only `material` to retain the current binding, including `textureId:null` to suppress a shared texture. Rebind to the same ID to reset overrides. Set `materialId:null` to keep the resolved appearance inline. `material.delete` takes `id` and rejects references unless `inline:true` detaches all users. GLB exports the resolved appearance. Clearing the scene removes the material library.

#### Selective reads

```json
{"operation":"scene.list","params":{"subtree":"Building","recursive":true,"filter":{"walkable":true},"fields":["id","name","position"],"space":"world","limit":50}}
```

Without parameters the result is the original array. Any query returns `{items,source,space,revision,next?}`. The subtree excludes its root. Set `recursive:false` for direct children. Filter by exact `type`, `name` (label for groups), authored `visible`, `materialId`, resolved `material` properties, `meshId`, `walkable`, `collidable` or `behavior` (animation, motion, physics, volume, trigger, pressable or control). Conditions combine with AND. Behavior matches follow references to participating entities. No placement rows expand. Missing selected fields are omitted.

The default space is parent-local. World queries compose authored transforms including pivots, excluding runtime offsets and animation. Tracked ancestors have no fixed authored world pose and return `TRACKING_UNAVAILABLE`. Use `scene.inspectTransform` for live placement. Results follow saved insertion order. Limit defaults to 100 and ranges from 1 to 1000. Repeat the same query with `cursor` set to `next`. A revision change or restart invalidates the cursor.

#### Relationships and deletion

`scene.dependencies` takes `id` and optional `kind` (default `entity`). It reports direct `inbound` and `outbound` edges with typed endpoints and a field path. Groups use entity IDs or labels. Use `kind:"material"`, `"mesh"`, `"texture"`, `"terrain"`, `"path"`, `"animation"`, `"sync"` or the behavior kind for other resources. State uses the key as ID. The environment uses `environment` for both fields.

```json
{"operation":"scene.delete","params":{"id":"Second floor","preview":true}}
```

Inspect `report.removed` for deleted entities and definitions. Each entry in `report.rewritten` identifies a trigger, its deletion flag and the zero-based action and target indices removed. Shared resources remain. To apply, omit `preview`, pass the returned `revision` to reject intervening edits and include `cascade:true` for groups. Preview and revision checks are standalone only. The response lists all removed entity IDs in `deletedIds`.

#### Cloning

```json
{"operation":"scene.clone","params":{"id":"First floor","label":"Second floor","offset":[0,3.4,0],"animations":true,"behaviors":"internal","externalReferences":"preserve"}}
```

The clone keeps the source parent, applies the world offset once to the root and preserves descendant local pivots. Omit the group label for an automatic unique label. The result has the new root `id`, a source-to-copy `ids` map and `external` behavior links. Meshes, textures, shared materials and saved paths stay shared. Placement edits are independent. Terrain-fitted copies keep the original fit until regeneration.

By default no tracks or behaviors copy. `animations:true` starts copied tracks from their authored startup state with fresh synchronization IDs. Absolute world paths retain their original coordinates. `behaviors:"internal"` selects volumes anchored to or owned by copied entities, motions, pressables, controls linked to copied tracks or pressables, triggers with copied source links and manual triggers targeting copied resources. Internal references are remapped in saved order. Other triggers remain on the source. State and saved timers remain shared. External behavior references are preserved by default. Use `externalReferences:"reject"` to fail on such links. Capacity violations, duplicate labels and conflicting controls abort the whole copy.

| Operation | Parameters and result |
| --- | --- |
| `scene.create` | Requires `type`. Meshes require `meshId`. Primitives accept `geometry`. Particle emitters accept `particles`. Also accepts `name`, `position`, `rotation`, `scale`, `pivot`, `material`, and `visible`. Supply `parent` to author a local transform under a group or player reference. Returns the complete object. |
| `scene.update` | Requires `id`. Patches any supplied name, transform, material fields, and visibility. Set `geometry` to patch a primitive or `meshId` to replace the uploaded mesh on an object or instance collection. Use `particles` to patch an emitter’s configuration. Returns the complete entity. Groups accept `label`, visibility, and transforms. |
| `scene.get` | Takes an ID or group label in `id` and returns the entity with authored parent-local transforms. |
| `scene.list` | Returns an array without parameters. See [selective reads](#selective-reads) for filtered pages. |
| `scene.getTransform` | Takes an ID or group label in `id`. Returns the local pivot and authored and evaluated transforms in parent coordinates. The `world` field contains both world poses with pivot `position` and a column-major, 4×4 `matrix` mapping local geometry coordinates to world coordinates. |
| `scene.inspectTransform` | Takes an ID or group label in `id`. Samples the viewer's latest world pivot and matrix after queued scene edits. Requires a connected viewer. |
| `scene.delete` | Takes `id`, removes a managed entity from the saved scene, and returns `{id, deleted: true, deletedIds}`. |
| `scene.clear` | Saves an empty scene, including removal of lights, navigation maps and shared materials, and returns `{removed}`. The terrain selection, floor and sky appearances, uploaded assets, and diagnostics remain available. |

### Transform ownership and frame order

| Driver | Properties and lifetime |
| --- | --- |
| Authored entity and parent | Supply the resting pivot, position, rotation and scale. Parent frames compose before child transforms. |
| Animation | One track per property. Keyframes own their property, translation owns position, and a path owns position plus rotation for tangent or upright orientation. Conflicting tracks fail validation. Pausing holds the sampled value. Deleting the track exposes the authored property. |
| Control | One control per bound finite, independent, once-only track. Its fraction selects the playhead. Temporary playback commands fail while bound. Removing the binding exposes underlying playback. |
| Reactive motion | One per entity. Adds a world-space displacement to the sampled pivot through the inverse parent transform. Stopping preserves displacement. Reset clears it and restores initial velocity. |
| Pressable | One per target. Adds depression in world meters along the transformed local axis after motion. Its contact box uses the resting pose. Interrupted contact cancels and the stroke returns. |
| Player | A position control takes priority, ends a ride and rejects player actions while bound. Otherwise a ride owns rig translation and suspends stick movement and turning. On release or completion the rig holds its position until movement resumes. Walking resolves foot height and smooths the displayed elevation. Physical tracking remains additive. |

On an immersive frame the viewer updates the ride or walking and tracked references first. Walking uses the most recently applied surface transforms. It then samples pressables, advances controls and reevaluates affected transforms without resampling hands. It integrates reactive motion, evaluates triggers and reapplies changed transforms before drawing. A tracked parent can retain its last known display pose while spatial tests require current tracking.

Effective visibility gates walking surfaces and their collision checks. Hiding a mesh does not disable volume membership, sight blocking, reactive collision targets, pressables or animation. Remove the corresponding relationship or disable the behavior to stop interaction. Floor visibility affects appearance only.

### Comparing saved and live placement

Use `scene.get` for the saved parent-local transform. Use `scene.getTransform` for authored and server-evaluated poses. Server evaluation can include sampled parent frames and pressable offsets. It cannot reproduce viewer-only movement, local playback overrides or control-driven playheads. To inspect those effects on an object or an ancestor, request the viewer's most recent evaluation.

```json
{"operation":"scene.inspectTransform","params":{"id":"Rail"}}
```

Example result for a group translated along X

```json
{
  "id": "object-7",
  "source": "runtime",
  "sampledAt": 1797206400123,
  "available": true,
  "tracking": "current",
  "world": {
    "position": [2.1,0,0],
    "matrix": [1,0,0,0, 0,1,0,0, 0,0,1,0, 2.1,0,0,1]
  }
}
```

`world.position` is the pivot in meters. The column-major matrix maps local geometry to world coordinates, so its translation may differ from the pivot. The timestamp is the viewer's evaluation time in Unix epoch milliseconds. The read does not advance simulations. A just-issued playback action can take until the next tick to appear. Hidden objects can still have valid transforms.

`tracking:"lastKnown"` means the viewer is holding a tracked ancestor's prior pose. The timestamp describes evaluation, not the age of that pose. Use `player.getParentFrames` for tracking timestamps. When the snapshot, entity or parent frame is unavailable the result contains `available:false`, `world:null` and a reason. A missing authored ID fails with `OBJECT_NOT_FOUND`. A disconnected viewer returns `DISCONNECTED`. There is no fallback to a server estimate.

### Primitive geometry

Object IDs persist across viewer reloads and bridge restarts. Names are optional and can repeat. Objects start at `[0,1.5,-2]` with identity rotation `[0,0,0,1]`, scale `[1,1,1]`, and visibility enabled. Default material is white `#ffffff` with roughness 0.5, metalness 0, and opacity 1. Roughness, metalness, and opacity are between 0 and 1. Set `material.doubleSided` to `true` to render both sides of each triangle without duplicating geometry. Planes, circles, rings, and teapots are double-sided by default. Other objects default to front-face rendering. The same option applies to explicit and procedural instance collections. Primitive geometry uses local shape coordinates. Raw meshes use their authored local coordinates.

| Type | Default geometry in meters | Orientation |
| --- | --- | --- |
| `box` | `width: 0.3, height: 0.3, depth: 0.3` | Width along X, height along Y, depth along Z. |
| `sphere` | `radius: 0.15` | Centered on the origin. |
| `cylinder` | `radiusTop: 0.15, radiusBottom: 0.15, height: 0.3` | Axis along Y, top at positive Y. Either radius can be zero if the other is positive. |
| `plane` | `width: 0.3, height: 0.3` | Double-sided XY plane, normal along positive Z. |

### Configurable primitive tessellation

Pass the fields below inside `geometry` to override defaults. Segment counts and polyhedron detail are integers. The upper limits bound the mesh generated for one object.

| Type | Dimensions in meters and defaults | Tessellation defaults and accepted ranges |
| --- | --- | --- |
| `cone` | `radius: 0.15, height: 0.3` | `radialSegments: 24` (3–96). The tip points along positive Y. Use 4 for a square pyramid. |
| `circle` | `radius: 0.15` | `segments: 24` (3–96) |
| `ring` | `innerRadius: 0.08, outerRadius: 0.15` | `segments: 24` (3–96) |
| `capsule` | `radius: 0.12, height: 0.3` between cap centers | `capSegments: 4` (1–12), `radialSegments: 12` (3–48) |
| `torus` | `radius: 0.15, tube: 0.04` | `radialSegments: 8` (3–24), `tubularSegments: 24` (3–96) |
| `torusKnot` | `radius: 0.15, tube: 0.025` | `radialSegments: 6` (3–16), `tubularSegments: 48` (12–128) |
| `tetrahedron`, `octahedron`, `dodecahedron`, `icosahedron` | `radius: 0.15` | `detail: 0` (0–4) |
| `roundedBox` | `width: 0.3, height: 0.3, depth: 0.3, radius: 0.04` | `segments: 1` (1–6) |
| `teapot` | `size: 0.15` (half its height) | `segments: 4` (2–8) |

Circles and rings lie in the local XY plane. A ring's inner radius must be smaller than its outer radius. A rounded box's corner radius may be at most half the shortest side.

```json
{"operation":"scene.create","params":{"type":"torus","geometry":{"radius":0.4,"tubularSegments":32}}}
{"operation":"scene.update","params":{"id":"object-1","geometry":{"tubularSegments":48}}}
```

Use a primitive's geometry fields to tune individual objects. To repeat one of these shapes through the instancing or scatter API, generate it as triangle geometry and upload it once as a reusable `meshId`.


Scene transforms and XR poses use the same right-handed application world. The XR renderer uses the browser's active `local-floor` reference space plus the player's locomotion transform, with Y up and initial forward along negative Z. Headset and controller poses include the same player transform, including any local seated height offset, so relative placements remain aligned with the world after walking, turning, or adjusting height. The offset is a browser preference and is outside scene definitions and bridge operations. Positions and offsets are meters in `[x,y,z]` order. Scale uses three positive values. Rotations are unit quaternions in `[x,y,z,w]` order. Browser recentering follows WebXR's active reference space. Each pose sample reads the same space used to render the scene.

For one-time relative placement, set position to an object such as `{"ref":"leftController","offset":[0,0,0]}`. Supported device references are `headset`, `leftController`, and `rightController`. Offsets are in device-local coordinates. A headset offset of `[0,0,-1]` places the object one meter along the headset's forward axis. The handler samples a fresh frame, resolves the position once, and returns the absolute position. The object remains stationary as the device moves. Missing tracking returns `TRACKING_UNAVAILABLE`.

Scene create and update also accept `{"ref":"markedPosition","offset":[0,0.5,0]}` to place an object half a meter above the confirmed mark. Mark offsets use world axes. The reference resolves once at execution, so replacing the mark leaves existing objects stationary. Missing confirmation returns `MARK_UNAVAILABLE`.

`player.getMarkedPosition` takes no parameters. Its result is `{"available":true,"position":[2.25,1.5,-3.75]}` when a mark is confirmed or `{"available":false,"position":null}` before confirmation. The previous confirmed mark remains available during replacement. It survives bridge reconnects while the client is running. Mark visuals are application-owned and survive `scene.clear`.


## Flat floor appearance

Read `environment.get` for the saved `floor`, `floorVisible`, `terrain`, `sky`, `viewDistance` and `fog`. `environment.update` replaces only supplied sections, together in one save. `environment.reset` restores the grid, visible floor, no terrain, default sky, automatic clipping and no fog. Select specific sections with `{"sections":["sky","terrain"]}`. All six survive `scene.clear`.

Set the camera far plane and radial fog together in meters.

```json
{"operation":"environment.update","params":{"viewDistance":350,"fog":{"color":"#bacbd8","startDistance":100,"endDistance":300}}}
```

- `viewDistance` sets the forward clipping distance on both desktop and Quest. It must exceed the 0.05 m near plane and can be at most 2,000,000 m. The default `null` uses 30 m on desktop and 50 m in VR on flat ground. With terrain both use the horizontal diagonal plus 50 m.
- `fog` defaults to `null` (off). Supply all three fields to enable it. Use a six-digit hex color and `0 ≤ startDistance < endDistance ≤ viewDistance`. Start and end must remain distinct at single precision. Automatic mode uses the shorter applicable range across both viewers. On flat ground set an explicit viewing distance for fog beyond 30 m.
- Fog increases smoothly from zero to full strength with straight-line distance from each eye or the desktop camera. It covers world geometry, ground, terrain, instances and particles. Additive particles fade out. The infinite sky remains clear. Match the fog color to the horizon to soften the transition at the far plane.
- Updates take effect live and save with the scene. The server checks the combined settings, including terrain changes. Shorten or disable fog in the same request when reducing the range. Use `{"fog":null}` to disable fog alone or `{"sections":["fog","viewDistance"]}` with `environment.reset` to restore both defaults.

The scene starts with a one-meter grid at world Y = 0. Read its saved appearance with `environment.get`. Use `environment.update` with one of these payloads.

| Parameters | Appearance |
| --- | --- |
| `{"floor":{"color":"#506437"}}` | Solid color |
| `{"floor":{"textureId":"<ID from texture.list>","tileSize":2}}` | Texture repeated every two meters along X and Z |
| `{"floor":null}` | Default grid |

Textures use the existing upload API. Tile size is in meters and can range from 0.01 to 1,000. Tiles are anchored to the world as the floor recenters during walking. The floor appearance is saved with the scene and survives `scene.clear`. The flat floor is at Y = 0. When a heightmap is active, its surface uses the same color or texture. A null floor appearance gives the terrain the default solid floor color.

To hide the flat ground plane and its grid, send:

```json
{"operation":"environment.update","params":{"floorVisible":false}}
```

Use `floorVisible:true` to show the flat floor with its saved appearance. `environment.get` reads the saved preference, which defaults to true and survives `scene.clear`. An active heightmap displays its own surface and always covers the flat floor. The visibility setting affects rendering. Movement and spatial marking can still use the invisible flat surface at Y = 0.

## Heightmap terrain

Import a single gzip-compressed, row-major grid of little-endian unsigned 16-bit elevations. The first sample is the northwestern or minimum-X/Z corner. Columns run along positive X, rows along positive Z, and the grid contains exactly `rows × columns` samples. The import limit is 22 million samples and 48 MiB compressed. Use `terrain.list` to find uploaded terrain IDs.

```json
{"operation":"terrain.upload","params":{"path":"/absolute/path/to/height.u16.gz","manifest":{"columns":5324,"rows":3916,"spacingMeters":1,"elevationOffsetMeters":542,"elevationScaleMeters":0.01}}}
```

Select the asset with a world-space XYZ origin and a world-space XZ spawn inside the map. At a sample, world Y is `origin[1] + elevationOffsetMeters + sample × elevationScaleMeters`. The example subtracts the grid's elevation offset so the lowest representable sample is at world Y = 0.

```json
{"operation":"environment.update","params":{"terrain":{"terrainId":"<ID from terrain.list>","origin":[0,-542,0],"spawn":[2600,1900]}}}
```

`environment.get` returns the saved selection. The viewer keeps the current surface and player position while loading, then places the player at the new spawn. A load failure leaves the current surface in place and the viewer reports a loading error. Use `environment.update` with `{"terrain":null}` to restore the flat floor. Existing scene objects keep their authored positions.

```json
{"operation":"terrain.getHeight","params":{"x":2600,"z":1900}}
```

The server returns `{"available":true,"y":42.5}`, `{"available":false,"reason":"outside"}`, or `{"available":false,"reason":"noTerrain"}`. Queries work with the viewer disconnected. The server samples the saved selection and caches its decoded grid after the first in-bounds query. A query can reflect a new saved terrain while the viewer is still displaying the previous terrain during loading or after a load failure. The server uses the same triangle interpolation as browser ground-following and Spatial Mark Mode. Thumbstick movement stops at the map edge unless walkable geometry extends beyond it, and the seated height offset stays additive. Spatial Mark Mode first intersects the terrain, then uses its ordinary vertical adjustment.

## Sky appearance

Use `environment.get` to read the saved sky and `environment.update` to apply a color gradient or a static panorama.

```json
{"operation":"environment.update","params":{"sky":{"horizon":"#cad5de","overhead":"#18366f"}}}
```

The sky blends from the horizon color when looking straight ahead horizontally to the overhead color straight up. Below the horizon, the background uses the horizon color. Use the same color for both fields for a solid sky, or pass `{"sky":null}` to restore the default blue-gray background. The sky is saved with the scene and survives `scene.clear`.

For a star field or cloud panorama, upload a seamless 360° equirectangular image with a 2:1 width-to-height ratio through the texture API. The center of the image faces the initial forward direction when yaw is zero. The optional yaw rotates the sky around world Y, in degrees from −360 to 360. The panorama stays fixed in world direction at infinite distance as you walk or turn.

```json
{"operation":"environment.update","params":{"sky":{"textureId":"<ID from texture.list>","yaw":90}}}
```

## Controller input modes

Use `input.getMode` without parameters to read the controller mode. Use `input.setMode` with `{"mode":"admin"}` or `{"mode":"default"}` to switch it. Both return `{"mode":"default"}` or `{"mode":"admin"}` from the connected viewer. Each immersive session starts in Default. Admin routes controller buttons to the built-in tools and suppresses controller button events for future scene triggers. Returning to Default closes Admin Settings and cancels an unfinished mark while retaining the confirmed position. Held buttons must be released before they can act in the new mode.

## Navigation maps

### Try the courtyard

Open [the two courtyard requests](examples/navigation-courtyard.json) in a clean project with the default ground. They are separate JSON requests. Baking runs outside batches. The [release report](benchmarks/navigation-release.md) includes the automated demo and performance measurements.

1. Send the first object to `POST /execute`. Copy `result.mapId` into the second object's `<map ID>` field.
2. Preview the second object's `params` with `scene.validateBatch`. Check `valid:true`, then send the second object unchanged. Keep `result.aliases.trip` and `result.aliases.arrival` for inspection.
3. In a newly loaded viewer, the blue rover travels from X = −2 to X = 2 at Z = −3. After four seconds of movement it lights the green sphere. Once the map has loaded, movement and the arrival handler continue offline. Start a fresh viewer to replay from the authored start.
4. Use `navigation.inspect` with the trip ID and `includeWaypoints:true`. Check `trigger.inspect` with the arrival ID and `state.inspect` with `{"key":"arrivals"}`. A completed trip reports `arrived` and increments the counter once. Reconnecting to the same bridge preserves the count. Restarting the server resets transient state. A retained viewer keeps an unchanged binding's progress without replaying its last event.

| Symptom | What to check |
| --- | --- |
| No movement | Check viewer connection, binding ID, `autoStart`, `status` and `reason`. If startup was skipped, restore the map and submit `navigation.goTo`. |
| Stale or unavailable map | Read `navigation.getMap` and `staleReason`. Verify all of `scene-data/navigation/` transferred. Restore missing inputs and rebake with the original ID. For a fresh map check the viewer download and reconnect. |
| No route | Compare the foot and destination with `navigation.findPath`. Inspect a small diagnostic region at each end and check clearance, support, snap distance and direction of allowable drops. |
| The route exists but movement stops | Inspect `blockerId` and the blocker's live transform. Restore tracking or clear the obstruction, then request travel again. |
| Arrival action seems missing | Compare `lastTerminal.requestId` with `trigger.inspect.last.match`. Check enablement, condition, cooldown, one-shot consumption and `last.error`. |

### Bake and manage maps

Bake a saved map without a connected viewer. Use world XYZ coordinates in meters, with Y up. Use [route queries](#navigation-route-queries) to test connectivity and [viewer diagnostics](#navigation-diagnostics-and-overlay) to inspect the result. Use [group navigation](#group-navigation) to follow routes offline.

```json
{
  "operation": "navigation.bake",
  "params": {
    "name": "Courtyard",
    "bounds": { "min": [-10, -1, -10], "max": [10, 7, 10] },
    "resolution": 0.25,
    "profile": {
      "radius": 0.3, "height": 1.2, "maxSlopeDegrees": 30,
      "maxStep": 0.2, "maxDrop": 0.3
    }
  }
}
```

| Operation | Parameters and result |
| --- | --- |
| `navigation.bake` | Supply all settings above. Omit `mapId` for a new map. Include an existing `mapId` for an atomic replacement with the same ID and incremented generation. Returns the saved summary. |
| `navigation.getMap` | Send `{"mapId":"<map ID>"}` to read a summary, including stale maps. |
| `navigation.listMaps` | Send `{}` for summaries in creation order. |
| `navigation.deleteMap` | Send `{"mapId":"<map ID>"}` to remove the saved map and return its `mapId`. |

Each summary includes settings, `mapId`, `generation`, `sourceRevision`, `fresh`, `staleReason`, `columnCount`, `layerCount`, `edgeCount`, `regionCount` and `byteLength`. Columns start at minimum X/Z and include the maximum when aligned. Bounds limit foot positions. Each eligible height in a column contributes one layer. Edges are directed. Regions count mutually reachable layers, so a one-way drop may connect separate regions. An empty map has zero layers and regions. Use `scene.summary` for saved maps and `scene.dependencies` with `{"kind":"navigationMap","id":"<map ID>"}` for bake inputs. Stale dependencies describe the last bake.

All numbers must be finite. Supply increasing bounds on all axes, positive resolution, radius and height, slope from 0 inclusive to 90 exclusive in degrees, and nonnegative step and drop in meters. Use a nonblank name up to 128 characters. Limits are 32 maps per scene and 131,072 sampled columns, 262,144 layers, 1,600,000 edges, 300,000 input triangles and 32 MiB encoded per map. A `NAVIGATION_LIMIT` error identifies the limit. Try a smaller area, coarser resolution or simpler geometry. Only one bake runs at a time. A second returns `BUSY`. Map operations are standalone.

`api.capacity` returns the map quota in `navigationMaps`, the saved binding quota in `behaviors.navigation` and the numerical limits in `navigationLimits`. Its `map` section covers bake and storage limits, `query` covers search, endpoint and diagnostic limits, and `frame` covers local scheduling. For larger regions start at 0.5 m and verify that narrow passages remain connected before choosing a finer grid.

When a uniform grid would exceed 131,072 columns, the baker automatically divides the same map into tiles. The requested `resolution` is the fine spacing. Open tiles use the largest whole multiple up to eight times that spacing and at most 2 m. Tiles touching static geometry bounds, terrain boundaries or varying terrain heights use fine spacing, including a margin for the agent radius. Adjacent grids share samples along their boundaries. Each crossing still requires a valid passage in its travel direction. Map IDs, bindings, actions and save operations work as usual.

`columnCount` counts unique baked columns. All tiles together must fit the existing map limits. Large meshes with broad bounds or continuously varying terrain can force extensive refinement. In that case try a coarser resolution. Inspect a small region with `navigation.debug` or `navigation.findPath` diagnostics to see actual spacing and connectivity. A rebake replaces the whole map.

The bake uses terrain or implicit ground at Y = 0 even with a hidden grid. Visible static `walkable` primitives and meshes supply extra heights. Static `collidable` surfaces constrain an upright cylinder. Geometry near the bounds can affect clearance even when its pivot lies outside. The sampler checks the center and 16 rim probes for support, sweeps the body along slopes and steps, and requires both adjacent cardinal passages for diagonal travel. Very small footprint holes between probes can be missed. Use consistently wound closed meshes for solid interiors.

Moving or action-controlled support fails with `NAVIGATION_UNAVAILABLE` and the affected IDs. Transform tracks, motion, pressables, tracked parenting and visibility actions also apply through ancestors. Movable solids are recorded as live blockers and excluded from static clearance. A fresh bake restores the authored visibility of its support and ancestors. Runtime visibility actions on them return `NAVIGATION_CONFLICT`.

Relevant edits mark maps stale atomically. Changes to static world geometry, terrain placement, support flags or blocker classification can invalidate a map. Color changes, live blocker motion and normal restarts preserve freshness. The source revision records when inputs were captured. The bridge compares fingerprints before publishing. Conflicting edits during a bake return `NAVIGATION_CONFLICT`. Failed replacements preserve the previous generation. Batch previews leave maps untouched. Applied batches consider the final scene. `scene.clear` removes maps.

Copy all of `scene-data/`, including `navigation/`, with the bridge stopped. Missing or corrupt payloads leave a readable summary with `fresh:false` and `staleReason:"invalidPayload"`. Other reasons include `inputsChanged`, `assetUnavailable` and a detailed `inputsUnavailable` message. Restore required assets and explicitly rebake with the same ID to refresh a stale map.

### Navigation route queries

Use `navigation.findPath` without a viewer. Supply the saved map ID, start and destination in world meters at foot level. For example, query the courtyard above after replacing the placeholder ID.

```json
{
  "operation": "navigation.findPath",
  "params": {
    "mapId": "<map ID>",
    "start": [0, 0, 0],
    "destination": [4, 0, -6],
    "snapDistance": 0.35
  }
}
```

The result echoes `mapId`, `generation`, `start` and `destination`. Each resolved graph anchor appears as `resolvedStart` or `resolvedDestination`. On success, `found:true` includes ordered world XYZ `waypoints` and `length` in meters. The polyline starts and ends at supported foot positions, including the validated connectors between those positions and the graph anchors. Projection from an off-surface request to foot height adds no travel distance. The same foot position needs one waypoint and zero travel.

- `snapDistance` is a nonnegative 3D distance, defaulting to one local grid spacing at each endpoint. An explicit value smaller than the open tile spacing can leave an endpoint without an anchor. Both requests must be inside the bounds. The sampler checks local support at each requested X/Z, then tests nearby anchors by distance, breaking ties by X, Z and Y. A connector must pass footprint, solid clearance, step and drop checks in its direction of travel. Endpoints resolve independently before graph search. An unreachable deck stays selected.
- On tiled maps, directed A* first chooses a corridor using distances between tile centers. A second search minimizes 3D segment length between anchors inside that corridor. If disconnected surfaces prevent passage, the planner retries across the full graph within the remaining query budget. A tiled route can be longer than the global minimum. On uniform maps directed A* minimizes total 3D segment length between anchors. It uses straight-line distance as a lower bound, fixed neighbor order and stable node order for ties. Waypoints preserve validated bends, including vertical steps. Live obstacles do not affect this saved-map query.
- `found:false` includes a `reason`. Check `outsideBounds` for out-of-range points, `noSupport` for absent support or samples beyond snapping distance, `insufficientClearance` for invalid foot poses or blocked connectors, and `noRoute` for disconnected anchors. If both endpoints fail, the start reason takes precedence.
- An unknown ID returns `OBJECT_NOT_FOUND`. A stale map returns `NAVIGATION_STALE`. A failed payload read or verification returns `NAVIGATION_UNAVAILABLE`. Maps baked before 0.2.105 lack connector geometry and show `staleReason:"rebakeRequired"`. Rebake with complete settings and the same ID.
- `NAVIGATION_BUDGET` means the query exceeded a limit. Reachability remains unproven. Per endpoint, at most 8,192 candidates and 256 connector attempts are considered. Search allows 65,536 expanded layers, 524,288 directed edge visits, 1,048,576 edge segments and 4,096 output waypoints. Try smaller maps, a coarser bake or a shorter snap distance.

Set `destinationFallback:"nearestReachable"` on a route query or saved navigation binding to handle an unreachable destination. The router selects the node reachable from the start with the smallest 3D distance to the original destination, whether it lies inside or outside the map. Ties sort by X, then Z, then Y. The fallback plans one route to the winning node. It uses directed reachability and shares the normal graph budgets. Route results and live inspection report `fallbackDestination` alongside the original destination and resolved graph anchor.

Set `smoothPath:true` on a route query or saved navigation binding to skip grid waypoints where a straight segment passes the map's footprint, clearance and ground support checks. Shortcuts preserve changes in surface height that require a bend or step. The planner tries up to 64 shortcuts. It reserves up to 16 checks for the final stretch when it reaches the forward search limit, and keeps validated grid segments where it finds no shortcut. Live blockers still apply as the group moves. The default is `false`.

### Navigation diagnostics and overlay

Add `"diagnostics":{"min":[-1,-1,-7],"max":[5,3,1]}` to the query parameters for local connectivity details. The result's `diagnostics` contains `bounds`, `layers` with world `position`, map-local `region` number and directed `reachable` flag from the resolved start, `crossings` with `from`, `to` and `allowed`, and `blocked` positions where candidate support failed the bake checks. Reachability considers the entire graph. Only samples and neighbor pairs in the requested box are returned. Diagnostics allow 1,024 horizontal columns, 2,048 displayed samples including blocked points and 8,192 directed crossings. Reachability uses the same layer and edge visit budgets as search. Reduce the box for dense maps.

For a temporary viewer overlay, send the following request. Omit both endpoints for a connectivity view from the first displayed layer. Omit `bounds` only when the entire map fits the diagnostics limits.

```json
{
  "operation": "navigation.debug",
  "params": {
    "enabled": true,
    "mapId": "<map ID>",
    "bounds": { "min": [-1, -1, -7], "max": [5, 3, 1] },
    "start": [0, 0, 0],
    "destination": [4, 0, -6],
    "snapDistance": 0.35
  }
}
```

Green crosses indicate reachable layers and gray crosses indicate other layers. Red crosses show rejected samples. Short red marks point from a layer toward a rejected neighbor. Blue-gray lines show permitted travel. The route is yellow, connectors and snapped anchors are cyan, and requested endpoints are white. The viewer returns `layerCount`, `rejectedCount` for directed crossings, map ID and generation, and the local `route` result when endpoints were supplied.

A connected viewer is required to issue debug commands. The viewer downloads and verifies the selected generation on demand. The displayed overlay and loaded solver can operate locally after disconnect. Send `{"operation":"navigation.debug","params":{"enabled":false}}` to release the overlay. The map remains loaded while bindings use it. Replacement, invalidation, deletion or clearing the scene also removes it. Debug selections and query results are temporary.

### Group navigation

Use `navigation.create` to bind an upright root group to a saved map. A loaded viewer plans and moves locally, including after disconnection. To try the courtyard map above, place the group pivot at `[0,0.4,0]` and substitute the returned group and map IDs.

```json
{
  "operation": "navigation.create",
  "params": {
    "groupId": "<group ID>",
    "mapId": "<map ID>",
    "destination": [4, 0, 0],
    "speed": 0.8,
    "arrivalRadius": 0.2,
    "pivotOffset": [0, 0.4, 0],
    "faceRoute": true,
    "autoStart": true
  }
}
```

Supply `groupId`, `mapId`, a destination, positive speed in meters per second and a nonnegative arrival radius in meters. Use a world XYZ foot position or `{"ref":"entity","id":"<entity ID>"}`. The viewer samples the entity's evaluated world pivot once per request. Choose an accessible ground-level marker. Optional `snapDistance` follows the [route query rules](#navigation-route-queries).

The default `pivotOffset` is zero. It runs from foot to group pivot along the group's yaw-local axes, in world meters regardless of group scale. With `faceRoute:true`, local −Z faces horizontal travel. Vertical segments retain the last yaw. Both `faceRoute` and `autoStart` default to false.

| Operation | Saved behavior |
| --- | --- |
| `navigation.create` | Return the binding's `id`, `definition` and revision. Use the binding ID for actions and inspection. |
| `navigation.get`, `navigation.list` | Send `{"id":"<binding ID>"}` or `{}` respectively. List order is creation order. |
| `navigation.replace` | Send `{id, definition}` with complete settings. Even an identical replacement resets the viewer to the authored pose and applies the startup policy again. |
| `navigation.delete` | Send `{id}` to remove an unreferenced binding and restore the authored group pose. |

Use one binding per upright root. While bound, even when idle, remove the binding before changing the root position, rotation, pivot or parent, or adding transform animation, motion or a pressable to the root. Controls that drive transform tracks conflict as well. Child animations remain available. Moving support is unsupported. A collidable descendant can change a map's blocker classification when bound. If that makes the map stale, rebake it before requesting travel.

Use `scene.dependencies` with `kind:"navigation"` and the binding ID for map, group, destination and action references. `scene.summary` lists saved bindings under `navigation`. `scene.delete` previews report protected references in `report.blockedBy`. Edit or remove those dependents first, including references in either branch of a conditional. A clone with `behaviors:"internal"` copies an owned binding, shares its map and remaps internal entity destinations. It starts from the copied authored pose. Point destinations remain absolute. `scene.clear` removes maps and bindings.

### Navigation actions and inspection

Use a [shared position expression](#shared-position-expressions) for `navigation.goTo.destination`. A saved binding accepts a literal or an entity reference with optional offset.

Use these temporary actions in triggers or through `action.execute`. The first starts a new request from the current foot position and supersedes any pending request. The second cancels planning or travel and holds the current pose. Cancellation emits no terminal event.

```json
{"operation":"action.execute","params":{"actions":[{"type":"navigation.goTo","target":"<binding ID>","destination":[2,0,-3]}]}}
```

```json
{"operation":"action.execute","params":{"actions":[{"type":"navigation.stop","target":"<binding ID>"}]}}
```

Use `{"type":"navigation.relocate","target":"<binding ID>","position":[3,0,-4]}` to place the foot immediately. The action resolves a [shared position expression](#shared-position-expressions) once, then cancels startup, planning or travel without emitting a terminal event. A failed expression leaves travel unchanged. The binding holds idle with its current yaw and yaw-local pivot offset. The next route starts at that foot. This is a viewer-only teleport with no sweep, map requirement or support check. Choose a reachable location with clearance. Inspect `foot` and `pivot` for placement. The previous request ID, destination and last terminal event remain historical.

Acceptance acknowledges the request. Check its progress separately.

```json
{"operation":"navigation.inspect","params":{"id":"<binding ID>","includeWaypoints":true}}
```

Inspection returns viewer-local `status`, `requestId`, map `generation`, `destination`, world `foot` and `pivot`, and `traveled` and `remaining` in meters. Check `sampledDestination`, `resolvedStart`, `resolvedDestination`, `reason`, `resetReason` and `lastTerminal` when present. Waypoints require explicit opt-in. Request IDs are scoped to one binding in the viewer. Without a viewer inspection returns `DISCONNECTED`.

Planning rotates through pending requests with at most eight slices per frame. The solver yields at intervals of 512 endpoint scans, four connector attempts, 64 search expansions, 512 edge visits or 512 bends within an edge. These are work counts. Map loading, sorting, route reconstruction, collision checks and action execution also take time. Travel advances once per full frame before spatial checks, with elapsed time capped at 0.1 seconds. The group can cross several segments in one frame. Arrival uses the remaining route length and holds the pose at the arrival radius. A short route can finish on the first frame.

- `idle` covers manual startup, stop and failed startup. Check for `mapStale` or `mapUnavailable`.
- `planning` and `moving` indicate an active request. A planning failure gives `unreachable` with a reason.
- `arrived` holds the arrival pose. `blocked` holds the last pose after map invalidation or replacement, with `mapStale` or `mapReplaced`. A stale map rejects new travel. After rebaking, send a new request to resume.
- Reconnecting the same viewer preserves surviving requests. A fresh viewer starts with saved settings. Replacement reports `resetReason:"bindingReplaced"`. Temporary movement never changes the saved group transform. Use `scene.inspectTransform` for its live transform.

### Live blockers and navigation events

The viewer samples visible movable solids once per movement phase after evaluating animations, controls, pressables and motion. Each traveler sweeps its upright map profile along every proposed segment, including the initial snap and any corners. The group ignores its own descendants. Other moving groups contribute their collidable geometry at the start of the phase.

An obstruction stops the group at the last clear position. Check `navigation.inspect` for `status:"blocked"`, `reason:"obstruction"` and `blockerId`. If the viewer cannot sample a blocker, for example because tracking is unavailable, it holds position with `reason:"blockerUnavailable"` and the affected ID. Travel resumes only on a new request. Static path queries omit live obstacles.

Subscribe to `arrived`, `blocked` or `unreachable` with a saved trigger. For example, reopen a door by seeking its paused track and retry the trip once.

```json
{
  "operation": "trigger.create",
  "params": {
    "source": {"type":"navigation","navigation":"<binding ID>","event":"blocked"},
    "once": true,
    "actions": [
      {"type":"animation.seek","target":"<door animation ID>","time":0},
      {"type":"navigation.goTo","target":"<binding ID>","destination":[2,0,-3]}
    ]
  }
}
```

Each request emits at most one terminal event. Handlers run after timers and before updates, in binding creation order and then trigger creation order. Conditions, enablement, one-shot consumption and cooldown apply normally. A handler can request travel for the next movement phase. Cancellation and supersession emit nothing. Reconnection does not replay events.

Read `trigger.inspect.last.match` or `navigation.inspect.lastTerminal` for the completed request's `requestId`, `event`, world foot `position` and any `reason` and `blockerId`. These details survive a handler starting another request. Check the trigger's action outcome separately, especially when a stale map prevents a retry. Edit or remove source references before deleting the binding.

## Walkable surfaces

Use `scene.create` or `scene.update` to set two independent booleans on any individual primitive or uploaded `mesh`. Both default to `false`, including in older scenes. Inspect them through `scene.get` or `scene.list`. They save with the object. Groups, instance collections, scatter, lights and emitters do not accept either flag. Group transforms and visibility affect their children. A hidden object or one under a hidden ancestor is excluded, as is deleted geometry.

- `walkable` lets upward-facing triangles support thumbstick walking. For uploaded geometry, wind the triangles counterclockwise as viewed from above. Shading normals and double-sided rendering do not change support.
- `collidable` blocks the vertical line from the player's feet to tracked head height including the seated offset. Use it for walls and low ceilings. Set both flags on solid stairs and decks so their tops support walking and their sides and undersides block passage. A reachable riser clears the feet during a step. With only `walkable` set, the player can pass through the geometry on a different supporting surface. These flags do not configure motion collision triggers.

The viewer samples below the proposed headset X/Z. It chooses the highest eligible surface within **0.25 m up or down** from the last resolved foot height, including terrain or the default Y = 0 ground when no heightmap is active. Hiding the decorative flat floor leaves that ground in place. Slopes up to **45°** qualify. A high bridge stays out of reach from below. On the bridge the same rule keeps the player above the lower floor. Leave headroom below collidable floors.

Each input displacement is divided into increments of at most 2.5 cm. At an unsupported edge the viewer tries sliding along X then Z, otherwise it stops. The rig eases toward each new support height while the next step uses the exact height. There is no fall or automatic descent. Removing support can leave the player stranded until a reachable surface is restored or the player is repositioned. Walking runs locally after load, including during disconnection, and never saves player motion.

### Stairs, ramp and overlapping decks

Send these `scene.create` parameters individually in order. Start at the origin facing negative Z. Two 18 cm box steps lead to a 30° plane ramp. Its 6 m length gains 3 m and ends at the upper platform. The lower floor continues underneath the platform. Approach it from the side to walk below the deck.

```json
[
  {"type":"box","name":"Lower floor","position":[0,-0.1,-5],"geometry":{"width":8,"height":0.2,"depth":12},"walkable":true,"collidable":true},
  {"type":"box","name":"Step 1","position":[0,0.09,-1.15],"geometry":{"width":2,"height":0.18,"depth":0.3},"walkable":true,"collidable":true},
  {"type":"box","name":"Step 2","position":[0,0.18,-1.45],"geometry":{"width":2,"height":0.36,"depth":0.3},"walkable":true,"collidable":true},
  {"type":"plane","name":"Ramp","position":[0,1.86,-4.198076],"rotation":[-0.5,0,0,0.8660254],"geometry":{"width":2,"height":6},"walkable":true,"collidable":true},
  {"type":"box","name":"Upper platform","position":[0,3.26,-8.796152],"geometry":{"width":4,"height":0.2,"depth":4},"walkable":true,"collidable":true}
]
```

To remove foot support while keeping a solid obstruction, send `scene.update` with `{"id":"<platform ID>","walkable":false}`.

Use static geometry. Moving surfaces do not carry players. This check has no shoulder radius and does not constrain physical room-scale movement, teleportation or scripted rides. Features narrower than a sampling increment can be missed by foot sampling. Walls use a continuous sweep within each increment. Dense meshes use a local triangle index. Simple surfaces still cost less to load and test.

Use `{"operation":"player.inspectLocomotion"}` for a read-only viewer sample. Desktop or unavailable headset tracking returns `available:false` with `reason:"trackingUnavailable"`. With tracking, `footY` is the resolved world foot height and `displayY` the smoothed ground height before the seated offset. The viewer probes the current headset X/Z at that foot height without moving the rig. `support` is `terrain`, `floor`, `entity` (with `entityId`), `unsupported` or `placed` for a scripted placement. `slopeDegrees` is null without support. `candidates` counts nearby surface meshes in that probe.

`lastBlocked` starts null and retains the last rejected substep, including before sliding. It resets on a position jump, terrain reset or XR session change. `edge` means no reachable support, `steep` an excessive grade, and `step` an excessive rise. For a swept collision the resolver classifies elevated bounds as `ceiling`, a walkable obstacle extending above the step limit as `step`, and other obstructions as `wall`. These are geometric classifications. A single combined mesh can give less specific results. A disconnected bridge cannot request diagnostics. Walking continues locally.

## Thumbstick movement and input

`scene.getLocomotion` reads the saved walking and smooth turning settings. Each has an independent `enabled` flag and `speed`. Walking uses the left stick and measures speed in meters per second (greater than 0, up to 20). Smooth turning uses horizontal deflection on the right stick and measures speed in degrees per second (greater than 0, up to 360). Scenes without saved settings use enabled walking at 5 m/s and enabled turning at 90°/s.

`scene.setLocomotion` takes a partial configuration in `locomotion`. Include only the fields you want to edit. Changes save with the scene and apply to the connected viewer. Pass `{"locomotion":null}` to restore defaults. `scene.clear` preserves these settings. They govern thumbstick movement only. Room-scale motion, teleporting, and scripted rides work independently.

To set an explicit spawn for the next immersive session, send `{"locomotion":{"spawn":[2,0,-3]}}` to `scene.setLocomotion`. X and Z locate the floor point beneath the first tracked headset pose. Y is the authored floor height in world meters. The player retains their tracked head height and seated offset. Choose a point with walkable support and enough clearance. The XYZ spawn takes precedence over the terrain's XZ spawn. Set `spawn:null` to restore the scene's default without changing walking or turning. Changing the saved spawn leaves the current session in place.

This `scene.setLocomotion` payload disables walking while retaining smooth turning.

```json
{ "locomotion": { "walking": { "enabled": false } } }
```

`input.getThumbsticks` reads the latest sample from the connected viewer. Each hand, `left` and `right`, returns `{"available":true,"x":0,"y":0,"pressed":false}` for a tracked stick or `{"available":false}` when unavailable. Axes range from −1 to 1, with right and down positive. The sample includes the physical click and is available in either input mode. Without a connected viewer, the operation returns `DISCONNECTED`.

This `trigger.create` source runs the trigger's actions locally when the left stick enters the right direction in Default mode.

```json
{ "type": "thumbstick", "hand": "left", "direction": "right", "event": "enter" }
```

Directions are `left`, `right`, `up`, and `down`. Each direction independently enters at 0.65 and exits at 0.45 of deflection along its axis, so a diagonal can enter two directions. Use an `exit` trigger to clean up a held effect. Tracking loss, session end, and entering Admin emit exits for active directions. A direction must return to or below its release threshold before a held stick can enter again after tracking resumes or Default mode returns. Thumbstick triggers work independently of the saved walking and turning flags. For physical stick clicks, use the existing controller button source with `"button":"thumbstick"`.

## Scene triggers and actions

The bridge saves volume and trigger definitions with the rest of the scene. An ordered action list belongs to its trigger. The viewer evaluates triggers and executes actions locally. Action effects, cooldown progress, overlap history, and one-shot consumption exist only in the running viewer. Reloading the viewer restores authored defaults. `scene.clear` clears saved behaviors along with scene objects.

Deleting an entity, animation, volume, or trigger removes actions that reference the deleted item. A trigger is removed if it loses its source or all its actions. Surviving actions keep their authored order. Deleting an entity also removes its pressable and any detection volume anchored to it or owned by it. Loading rejects invalid saved relationships and identifies the affected definition. Temporary tracking loss leaves definitions intact.

Use `volume.create` with an anchor and a shape. The following example attaches a two-meter cone to a managed entity's evaluated pivot.

```json
{"anchor":{"ref":"entity","id":"object-1"},"shape":{"type":"cone","length":2,"halfAngle":30},"debug":true}
```

The cone starts at the anchor origin and extends along local negative Z. Its half-angle uses degrees. A sphere uses `radius`. A box uses `dimensions` in local X, Y, Z order. Sphere and box volumes are centered on the anchor. Debug outlines default to hidden. Use an empty group as an independently positioned, parented, or animated anchor. A volume can also anchor directly to `{"ref":"headset"}`. Supported references are `player`, `headset`, `leftController`, and `rightController`.

Volumes are explicit. Groups and render geometry create no detection volumes automatically. Set optional `owner` to a saved group reference such as `{"ref":"entity","id":"group-17"}`. The owner provides state routing. The anchor supplies the transform and can refer to a different entity or tracked device. A definition can include up to 32 named `properties` with finite number, boolean, or string values. Keys are 1–128 characters. Properties are fixed at runtime. Change them through `volume.replace`.

Volumes start enabled unless authored with `enabled:false`. `volume.enable` and `volume.disable` take a volume ID as `target` and change detection in the viewer only. `volume.inspect` takes `{id}` and reports `enabled` and `authoredEnabled` with `source:"runtime"`. Compatible reconnects preserve live enablement. Replacing a volume or loading a fresh viewer restores its authored value. Rendering and debug outlines are independent of detection.

Box and sphere volumes can also join named sets for [spatial queries](#spatial-queries).

Use the returned volume ID in a spatial trigger.

```json
{
  "name": "Alarm when the player enters",
  "source": {
    "type": "spatial",
    "event": "enter",
    "volume": "<volume ID>",
    "targets": [{"anchor":{"ref":"headset"}}]
  },
  "actions": [{"type":"particles.setEnabled","target":"object-2","value":true}]
}
```

- Spatial sources support `enter` and `exit`. Use `targets` for an ordered array of 1 to 1,024 target definitions. Each target is a point unless you provide a local `dimensions` array, which makes it an oriented box. An optional local `offset` moves either target. Tests use evaluated transforms and only run for declared pairs. They are discrete per frame, so a fast object can pass through between samples. Disabling a volume clears its overlap baseline without emitting exits. The first available sample after re-enabling establishes a fresh baseline without emitting enters. Already queued events still run. Use `debug:true` on a volume to inspect its shape without changing the test.
- The first valid sample establishes a baseline for each target. Loading, definition changes, re-enabling, and tracking reacquisition establish a new baseline. Missing references make their pair inactive until it is valid again. Same-frame matches within a trigger run in target declaration order. Enablement, `once`, and cooldown apply to the trigger across all its targets. Deleting an entity removes its target entries and removes the trigger if its source loses all targets.
- For a spatial firing, `trigger.inspect` reports the latest match in `last.match` with a zero-based `index`, its `anchor`, and the `event`. The top-level `overlap` is true when any target overlaps, false when at least one target has a valid sample and none overlap, and null when there is no valid sample.
- To use the matched entity in a visibility action, use `{"type":"entity.setVisible","target":{"ref":"matchedTarget"},"value":false}`. All spatial targets of that trigger must be managed entities. Use an explicit target ID for direct actions or manual trigger invocation.
- A controller source looks like `{"type":"controller","hand":"right","button":"primary","event":"press"}`. Available buttons are `trigger`, `grip`, `touchpad`, `thumbstick`, `primary`, and `secondary`, where exposed by the device. On Quest, primary and secondary are A/B on the right and X/Y on the left. Entering Admin, losing an input source, or ending a session sends releases for outstanding Default-mode presses. A [cast filter](#segment-casts-and-line-of-sight) evaluates again at release. Use an unfiltered release for cleanup that must run even if tracking or the hit changes. Admin suppresses subsequent controller events. Returning to Default requires a fresh press.
- Use a [thumbstick direction source](#thumbstick-movement-and-input) for stick enter and exit events.
- Use `{"type":"animation","animation":"<animation ID>","event":"complete"}` to run actions on the frame a finite, one-shot animation naturally reaches its end. This works for translations, paths, and keyframes. Pausing, seeking to the endpoint, and scrubbing with a physical control do not emit completion. Looping and indefinite tracks have no completion event. Playing a completed track starts a new run that can emit completion again. Completion shares the controller and spatial event phase and runs in trigger creation order.
- Use `{"type":"manual"}` for a trigger that fires only through `trigger.invoke`. Manual invocation respects enablement, one-shot consumption, and cooldown. Manual invocation is unavailable for updates, [navigation events](#live-blockers-and-navigation-events), controller cast or intersection filters and triggers requiring frame time, a matched target or contact.
- Use `{"type":"timer","timer":"<saved timer ID>"}` for a trigger that fires when a timer expires. See [timers](#timers).
- Use a [state threshold source](#state-threshold-triggers) to fire when a numeric state value reaches or crosses a boundary.
- Triggers default to enabled and repeatable. Set `once:true` to consume a trigger on its first firing, or set `cooldown` in seconds to ignore events during an interval after firing. `trigger.rearm` clears both consumption and cooldown. Enablement changes preserve consumption. Within an event phase, triggers run in creation order. Controller and spatial events run before pressable events. Pressable cancellations and releases run before contact, then press. Actions run in list order and the list stops on the first failure. `trigger.inspect` reports overlap, effective enablement, consumption, remaining cooldown, and the last action outcome.

| Action types | Target and additional fields |
| --- | --- |
| `animation.play`, `animation.pause`, `animation.resume`, `animation.seek` | Animation ID. Seek takes `time` in seconds. |
| `animation.setLayer`, `animation.crossfade` | Blend [transform clip layers](#layers-and-crossfades), optionally masking the affected joints. |
| `particles.play`, `particles.pause`, `particles.resume`, `particles.reset` | Emitter object ID. |
| [`sound.play`, `sound.stop`](#sound-effects) | Play an uploaded sound with optional volume, anchor and channel, or stop a named channel. |
| [`particles.burst`](#particle-bursts) | World-space emitter ID, integer `count`, a [position expression](#shared-position-expressions) and optional contact-normal direction for cast or collision triggers. |
| `particles.setEnabled` | Emitter object ID and boolean `value`. Existing particles can finish their lifetime. |
| [`entity.setPosition`, `entity.resetPosition`](#shared-position-expressions) | Managed entity or group ID. Set takes a world `position`. |
| `entity.setSegment` | Root box ID, `fromController` (leftController or rightController), and a world `position` for the end. |
| [`navigation.goTo`, `navigation.stop`, `navigation.relocate`](#navigation-actions-and-inspection) | Binding ID. Go to takes a world `destination`. Relocate takes a world foot `position`. |
| `entity.setVisible` | Managed object ID and boolean `value`. |
| `volume.enable`, `volume.disable` | Volume ID. Change live detection and query participation. |
| `trigger.setEnabled` | Trigger ID and boolean `value`. |
| [Motion actions](#motion-actions) | Set, scale, stop or reset motion. Collision triggers can also reflect or slide. |
| `player.teleport` | Absolute world `position` of the player rig origin. Ends an active ride. |
| `player.followPath` | Inline 3D world `path` or saved world `pathId`, plus `motion`. Starts a new ride. |
| `player.stop` | Ends the ride at its current position or releases the current attachment. |
| `player.attach` | Group `targetId`, optional `localTransform` and `suspendWithPlayer`. See [riding a moving group](#riding-a-moving-group). |
| `player.detach` | Releases the rig upright at its current position or an explicit world `position`. |
| `state.*` | A declared key and any operands required by the action. See [scene state](#scene-state). |

An authored visibility or emission edit takes precedence over a temporary action on the same property. Unrelated edits leave temporary overrides in effect. The API's authored scene reads continue to return saved values. Use `action.execute` with a one-element `actions` array to test it in the viewer.

Both `volume` and `trigger` support `create`, `get`, `list`, `replace`, and `delete`. Create takes the definition directly and returns `{id, definition}`. Replace takes `{id, definition}` and replaces the definition. Get and delete take `{id}`. See `api.describe` for all fields and validation limits.

### Shared position expressions

Use a world point in `entity.setPosition.position`, `player.teleport.position`, `player.detach.position`, `particles.burst.position`, `navigation.relocate.position` or `navigation.goTo.destination`. The viewer evaluates the point once when each action runs. Earlier actions in the list can change what a later expression sees. All results are XYZ meters with Y up, bounded to ±1,000,000 per component.

| Input | Meaning |
| --- | --- |
| `[2,0,-3]` | Literal world point. Teleport and navigation relocation also accept random numeric components. |
| `{"ref":"entity","id":"<ID>"}` | Current evaluated world pivot of a managed entity or group. Optional `offset` follows its orientation in meters, independent of scale. |
| `{"ref":"leftController","offset":[0,0,-1]}` | Local offset in meters from a current controller grip, headset or player frame. Other references are `rightController`, `headset` and `player`. |
| `{"ref":"markedPosition"}` | Last confirmed spatial mark with optional world-axis offset. Fails with `MARK_UNAVAILABLE` before confirmation. |
| `{"type":"cast","set":"walls","from":{"ref":"headset"},"to":{"ref":"headset","offset":[0,0,-10]}}` | Nearest hit in a query set. Fails with `NO_INTERSECTION` for a miss or `TRACKING_UNAVAILABLE` if any participating volume is unavailable. |
| `{"ref":"contactPosition"}` | Original world point captured by a collision, controller cast or controller plane filter. Available only inside that event's actions, including conditional branches. |
| `{"type":"rayPlane","ray":{"source":"leftController"},"plane":{"point":[0,0,0],"normal":[0,1,0]},"maxDistance":30}` | Fresh intersection of the left or right controller's tracked target ray with an infinite world plane. |

Offsets default to zero. Anchors for volumes, sound and trigger targets use the same entity and device references without an offset. An anchor supplies a frame. A position expression samples a point. Scene edits and animation destinations resolve references once at authoring time. Actions read the live viewer.

Set `ray.pose` to `"grip"` to cast along local −Z from the controller's grip position and orientation. The default `"targetRay"` uses the controller's WebXR pointing pose. Controller event intersection filters continue to use the target ray.

`entity.setSegment` rotates and stretches a root box along local Z between the current controller grip and the resolved endpoint. Use a centered pivot, with collision and walkable support disabled. Its X and Y scale stay intact. The temporary transform is cleared by `entity.resetPosition` or replaced by `entity.setPosition`. For a ground pointer, position a marker with a grip ray–plane expression, then use the marker's pivot as the segment endpoint in the same action list.

The plane normal must have finite length of at least 1e-12. The viewer normalizes it. The distance range includes zero and the required positive `maxDistance` in meters. A parallel ray (absolute normalized dot product below 1e-9) or a point behind the origin produces `NO_INTERSECTION`. A farther hit produces `OUT_OF_RANGE`. Missing current tracking produces `TRACKING_UNAVAILABLE`. A computed point outside the world limits produces `POSITION_OUT_OF_BOUNDS`.

**Share a snapshot.** On Quest, press X while aiming the left controller at the floor. A controller `intersection` filter takes its ray from the source hand. Choose either `cast` or `intersection`. Each eligible press or release samples a new point before running the actions.

```json
{
  "source": {
    "type": "controller", "hand": "left", "button": "primary", "event": "press",
    "intersection": {
      "type": "rayPlane", "plane": {"point":[0,0,0],"normal":[0,1,0]}, "maxDistance": 30
    }
  },
  "actions": [
    {"type":"entity.setPosition","target":"<marker ID>","position":{"ref":"contactPosition"}},
    {"type":"navigation.goTo","target":"<binding ID>","destination":{"ref":"contactPosition"}},
    {"type":"particles.burst","target":"<emitter ID>","count":12,"position":{"ref":"contactPosition"}}
  ]
}
```

Use the [point-and-go example](examples/point-and-go.json) in an empty scene with the default floor. Run the bake first, substitute its returned map ID in the batch and submit the batch. The saved scene includes the trigger. After the viewer loads the map, the interaction runs offline.

A filter miss skips the firing, preserving `once` and cooldown. Check `trigger.inspect.lastIntersection` for the latest eligible sample's `position` or failure `code`, and `last.match.position` for the last firing. Manual invocation cannot supply a filtered event. An expression failure during an action leaves that action unapplied, keeps earlier effects and stops the list. Check `last.error` or the batch error for the index, code and message. A failed destination expression leaves any current route intact. A valid point outside the map can still start a request that later reports `unreachable`.

**Move a pivot temporarily.** Supply a managed ID as `target`. The viewer converts the world point into the effective parent frame, preserving rotation, scale and parent linkage. The child then follows its parent. Use `{"type":"entity.resetPosition","target":"<ID>"}` to remove the override. Position animation (including paused paths), navigation bindings, motion and pressables on the target reject both actions with `POSITION_OWNED`. Rotation and scale tracks can coexist. Fresh baked geometry cannot move directly. Author a movement trigger before baking to classify colliders as live blockers. Walkable support must remain static.

`scene.inspectTransform` reports the optional local `positionOverride` alongside the evaluated `world.position`. Authored reads retain the startup position. Same-session reconnects retain overrides. Changing the target's authored position, pivot or parent, assigning a conflicting owner, baking it as static geometry or loading a fresh instance clears the override. Inspect dependencies with `scene.dependencies` and the complete expression with `trigger.get`. Internal clones remap entity IDs. Remove navigation destination references before deleting their source. Other position references follow ordinary action cleanup on deletion.

### Batched actions

`action.execute` takes `{"actions":[...]}` with 1–32 ordinary actions. Trigger lists use the same executor. Playback actions share one viewer clock sample and update only affected index entries. The result reports `completed`, `actionMs`, and `remaining` (unattempted actions after the failed one, otherwise zero). On failure read `error.index` (zero-based), `error.code` and `error.message`. A one-element list follows the same rules. Inspect `result.error` even with `success:true`. A trigger that did not fire returns `{"fired":false}`. A fired trigger includes the batch result and optional match. Trigger inspection records that result in `last`, initially null. Check the result even when the request succeeds. Earlier effects remain applied. Malformed requests fail validation before execution. `trigger.inspect` includes the start timestamp in `last.actionMs`.

### Sound effects

Upload a clip once, then reuse its `soundId` in saved triggers or temporary actions. To try a bell, change the path in the first request and substitute the returned ID in the remaining requests. Click the viewer or enter VR before playing audio.

```json
{"operation":"sound.upload","params":{"name":"Bell","path":"/Users/mm/Sounds/bell.wav"}}
```

```json
{"operation":"action.execute","params":{"actions":[{"type":"sound.play","soundId":"<soundId>","volume":0.6}]}}
```

```json
{"operation":"trigger.create","params":{"source":{"type":"controller","hand":"right","button":"primary","event":"press"},"actions":[{"type":"sound.play","soundId":"<soundId>"}]}}
```

For a physical button, use a pressable source. A sound anchored to the cap follows its evaluated pivot, including travel, parenting and animation.

```json
{"operation":"trigger.create","params":{"source":{"type":"pressable","pressable":"<pressable ID>","event":"press"},"actions":[{"type":"sound.play","soundId":"<soundId>","anchor":{"ref":"entity","id":"<cap ID>"}}]}}
```

#### Assets

| Operation | Parameters and result |
| --- | --- |
| `sound.upload` | A case-insensitively unique `name` and absolute Mac file `path`. Returns `soundId`, `name`, `mimeType`, `duration` in seconds and `bytes`. MP3 duration uses encoded frame lengths and may include padding. |
| `sound.list` | No parameters. Returns the saved catalog sorted by name, including unused clips. |
| `sound.delete` | Takes and returns `{ "soundId": "<soundId>" }`. A saved trigger reference blocks deletion with `SOUND_IN_USE`. Otherwise the viewer stops voices using the deleted clip when it receives the change. |
| `sound.inspect` | No parameters. Returns the connected viewer's audio state, loaded assets, active voices and last error. |

Use mono or stereo PCM WAV (8, 16, 24 or 32 bits at 8–96 kHz) or MP3 (MPEG Layer III). Each clip can be up to 8 MiB and 30 seconds. The preloaded catalog holds up to 64 clips and 120 seconds in total. Upload before authoring a batch. The bridge checks file structure and copies the original bytes and metadata to `scene-data/sounds/`. Copy the entire scene-data directory to move a scene. The viewer decodes each asset once and shares it across voices. After loading, triggers and playback work offline.

Use `scene.dependencies` with `{"kind":"sound","id":"<soundId>"}` to find saved references. `scene.summary` includes sound IDs, channels and anchors in trigger actions. Cloning an assembly shares its audio assets and remaps internal anchors. Deleting an anchor stops its voices and removes dependent play actions. A trigger with no remaining actions is removed.

#### Channels and spatial playback

```json
{"operation":"action.execute","params":{"actions":[{"type":"sound.play","soundId":"<soundId>","anchor":{"ref":"entity","id":"<motor ID>"},"volume":0.4,"channel":"motor","loop":true}]}}
```

```json
{"operation":"action.execute","params":{"actions":[{"type":"sound.stop","channel":"motor"}]}}
```

- `volume` is linear gain from 0 to 1, default 1. `loop` defaults to false. Unnamed one-shots can overlap. A loop requires a nonempty `channel` of at most 128 characters.
- Channel names are case-sensitive and shared across the viewer. Successful playback on an occupied channel replaces its current voice. Stopping an idle channel succeeds. For a held effect, bind stop to release and, for physical buttons, cancel.
- Up to 16 voices can play at once. At capacity a new voice fails with `VOICE_LIMIT`. Replacing a channel still works. Finished voices release their resources automatically.
- Omit `anchor` for listener-independent playback. Use an entity or group ID, or a reference such as `{"ref":"leftController"}`, for spatial audio. The listener follows the headset or desktop camera. Binaural direction uses the listener's orientation. Distance gain is 1 within one meter and decreases inversely with distance, reaching 0.5 at two meters.
- Starting without a current source or listener pose fails with `ANCHOR_UNAVAILABLE`. During tracking loss an existing spatial voice advances silently and resumes at its current playback position when tracking returns.
- Active voices are temporary. Reconnecting to the same bridge preserves playback. Reloading the viewer, connecting to a new bridge session or clearing the scene stops playback. The catalog survives `scene.clear`.

#### Diagnostics

`sound.inspect` reports `source:"runtime"`, audio context `state`, `ready`, `assets`, `activeCount`, `limit`, `active` and `lastError`. Readiness requires a running context and successful decoding of the catalog. Each active row includes the clip ID, volume, loop flag, tracking mute flag and optional anchor and channel. `diagnostics.sceneLoad.sounds` reports per-asset load failures when a catalog is present.

If playback returns `AUDIO_BLOCKED`, interact with the viewer and retry. A blocked action is never queued for later replay. An unavailable clip returns `SOUND_UNAVAILABLE`. As with other actions, the first failure stops the ordered list. Put optional audio last when other actions must run even if playback fails. Check `trigger.inspect.last.error` for the affected step.

### Frame updates

Use `{"type":"update"}` as a trigger source for continuous behavior. For lower frequencies use a [repeating timer](#timers). Both run in the viewer after disconnect. The read-only numeric operand `{"ref":"deltaTime"}` supplies seconds to existing numeric state actions, clamp bounds, trigger conditions and nested `flow.if` comparisons. Every action in a firing sees the same sample.

For example, accumulate active simulation seconds using these two requests.

```json
{"operation":"state.create","params":{"key":"seconds","initial":0}}
```

```json
{
  "operation": "trigger.create",
  "params": {
    "name": "Count simulation seconds",
    "source": { "type": "update" },
    "actions": [
      { "type": "state.add", "key": "seconds", "operand": { "ref": "deltaTime" } }
    ]
  }
}
```

- **Frame timing.** The first enabled frame establishes a baseline. On each subsequent advancing frame, updates run in saved creation order after timers and navigation events and before state thresholds. Earlier effects are visible to later triggers. Motion changes affect the next motion step. Extra transform passes and input-only dispatches never produce updates.
- **Gaps.** Frame delta is capped at 0.1 seconds. Excess time is discarded. There is no catch-up loop. The usual `once`, `condition`, `enabled` and `cooldown` rules apply. Rejected frames contribute no time to later updates. Re-enabling, rearming, replacing or loading a trigger establishes a fresh baseline. Unchanged triggers retain timing through reconnect.
- **Inspection.** For update triggers, `trigger.inspect.update` reports `evaluations` (eligible frames including false conditions), `executions` (firings including failed action lists), `clampedUpdates` and `lastDeltaTime` (null before evaluation). Counters restart with a new trigger instance. Inspect `last.deltaTime` for the last firing and `last.error` for action failures.
- **Context.** Only update and timer triggers supply `deltaTime`. Immediate action requests and other sources reject it even in unselected branches. Manual invocation rejects update triggers and any trigger requiring `deltaTime`.

### Timers

Use `timer.create`, `timer.get`, `timer.list`, `timer.replace`, and `timer.delete` to author saved timers. A definition takes `delay` in seconds, optional `name`, optional `interval` in seconds for repeats, and optional `autoStart:true`. With no interval the countdown fires once per start. A saved one-shot remains available to start again. Auto-start timers begin when the viewer applies the saved definition. Removing a saved timer also removes its expiration triggers and actions that refer to it.

```json
{"operation":"timer.create","params":{"name":"Door delay","delay":5,"autoStart":true}}
```

Subscribe with a trigger source `{"type":"timer","timer":"<saved timer ID>"}`. Multiple triggers can subscribe to the same timer, in trigger creation order. Timers run locally in the viewer after controller, spatial, and pressable events. Due timers run in deadline order, with registration order breaking ties. A zero delay fires on the next timer evaluation. After a frame gap, a repeating timer fires at most once per evaluation and skips missed intervals while retaining its cadence.

On a timer expiration, [`deltaTime`](#frame-updates) measures actual seconds since start or restart for the first expiration, then since the previous expiration. This applies to saved and temporary timers. A zero-delay start can yield zero. Repeating timers include missed intervals in a single uncapped sample. Each expiration advances the baseline even if a subscriber is disabled or its condition rejects the event. Use `trigger.inspect.last.deltaTime` to see the sample at the last firing.

Top-level timer operations edit saved definitions. The `timer.create` and `timer.delete` **actions** are temporary only and accept explicit `scope:"temporary"`. Start, stop, inspect and timer trigger sources default to `scope:"saved"`. A saved ID and a temporary name can be identical. For example, `{"type":"timer.stop","target":"pulse","scope":"temporary"}` leaves a saved timer with ID `pulse` running.

| Temporary action | Parameters and effect |
| --- | --- |
| `timer.create` | `target` names a viewer-only timer. Give it `delay` and optionally `interval`. It starts immediately. A temporary one-shot is removed at expiration, before its event runs. |
| `timer.start` | `target` is a saved timer ID, or a temporary name with `scope:"temporary"`. Restarts from the original delay. |
| `timer.stop` | Same target and scope as start. Cancels the countdown and keeps the timer available to restart. |
| `timer.delete` | `target` names a temporary timer to cancel and remove. |

Use `{"type":"timer","timer":"<temporary name>","scope":"temporary"}` to subscribe to a timer created by an action. The same name can be reused after deletion or one-shot expiration. Up to 256 temporary timers can exist at once. The bridge also allows up to 256 saved definitions.

`timer.inspect` takes an `id` and optional `scope:"temporary"`. It reports whether the countdown is running, remaining seconds or null, expiration count, and the last expiration time in viewer-monotonic seconds or null. Timer state survives a reconnect to the same running bridge and viewer with the same definition. Reloading the viewer restores authored startup behavior and discards temporary timers.

### Moving the player

Use player movement actions in a trigger’s ordered `actions` list or run one immediately through `action.execute`. Positions are absolute world XYZ in meters and place the virtual player rig origin, which is the floor-level reference in XR. The physical headset and controller offsets and the player's facing direction are preserved.

```json
{"operation":"action.execute","params":{"actions":[{"type":"player.teleport","position":[0,2,-6]}]}}
```

A ride starts immediately at the first position sampled by the motion profile, moves locally in the viewer, and stays at its final position. Use a linear path for straight segments or Catmull–Rom for a smooth curve. The action accepts the same [motion profiles as object paths](#path-animation). A constant speed is in meters per second. Use spatial speed for speed changes along the route, or distance-time keyframes to set timing and station dwells. Supply exactly one of `path` and `pathId`. Saved paths are world-only. Supplying a space or an unknown ID fails validation.

The [shared ride example](examples/shared-ride.json) creates a deck, a world path and a manual trigger. Invoke the returned `depart` alias with `trigger.invoke`. The actions start the deck and rider on the same route at 1 m/s. Sharing geometry gives each its own playhead. Admin or tracking loss can pause the ride while the animation continues. For coupled motion through interruptions use [a moving group](#riding-a-moving-group). The saved trigger keeps only the path ID. Loaded rides run offline and active rides retain their geometry even if an unreferenced path is deleted. Deleting a referenced path fails atomically. Ordered runtime actions keep completed effects if a later action fails.

A closed path can travel one complete circuit and end back at its start.

```json
{
  "operation": "action.execute",
  "params": {"actions": [{
    "type": "player.followPath",
    "path": {
      "points": [[0,2,-6],[0,5,-10],[3,8,-16],[8,3,-22],[12,2,-24]],
      "interpolation": "catmull-rom",
      "closed": false
    },
    "motion": {
      "mode": "distance-time",
      "units": "normalized",
      "keyframes": [
        {"time":0,"distance":0,"easing":"ease-in"},
        {"time":6,"distance":0.58,"easing":"ease-out"},
        {"time":11,"distance":1}
      ]
    }
  }]}
}
```

One ride runs at a time. A new ride replaces it. Teleport interrupts it and sets the new position, and `{"type":"player.stop"}` stops it where it is. Thumbstick locomotion waits for the ride to finish or stop. Admin and missing XR tracking pause playback. A ride or teleport can leave the terrain bounds and use its own elevation. Terrain-only scenes resume ground following within bounds. In scenes with walking geometry, end a ride at a reachable support height. Desktop preview moves the camera with the rig at a 1.55 m viewing offset. Authored trigger bindings persist. Player positions and ride progress are transient.

### Riding a moving group

The [banked ride example](examples/banked-ride.json) is an atomic batch. Preview its `params` with `scene.validateBatch`, apply with `scene.applyBatch`, then pass the returned `aliases.depart` as the `id` to `trigger.invoke`. The car and seat share one animated parent. A 27.7-second circuit includes a climb, banked turns and a two-second station dwell. The animation completion trigger releases the rider. Invoke departure again to repeat.

Use these actions in a trigger or with `action.execute`. Replace the example IDs with IDs returned by creation.

```json
{"actions":[
  {"type":"player.attach","targetId":"Hillside seat",
   "localTransform":{"position":[0,0,0],"rotation":[0,0,0,1]},
   "suspendWithPlayer":{"animationId":"<drive ID>"}},
  {"type":"animation.play","target":"<drive ID>"}
]}
```

- **Boarding.** The rig origin snaps to the evaluated group pivot plus its optional local position and unit quaternion. Defaults are zero offset and identity rotation. Group labels resolve to IDs when authored. The physical headset and hand poses remain relative to the rig. Position the seat at the tracking origin, allowing for the rider's actual eye height. Desktop preview adds 1.55 m along local up. Stick walking and turning wait until release.
- **Ownership.** A new attachment replaces the current ride. The seat requires unit world scale, no scale tracks on itself or its ancestors, and no player reference ancestor. A player position control conflicts with attachment. Give the moving group a single position track and use tangent orientation with [banking](#path-animation) for a coaster.
- **Interruptions.** Optional `suspendWithPlayer.animationId` selects a position track on the group or an ancestor. Admin, settings and missing headset tracking hold that track and its synchronized followers at the last evaluated phase. Recovery resumes playback only if the automatic pause still owns it. A subsequent explicit pause keeps the drive paused. Control-bound tracks cannot be suspended. Other tracks keep their own clocks. Without this option the seat continues moving. Losing the server connection leaves playback local.
- **Release.** `{"type":"player.detach"}` keeps the rig origin and horizontal heading, removing pitch and bank. Vertical headings use the last valid yaw, initially zero. Supply `position` for a world exit instead. Detaching an unattached rig has no effect. Teleport, stop and independent path movement also release the rig. Release leaves the car free to move. Use an animation pause to stop the car with the rider aboard.
- **Inspection.** Call `player.inspectAttachment` without parameters. It returns runtime `attached`, `suspended`, `suspensionReason` and, while attached, `targetId` and rig world `position` and `rotation`. A selected drive adds `animationId` and `playback`. Path drives include sampled `distance`, profile `speed` adjusted for playback, and `rollDegrees`. Use `scene.inspectTransform` for the live car and `trigger.inspect` for action errors. Deleting the target or selected drive releases the rig and reports `releaseReason`. Saved triggers retain their bindings until a dependency is deleted. A fresh viewer starts detached.

### Spatial queries

Give a saved box or sphere volume up to 32 set names in `querySets` when creating or replacing its definition. Set names are case-sensitive. The same volume can belong to several sets and appears once per query. For example:

```json
{"operation":"volume.create","params":{"anchor":{"ref":"entity","id":"door-1"},"shape":{"type":"box","dimensions":[1.2,2.1,0.15]},"querySets":["solid","occluders"]}}
```

Call `spatial.query` with a set name, a world-space center in meters, and an axis-aligned box or sphere:

```json
{"operation":"spatial.query","params":{"set":"solid","position":[0,1,-4],"shape":{"type":"sphere","radius":0.5}}}
```

The viewer checks registered volumes at their current evaluated world transforms, including animation and parenting. It skips disabled volumes before resolving anchors, filters candidates by cached bounds, then checks overlap against the transformed shapes. Membership is independent of rendering visibility. An unknown or empty set returns empty results.

- `matches` contains overlapping volumes in saved volume order. Each row has the volume `id` and its `anchor`.
- `unavailable` contains volumes without a current anchor pose. `indeterminate` contains candidates whose overlap test did not converge. Both use the same row format as `matches`.
- `members` is the number of enabled volumes in the set before exclusions. `boundsUpdated` counts bounds refreshed during the call, and `tested` counts candidates tested against the query shape.

`scene.summary` reports saved membership on volume entries. `spatial.query` reports runtime results and requires a connected viewer when called through the bridge. The query runs entirely in the viewer and uses the same local definitions and transforms after a bridge disconnect.

### Segment casts and line of sight

```json
{"operation":"spatial.cast","params":{"set":"occluders","from":[0,1,0],"to":[0,1,-8],"exclude":["volume-self"]}}
```

Direct casts, cast expressions, controller cast filters and line-of-sight triggers share `set`, `from` and `to`. Endpoints accept literal points, references with optional offsets and ray–plane intersections. Nested casts and event contacts are excluded from endpoints. `spatial.query.position` also accepts a cast expression. Only event actions can read a captured contact.

The closed segment uses world meters and the same box and sphere membership, cached bounds and counters as `spatial.query`. Only declared volumes participate. Optional `exclude` lists volume IDs. Unknown exclusions have no effect on a live cast. The first available hit reports `id`, `anchor`, world `position` and `distance` from the start, plus its authored `owner` and `properties` when present. Starting inside counts at zero, including a zero-length segment. Saved volume order breaks equal-distance ties. A miss returns `hit:null`. Check `unavailable` for missing or singular transforms before treating a miss as clear or a hit as nearest overall.

```json
{"operation":"trigger.create","params":{"source":{"type":"lineOfSight","from":{"ref":"headset"},"to":{"ref":"entity","id":"beacon"},"set":"occluders","event":"clear"},"actions":[{"type":"entity.setVisible","target":"indicator","value":true}]}}
```

Use managed IDs for the beacon and indicator. The viewer resolves both endpoints each frame, automatically excluding volumes on either endpoint. Optional additional `exclude` IDs must exist when saved. Deleting an excluded volume removes its exclusion. Enabling or disabling an occluder can produce a blocked or clear transition at the next sight sample. Deleting an endpoint removes the trigger. `scene.dependencies` exposes these links.

`trigger.inspect.overlap` is true for clear, false for blocked, and null for unavailable endpoints or an inconclusive miss. Any known hit establishes blocking. The first known sample after startup or lost information establishes a baseline. Only transitions fire the specified `clear` or `blocked` event. Trigger creation is atomic. Saved definitions survive restart, while samples and action effects are temporary and continue locally after disconnect.

Use an optional `cast` on a controller source to require that a segment's nearest hit is a particular saved volume. Its `from` and `to` are segment endpoints. Use tracked references with offsets for a controller-relative segment. The volume must belong to the named query set. Other members of the set can occlude it.

```json
{"source":{"type":"controller","hand":"right","button":"trigger","event":"press","cast":{"from":{"ref":"entity","id":"object-1"},"to":{"ref":"entity","id":"object-2"},"set":"targets","volume":"volume-target"}},"actions":[{"type":"animation.play","target":"animation-response"}]}
```

Use `match` in place of `volume` to qualify the nearest hit by its group's declared state types, the volume's property types, or both. Supply at least one criterion. Each map can hold up to 32 keys, with type names `number`, `boolean` or `string`.

```json
{"from":{"ref":"rightController"},"to":{"ref":"rightController","offset":[0,0,-20]},"set":"gallery","match":{"ownerState":{"hp":"number"},"properties":{"damage":"number"}}}
```

The viewer casts against the entire enabled set before applying the filter. A nearer wall or a volume with missing or mismatched fields blocks hits behind it. Edits to state declarations and volume definitions can change which volumes qualify. Exact-volume filters retain a saved dependency on their volume. Typed filters resolve membership and matching declarations dynamically.

The viewer samples eligible filters before dispatching queued actions. Identical endpoint and set combinations share a cast for the phase. Repeated matching button events in that phase coalesce into one evaluation per trigger via `events.some`. Separate triggers still evaluate in saved order. A queued hit keeps its sampled volume ID, owner, world contact and properties through dispatch. Guard and action state reads use current values at dispatch. Thresholds still sample final state values at the end of the full frame.

`trigger.inspect` reports `lastCast`, including the nearest available hit, or null when an endpoint was unavailable. `lastCastRejection` is null on a qualified cast and otherwise reports `trackingUnavailable`, `noHit`, `volumeMismatch`, `ownerMissing`, `ownerStateMismatch`, or `propertyMismatch`. Any unavailable participating volume prevents dispatch. A qualified cast can still fail the trigger guard. Inspect `lastCondition` for its result and `last.match` for the latest executed hit. Cast-filtered triggers require the controller event and run locally after disconnection.

Inside a typed cast trigger, state actions and guard or branch state operands can use `"owner":{"ref":"hitOwner"}`. Declare each referenced key and type in `match.ownerState`. `state.resetAll` requires at least one owner-state criterion. Use `{"ref":"hitProperty","key":"damage"}` as a condition or state operand when the key and type appear in `match.properties`. These requirements apply to every branch at authoring and load. Immediate actions lack hit context.

Apply [the shooting gallery](examples/shooting-gallery.json) as a batch. Aim either controller along its local negative Z axis at one of the two targets and press the trigger. Each target has 5 HP. The head, torso, and limb apply 5, 2, and 1 damage respectively. The authored guard rejects subsequent hits at zero HP, and the falling threshold disables all three of that target's volumes, plays its defeat track, and adds one to scene `score`. Inspect health with `state.inspect` and a group owner. The center wall remains an occluder. Reload the saved scene in a fresh viewer to restore startup health, score, and detection.

### Random numeric expressions

Use `{"ref":"random"}` in a supported numeric action field to draw a number in the viewer when the action runs. For example, a trigger can assign a new value to a declared numeric state key:

```json
{"type":"state.set","key":"roll","operand":{"ref":"random","range":[0,10],"seed":42}}
```

`range` defaults to `[0,1]`. Sampling is uniform from the lower endpoint inclusive to the upper endpoint exclusive. Endpoints must be finite, strictly increasing and within the limits of the receiving field. Supply a range explicitly if the field cannot accept the default range. Supported fields are numeric state operands and clamp bounds, `timer.create` delay and interval, `animation.seek` time, `player.teleport` and `navigation.relocate` position components, `motion.setVelocity` components and `motion.scaleVelocity` factor. Action-specific checks still apply to sampled values. For example, a sampled zero divisor fails the action.

Each expression occurrence owns an independent sequence. Set an optional unsigned 32-bit `seed` to reproduce that sequence across fresh loads. The viewer chooses the seed when omitted. A reconnect or trigger rearm preserves the runtime sequence. A fresh scene load or replacement of a trigger definition starts its sequences again. An action draws once per occurrence when reached, even if applying the sampled value subsequently fails. To reuse one draw, store it in numeric state and read that key from subsequent actions.

`trigger.inspect` reports a `random` array for triggers with random expressions. Each row has a zero-based action `index`, a JSON Pointer `path` within that action, the effective `seed`, the number of `draws` and the `last` sample (null before the first draw). `action.execute` accepts the same expressions, starts fresh sequences and returns diagnostics for the request. Saved triggers continue drawing locally if the bridge disconnects.

## Scene state

Declare scene-wide or group-owned keys with a finite JSON number (integer or fractional), boolean, or string. A key is a case-sensitive string of 1–128 characters. Each store holds up to 256 keys, with 1,024 declarations total across the scene and all groups. The initial value sets the key's type for the life of its declaration.

| Operation | Parameters | Result |
| --- | --- | --- |
| `state.create` | `{ "key": "score", "initial": 0 }` | Saved definition `{ "key": "score", "initial": 0 }` |
| `state.update` | `{ "key": "score", "initial": 10 }` | Updated saved definition of the same type |
| `state.get` | `{ "key": "score" }` | Saved definition |
| `state.list` | `{}` | Saved definitions in declaration order |
| `state.delete` | `{ "key": "score" }` | Removed key as `{ "key": "score" }` |
| `state.inspect` | `{ "key": "score" }` | Live value as `{ "source": "runtime", "key": "score", "value": 100 }` |
| `state.inspectAll` | `{}` | Live store as `{ "source": "runtime", "entries": [{ "key": "score", "value": 100 }] }` |

Every operation above accepts an optional `owner` such as `{"ref":"entity","id":"group-17"}`. Use a saved group ID. Omission always selects the scene store, even inside an assembly. Lists and `state.resetAll` address one store. Group entries include their owner. Use the dynamic `hitOwner` only inside a [typed controller cast trigger](#segment-casts-and-line-of-sight). Use `spawn.inspect` for state owned by a live copy.

Set the owner independently on each action target, state operand (including clamp bounds), condition operand and `stateThreshold` source. This action subtracts the scene's `hp` from one group's `hp`.

```json
{"type":"state.subtract","owner":{"ref":"entity","id":"group-17"},"key":"hp","operand":{"state":"hp"}}
```

[Group state example](examples/group-state.json) creates two empty groups with independent starting values of 5 and a scene value of 1. A falling crossing at zero on the left group increments the scene value. Use the returned group IDs to inspect or change either group.

`scene.summary` lists all declarations with their types and owners. Scoped trigger links include `conditionRefs` and `stateRefs` alongside the key lists, with `resetOwners` for nested group resets. Query `scene.dependencies` with `{"kind":"state","id":"hp","owner":{"ref":"entity","id":"group-17"}}` for a group's key. Remove dependent triggers and owned declarations before deleting or ungrouping an owner. Deletion previews report blockers. `scene.clone` with `behaviors:"internal"` copies owned declarations with fresh generations and remaps internal owner references. Scene-wide state stays shared.

Initial definitions save immediately with the scene. In the scene file they appear under `behaviors.state` as rows with optional `owner`, the key in `id`, the initial value in `definition.initial`, and a declaration identity in `generation`. Use the public operations to edit those definitions. `scene.summary` includes key names, types, and the keys referenced by each state action. `scene.validateBatch` can dry-run state edits alongside trigger authoring. To delete a key referenced by a saved trigger, first edit or remove that trigger. `scene.clear` removes all state declarations with the scene's behaviors.

A new viewer initializes its live store from the saved values before startup timers and behavior evaluation. Reloading the scene initializes a fresh store. An existing viewer reconnecting to the same bridge keeps live values for declarations that survived the disconnect. Adding a key initializes its live value, updating an initial value changes the next reset without replacing the current live value, and removing a declaration drops its live value. A deleted and redeclared key initializes from the new declaration, including after reconnect. Runtime actions execute locally and never write to the saved definition. The two inspect operations sample the connected viewer on demand and return `DISCONNECTED` when no viewer is available. A missing key returns `OBJECT_NOT_FOUND`.

### State actions

Use any state action in a trigger's ordered `actions` list. Use `action.execute` to execute an ordered list immediately. Each action sees the live results of preceding actions. Use `{"literal": value}` for a literal operand or `{"state": "otherKey"}` to read a declared key at execution time. For example, the string literal `{"literal":"bonus"}` is the text “bonus”.

| Action type | Allowed target value | Fields besides `type` | Effect |
| --- | --- | --- | --- |
| `state.set` | Any | `key`, `operand` | Replace with a value of the declared type |
| `state.reset` | Any | `key` | Restore the saved initial value |
| `state.resetAll` | One store | Optional `owner` | Restore the selected store’s saved initial values |
| `state.add`, `state.subtract`, `state.multiply`, `state.divide` | Number | `key`, `operand` | Apply the indicated arithmetic |
| `state.modulo` | Number | `key`, `operand` | Take the remainder, with the sign of the dividend for a nonzero result |
| `state.min`, `state.max` | Number | `key`, `operand` | Keep the smaller or larger value |
| `state.clamp` | Number | `key`, `min`, `max` | Constrain the value to the inclusive range. Both bounds use operand syntax |
| `state.toggle` | Boolean | `key` | Invert the value |
| `state.and`, `state.or` | Boolean | `key`, `operand` | Apply logical AND or OR |
| `state.append` | String | `key`, `operand` | Concatenate the operand after the current value |

Reset actions restore state entries and can cause a state threshold crossing. Values and operands must match the declared types exactly. VRBridge rejects undeclared keys, duplicate declarations, incompatible type changes, division or remainder by zero, reversed clamp bounds, and non-finite numbers or results. Saved triggers are checked when authored and loaded. Live operands may still make an action fail at execution time. The failed action leaves its target unchanged. An ordered sequence stops at the failing action and keeps earlier effects. Check `action.execute` under `result.error` or `trigger.inspect` under `last.error`.

For example, with `score` initially 100 and `bonus` initially 50, the following `trigger.create` parameters set `score` to 300 when the right trigger is pressed in Default mode.

```json
{
  "source": { "type": "controller", "hand": "right", "button": "trigger", "event": "press" },
  "actions": [
    { "type": "state.add", "key": "score", "operand": { "state": "bonus" } },
    { "type": "state.multiply", "key": "score", "operand": { "literal": 2 } }
  ]
}
```

Bind an existing timer expiration or pressable event the same way. To restore the initial values from a reset button, use `[{ "type": "state.resetAll" }]` as that trigger's action list.

### Conditional actions and trigger conditions

Use a trigger's optional `condition` to decide whether an event fires it. Use a `flow.if` action to choose what happens partway through a list. Both run locally, even after disconnect. For example, declare boolean `powerOn` and numeric `credits` and `price` keys and a boolean `declined` key, then use these `trigger.create` parameters.

```json
{
  "source": { "type": "controller", "hand": "right", "button": "trigger", "event": "press" },
  "condition": { "op": "eq", "left": { "state": "powerOn" }, "right": { "literal": true } },
  "actions": [{
    "type": "flow.if",
    "condition": { "op": "gte", "left": { "state": "credits" }, "right": { "state": "price" } },
    "then": [
      { "type": "state.subtract", "key": "credits", "operand": { "state": "price" } },
      { "type": "state.set", "key": "declined", "operand": { "literal": false } }
    ],
    "else": [{ "type": "state.set", "key": "declined", "operand": { "literal": true } }]
  }]
}
```

With power off, the press is discarded. With power on, the example deducts the price only when credits suffice and records whether the purchase was declined.

- Use `eq` or `ne` for equality or inequality between two values of the same type. Strings are case-sensitive. Use `lt`, `lte`, `gt`, or `gte` for numeric ordering. Operands can be literals, declared state keys or [`deltaTime`](#frame-updates) in update and timer triggers.
- Combine tests with `{"op":"all","conditions":[...]}` or `{"op":"any","conditions":[...]}`. Both require a nonempty list and stop left to right when the answer is known. Invert one test with `{"op":"not","condition":{...}}`.
- After checking enablement, consumption and cooldown, each eligible trigger reads live state immediately before firing in normal dispatch order. False skips the event without consuming `once` or starting cooldown. A later state change never replays it. The same rule applies to eligible manual invocations.
- A `flow.if` reads live state once when reached, including earlier effects. It runs only the selected list in order with the original event context and batch clock. Skipped branches consume no random draws. Execution resumes after the conditional, including when false with no `else`. A failure stops the entire list and keeps earlier effects. A fired trigger keeps its usual consumption and cooldown.
- Supply a nonempty `then` and, if present, a nonempty `else`. Both branches must validate, including target references and event requirements. Each trigger or immediate request allows 32 actions total counting conditional nodes and both branches, four nested conditionals, 64 condition nodes including the trigger condition, and eight levels per condition tree. A comparison counts as one node.
- Use `action.execute` with an action list containing the conditional. Batch counts and indexes refer to top-level actions. Results and `trigger.inspect.last` include `branches` in execution order with `result`, `selected` (`then`, `else` or `none`) and a JSON Pointer `path`. Nested errors and bursts identify the step, e.g. `/actions/0/then/2`. Random sample paths remain relative to the indexed action.
- For guarded triggers, `trigger.inspect.lastCondition` is null before evaluation and then reports `result` and viewer `actionMs`, even on rejection. `last` still describes the last actual firing. Use `scene.summary` for guard keys, conditional counts and referenced state keys, `trigger.get` for the saved tree and `scene.dependencies` for links. Preview deletions with `scene.delete` and `preview:true`. Losing a required target removes its entire enclosing top-level conditional, and removing the last action removes the trigger.

### State threshold triggers

Use a numeric state key in a `trigger.create` source. This example dismisses an indicator when the number of remaining bricks reaches zero or below.

```json
{
  "source": {"type":"stateThreshold","key":"bricksRemaining","threshold":0,"direction":"falling"},
  "actions": [{"type":"entity.setVisible","target":"object-1","value":false}]
}
```

`rising` matches a change from below the threshold to at or above it. `falling` matches a change from above to at or below it. `either` matches both. Starting at the threshold or holding a value does not fire a trigger. Loading, creating or editing the trigger, re-enabling it, and `trigger.rearm` take a fresh baseline.

The viewer checks changed state after other trigger phases, including timers. It compares the previous sampled value with the final value for the frame. An intermediate crossing that reverses before sampling does not fire. Matches are collected before their actions run, then dispatched in trigger creation order. A threshold action that changes state can produce another crossing on the next frame. Enablement, `once`, and cooldown use the usual trigger rules. Ignored cooldown crossings are not replayed.

The trigger works locally after the bridge disconnects. `trigger.inspect` reports the latest crossing in `last.match` with `key`, optional `owner`, `threshold`, actual `direction`, `previous`, and `value`. Saved definitions require an existing numeric key, and `state.delete` rejects removing a key used by a threshold trigger.

## Rigid-body physics

Use `api.describe` with namespace `physics` for saved operations and live diagnostics. Discover action variants under `action.execute` and collision sources under `trigger.create`. All physics runs locally after startup. No floor or body is implicit.

The following atomic batch drops a ball onto a fixed slab. The first contact gives the ball an upward impulse.

```json
{"operation":"scene.applyBatch","params":{"operations":[
  {"operation":"scene.create","as":"slab","params":{"type":"box","position":[0,-0.5,-3],"geometry":{"width":6,"height":1,"depth":6}}},
  {"operation":"physics.create","params":{"target":{"$ref":"slab"},"body":"fixed","colliders":[{"shape":"box","size":[6,1,6]}]}},
  {"operation":"scene.create","as":"ball","params":{"type":"sphere","geometry":{"radius":0.5},"position":[0,2,-3]}},
  {"operation":"physics.create","as":"fall","params":{"target":{"$ref":"ball"},"body":"dynamic","mass":1,"ccd":true,"colliders":[{"shape":"sphere","radius":0.5}]}},
  {"operation":"trigger.create","params":{"source":{"type":"physics","physics":{"$ref":"fall"},"event":"start"},"once":true,"actions":[{"type":"physics.applyImpulse","target":{"$ref":"fall"},"vector":[0,5,0]}]}}
]}}
```

### Authoring and ownership

- `physics.getSettings` reads world gravity. `physics.setSettings` takes `{"gravity":[0,-9.81,0]}` in m/s² (the default). Changes wake dynamic bodies. Clearing the scene restores default gravity.
- `physics.create` takes a definition and returns `{id,definition}`. `physics.list` returns saved rows in order. Use `physics.get` or `physics.delete` with `{id}`, and `physics.replace` with `{id,definition}`. The ID identifies the behavior. Its `target` is a managed mesh or group ID. Use one body per target and an optional `name`. Use `scene.summary` for compact links and `scene.dependencies` with kind `physics` for references.
- Set `body` to `fixed` for stationary geometry, `dynamic` for simulated motion or `kinematic` to follow evaluated transforms. Fixed and dynamic bodies require stationary parent groups. Remove transform tracks, motion, pressables, navigation and position actions on those targets and their ancestors. Use kinematic bodies on driven targets. Existing spherical motion probes retain their declared responses.
- The initial body frame uses the target's world geometry origin and orientation after pivot placement. Distances are meters, Y up. Collider sizes and offsets are explicit meters independent of visual scale, including assembly placement scale. Use unit quaternions [x,y,z,w]. Dynamic options include `mass` (1 kg divided equally among colliders), `gravityScale` (1), `linearDamping` and `angularDamping` (0), world `velocity` in m/s and `angularVelocity` in rad/s (zero vectors), `ccd` (false), `canSleep` (true) and `sleeping` (false).
- Supply 1–16 `colliders`. Each has a `shape`. A box takes full `size` [x,y,z], a sphere takes `radius`, a capsule or cylinder takes `radius` and Y-axis `height` (exclude capsule caps). A convex hull takes `shape:"convex"` and 4–256 noncoplanar `vertices` as triples. A fixed or kinematic `trimesh` takes 3–4096 vertices and 1–8192 `triangles` as zero-based index triples.
- Each collider accepts local `offset` and `rotation`, `friction` (0.5), `restitution` (0–1, default 0), `sensor` (false) and unsigned 16-bit `membership` and `filter` masks (65535). Each membership must intersect the other's filter. Sensors report overlaps without contact response. Use a dynamic participant for collision events.
- Saved batches, internal behavior clones, captures and spawned copies preserve definitions and remap references. Removing a body prunes dependent triggers or actions. A fresh load starts from authored conditions. Reconnect preserves matching bodies. Changing the body definition or authored transform chain recreates the body. Simulation never writes back to the scene.

### Physics actions and events

Use a dynamic physics ID as `target` in a trigger action or `action.execute`. Supply a world `vector` for `physics.applyImpulse` (N·s), `physics.applyForce` (N for the next step), `physics.setVelocity` (m/s) and `physics.setAngularVelocity` (rad/s). Use `physics.teleport` with world `position` and optional `rotation` to move while retaining velocity. `physics.reset` restores initial pose, velocities and sleep setting. `physics.wake` and `physics.sleep` take only the target and type.

After motion and navigation, the viewer samples kinematic poses and advances at 60 Hz, dropping excess whole steps beyond five per frame. Dynamic visuals interpolate the last two poses. Use source `{"type":"physics","physics":"<body ID>","event":"start"}` or event `end`. Each collider pair can generate its own transition. The viewer queues transitions in step and engine delivery order, then dispatches matching triggers in saved order before the regular trigger pass. Actions run outside the solver. Retiring a body can discard pending events. No contact or matched-target substitutions are supplied.

Volumes, casts, sight, walking support and navigation retain their own geometry contracts. Keep explicit volume and surface declarations where needed. Moving physics targets count as driven for navigation. Collider shapes, body type and sensor flags are available through saved reads for future baking. No collider-based routing or automatic player collision is provided.

### Diagnostics

`physics.inspect` with `{id}` returns the current simulated world position, rotation, velocity, angularVelocity and sleeping flag. Use `scene.inspectTransform` on the entity for its displayed pivot. `physics.stats` reports bodies, colliders, active and sleeping dynamic counts, last frame interval (frameMs), steps, stepMs including pose sampling, eventMs including dispatch, cumulative droppedSteps, spawnMs and removalMs, and viewer JS heapBytes when available (null otherwise). Pair with `diagnostics.profile` for missed frames. See [physics measurements](benchmarks/physics.md).

## Kinematic motion and collision events

Use a motion for an entity or group whose velocity can change in response to events. A motion adds a viewer-local world offset to the evaluated pivot. The sphere centered there is a collision probe independent of rendered geometry. No contacts are tested until a collision trigger declares a pair.

Create the motion with `motion.create` and use the returned ID in `trigger.create`. These example parameter objects launch a probe and deflect it off a thin panel.

```json
{
  "target": "object-3", "name": "Probe", "radius": 0.05,
  "velocity": [2, 0, 0]
}
```

```json
{
  "name": "Panel contact",
  "source": {
    "type": "collision", "motion": "<motion ID>",
    "targets": [{
      "anchor": {"ref":"entity","id":"object-4"},
      "dimensions": [0.02, 2, 2]
    }]
  },
  "actions": [{"type":"motion.reflect","target":"<motion ID>"}]
}
```

- `motion.create` takes a managed target ID, world radius in meters (0.001–1,000), optional name and optional world XYZ velocity in meters per second (each component −1,000 through 1,000, default zero). One motion per target. A stationary motion can wait for a controller or timer to launch it.
- `motion.list` and `motion.get` return saved definitions. `motion.replace` replaces one with `{id, definition}` and restarts it from zero offset. `motion.delete` takes `{id}`, removes its offset and cleans up dependent sources and actions. Deleting the driven object removes its motion. Use `scene.summary` for links, `trigger.get` for target details and `scene.validateBatch` to dry-run edits.
- `motion.inspect` takes `{id}` and reports viewer availability of the driven pivot, world offset, velocity, latest contact and cumulative `limitedSteps`. The latest contact includes the trigger ID. `trigger.inspect` reports the same contact fields under `last.match` alongside the action outcome. Contact fields are the zero-based target `index`, `anchor`, `event`, world contact `position`, outward unit `normal`, incoming `relativeVelocity` (mover minus target), and `timeOfImpact` in seconds from the start of the current frame. No contact yet gives `last:null`.
- Saved definitions start a fresh viewer at zero offset and authored velocity. Reconnecting the same viewer preserves unchanged motion state. Gameplay and inspection never write live positions back to the scene. Authored transform reads exclude these offsets.

### Motion actions

Each action takes a motion ID in `target`. Actions run in authored order. A collision that only updates state or visibility lets the mover continue through the target.

| Action | Effect |
| --- | --- |
| `motion.setVelocity` | Replace velocity with `velocity:[x,y,z]`. In a collision use `"velocity":{"ref":"relativeVelocity"}` to read the incoming relative velocity. |
| `motion.scaleVelocity` | Multiply current velocity by signed `factor` from −1,000 through 1,000. |
| `motion.stop` | Hold the current offset with zero velocity. |
| `motion.reset` | Restore zero offset and authored velocity. Resetting the colliding motion ends its current step. |
| `motion.setDirection` | Aim at a [contact-dependent angle](#mapping-contact-position-to-actions) while preserving speed. Collision triggers only. |
| `motion.reflect` | Reflect current world velocity across the contact plane, preserving speed. Collision triggers only. |
| `motion.slide` | Remove the component along the contact normal. Collision triggers only. |

Results above 2,000 m/s fail without changing velocity. Contact-dependent actions require a real collision and cannot run via manual invocation. Other actions also work with `action.execute`. A collision trigger can hide a matched managed target using `entity.setVisible` with `{"ref":"matchedTarget"}`. Visibility alone leaves detection active. Use `once:true` to consume a trigger on contact.

### Mapping contact position to actions

A collision reports `normalizedContact` in both `trigger.inspect` under `last.match` and `motion.inspect` under `last`. This XYZ tuple gives the contact point in the struck shape's local frame at impact. The origin is the collider center including its offset. Each component ranges from −1 to +1. A box uses its scaled half-extents, so a hit halfway to the right along its top face has X = 0.5 and Y = 1. A sphere uses its world radius. A moving target uses its interpolated center at the time of impact.

Use a mapping in a collision trigger to interpolate between two numeric endpoints. The selected local axis (`x`, `y` or `z`) maps −1 to the first value, 0 to the midpoint and +1 to the second. Reversing the endpoints reverses the mapping. All actions in the sequence read the original contact.

```json
{
  "type": "motion.setDirection",
  "target": "<motion ID>",
  "direction": [0, 1, 0],
  "axis": [0, 0, -1],
  "angleDegrees": {"ref":"normalizedContact","axis":"x","range":[-60,60]}
}
```

This aims upward on a center strike and up to 60° left or right at the edges. The action normalizes the world-space base direction and rotation axis, rotates the direction by the mapped angle using the right-hand rule and preserves the motion's current speed. A stopped motion remains stopped. Both vectors require length at least 1e-12 and components within ±1,000.

The same mapping works for `motion.scaleVelocity.factor` and numeric `state.set` or `state.add` operands. For example, `{"type":"state.set","key":"reading","operand":{"ref":"normalizedContact","axis":"y","range":[0,100]}}` records a contact height from 0 to 100. Use a declared numeric key. Endpoints must be within ±360 for degrees, ±1,000 for factors and ±1 billion for state. These mappings require an actual collision and cannot be invoked manually.

### Sweep rules and limits

Use an ordered `targets` list of 1–1,024 entries. Each entry has a managed entity or tracked reference anchor, optional local `offset`, and either local box `dimensions` or a sphere `radius` in world meters. Boxes use the evaluated orientation and scale. A sphere sweep tests faces, edges and rounded corners. Tests report approaching contacts. Initial penetration has no automatic separation response. Missing tracking suspends affected pairs.

After controls and before ordinary spatial and controller dispatch, the viewer steps motions in creation order. For each motion it chooses the earliest impact, breaking ties by trigger creation order and then target order. It runs actions immediately and sweeps the remaining time with the new velocity. After eight contacts in a frame it drops any remaining time for that motion and increments `limitedSteps`. Cooldown and one-shot consumption apply across an entire trigger. State thresholds still sample final values after timers.

The sweep covers the motion's own translation. Parent changes and separate animation tracks reposition its base before the sweep. Target centers interpolate linearly between sampled frames using the current orientation and size. A teleport can therefore appear as rapid movement. Rotational sweeps, gravity, impulses, friction and coupled rigid-body simulation are outside this model. Reflection uses the world velocity of the action target and does not transfer momentum automatically.

## Bounded controls and reversible playback

A control integrates signed rates from physical buttons and tracked thumbstick axes in the viewer. Use it for a winch, adjustable instrument or shared animation playhead. Create independent `once` tracks first. Map each track from its first to last sample across the full range. For example, a needle and a water color track can have different durations.

```json
{
  "operation":"control.create",
  "params":{
    "name":"Depth in meters","min":0,"max":3000,"initial":20,
    "inputs":[
      {"pressable":"<ascend ID>","rate":-12.5},
      {"pressable":"<descend ID>","rate":12.5}
    ],
    "tracks":["<needle animation ID>","<water animation ID>"]
  }
}
```

For continuous motion, use a thumbstick input in `control.create`. This example maps a position track with X offsets from −0.805 to +0.805 meters to the paddle range.

```json
{
  "name":"Paddle X","min":-0.805,"max":0.805,"initial":0,
  "inputs":[{"thumbstick":{"hand":"left","axis":"x"},"rate":2,"deadZone":0.15}],
  "tracks":["<position animation ID>"]
}
```

Use `left` or `right` and `x` (positive right) or `y` (positive down). A negative rate reverses the mapping. The optional `deadZone` defaults to 0.15 and accepts 0 through 0.99. Inside or on the boundary the axis contributes zero. Outside it, magnitude scales linearly from zero at the boundary to the full signed rate at maximum deflection. Releasing the stick holds the value when no other input contributes. Suspended frames, Admin and unavailable tracking contribute zero. The next active sample uses the current deflection, even if held.

Mix pressables and axes in the same input list. Each hand and axis pair can appear once per control. Axis input leaves locomotion and direction triggers independent. Disable walking with `scene.setLocomotion` when reserving the left stick for a stationary experience. Use `scene.summary` for bound axes, `control.get` for rates and dead zones, and `input.getThumbsticks` for tracking availability. Control timing fields describe pressable events only.

Rates are units per second. The viewer sums active rates and clamps the integrated value to the range. Opposite equal rates cancel. Release, Admin and tracking cancellation remove the corresponding input. Frame steps are capped at 100 ms to limit jumps after a stall. Each bound track samples at `fraction × duration` in the same frame, including on reversal. Track speed does not affect this mapping.

- `control.create`, `get`, `list`, `replace` and `delete` follow the same saved-definition conventions as pressables. Use 1–32 unique inputs and up to 256 unique tracks. Bind at least one track or the player position. Synchronized followers and tracks already bound elsewhere are ineligible. Deleting a referenced track or pressable removes the control. The definition persists. A fresh viewer or replacement definition starts at the initial value.
- Add `"playerPosition":{"atMin":[0,0,0],"atMax":[0,-300,0]}` to drive the player rig between two absolute world positions in meters. The viewer interpolates the rig position linearly across the control range and preserves the player's facing direction and tracked offsets. Use `"tracks":[]` for a rig-only control. Parent a cabin or platform to the `player` reference to carry it and its pressables with the rig. A scene can have one player-position binding.
- While bound, the control owns rig movement. Joystick locomotion pauses and player movement actions return `PLAYER_CONTROLLED`. `control.setValue` seeks the rig directly. Removing the binding leaves the rig at its current position and releases it for other movement.
- `control.inspect` takes `{"id":"<control ID>"}` and returns live `value`, requested `rate`, normalized `fraction` and `timing`. `control.setValue` takes the same ID plus a numeric `value` for a temporary clamped seek. Active inputs continue integrating. Both operations require a viewer.
- The binding overrides underlying playback while attached. Server animation reads and transforms do not report this viewer-local override. Use control inspection for current progress. Temporary playback actions on bound tracks fail. Removing a binding exposes underlying playback again.
- `pressable.inspect` includes `timing.contactMs` and `timing.activationMs` after contact. The latter stays null until threshold crossing. A control's latest activation records those timestamps, the pressable ID, `actionMs` when the input is processed and `firstChangedFrameMs` when a bound property first changes during the hold. A flat segment, opposing hold or limit can leave the latter null. Subtract activation time from the first change for viewer processing latency. All values use the viewer's monotonic millisecond clock and exclude display presentation time.

## Physical pressables

In Default mode, push a tracked controller hand pill through the front of a pressable’s contact box. The target follows the capsule surface along the configured axis. Each managed entity or group can have one pressable. Author the housing and cap as ordinary scene geometry. Attach the pressable to the cap or to a group whose children should move together.

Call `pressable.create` with a definition like this one for a panel facing the user:

```json
{
  "name": "Start cap",
  "target": "object-2",
  "shape": {"type": "box", "dimensions": [0.115, 0.095, 0.1]},
  "offset": [0, 0, -0.035],
  "axis": [0, 0, -1],
  "travel": 0.02,
  "threshold": 0.015,
  "returnSpeed": 0.1,
  "debug": false,
  "enabled": true
}
```

- `axis` is a nonzero direction in the target’s local coordinates. The bridge normalizes it. Contact-box depth points along this axis, and the negative-depth face is the pressing surface. Box X is target local Y crossed with the axis, using local X instead when `abs(axis.y) >= 0.99`. Box Y completes the right-handed frame.
- `offset` locates the box center in target-local coordinates relative to the resting pivot. It defaults to `[0,0,0]`. The example puts the front face 0.015 m in front of the pivot at unit scale. Box dimensions follow target and parent scale. Turn on `debug` to display the resting box.
- `travel` and `threshold` are absolute world meters. Threshold must be at or below travel. `returnSpeed` is world meters per second. The cap follows the deepest qualifying hand while contact lasts and returns at the configured speed afterward.
- A hand must cross the front face within its footprint. A side or rear entry alone cannot start contact. The hand can move laterally or beyond maximum travel while it still overlaps the box. Size box depth for the planned stroke and overtravel. Contact is sampled once per frame.
- The resting pose includes the target’s authored transform, its animation, and its evaluated parent. Displacement is applied after the base pose. Children and spatial triggers see the displaced pose. `scene.getTransform` includes the sampled pressable offset while a viewer is connected and reports the base pose offline.

Bind any existing action through `trigger.create`:

```json
{
  "source": {"type": "pressable", "pressable": "<pressable ID>", "event": "press"},
  "actions": [{"type": "entity.setVisible", "target": "object-3", "value": true}]
}
```

| Event | When it fires |
| --- | --- |
| `contact` | The first valid hand acquires contact. |
| `press` | Depression reaches the threshold. Holding or handing off to the other controller cannot fire another press during the same contact. |
| `release` | The final hand physically leaves contact. A partial press can still release. |
| `cancel` | Active contact is interrupted by loss of the last tracked hand, Admin or settings, disabling, editing the definition, or a player position jump. |

The next activation requires a fresh contact cycle. After loading, cancellation, or re-enabling, a hand already inside must withdraw and cross the front face again. Bind cleanup to both `release` and `cancel` for a held effect. Previously fired actions remain in effect until changed by another action or a scene reload.

`pressable.create`, `get`, `list`, `replace`, and `delete` follow the same signatures as volumes. Enable or disable through `pressable.replace` with the full definition and the new `enabled` value. Enablement defaults to true. Definitions and bindings save automatically. Removing a pressable or its target removes the associated triggers. The cap starts at rest after reload. `pressable.inspect` takes `{id}` and queries the viewer for contact, activation, depression, effective enablement, and the last cancellation reason (`trackingLost`, `admin`, `disabled`, `edited`, or `repositioned`). A definition read through `pressable.get` is available offline.

### Three-button panel

The [panel example](examples/pressable-panel.json) is a ready-to-submit `scene.validateBatch` request. To build it atomically, switch the outer operation to `scene.applyBatch`. To repeat the example in one scene, give the groups unique labels.

The left indicator turns on at contact. The center and yawed right indicators require a full press. All three turn off on release or cancellation. Start in Default, approach from the front and try a partial press, a held press with a two-hand handoff, a side or rear brush, and an interruption through Admin. Animate the tilted mount to check that its resting box follows the parent. Toggle `debug` on a pressable to see its pressing surface, and use `pressable.inspect` to compare observed travel and event state.

## Object grouping

A group has a stable ID, a unique case-sensitive `label`, a pivot, visibility, and a transform. Groups can contain meshes, instance collections, and other groups. Group scale is one positive number, applied equally to all three axes. Meshes and instance collections use three scale components.

| Operation | Parameters and result |
| --- | --- |
| `group.create` | Requires `label`. Optionally takes `children` (root entity IDs or group labels), `parent`, `position`, `pivot`, `rotation`, `scale`, and `visible`. Returns the group. |
| `group.get` | Takes `id` (ID or label). Returns the group and direct child IDs. |
| `group.ungroup` | Takes `id`. Promotes its direct children to the scene root, preserving world placement, and deletes the group. Returns its ID and promoted child IDs. |

When grouping existing entities, the default pivot position is the center of their combined world-aligned bounds. VRBridge uses each mesh’s local bounding box and includes placed instances. Rotated shapes can produce conservative bounds. An empty group defaults to the origin of its parent frame. Supply `position` to place the pivot and `pivot` to choose its point in the group’s own geometry coordinates. Membership changes leave the group pivot where it was authored. Rename a group with `scene.update` using `id` and `label`. IDs and animation targets survive renaming.


## Particle emitters

Create an emitter through `scene.create` with `type: "particleEmitter"`. Supply ordinary entity fields such as `name`, `position`, `rotation`, `scale`, `visible`, `pivot`, and `parent`. Set emission, motion, and appearance in the `particles` object. `scene.get` and `scene.list` return the authored settings. `scene.update` merges the supplied fields of `particles` and replaces each supplied range, shape, turbulence object, or track in full. Use `scene.delete` to remove the emitter and release its viewer resources.

| Fields | Interpretation |
| --- | --- |
| `enabled`, `emissionRate`, `capacity`, `prewarm`, `seed` | Births per second, fixed slot capacity, optional prewarm, and a uint32 random seed. Capacity is 1–50,000 per emitter and 200,000 across the scene. The default emitter is enabled with 1,024 slots and 100 births per second. |
| `spawnShape` | `point`, `rectangle` with width and depth, `disk` with radius, or `box` with width, height, and depth. Shapes are centered on the emitter’s local geometry origin and sampled uniformly. Rectangles and disks lie in local XZ. Dimensions are in meters. |
| `direction`, `spread`, `speed` | A nonzero local vector, a cone half-angle of 0–180 degrees sampled uniformly over solid angle, and initial speed in m/s. Shape and direction are independent. |
| `lifetime`, `size`, `color`, `opacity` | Seconds, meter diameter, hex RGB, and alpha in [0,1]. These fields and `speed` take a fixed value or `{"min": value, "max": value}`. Color endpoints interpolate in linear RGB. Initial attributes are sampled independently at birth. |
| `gravity`, `wind`, `drag` | Acceleration vector, ambient air velocity vector, and drag coefficient in inverse seconds. Motion solves `dv/dt = gravity + drag × (wind − v)`. At zero drag, wind has no effect and motion is ballistic. |
| `turbulence` | `{"amplitude": 0.15, "frequency": 0.5}` applies smooth, seeded displacement in meters and cycles per second. Each axis can move by up to twice the amplitude from its base trajectory. Displacement starts at zero. |
| `sizeTrack`, `colorTrack`, `opacityTrack` | Up to eight `{"time": number, "value": value}` keys per track. Times strictly increase from 0 to 1 in normalized particle age. Tracks linearly interpolate between keys and hold the first and last values outside their intervals. They multiply the birth size, linear RGB, and alpha. Empty tracks use a multiplier of one. |
| `appearance`, `blending`, `depthTest`, `depthWrite` | `hard` or `soft` circles, `normal` or `additive` blending, and depth settings. Depth testing defaults to true and depth writing to false. |
| `simulationSpace`, `velocityInheritance` | `local` or `world`. Velocity inheritance applies only to world births and ranges from zero (default) to one. |

In **local space**, spawn positions, motion, gravity, wind, and turbulence are evaluated in emitter coordinates. The current world matrix transforms all local particles and scales their diameter by the geometric mean of its axis scales. In **world space**, each birth captures the evaluated emitter matrix including parenting and animation. The matrix transforms spawn positions and initial velocities, and its scale sets the birth diameter. Gravity, wind, and turbulence then use world axes and units. World births within one frame use the same evaluated transform.

Velocity inheritance in world space uses the change in position of each sampled spawn point between consecutive evaluated matrices. This includes tangential velocity from rotation of the emitter or its parent. Spawn-point velocities above 30 m/s are ignored. Frame gaps, explicit emitter or hierarchy edits, session transitions, and reference-space resets invalidate the history. Tracked parents reuse their last valid pose during tracking loss, with velocity inheritance suspended until consecutive current samples are available. Emission waits for a first valid pose and begins without a backlog. Visibility affects rendering independently of birth scheduling.

Birth settings apply to new particles. Motion fields, lifetime tracks, and render settings affect living particles immediately. Editing motion fields can jump their positions. Editing the seed restarts the random sequence for future births. Changing capacity or simulation space rebuilds the particle buffer and prewarms again if applicable. Prewarm runs when an enabled emitter with a positive rate first has a valid transform and is unpaused. It populates an approximate steady state using sampled ages, constrained by capacity. In world space all prewarmed births use the current transform.

| Operation | Behavior |
| --- | --- |
| `scene.update` with `{"particles":{"enabled":false}}` | Stop continuous births and let existing particles expire while unpaused. Re-enable to resume births. |
| `particles.pause` with `{"id":"object-1"}` | Freeze particle age and births. Local particles continue following the emitter transform. |
| `particles.play` or `particles.resume` with an ID | Continue the clock independently of enablement. |
| `particles.reset` with an ID | Clear particles, clock, schedule, random sequence, and skipped count. Preserve pause and enabled state. Continuous emission restarts without prewarm. |
| `particles.stats` with an ID | Read enablement, paused state, space, rate, capacity, skipped births, particle attribute buffer size, and submitted slots. The hardware point-size range in pixels appears after the first draw. Requires a connected viewer. |

The saved scene contains emitter definitions and ordinary animation tracks. The bridge restores emitters unpaused on startup. A viewer reload starts a fresh particle population, and a socket reconnect in the same viewer can retain the population and bridge playback state. Ordinary animation loading remains unchanged.

The viewer submits an emitter’s occupied buffer extent. The shader discards expired slots, so `submittedSlots` can exceed the living count. Continuous emission probes up to eight slots for each birth and skips the birth if none is available. This can skip births while other slots are free. It limits continuous emission to 2,048 births per render frame and discards missed demand after gaps over 250 ms. The clock advances across those gaps while unpaused, so old particles can still expire. Each slot uses 56 bytes of vertex attributes in CPU storage and the matching GPU buffer. Draws cease once the last possible particle has expired.

Points are sized independently for each XR eye and clamped to the WebGL context’s point-size range. Large or close particles can appear smaller than their authored meter size. Transparent points use emitter-level sorting, so overlapping alpha-blended points can show ordering artifacts. Soft circles and large projected points are particularly sensitive to fragment overdraw. Measure practical budgets on the target headset.

### Particle bursts

Use a `particles.burst` action to spawn particles once at a world position. Create a reusable world-space emitter with continuous emission disabled, then substitute its returned ID in the preview.

```json
{"operation":"scene.create","params":{"type":"particleEmitter","name":"Contact sparks","particles":{"simulationSpace":"world","enabled":false,"capacity":64,"spawnShape":{"type":"point"},"speed":{"min":0.45,"max":1.65},"spread":70,"lifetime":0.25,"seed":207}}}
```

```json
{"operation":"action.execute","params":{"actions":[{"type":"particles.burst","target":"<emitter ID>","count":12,"position":[0,1.5,-2]}]}}
```

In the ordered actions of a [plane-filtered controller trigger](#shared-position-expressions), a [cast-filtered controller trigger](#segment-casts-and-line-of-sight) or a [motion collision trigger](#kinematic-motion-and-collision-events), use the sampled contact instead.

```json
{"type":"particles.burst","target":"<emitter ID>","count":12,"position":{"ref":"contactPosition"}}
```

The reference uses the current event's `match.position` in world meters. Earlier actions can move a participant without changing that point. The viewer performs no additional cast. Other sources, `trigger.invoke`, `action.execute` cannot supply a contact. A literal world position works in any action list.

For cast-filtered controller or motion collision triggers, optionally aim the burst cone along the sampled outward world-space surface normal.

```json
{"type":"particles.burst","target":"<emitter ID>","count":12,"position":{"ref":"contactPosition"},"direction":{"ref":"contactNormal"}}
```

The emitter's `spread` remains the cone half-angle. For an outward spray use a spread of 90 degrees or less. A cast samples the detection volume's surface, including rotation and nonuniform scale. A cast starting inside or on a volume reports a zero-distance hit without a normal. If a directional burst reaches such a hit it fails with `CONTACT_NORMAL_UNAVAILABLE`. Omitting `direction` uses the emitter's configured world-axis direction. The sampled normal also appears in `spatial.cast.hit` and cast trigger diagnostics when available. Burst diagnostics include the resolved `direction` for an overridden cone.

- Set `count` to an integer from 1 through 256 within the target's capacity. Saved actions require a world-space emitter. The server rejects incompatible capacity and space edits until those bindings are changed. Deleting the emitter removes its dependent actions.
- The point is the origin of the configured spawn shape. Offsets and direction use world axes and unit scale. A point shape starts every particle at the provided coordinate. Bursts ignore emitter motion and velocity inheritance. They use the same seeded sequence, lifetime, speed, size, appearance and forces as continuous births.
- Bursts preserve the clock, continuous schedule and living particles. Paused emitters return `EMITTER_PAUSED`. Enablement only gates continuous emission. Bursts share capacity in action order and skip excess births without failing, even when no slots remain. Skipped particles consume no burst random draws.
- `action.execute` results and `trigger.inspect.last` include a `bursts` array. Each completed burst reports its zero-based action `index`, emitter `target`, `position`, `requested`, `spawned` and `skipped`. Failures stop the list.
- `particles.stats.lastBurst` reports the most recent successful burst, including a fully skipped one. `skippedBirths` includes burst and continuous skips. Reset, buffer replacement and a fresh viewer clear the population and omit `lastBurst`. Saved scenes contain only the definitions.

See the [gallery example](examples/duck-gallery/scene-data/scene.json) and [measurements](benchmarks/particle-bursts.md).

### Example emitters

Send one of these objects as the `params` for `scene.create`. Move or resize the effects with normal scene operations.

**Player-following snow**

```json
{
  "type": "particleEmitter",
  "name": "Snowfall",
  "position": [0, 7, 0],
  "parent": {"kind": "reference", "reference": "player", "orientationInheritance": "none"},
  "particles": {
    "simulationSpace": "world", "capacity": 6000, "emissionRate": 650, "prewarm": true,
    "spawnShape": {"type": "rectangle", "width": 14, "depth": 14},
    "direction": [0, -1, 0], "spread": 8,
    "lifetime": {"min": 6, "max": 9}, "speed": {"min": 0.65, "max": 1.1},
    "size": {"min": 0.012, "max": 0.03}, "drag": 0.45, "wind": [0.45, -0.8, 0.1],
    "turbulence": {"amplitude": 0.15, "frequency": 0.5},
    "opacityTrack": [{"time": 0, "value": 0}, {"time": 0.12, "value": 1}, {"time": 0.85, "value": 1}, {"time": 1, "value": 0}]
  }
}
```

**Fountain**

```json
{
  "type": "particleEmitter", "name": "Fountain", "position": [0, 0.15, -3],
  "particles": {
    "simulationSpace": "world", "spawnShape": {"type": "disk", "radius": 0.1},
    "emissionRate": 400, "direction": [0, 1, 0], "spread": 20,
    "speed": {"min": 4, "max": 6}, "gravity": [0, -9.81, 0], "lifetime": 1.05,
    "size": 0.035, "color": {"min": "#58b8f0", "max": "#e6f8ff"}
  }
}
```

**Smoke on a moving group**

Replace `Train` with the label of an existing animated group and adjust the local position for its chimney.

```json
{
  "type": "particleEmitter", "name": "Train smoke", "position": [0, 2, 0],
  "parent": {"kind": "group", "id": "Train", "orientationInheritance": "full"},
  "particles": {
    "simulationSpace": "world", "velocityInheritance": 0.5, "emissionRate": 55,
    "spawnShape": {"type": "disk", "radius": 0.12}, "lifetime": {"min": 3, "max": 4},
    "size": 0.16, "color": "#777777", "opacity": 0.32, "appearance": "soft",
    "drag": 0.7, "wind": [0.7, 0.25, 0], "gravity": [0, 0.25, 0],
    "turbulence": {"amplitude": 0.24, "frequency": 0.45},
    "sizeTrack": [{"time": 0, "value": 0.5}, {"time": 1, "value": 5}],
    "opacityTrack": [{"time": 0, "value": 0.65}, {"time": 0.2, "value": 1}, {"time": 1, "value": 0}]
  }
}
```

**Controller aura**

```json
{
  "type": "particleEmitter", "name": "Grip aura", "position": [0, 0, -0.08],
  "parent": {"kind": "reference", "reference": "rightController", "orientationInheritance": "full"},
  "particles": {
    "simulationSpace": "local", "spawnShape": {"type": "box", "width": 0.22, "height": 0.22, "depth": 0.22},
    "appearance": "soft", "blending": "additive", "color": "#37d8ff",
    "speed": 0.14, "spread": 180, "lifetime": 0.75, "size": 0.045,
    "opacityTrack": [{"time": 0, "value": 0}, {"time": 0.25, "value": 1}, {"time": 1, "value": 0}]
  }
}
```

## Parenting

A **parent relationship** gives one entity a local coordinate frame. A **root entity** has no parent and uses world coordinates. A **player reference** is a viewer-provided frame. Both groups and player references use the same relationship and transform operations.

| Parent kind | Example |
| --- | --- |
| Group | `{"kind":"group","id":"Trainset","orientationInheritance":"full"}` |
| Player reference | `{"kind":"reference","reference":"player","orientationInheritance":"none"}` |

Group references accept an ID or label. The saved relationship uses the ID. `scene.get` and `scene.list` expose each entity’s optional `parent` and authored local transform. Accepting a parent at creation applies to `scene.create`, `group.create`, and `instances.create`. Position arrays on creation are local to the parent. Relative positions resolve to world coordinates once and then convert into that frame. In `scene.update`, position defaults to world space. Use `positionSpace: "local"` for local position arrays. Rotation, scale, and pivot edits are local.

| Operation | Parameters and result |
| --- | --- |
| `parent.set` | Supply distinct `children` and a destination `parent` or null for the root. Defaults to `preserve:"world"`. Use `preserve:"local"` to retain local values or provide a `localTransform` patch. Returns updated entities. |

Move children directly between parents in one request. A world-preserving edit fails if the new local transform requires shear or unsupported scale. World-preserving changes use the evaluated parent frames and current playhead, including for parent-space paths. Child playheads and descendant local transforms are retained. Missing required tracking fails the operation before the scene changes. Duplicate children and cycles reject the whole request.

### Orientation inheritance

`full` is the default and applies the parent’s complete rotation to local orientation and offsets. `none` applies no parent rotation. `yaw` applies only the heading around world Y, obtained by projecting parent forward onto the horizontal plane. Within roughly three degrees of vertical, yaw holds the last usable heading. It resumes updating beyond roughly six degrees and defaults to world forward until the first usable heading. All modes keep the parent’s pivot position and scale. Group scale remains uniform throughout nested hierarchies. World-space paths continue to evaluate in world coordinates.

### Player references and tracking

- `player` follows the locomotion rig. Physical room-scale motion moves the headset within the rig. Stick turning pivots around the tracked headset and can translate the rig origin.
- `headset` uses the headset’s tracked world pose in immersive mode and the desktop camera in preview.
- `leftController` and `rightController` use the corresponding grip pose. All four player references have unit scale.

The viewer resolves these frames locally before rendering each frame. A **last-known pose** is the most recent valid sample in the viewer. Local animation continues relative to that pose through tracking loss. A fresh viewer hides dependent hierarchies until their first valid sample. Tracking suppression is independent of authored visibility. Grip samples can remain last-known after immersive exit in the same viewer. A new viewer has fresh tracking state.

Use `player.getParentFrames` to inspect reference poses and their sample timestamps. Each status is `current`, `lastKnown`, or `unavailable`. `scene.getTransform` includes a `tracking` summary and returns `world: null` and `evaluated: null` when the necessary reference is unavailable. Scene files store relationships and authored data. Pose samples are viewer runtime state.

Create a sphere that stays ten meters above the locomotion frame when the player turns.

```json
{"operation":"scene.create","params":{"type":"sphere","parent":{"kind":"reference","reference":"player","orientationInheritance":"none"},"position":[0,10,0]}}
```

Attach an object just forward of the right controller’s grip.

```json
{"operation":"parent.set","params":{"parent":{"kind":"reference","reference":"rightController"},"children":["object-7"],"localTransform":{"position":[0,0,-0.15],"rotation":[0,0,0,1]}}}
```

For one-time placement, use `{"ref":"player","offset":[0,2,0]}` or `{"ref":"entity","id":"object-7","offset":[0,1,0]}`. An entity reference uses its evaluated world pivot and orientation. Offsets are in meters.

## Transform animation

A **keyframe** specifies a value at a time in seconds. A **track** animates an object, group, or collection using keyframes or a path. The **playhead** is the current time within a track. Use up to one track each for position, rotation, scale, and material color on a target. Tracks have independent timing. Transform tracks combine in the evaluated transform.

### Pivots and authored transforms

The optional `pivot` is a point in local geometry coordinates and defaults to `[0,0,0]`. The authored `position` places that pivot in the parent frame, which is world space for root entities. Rotation and scale act about the pivot, and a position track moves the pivot and its geometry together. An instance collection uses the same convention for its overall transform and keeps its instance transforms collection-local.

Set `pivot` on creation or through `scene.update`. A pivot edit without a supplied `position` adjusts the authored position to preserve visible placement at the sampled pose. An absolute path continues to place the new pivot on its route. Subsequent motion uses the new pivot. Supplying `position` explicitly places the new pivot at that position.

`scene.get` returns the authored transform. `scene.getTransform` returns both authored and evaluated transforms. A position edit shifts relative position keyframes without changing their playhead. An absolute path track places the evaluated pivot at its sampled point. A rotation edit changes the base orientation, and a scale edit changes the base size.

### Keyframes and playback

- Position values are offsets in meters. They default to parent coordinates. With `space: "local"`, offsets are rotated by the target's authored rotation. With `space: "world"`, offsets are converted to parent coordinates once when submitted. A keyframe can instead supply a world or tracked `destination`. VRBridge resolves it once into the parent frame and stores the offset from the authored position. Later position edits shift the path.
- Rotation values are relative unit quaternions in `[x,y,z,w]` order, interpolated along the shortest arc. Supply an `axis` and signed radians for explicit direction and revolution count. Rotation defaults to object-local axes. Use `space: "parent"` for parent axes, or `space: "world"` to convert the axes using the parent's orientation when the keyframes are submitted. Parent rotation and scale continue to affect all samples.
- Group scale keyframes use a single positive factor, such as `{"time":2,"value":1.5}`. Mesh and collection scale keyframes use three positive factors, multiplied component by component with the authored scale.
- With `property: "color"`, values are absolute material colors in `#RRGGBB` form. This works on primitives, uploaded meshes, and instance or scatter collections. A collection shares one animated color across its instances. Colors interpolate in linear RGB unless the outgoing segment uses `step`. The track overrides the authored material color during playback and while paused. `scene.get` reports the authored material, which becomes visible when the track is deleted. The animated material color multiplies any vertex colors and color texture.
- Tracks take 2 to 256 keyframes at strictly increasing times, starting at zero and ending within 86,400 seconds. The last time defines the duration. The HTTP request size limit also applies. For an authored starting pose, use a zero offset, identity quaternion or zero radians, and unit scale factors.
- Track `easing` defaults to `linear`. A keyframe can override easing for its outgoing segment with `linear`, `ease-in`, `ease-out`, `ease-in-out`, or `step`. Step holds the starting value through the segment until the next keyframe. Repeat a value to hold it for any duration.
- `loop` defaults to `once`, which holds the last value on completion. `repeat` starts over at zero, and `ping-pong` alternates direction. To make repeat seamless, match the endpoint poses. A signed turn of one full revolution can end at the same orientation as it started. Playback `speed` ranges from 0.01 to 100 and defaults to 1.

| Operation | Parameters and behavior |
| --- | --- |
| `animation.create` | Requires `targetId`, `property`, and a supported definition: `keyframes`, a position track with `motion` and `path` or `pathId`, or a position track with `translation`. Returns the track, paused at zero. |
| `animation.update` | Takes `id` and can change `name`, `easing`, `speed`, `loop`, or replace `keyframes`, `path`, `motion`, `orientation`, `translation`, or `duration` as applicable. A speed change preserves the current playhead. |
| `animation.get` | Takes `id` and returns the definition, duration, and live playback state, time, and direction. Path tracks also report their length. |
| `animation.list` | Lists tracks in the scene or for a supplied `targetId`. |
| `animation.play` | Starts or continues playback and restarts a completed track from zero. |
| `animation.pause` / `animation.resume` | Hold the current pose or continue a paused track from its playhead. |
| `animation.seek` | Takes a `time` in seconds. Playing tracks keep playing. Paused or completed tracks hold the requested pose. All selected tracks must contain the requested time. |
| `animation.delete` | Takes `id`, removes the track from live and saved scene data, and reveals the authored property value. |

Playback operations select a track with `id`, an object’s tracks with `targetId`, a follower set with `syncId`, or all tracks with `all: true`. Selecting any synchronized follower also selects its entire set. The result contains every affected track. To reset a track and hold it at its starting pose, pause it and seek to zero. Deleting an object or clearing the scene removes its tracks.

The server saves track definitions automatically. When the bridge loads a saved scene, `repeat` and `ping-pong` tracks start playing from time zero and `once` tracks load paused at zero. A viewer reconnect to a running bridge receives the live timing anchors and picks up playback in progress. The browser evaluates transforms locally and receives scene messages only when definitions or playback controls change.

### Shared transform clips

Use `animation.clip` to create several position, rotation, scale, or color channels with one clock. Supply `times` once and one value per time in each channel's `values` array. Times are strictly increasing seconds starting at zero. A channel takes the same `targetId`, `property`, optional `axis`, and optional `space` as a keyframe track. Signed axis values are radians. Clip-level `easing` applies to every channel. A clip takes 2–2,048 times and 1–256 channels, subject to target property conflicts and the request byte limit.

```json
{
  "operation": "animation.clip",
  "params": {
    "name": "Look and wave",
    "times": [0, 1, 2, 3],
    "easing": "ease-in-out",
    "channels": [
      {"targetId": "Neck", "property": "rotation", "axis": [0, 1, 0], "values": [0, 0.45, -0.45, 0]},
      {"targetId": "Shoulder", "property": "rotation", "axis": [0, 0, 1], "values": [0, 1.4, 1.4, 0]}
    ]
  }
}
```

The response includes the clip ID (also returned as `syncId`) and its tracks. A newly created clip is paused at zero. `loop` defaults to `repeat`. On bridge startup, repeating and ping-pong clips play from zero and once clips load paused. Use the clip's `syncId` with `animation.play`, `animation.pause`, `animation.resume`, or `animation.seek`. Selecting a member track also controls the whole clip, including from viewer actions. `animation.listClips` reports clip membership, duration, optional route channel, and playback without expanding keyframes. Inspect one channel with `animation.get`. Use `animation.deleteClip` to remove all channels atomically.

#### Reuse clips on existing groups

Save a clip asset with `clip.create`, passing a unique `name` and a `clip` object in the same form as `animation.clip`. In the asset, each `targetId` is a symbolic key such as `head` or `rightShoulder`. Use `clip.list` to read required keys and `clip.get` to inspect the full definition.

**Storage.** The bridge requires scene format 9, including for scenes without animation. Other formats are rejected and left intact. Stop the bridge and copy the entire `scene-data/` directory before upgrading or moving a scene. Older bridge versions cannot read format 9. Refresh existing browser tabs when upgrading.

Format 9 stores SHA-256 references in place of track keyframe arrays and clip definitions, including captured tracks and assembly presets. Each reference names `clips/<digest>.json.gz`, containing lossless JSON with a 64 MiB uncompressed limit per file. Restore missing or damaged files from the same backup before restarting. The bridge verifies the uncompressed bytes and loads all referenced data before serving the scene. It stages new files before replacing the manifest and retires obsolete files after commit. An interrupted process can leave unreferenced files.

The public API still returns expanded definitions on detailed reads. Binding compiles samples in the target frame. Identical compiled sequences share storage even across unrelated clips. Timing and playback remain per binding. Replacing samples affects only the edited tracks, and deleting a source clip leaves already compiled tracks playable. Viewer snapshots and incremental messages each include their required sequences once. No asset requests are needed during playback. See [measurements](benchmarks/animation-assets.md).

```json
{
  "operation": "clip.bind",
  "params": {
    "id": "<clip asset ID>",
    "group": "Rig A",
    "bindings": [
      {"key": "head", "targetId": "Rig A / neck"},
      {"key": "rightShoulder", "targetId": "Rig A / right shoulder"}
    ]
  }
}
```

Pass one binding for each required key. Targets must be the group or descendants of that group. The returned clip ID has an independent playhead and the bound channels have their own IDs. Multiple groups can bind the same asset. A binding saves the instantiated channels and records the source asset ID. Deleting the asset with `clip.delete` leaves earlier bindings playable. A routed asset can accept a world `route` override with `path`, `motion`, and optional `orientation`.

#### Layers and crossfades

Add `layer:{"order":1,"weight":0}` to a transform clip or pass it as a `clip.bind` override. Ordinary tracks have order 0 and weight 1. For a given entity and property, higher orders sample on top of lower orders. Weight 0 reveals the lower pose and weight 1 replaces it. A weighted channel blends toward its pose relative to the authored transform. Different layers may animate the same property, with one channel per property at each order. Layering applies to keyframe properties. Keep root path and translation tracks outside layers.

Use these viewer actions, either in a saved trigger or in `action.execute`. Here `target` and `from` are **member track IDs** from their respective clips, and the optional `targets` mask contains entity IDs. With no mask, all transform channels in the destination clip are selected. Durations are wall-clock seconds.

- `animation.setLayer` takes `target`, `weight`, optional `duration`, optional `targets`, and optional `play:true` to restart the target clip from zero. A gesture can fade up on upper-body joints while lower-body gait keeps running. To fade it out, use another action with weight zero. A finite clip can fire that action on its completion event.
- `animation.crossfade` takes `from`, `target`, `duration`, and optional `targets`. It blends matched channels, ending with source weight zero and destination weight one. By default it restarts an ordinary destination clip and continues a routed destination from its current playhead. Set `restart` to override that choice. Matched source channels must begin at full weight and destination channels must begin at zero weight on a different order. Affected channels cannot be retargeted during an active fade. Unselected channels and both clips' clocks remain independent of the weight mask.

```json
{
  "operation": "action.execute",
  "params": {
    "actions": [
      {"type": "animation.crossfade", "from": "<idle track ID>", "target": "<wave track ID>",
       "duration": 0.25, "targets": ["<shoulder entity ID>", "<elbow entity ID>"]}
    ]
  }
}
```

Layer order and startup weight are saved. Live weight changes and playback are viewer-local. Saved triggers can perform fades after disconnect. A fresh load reconstructs the authored weights and clocks.

#### Route phases and dwells

A clip may include `route: {targetId, path, motion, orientation?}` to move its root along a world route. The route determines the clock duration. Routed clips support `repeat` and `once`. Channels without `phases` follow elapsed time directly and need the shared time grid to end at the route duration.

For retimable channels, supply one phase per compiled motion segment. Each phase maps a segment to a range `from` and `to` in the shared keyframes. Both may be equal to hold a pose, or descend to play a range in reverse. With a distance-time profile, there is one segment for each pair of adjacent motion keys. With constant speed there is one segment. With spatial speed, each moving interval and each positive-duration dwell produces a segment.

- `mode:"distance"` follows progress along a moving segment, including changes in travel speed. Use `cycles` to repeat a gait range an integer number of times across that segment. Match the poses at the two ends of a repeating range.
- `mode:"time"` follows elapsed time within the segment. Use it for a timed gesture or a turn during a dwell. For explicit turns, set route orientation to `independent` and include a rotation channel for the root. For travel heading derived from the path, use `upright` and leave the root rotation unbound.

For fixed stride length, use `metersPerCycle` in a distance phase in place of `cycles`. Travel distance sets phase directly, so changing route length changes the resulting step count. The last partial cycle can be handled in two ways.

- `stop:{"mode":"finish"}` fits the final partial cycle into the distance left in that segment. Earlier complete cycles retain the requested stride length.
- `stop:{"mode":"blend","distance":0.3,"pose":2}` blends from the current gait toward the pose sampled at clip time 2 over the last 0.3 m. Use the same pose at the start of the following dwell for a continuous transition.

For example, a distance-time profile with an approach followed by a dwell can use the first second of a clip for the gait and seconds 1–3 for a gesture. A channel on that clip can set `phases:[{"mode":"distance","from":0,"to":1,"cycles":3},{"mode":"time","from":1,"to":3}]`. The gesture stretches or compresses to fit the dwell. Match poses where phase ranges meet to avoid a jump.

Set `animation.setClipRoute` with the clip ID, replacement `motion`, and optional `path` or `orientation`. It resets the clock to zero and preserves whether it was playing. Phase counts and dwell compatibility must remain valid. A duration change requires phases on every channel. To change the phase layout, create a replacement clip. Route phase evaluation and interpolation run in the viewer from saved data.

#### Inspect evaluated playback

Call `animation.inspectClip` with the clip ID or a member track ID. The result is sampled in the viewer and reports playback status, time, the active route segment and distance, and whether the route is dwelling. Each transform channel reports sampled keyframe time and current weight. Route-driven channels include cycle phase and stop blend weight. Active layer fades include their endpoints and progress. The operation requires a connected viewer. Use `animation.listClips` for the saved clip membership and the server's playback clock.

### Assembly templates

Use `assembly.create` to save a hierarchy with template-local node keys. Start with one root group. Each remaining node names an earlier group with `parent` and uses local coordinates. Nodes support groups and built-in primitives with inline untextured materials. Optional `clips` presets use the shared clip schema with node keys in `targetId`. The server validates nodes and presets before saving the template.

```json
{
  "operation": "assembly.create",
  "params": {
    "name": "Hinged arm",
    "nodes": [
      {"key": "root", "type": "group"},
      {"key": "hinge", "type": "group", "parent": "root", "position": [0, 1.3, 0]},
      {"key": "bar", "type": "box", "parent": "hinge", "position": [0, -0.2, 0],
       "geometry": {"width": 0.1, "height": 0.4, "depth": 0.1}}
    ],
    "clips": [
      {"key": "swing", "clip": {"times": [0, 1, 2], "channels": [
        {"targetId": "hinge", "property": "rotation", "axis": [0, 0, 1], "values": [0, 1, 0]}
      ]}}
    ]
  }
}
```

Pass its ID to `assembly.instantiate` with a unique root `label`. Optional `position`, `rotation`, and uniform `scale` override the root transform. Optional `paint` entries each name a primitive `key` and a partial `material` to override. Select one preset with `clip`. The result contains the created root ID, a `nodes` map from template keys to created IDs, and the optional `clipId`.

Preset routes use world coordinates. To reuse a routed preset elsewhere, supply a `route` override with the new `path` and `motion`, and optionally `orientation`. The route still binds to the same template node. Instantiation is atomic and creates independently editable scene objects and tracks. Editing or deleting a created instance does not change the template or other instances.

`assembly.list` summarizes the saved template library and its preset keys. Use `assembly.get` for nodes and presets. `assembly.delete` removes the template while leaving created instances intact. `scene.clear` removes the template library. Template creation and instantiation accept batch aliases for their returned IDs. The [articulated humanoid example](examples/articulated-humanoid/scene-data/scene.json) uses one template and three reusable clip assets bound to independent instances.

### Capturing behaving assemblies

Use `assembly.capture` to save a group's authored startup values, even while a viewer is playing. This batch adds another target to the [shooting gallery](examples/shooting-gallery.json). The [regenerating target example](examples/assembly-capture.json) also works in an empty scene.

```json
{
  "operation": "scene.applyBatch",
  "params": {
    "operations": [
      {"operation":"assembly.capture","as":"target","params":{"name":"Gallery target","group":"Left gallery target"}},
      {"operation":"assembly.instantiate","params":{"id":{"$ref":"target"},"label":"Third target","position":[3,0,-5]}}
    ]
  }
}
```

- Supply a unique `name` and a saved `group` ID or label. The library holds 64 templates with up to 128 nodes each. Capture includes nested groups, built-in primitives and individual uploaded meshes. It freezes resolved material settings and shares the underlying mesh and texture assets. A nested root keeps its authored world pivot and transform. Detach tracked parents first.
- Capture includes group state, volumes anchored to or owned by the subtree, motion, pressables and tracks targeting its nodes. Include every member of a synchronized clip or follower set. Lights, emitters, instance collections, navigation and control bindings, and temporary timer names are unsupported. Remove these components or select a smaller supported subtree.
- Triggers with local sources follow their bindings. Manual, timer and update triggers also qualify through local action or condition references. Include additional triggers or standalone saved timers by passing ID arrays in `triggers` and `timers`. Selected triggers bring along saved timers they reference and those timers' expiration triggers, recursively. Inspect the selection before copying a timer shared with other groups. Each collection keeps its saved order. The gallery's general controller triggers stay scene-wide.
- `assembly.get` returns the full definition. In captures, `self` names the local root group that owns all captured behaviors. Explicit state and volume owners can still name nested groups. Use the local IDs in `nodes`, `animations` and `behaviors` to follow links. Unscoped state always means scene state. Persistent instances resolve local references to ordinary saved IDs. The `self` target of `spawn.despawn` addresses the live copy.
- `assembly.instantiate` requires the template ID and a unique root label. Optional world pivot `position`, unit quaternion `rotation` and positive uniform `scale` replace the root values. Child transforms remain local. World paths and world-space actions retain their original coordinates. Captures restore all tracks with fresh playback and accept no preset, route or paint overrides. The result includes the root `id`, the `nodes` mapping and an `ids` mapping including tracks, synchronization groups and behaviors. State starts from authored values with fresh generations. Live damage, timer countdowns and playback positions stay with the source.
- `assembly.list` reports revision, node and track counts, preset keys, typed state fields by local owner and behavior counts. Call `assembly.dependencies` with `{"id":"<template ID>"}` for shared assets and external bindings, including owner-qualified state. Keep the entire `scene-data/` directory together when moving a scene. Paths live in the manifest. Include the scene’s clips, meshes, textures and sounds directories. Restore missing assets before loading. Replace or delete dependent templates before removing their required bindings.
- `assembly.replace` takes an existing `id` and either capture parameters or declarative `nodes` and optional `clips`. Omit `name` to keep it. Revisions start at 1, including for legacy templates. Each successful replacement advances the revision by one. Previous instances remain independent. Failed validation or persistence leaves the old definition intact. Use `scene.validateBatch` and `scene.applyBatch` for atomic preview and application.

### Viewer-local spawning and retirement

Use the [offline wave example](examples/spawn-waves.json) in an empty scene. It captures a box with a three-second lifetime, removes the source and starts a four-second repeating wave. After loading, the viewer runs each wave locally. The server saves the template, budgets and wave trigger. Live copies never appear in the saved hierarchy.

Use `assembly.spawn` in a trigger or in `action.execute`. Substitute an ID from `assembly.list`.

```json
{"operation":"action.execute","params":{"actions":[{"type":"assembly.spawn","target":"<assembly ID>","position":[2,0,-5],"rotation":[0,0,0,1],"scale":1}]}}
```

- The required position is the world pivot. It accepts the same position expressions as `entity.setPosition`, including contact positions in eligible triggers. Rotation defaults to the identity unit quaternion and uniform scale defaults to 1. Scale must be positive and within `api.capacity`'s `maxScale`. These settings replace the root transform. World paths keep their authored coordinates. Declarative templates spawn their hierarchy without a clip preset. Capture a bound group for playback. State always starts at authored values.
- Each success adds an entry to `result.spawns` with the viewer-local `id`, zero-based action `index` and optional nested `path`. Trigger results appear in `trigger.inspect.last`. Check `result.error` even on success. The first failing action stops the list. Earlier successes remain, with `completed` and `remaining` counting top-level actions. Capacity failures use `SPAWN_CAPACITY`. Missing preloaded assets or failed setup produce `SPAWN_INITIALIZATION_FAILED` and release the failed copy's resources.
- Copies have independent group state, playback, volumes, saved timers, cooldowns, one-shot flags and threshold baselines. Explicit external references and scene state remain shared. Autonomous triggers start on the next advancing frame. Events already sampled keep their original targets. Within each phase, saved definitions precede copies in creation order, then local definition order. Timer deadlines still take precedence. A zero-delay timer cannot recursively start another generation in the same frame.
- Put `{"type":"spawn.despawn","target":{"ref":"self"}}` in a trigger before capture. When a spawned trigger executes this action, the viewer immediately removes the whole copy, stops its action list and discards queued work for its IDs. A saved source or persistent instance has no spawn context and returns `SPAWN_CONTEXT_REQUIRED` if it reaches this action. Remove source-only cleanup triggers after capture as in the example. For completion-based retirement, use a finite `loop:"once"` track and start it with `animation.play`. A cleanup timer can provide a fallback.
- For manual removal use `{"operation":"action.execute","params":{"actions":[{"type":"spawn.despawn","target":{"ref":"spawn","id":"spawn-1"}}]}}`. Explicit spawn IDs are only valid for immediate retirement. Retired IDs never return to service in that viewer. A stale ID reports `SPAWN_NOT_FOUND`.
- `spawn.list` accepts optional `assemblyId`, `limit` (1–32, default 16) and `after` (the previous page's `next`). Each item reports ID, assembly ID, revision, live lifecycle and resolved placement at creation. `spawn.inspect` takes `{"id":"spawn-1","components":true}` and adds owned state values with runtime owner IDs. Omit `components` to skip the local-key to runtime-ID mapping. Use mapped IDs with diagnostics such as `volume.inspect`, `timer.inspect` and `trigger.inspect`. Use `scene.dependencies` with `kind:"assembly"` to find saved trigger links.
- `spawn.getLimits` reads the saved budgets. `spawn.setLimits` replaces all three, including in atomic batches. Defaults are `{"live":32,"perFrame":4,"perAssembly":16}`. Each is a positive integer with respective maxima 32, 4 and 31. The per-assembly cap applies separately to each assembly across revisions. A copy may contain up to 512 nodes, tracks, state fields and behavior records combined. Each live copy retains its own revision data until retirement. Defeated copies count until removed. Retirement frees a live slot immediately. Only an advancing frame renews the creation budget.

#### Reconnect and runtime diagnostics

The viewer keeps live IDs, original revisions, timers, state and playback on compatible edits and same-session reconnects. Replacing an assembly affects subsequent creations. Removing it prevents new creations. Existing copies keep their mesh, texture and decoded audio resources until the last user releases them. Lower budgets stop new admissions while over budget. A missing external binding or a redeclared external state key retires the affected copy with reason `dependencyChanged`. A scene clear, including one missed while offline, or a fresh session resets copies and counters. A new browser starts at the saved startup state.

Send `{"operation":"spawn.stats","params":{}}` for a viewer observation with `source:"runtime"`. A disconnected viewer returns `DISCONNECTED`. Use `assembly.list` and `spawn.getLimits` for saved definitions and budgets.

- `active`, `peak`, `created`, `retired` and `failed` count live copies, high-water mark, successful creations, retirements and failed viewer creation attempts. Server validation failures never reach the viewer.
- `hits` counts qualified controller trigger matches before guards, attributed to the hit copy when possible. `crossings` counts matching spawned threshold transitions. `discarded` counts stale dispatches and invalidated due spawn timers. `errors` counts failed spawned trigger action batches. A failed nested creation can increment both `failed` and `errors`. Each live `spawn.inspect` includes these four counters in `metrics` and the most recent `lastError` when present.
- `history` contains the latest 64 events in order, including hit volume and position, threshold key, direction and value, execution errors, creation failures and retirements. Retirement reasons are `explicit`, `self` and `dependencyChanged`. The latter includes the affected dependency. Retired IDs remain unavailable for inspection.
- `registrations` counts all viewer nodes, animations, triggers, volumes and timers including saved ones. Compare with an empty wave. `createMs` and `retireMs` hold the last 64 successful individual creation and direct retirement CPU durations in milliseconds, oldest first. These include registration updates and exclude batched dependency cleanup, rendering and transport. Browser clock precision applies. See the [endurance workload and measurements](benchmarks/spawning.md).

### Direction and speed

Create a position track with a `translation` containing a nonzero XYZ `direction` and a `speed` of 0.001–1,000 meters per second. The bridge normalizes the direction. Translation adds a world-space offset to the object's authored position. For a parented object, the base position follows its parent while the translation offset retains its world direction and length.

```json
{"operation":"animation.create","params":{"targetId":"object-1","property":"position","translation":{"direction":[0,0,-1],"speed":2},"duration":3}}
```

The track starts paused. Pass its returned ID to `animation.play` to move six meters along negative Z and hold the end position. Set `duration` to a positive number of playback seconds up to 86,400. To move indefinitely, omit `duration` or use `null`, then use `animation.pause` to hold the current position. The top-level `speed` remains the playback multiplier and defaults to 1. `animation.update` can replace `translation` or set a new `duration`; the offset is recalculated at the resulting playhead. A finite track can drive a [completion trigger](#scene-triggers-and-actions).

### Examples

Set the hinge or attachment point locally, then add a repeating turn at one revolution every five seconds.

```json
{"operation":"scene.update","params":{"id":"object-1","pivot":[-0.15,0,0]}}
```

```json
{"operation":"animation.create","params":{"targetId":"object-1","property":"rotation","axis":[0,0,1],"loop":"repeat","keyframes":[{"time":0,"value":0},{"time":5,"value":6.283185307179586}]}}
```

Move that same object's pivot to the confirmed mark in three seconds. Play both tracks after authoring them.

```json
{"operation":"animation.create","params":{"targetId":"object-1","property":"position","easing":"ease-in-out","keyframes":[{"time":0,"value":[0,0,0]},{"time":3,"destination":{"ref":"markedPosition","offset":[0,0,0]}}]}}
```

```json
{"operation":"animation.play","params":{"targetId":"object-1"}}
```

```json
{"operation":"animation.pause","params":{"all":true}}
```

Switch a signal lens from red to green at two seconds. Start it with `animation.play`.

```json
{"operation":"animation.create","params":{"targetId":"object-2","property":"color","easing":"step","keyframes":[{"time":0,"value":"#ff0000"},{"time":2,"value":"#00ff00"}]}}
```

### Path animation

A **path** is route geometry. A **motion profile** maps playhead time to distance traveled along that route. **Arc length** is the measured distance along the route, including through bends. A **dwell** is a timed hold at a stop.

Create a path with `animation.create`, `property: "position"`, and `path` and `motion` objects. `path.points` takes 2 to 128 XYZ points. Use `interpolation: "linear"` for straight segments or `"catmull-rom"` for a smooth curve through the points. Closed Catmull–Rom paths require at least three points. Set `closed: true` to connect the last point to the first automatically. Closing the route controls its geometry. Set `loop: "repeat"` to repeat playback.

- `space: "world"` is the default. The route stays fixed in world coordinates as a parent moves or scales.
- `space: "parent"` attaches the route to the target's parent frame. Distances and speeds use that frame's units. Doubling the parent's scale doubles world travel speed and distance along the route while keeping arrival times fixed. Removing or adding the target converts the route, distances, and speeds through the current parent frames to preserve the route's world placement and timing at the point of the change.

| Motion mode | Fields and behavior |
| --- | --- |
| `constant-speed` | `speed` is a positive distance per second in the path's coordinate space. Track-level `speed` is the separate playback multiplier. |
| `spatial-speed` | Supply 2 to 256 `points` with increasing `distance` and nonnegative `speed`. Cover the full path from zero to its length. A zero-speed point accepts an optional `dwell` in seconds. Each interval needs positive speed at one or both ends. Speeds transition with constant acceleration per interval. On a closed path, match start and end speeds and specify the seam dwell at either end. VRBridge schedules that dwell at the end of the circuit. |
| `distance-time` | Supply 2 to 256 `keyframes` with increasing `time` starting at zero and nondecreasing `distance`. Repeated distances hold the position. Track and outgoing-keyframe easing work as with transform keyframes. |

Spatial speed and distance-time profiles accept `units: "normalized"` for distances from zero to one along the full route. The default is `"meters"` in path coordinates. Authored speeds use path units per second in either case. Ping-pong mirrors travel and interior dwells. An endpoint dwell lasts once per visit across the turnaround. A repeating open path jumps back to its start.

Set `orientation.mode` to `independent` for translation alone, `tangent` to pitch and turn with the path, or `upright` to keep world Y up while turning with the horizontal heading. Vertical sections use a deterministic heading in upright mode. The local `forward` axis defaults to `[0,0,-1]`. For upright following, it must lie in the object's local XZ plane. Tangent following seeds its up direction from world Y and transports it along the curve. An optional `up` vector supplies the seed in path coordinates. Rotation holds its arrival heading through a dwell and faces the direction of travel on departure. Automatic orientation reserves the target's rotation. Use `orientation.roll` for distance-based banking on tangent tracks and synchronized followers.

```json
{"mode":"tangent","roll":{"interpolation":"smooth","points":[
  {"distance":0,"degrees":0},{"distance":8,"degrees":30},{"distance":16,"degrees":0}
]}}
```

Supply 2–256 points in strictly increasing path meters, even for normalized motion profiles. Roll follows the sampled distance including follower offset. Positive degrees follow the right-hand rule about the authored forward tangent. On reverse travel the bank stays fixed to the route. Angles interpolate numerically without wrapping, so 0 to 720 produces two turns. Linear interpolation is the default. Smooth uses cubic smoothstep with zero slope at each point. Endpoint values hold outside the profile and during dwells. Closed paths require the first and last values to agree modulo 360 degrees. For continuous heading through the seam use a smooth closed spline. Linear corners still change heading abruptly.

`animation.get` and `animation.list` report the authored profile, derived `length`, and forward traversal `duration`. Use `animation.update` to replace the relevant `path`, `motion`, or `orientation` object. Supply replacement points when changing space. Updates keep the current playhead time within the new duration, so editing a route or a dwell can change the current pose immediately.

Send a group around a smooth circuit at five meters per second.

```json
{
  "operation": "animation.create",
  "params": {
    "targetId": "Shuttle",
    "property": "position",
    "space": "world",
    "loop": "repeat",
    "path": {
      "interpolation": "catmull-rom",
      "closed": true,
      "points": [[0, 0, 0], [10, 0, -15], [25, 0, -12], [20, 0, 4]]
    },
    "motion": { "mode": "constant-speed", "speed": 5 },
    "orientation": { "mode": "upright" }
  }
}
```

To stop for ten seconds halfway around that route, replace `motion` with this profile. Then play the track by ID or target.

```json
{
  "mode": "spatial-speed",
  "units": "normalized",
  "points": [
    { "distance": 0, "speed": 5 },
    { "distance": 0.4, "speed": 5 },
    { "distance": 0.5, "speed": 0, "dwell": 10 },
    { "distance": 0.6, "speed": 5 },
    { "distance": 1, "speed": 5 }
  ]
}
```

### Saved paths and synchronized followers

Saved paths use world coordinates and are available without a connected viewer. Multiple tracks and follower sets can reference the same path by ID.

| Operation | Parameters and result |
| --- | --- |
| `path.create` | Takes a unique `name` and a `path` with the same geometry fields as an inline path. Returns the ID, definition, and length in meters. |
| `path.get` / `path.list` | Read a path by `id` or list all saved paths. |
| `path.sample` | Takes an `id` and 1 to 512 `distances` in meters. Returns the path length and, in input order, the resolved distance, world position, and forward tangent for each sample. Pass a tangent or upright `orientation` to include each forward-travel `rotation` quaternion, including any tangent roll. |
| `path.delete` | Takes an `id`. Remove referencing animation tracks and ride actions first. |
| `animation.follow` | Takes a `pathId`, a shared `motion` profile, and 1 to 256 `followers`. Accepts optional `loop`, `speed`, and `easing` for the set. Creates all tracks together, initially paused at zero, and returns `syncId` and `tracks`. |

Create a route and keep the returned ID.

```json
{"operation":"path.create","params":{"name":"Station Loop","path":{"interpolation":"catmull-rom","closed":true,"points":[[0,0,0],[10,0,0],[10,0,-6],[0,0,-6]]}}}
```

Bind three existing groups. The repeated distance at times 4 and 6 holds every follower for two seconds.

```json
{
  "operation": "animation.follow",
  "params": {
    "pathId": "<path ID>",
    "loop": "repeat",
    "motion": {
      "mode": "distance-time",
      "units": "normalized",
      "keyframes": [
        {"time":0,"distance":0}, {"time":4,"distance":0.25},
        {"time":6,"distance":0.25}, {"time":12,"distance":1}
      ]
    },
    "followers": [
      {"targetId":"Engine","orientation":{"mode":"tangent"}},
      {"targetId":"Car 1","distanceOffset":-1.5,"orientation":{"mode":"tangent"}},
      {"targetId":"Car 2","distanceOffset":-3,"orientation":{"mode":"upright"}}
    ]
  }
}
```

Pass the returned `syncId` to `animation.play`, `animation.pause`, `animation.resume`, or `animation.seek`. A viewer action targeting one follower track applies to the whole set in the viewer.

Each follower takes a `targetId` and accepts an optional `name`, `orientation`, and signed `distanceOffset` in meters. The offset defaults to zero. It is added along the path's authored direction, so negative offsets trail the lead during forward travel. Closed paths wrap around the seam and open paths clamp at either endpoint. Use `path.sample` with the same distance convention when placing sleepers or other scenery.

For an independently controlled object, use `animation.create` with `property: "position"`, `pathId`, and `motion`. Saved path geometry and synchronized follower definitions are fixed at creation. Delete and recreate the affected tracks to change a follower set. Deleting an individual track leaves the rest of its set playable. Deleting all tracks leaves the path available for reuse. `scene.clear` removes paths and tracks from the saved scene. On server restart, follower sets use the same start rules as other tracks.

## Textures

Both catalog operations use `POST /execute` and work while the browser is disconnected.

| Operation | Parameters and result |
| --- | --- |
| `texture.upload` | Takes a `name` and an absolute Mac file `path`. Copies the image into `scene-data/textures/` and returns `id`, `name`, `mimeType`, `width`, and `height`. |
| `texture.list` | Takes no parameters. Returns all registered textures, including unused textures, sorted by name. |

Names are unique regardless of case. Use PNG or JPEG images up to 8 MiB and 2048 pixels per side. The catalog and image copies persist across server restarts. The source file can be moved or removed after upload.

Apply the returned ID by passing `material.textureId` to `scene.create` or `scene.update`.

```json
{"operation":"scene.update","params":{"id":"object-1","material":{"textureId":"<id from texture.list>"}}}
```

The browser fetches the raw image separately from the JSON command and uses it as an sRGB color map with the primitive's existing texture coordinates. The material's color multiplies the image color. Use white for an untinted result. Pass `textureId: null` to remove the map, or omit it to leave the current map in place. The server checks that the texture is registered before saving. If the viewer cannot load it, an existing rendered object retains its previous appearance and the viewer reports a scene loading error.

## Tracking

`player.getPose` returns `timestamp` in browser Unix epoch milliseconds, `referenceSpace` equal to `local-floor`, and `headset`, `leftController`, and `rightController`. Controllers use the WebXR grip pose. Each available device has `available: true`, `position`, `orientation`, and WebXR's `emulatedPosition` flag. An unavailable device has `available: false` and null position and orientation. Each request samples a fresh immersive frame when available.

`GET /pose` returns `{"pose":{"referenceSpace":"local-floor","position":{"x":0,"y":1.6,"z":0},"orientation":{"x":0,"y":0,"z":0,"w":1},"emulatedPosition":false}}` on success, or a null `pose` and a `reason` when unavailable.

## Frame profiling

Send `{"operation":"diagnostics.profile"}` to read the active viewer’s profiling snapshot. It reports a rolling window of up to 15 seconds of scene rendering, capped at 4,096 frames. A connected viewer is required. Admin Settings pauses sampling on all tabs. The **Debug** tab shows the same snapshot. **Reset** clears it, and sampling begins fresh after settings close. The first scene frame after resuming establishes the next timing baseline.

| Fields | Meaning |
| --- | --- |
| `status`, `source`, `windowMs` | Collection state, desktop or XR source, and rolling window duration. Changing sessions or XR refresh rate starts a new sample. |
| `frameCount`, `intervalCount` | Sampled scene frames and valid intervals between frames. |
| `frameIntervalMs` | Median, 95th percentile, and worst time between frame callbacks. |
| `cpuFrameMs` | Median, 95th percentile, and worst CPU-side elapsed time in the scene callback through render submission. |
| `refreshRateHz`, `estimatedMissedFrames` | XR session refresh rate when available and an estimate from gaps between scene frames. |
| `drawCalls`, `triangles`, `instances` | Last scene frame’s renderer draw and triangle counts and the number of managed mesh instances, including those outside the view. XR renderer counts can include work for both eyes. |

Unavailable measurements are `null`. For a comparison, reset, close settings, and render the same view for 15 seconds. Open Debug to freeze the result, then repeat from the same viewpoint.

## Screenshots

Send `{"operation":"diagnostics.capture"}` to `POST /execute`. The result contains `{"captureId":"<uuid>","status":"pending"}`. The active browser renders a 1280 × 720 PNG from the centered headset pose in immersive mode or the desktop camera in preview mode. It captures the currently selected VRBridge view, including the transcript view if open.

Send `{"operation":"diagnostics.captureStatus","params":{"captureId":"<uuid>"}}` to `POST /execute` to check the job. The result includes the capture ID and one of these statuses.

| Status | Result fields |
| --- | --- |
| `pending` | The browser is rendering or uploading, or the server is saving the file. |
| `ready` | `path` is the absolute Mac path to the saved PNG. |
| `failed` | `error` describes the failure. |

The browser transfers raw PNG bytes with a same-origin `POST /screenshot/<captureId>` and `Content-Type: image/png`. Each upload is limited to 5 MiB. The bridge creates the Git-ignored `screenshots/` directory when it first saves an image. Filenames include a UTC timestamp and capture ID. Up to four captures can be pending at once. A capture that never uploads expires after one minute. Status is kept in memory for up to ten minutes and the files remain on disk.


## Raw meshes

Send a binary file from the Mac using the loopback URL.

```sh
curl -sS -H 'Content-Type: application/octet-stream' --data-binary @arch.vrbm http://localhost:8080/mesh/uploads
```

The operation envelope returns `result.meshId`, `vertexCount`, `triangleCount`, `hasNormals`, `hasUvs`, and `hasColors`. Identical bytes produce the same SHA-256 ID. Uploads are stored under `scene-data/meshes/` and survive restarts. Call `mesh.list` via `POST /execute` to list registered meshes, including unused ones.

Use the ID with `scene.create` to place an independent instance, or with `scene.update` to replace the geometry of an existing mesh object.

```json
{"operation":"scene.create","params":{"type":"mesh","meshId":"<mesh ID>","position":{"ref":"markedPosition","offset":[0,0,0]}}}
```

```json
{"operation":"scene.update","params":{"id":"object-1","meshId":"<revised mesh ID>"}}
```

Replacement preserves the object's ID, transforms, visibility, name, and material unless the same update changes them. An invalid replacement leaves the saved object intact. If the viewer cannot load the saved replacement, it retains the currently rendered geometry and reports a scene loading error. Instances sharing the old geometry keep it. A color texture requires UVs. When replacing a textured mesh with geometry that has no UVs, include `"material":{"textureId":null}` in the same update.

Vertex colors let one uploaded mesh carry several surface colors. The viewer multiplies them by the material color and any color texture. Use the default white material color to preserve the authored palette. The same mesh works with `scene.create`, and `instances.create`.

Use the `meshId` returned by `scene.get` or `scene.list` to download a mesh object's source geometry. Geometry stays in local coordinates. The scene object descriptor provides its transform and material separately.

### VRBM version 1

The header is 16 bytes. All numeric fields and payload elements use little-endian order.

| Offset | Format | Value |
| --- | --- | --- |
| 0 | 4 ASCII bytes | `VRBM` |
| 4 | uint16 | Version `1` |
| 6 | uint16 | Flags. Bit 0 includes normals, bit 1 includes UVs, and bit 2 includes vertex colors. Other bits must be zero. |
| 8 | uint32 | Vertex count from 3 to 65,536. |
| 12 | uint32 | Triangle count from 1 to 100,000. |

Immediately after the header, write these contiguous arrays in order with no padding.

1. Three float32 position values per vertex in local meters, in XYZ order. Y is up. Each component must be finite and within ±1,000 meters.
2. If enabled, three float32 normal components per vertex in XYZ order. Supply unit normals. When omitted, the viewer computes normals using the indexed faces. Split vertices to preserve hard edges.
3. If enabled, two finite float32 UV values per vertex in UV order.
4. If enabled, three float32 color components per vertex in linear RGB order. Each must be finite and within 0 to 1. Colors interpolate across triangles. Duplicate vertices at abrupt color boundaries and give both copies the same normal if the surface should stay smoothly lit.
5. Three uint32 vertex indices per triangle. Indices are zero-based and must refer to declared vertices. Use counterclockwise winding as viewed from the front.

The maximum upload is 4,083,600 bytes. Binary requests use a separate limit from JSON commands.

## Explicit mesh instancing

Use `instances.create` with a registered `meshId` and optional `name`, `position`, `rotation`, `scale`, `material`, `visible`, and `instances`. The collection starts at the world origin by default and uses the same material fields as `scene.create`. Each instance uses that mesh and material. Ordinary mesh objects can use the same uploaded mesh and texture IDs. Deleting scene objects leaves uploaded assets available for reuse.

Each instance accepts a local `position` in meters, a unit `rotation` quaternion in `[x,y,z,w]` order, and a positive `scale`. Omitted values default to the identity transform when creating or appending. Instance IDs are positive integers scoped to the collection. Assignment begins at 1 and proceeds in input order. The bridge preserves IDs across deletion of other instances, reconnects, and restarts. A full population replacement restarts IDs at 1. Use either explicit `instances` or a seeded `recipe` at creation. Generated rows are read-only.

| Operation | Parameters and result |
| --- | --- |
| `instances.create` | Requires `meshId`. Returns the managed collection descriptor with `type: "instanced"` and `instanceCount`. |
| `instances.replace` | Supply `id` and either a full `recipe` or an `instances` array. This may switch population modes. |
| `instances.add` | Requires collection `id` and an `instances` array of local transforms. Returns `id`, `instanceCount`, and the inclusive `firstId` and `lastId` of the assigned range. |
| `instances.update` | Requires collection `id` and an `instances` array of patches, each with its own numeric `id`. Omitted fields keep their values. Returns the collection ID and count. |
| `instances.remove` | Requires collection `id` and an `instanceIds` array. Returns the collection ID and remaining count. |
| `instances.get` | Requires collection `id`. Returns `collection` metadata. Pass `instanceIds` to read selected transforms, or `limit` and optional zero-based `offset` to page through surviving instances in insertion order. Each read returns up to 256 requested transforms. |

Use `scene.list` or `scene.get` for compact metadata. Use `scene.update` for the world transform, mesh, material, name, or visibility of the entire collection, and `scene.delete` to remove it. `scene.clear` includes collections. Individual transforms are always collection-local and use Float32 precision. Treat batches as a unit. Invalid transforms, unknown IDs, and duplicate IDs in mutation batches cause the whole batch to fail.

Example calls to `POST /execute`:

```json
{"operation":"instances.create","params":{"name":"Chairs","meshId":"<uploaded mesh ID>","instances":[{},{"position":[1,0,0]}]}}
{"operation":"instances.add","params":{"id":"object-1","instances":[{"position":[0,0,-2]},{"position":[1,0,-2]}]}}
{"operation":"instances.update","params":{"id":"object-1","instances":[{"id":3,"rotation":[0,1,0,0]}]}}
{"operation":"scene.update","params":{"id":"object-1","position":[0,0,-2]}}
```

JSON mutation batches support up to 1,000 entries and the configured `/execute` request size still applies. For large appends, create an empty collection and submit a local binary upload. Use `application/octet-stream` with consecutive 40-byte little-endian records without a header. Each record contains ten Float32 values in this order: position XYZ, rotation XYZW, scale XYZ. The route assigns IDs and returns the same envelope as `instances.add`.

```sh
curl -sS -H 'Content-Type: application/octet-stream' --data-binary @transforms.bin http://localhost:8080/instances/object-1/transforms
```

The scene-wide instance limit defaults to 100,000. Set `VRBRIDGE_MAX_INSTANCES` to an integer from 1 to 1,000,000 to change it before launch. If a write loses its response, inspect the collection and its last page before retrying, since a successful retry of an append adds another batch.

The scene manifest stores collection descriptors and binary asset references. The binary file adds a four-byte ID to each transform for 44 bytes per instance, or 4.4 MB for 100,000 instances. Binary transform files live under `scene-data/instances/`. Stop the bridge and back up the whole `scene-data/` directory to capture the scene and its asset library. A viewer reconnect receives a full snapshot. Subsequent instance edits send just the affected records or removed IDs. On disk, each batch that changes instance transforms writes a new binary file for the affected collection before replacing the manifest. Updating the overall collection transform leaves the instance file in place.

## Procedural scatter

Use `instances.create` with an uploaded `meshId`, a `recipe`, and optional collection name, world transform, material, or visibility. The mesh is scattered uniformly over a rectangle or circle centered on the collection's origin in its local XZ plane. Blades, rocks, and other meshes use the same operation. The collection starts at the world origin by default.

```json
{
  "operation": "instances.create",
  "params": {
    "name": "Meadow",
    "meshId": "<uploaded mesh ID>",
    "position": [0, 0, -12],
    "material": { "doubleSided": true },
    "recipe": {
      "seed": 48291,
      "area": [20, 20],
      "density": 25,
      "rotationRanges": [[0, 0], [0, 360], [0, 0]],
      "uniformScale": [0.7, 1.3]
    }
  }
}
```

A recipe requires a 32-bit unsigned `seed`, `density` in instances per square meter, and one footprint. Give `area` as `[width, depth]` in meters for a rectangle, or give `radius` in meters for a circle. The count is the footprint area times density, rounded to the nearest whole instance.

For a patch extending 10 meters around a point, center the collection there and use `"recipe":{"seed":48291,"radius":10,"density":10}`. Include the terrain reference described below to fit the circle to a heightmap. The existing scene-wide instance limit applies.

- `rotationRanges` takes three `[min,max]` pairs for XYZ Euler angles in degrees. Omit it for identity rotation.
- `scaleRanges` takes three `[min,max]` pairs for positive X, Y, and Z scale. For one scale factor sampled per instance and applied to all axes, use `uniformScale` instead. Omit both for unit scale.
- Use equal endpoints for fixed values. Without a terrain reference, generated positions have a local Y of zero. Use the collection transform to adjust the world position or orientation of the patch.

To fit a patch to terrain, add `"terrain":{"terrainId":"<ID from terrain.list>","origin":[0,-542,0]}` inside the recipe. Use the same XYZ origin as the terrain you want the patch to match. The server samples world-space X/Z in the uploaded grid and converts each elevation back to collection-local Y. The collection must be upright, and its entire footprint must fit inside the map. Yaw and scale are supported. Per-instance rotation still comes from the recipe.

Fitting happens on `instances.create` and `instances.replace`. The saved recipe keeps its terrain reference and the transform used at fit time, so changing the selected scene terrain or restarting the server leaves the patch in place. If you move the collection and want it to follow the terrain at its new location, call `instances.replace` with the recipe again.

Use `instances.get` with the collection ID to read the full recipe. `scene.list` and `scene.get` return compact collection metadata including the generator version and instance count. Use `instances.get` to inspect selected generated transforms. IDs refer to generation order, so a recipe edit can change the transform associated with an ID. Use `instances.replace` with the collection ID and the full replacement recipe to regenerate the patch. Use `scene.update` for collection-level changes and `scene.delete` to remove it.

The server stores the versioned recipe and regenerates the same layout on restart. It streams generated transforms in binary to the viewer on connection and after a recipe edit. A collection-only transform edit sends just the updated collection metadata. The recipe needs no instance file on disk. Each generated transform still uses 44 bytes on the wire, including its instance ID.


## Glossary

- **Emitter** — A managed scene entity whose configuration determines when particles are born and how they move and render.
- **Capacity** — Maximum number of allocated particle slots. The emission rate determines how frequently the emitter tries to fill them.
- **Prewarm** — Initialize a population with distributed ages so an enabled effect can appear established immediately.
- **Simulation space** — Coordinate system in which particles move between birth and expiration.
- **Lifetime track** — Keyframes indexed by normalized particle age that scale size, color, or opacity.
- **Submitted slots** — The vertex range sent to the GPU for the current draw, including any expired slots that the shader clips.

- **Pressable** is a saved component that moves a managed entity along a local axis in response to a tracked hand pill.
- **Resting frame** is the evaluated target pose before its own pressable displacement.
- **Contact cycle** starts at the first qualifying hand contact and ends on release or cancellation. It permits one activation.
