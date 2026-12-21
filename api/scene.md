# Scene authoring

[API overview](../API.md) · [Scene operations](#scene-operations) · [Export geometry and animations to GLB](#export-geometry-and-animations-to-glb) · [Import GLB as native scene data](#import-glb-as-native-scene-data) · [Lighting](#lighting) · [Validate a planned scene update](#validate-a-planned-scene-update) · [Assembly authoring](#assembly-authoring) · [Shared materials](#shared-materials) · [Selective reads](#selective-reads) · [Relationships and deletion](#relationships-and-deletion) · [Cloning](#cloning) · [Transform ownership and frame order](#transform-ownership-and-frame-order) · [Comparing saved and live placement](#comparing-saved-and-live-placement) · [Primitive geometry](#primitive-geometry) · [Configurable primitive tessellation](#configurable-primitive-tessellation) · [Coordinates and placement](#coordinates-and-placement) · [Object grouping](#object-grouping) · [Parenting](#parenting) · [Orientation inheritance](#orientation-inheritance) · [Player references and tracking](#player-references-and-tracking) · [Migration from older requests](#migration-from-older-requests)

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

The GLB includes individually editable primitives, uploaded meshes, and available instance or scatter placements. Each exported collection has a group node and each placement counts as a mesh object. The export preserves names, nested groups, meter units, transforms, normals, UV mapping, vertex colors, base color, roughness, metalness, opacity, emissive color and intensity, and double-sided materials. Supported uploaded PNG and JPEG base-color textures are embedded when UVs are available and reused for emission when requested. A missing texture leaves the base material and adds a warning.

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

For a rigged character, shape keys or a reusable intact model, use [model.import](animation.md#blender-models). The following operation converts rigid parts into individually editable scene objects.

Call `model.import` with `mode:"editable"` and the absolute path to a self-contained glTF 2.0 GLB on the Mac. Supply an optional unique group `label` and an optional zero-based `clip` index. The first animation binds by default when present. Use `clip:null` to import the model and save the animations as assets without binding one.

```json
{"operation":"model.import","params":{"mode":"editable","path":"/absolute/path/humanoid-in-place.glb","label":"Humanoid","clip":1}}
```

The result includes the imported root group `id`, a `nodes` map from symbolic node keys to native entity IDs, a `clips` list with each reusable asset's ID, original name and binding keys, and any conversion warnings. `clipId` identifies the optionally bound clip. The binding initially pauses at zero. Pass `clipId` as `id` to `animation.play` for immediate playback. Use `animation.update` with `startup:"playing"` for automatic playback on reload.

To use a different imported animation on the same rig, delete the current binding with `animation.delete` and call `clip.bind` with the new asset ID, the imported root group ID, and bindings from the returned `nodes` map. To blend compatible transforms, bind the additional asset with a [weight](animation.md#weights-and-crossfades). Asset definitions stay available through `clip.list` and `clip.get`.

VRBridge converts triangle geometry to reusable VRBM meshes and embedded base-color PNG or JPEG images to native texture assets. It stores the group hierarchy, material properties and linear or step node-transform clips in the scene manifest. The saved scene can load and animate after the source GLB is moved or deleted. Import adds a group to the current scene and commits it atomically after validation. Content-identical mesh and image data are reused.

The importer uses the default glTF scene and accepts files up to 32 MiB. Native scene capacity and transform limits apply. Groups require positive, uniform scale. The importer supports rigid node animation with up to 2,048 distinct sample times per clip. Skins, morph targets, cubic spline animation, alpha cutouts, external resource URLs, and required glTF extensions produce errors. Lighting, cameras, extra material maps, and texture sampling settings may produce conversion warnings.

### Lighting

New scenes start with one hemisphere and one directional light. Lights are saved managed entities. Use `scene.list` with `{"filter":{"type":"light"}}` to discover IDs, `scene.get` to read one light, `scene.update` to patch its transform or the fields in its `light` object, and `scene.delete` to remove it. A light’s kind is fixed after creation. `scene.clear` removes lights along with other managed entities. An empty light collection stays empty after restart.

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

The scene supports up to eight lights. Shadows default to off.

### Dynamic shadows

For fixed directional lights, see [persistent shadow maps](shadows.md). Set `bakeShadow:false` on a caster to exclude it from baking while retaining dynamic shadows.

Enable [environment shadows](environment.md#shadows), configure at least one point or directional light, and select casters and receivers. This example adds a shadow to the application floor. Preview with `scene.validateBatch` before applying.

```json
{"operation":"scene.applyBatch","params":{"operations":[
  {"operation":"environment.update","params":{"shadows":{"enabled":true,"floorReceives":true,"terrainReceives":true}}},
  {"operation":"scene.create","params":{"type":"light","position":[1,3,-2],"light":{"kind":"point","color":"#fff2dc","intensity":18,"range":8,"shadow":{"quality":"medium","maxDistance":8,"updateHz":15}}}},
  {"operation":"scene.create","params":{"type":"box","position":[0,0.8,-2],"castShadow":true,"receiveShadow":true}}
]}}
```

Use `scene.update` with `{"id":"<light ID>","light":{"shadow":null}}` to stop one light casting. Omission preserves its setting on update. A non-null `shadow` replaces the entire setting. Dynamic shadows require `quality`, `maxDistance` and `updateHz`. The optional fields are `mode` (always `dynamic`), `filter` and `softness`. Hemisphere lights reject the field.

| Field | Semantics |
| --- | --- |
| `quality` | `low`, `medium`, `high` currently use 256, 512, 1024 pixels per side per view. A point light renders six views, a directional light one. |
| `maxDistance` | 0.1–1000 world meters. For points this is the shadow radius, independent of illumination range. Directional coverage is a cube centered at the evaluated light position with this half-width along each shadow camera axis. Depth follows the evaluated ray direction. Place the light at the center of the area of interest. Group scale does not resize coverage. |
| `updateHz` | 1–120. Maximum map refresh rate during playback. The first eligible frame after each interval may refresh the map. Frame pacing can reduce the achieved rate. New settings start with a fresh map. |
| `filter` | Optional `linear` (default) blends four depth comparison results per sample using bilinear weights. Use `nearest` for one comparison per sample. Applies even at zero softness. |
| `softness` | Optional sample spacing from 0 to 3 shadow texels (at face center for points). Omitted or zero uses one sample. Positive values average nine samples (36 comparisons for linear, 9 for nearest) per shaded fragment every frame, independent of map refresh rate. Start at 1. Larger spacing can reveal separate taps. |

Set independent `castShadow` and `receiveShadow` booleans on primitives, uploaded meshes and `instances.create` collections. Both default to false. Update them with `scene.update`, inspect with `scene.get` or filter and project with `scene.list`. Flags apply to every placement in a collection, including scatter. Captured assemblies retain each geometry node’s flags. Groups, emitters and lights do not take geometry flags. Hidden descendants do not cast. Casters use solid silhouettes even with translucent materials.

Only the casting light’s direct contribution is shadowed. Emission remains visible. Avoid placing a point light inside a closed caster. Start with one low-resolution light and check [frame profiling](diagnostics.md#frame-profiling). Stationary maps are reused until a light moves or the visible caster set, transforms, geometry, side or instance data change. A moving caster can invalidate all lights. Screenshots render fresh maps at the sampled pose.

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

Supported operations cover scene edits (including cloning), assembly templates and instantiation, `spawn.setLimits`, reusable clip assets and bindings, material, group, parent, instance, environment, path, animation, volume, trigger, motion, physics, state, pressable, control, navigation agent and timer changes. Use `as` on create operations that return an ID, including `timer.create`. Upload assets before validation. Playback controls, live actions, reads, and nested batches return `UNSUPPORTED_BATCH_OPERATION`.

Change only the outer operation to `scene.applyBatch` to commit. Both accept up to 256 edits within the configured request limit (default 256 KiB). Edits must be valid in order. The server serializes edits, resolves aliases once and saves a changed draft once. Success returns `{aliases,revision}`. On failure no edit takes effect. Operation errors identify the failing zero-based index. Persistence failure leaves both the previous scene and viewer intact. A timeout can leave the outcome unknown. Inspect before retrying.

The bridge sends one transaction with any binary placements. The viewer preloads resources before applying changes together. A successful write confirms persistence. Check `diagnostics.sceneLoad` for asset failures. A lost connection recovers from a snapshot. Temporary `action.execute` still allows ordered partial completion.

### Assembly authoring

See the [floor example](../examples/floors.json) for a complete request. These operations use the saved definition and work offline unless a tracked transform is required. The manifest stores shared materials and their per-object overrides.

#### Emissive surfaces

Set `material.emissive` to a `#RRGGBB` color and `material.emissiveIntensity` to a multiplier from 0 to 1000. Defaults are black and 1. The surface contributes this color to its own appearance independently of scene lighting. Set `emissiveUsesTexture:true` to multiply that contribution by the existing color texture, when available. This keeps grain, engraving and other texture detail visible in darkness. Emission does not illuminate neighboring geometry; use a managed point light for that.

```json
{"operation":"scene.update","params":{"id":"object-1","material":{"emissive":"#ffbf65","emissiveIntensity":1.5,"emissiveUsesTexture":true}}}
```

These optional properties apply to inline and shared materials, mesh instances, and saved assemblies. GLB export preserves emission, including the reused color texture and intensity. GLB import supports emission color and intensity and a shared base-color/emissive texture.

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

By default no tracks or behaviors copy. `animations:true` starts copied tracks from their authored startup state with fresh player IDs. Absolute world paths retain their original coordinates. `behaviors:"internal"` selects volumes anchored to or owned by copied entities, motions, pressables, controls linked to copied tracks or pressables, triggers with copied source links and manual triggers targeting copied resources. Internal references are remapped in saved order. Other triggers remain on the source. State and saved timers remain shared. External behavior references are preserved by default. Use `externalReferences:"reject"` to fail on such links. Capacity violations, duplicate labels and conflicting controls abort the whole copy.

| Operation | Parameters and result |
| --- | --- |
| `scene.create` | Requires `type`. Meshes require `meshId`. Primitives accept `geometry`. Particle emitters accept `particles`. Also accepts `name`, `position`, `rotation`, `scale`, `pivot`, `material`, and `visible`. Supply `parent` to author a local transform under a group or player reference. Returns the complete object. |
| `scene.update` | Requires `id`. Patches any supplied name, transform, material fields, and visibility. Set `geometry` to patch a primitive or `meshId` to replace the uploaded mesh on an object or instance collection. Use `particles` to patch an emitter’s configuration. Returns the complete entity. Groups accept `label`, visibility, and transforms. |
| `scene.get` | Takes an ID or group label in `id` and returns the entity with authored parent-local transforms. |
| `scene.list` | Returns an array without parameters. See [selective reads](#selective-reads) for filtered pages. |
| `scene.getTransform` | Takes an ID or group label in `id`. Returns the local pivot and authored and evaluated transforms in parent coordinates. The `world` field contains both world poses with pivot `position` and a column-major, 4×4 `matrix` mapping local geometry coordinates to world coordinates. |
| `scene.inspectTransform` | Takes an ID or group label in `id`. Samples the viewer's latest world pivot and matrix after queued scene edits. Requires a connected viewer. |
| `scene.delete` | Takes `id`, removes a managed entity from the saved scene, and returns `{id, deleted: true, deletedIds}`. |
| `scene.clear` | Saves an empty scene, including removal of lights and shared materials, and returns `{removed}`. The terrain selection, floor and sky appearances, uploaded assets, and diagnostics remain available. |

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


### Coordinates and placement

Scene transforms and XR poses use the same right-handed application world. The XR renderer uses the browser's active `local-floor` reference space plus the player's locomotion transform, with Y up and initial forward along negative Z. Headset and controller poses include the same player transform, including any local seated height offset, so relative placements remain aligned with the world after walking, turning, or adjusting height. The offset is a browser preference and is outside scene definitions and bridge operations. Positions and offsets are meters in `[x,y,z]` order. Scale uses three positive values. Rotations are unit quaternions in `[x,y,z,w]` order. Browser recentering follows WebXR's active reference space. Each pose sample reads the same space used to render the scene.

For one-time relative placement, set position to an object such as `{"ref":"leftController","offset":[0,0,0]}`. Supported device references are `headset`, `leftController`, and `rightController`. Offsets are in device-local coordinates. A headset offset of `[0,0,-1]` places the object one meter along the headset's forward axis. The handler samples a fresh frame, resolves the position once, and returns the absolute position. The object remains stationary as the device moves. Missing tracking returns `TRACKING_UNAVAILABLE`.

Scene create and update also accept `{"ref":"markedPosition","offset":[0,0.5,0]}` to place an object half a meter above the confirmed mark. Mark offsets use world axes. The reference resolves once at execution, so replacing the mark leaves existing objects stationary. Missing confirmation returns `MARK_UNAVAILABLE`.

`player.getMarkedPosition` takes no parameters. Its result is `{"available":true,"position":[2.25,1.5,-3.75]}` when a mark is confirmed or `{"available":false,"position":null}` before confirmation. The previous confirmed mark remains available during replacement. It survives bridge reconnects while the client is running. Mark visuals are application-owned and survive `scene.clear`.

## Object grouping

A group has a stable ID, a unique case-sensitive `label`, a pivot, visibility, and a transform. Groups can contain meshes, instance collections, and other groups. Group scale is one positive number, applied equally to all three axes. Meshes and instance collections use three scale components.

| Operation | Parameters and result |
| --- | --- |
| `group.create` | Requires `label`. Optionally takes `children` (root entity IDs or group labels), `parent`, `position`, `pivot`, `rotation`, `scale`, and `visible`. Returns the group. |
| `group.get` | Takes `id` (ID or label). Returns the group and direct child IDs. |
| `group.ungroup` | Takes `id`. Promotes its direct children to the scene root, preserving world placement, and deletes the group. Returns its ID and promoted child IDs. |

When grouping existing entities, the default pivot position is the center of their combined world-aligned bounds. VRBridge uses each mesh’s local bounding box and includes placed instances. Rotated shapes can produce conservative bounds. An empty group defaults to the origin of its parent frame. Supply `position` to place the pivot and `pivot` to choose its point in the group’s own geometry coordinates. Membership changes leave the group pivot where it was authored. Rename a group with `scene.update` using `id` and `label`. IDs and animation targets survive renaming.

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

## Migration from older requests

**Migration to 0.3.2** applies to saved definitions, API requests and dry runs. Convert affected files before loading them.

- Replace `relativeTo` with `ref`. Use `{"ref":"entity","id":"<ID>"}` for entity anchors and entity positions. Use `{"ref":"headset"}` for a device anchor. Parent relationships and dependency records retain `kind`.
- Put spatial and collision source targets in `targets`, even for a single entry. Remove `preserveWorld` from detach actions.
- Replace `group.delete` with `scene.delete` and `cascade:true`. Preview first and pass the returned revision for guarded deletion.
- Replace `action.executeBatch` and single-action requests with `action.execute` and `{"actions":[...]}`. Check `result.error` for execution failures. Read completed particle results from `result.bursts`.
