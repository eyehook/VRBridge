# Persistent directional shadows

Use baked shadows for fixed lights and fixed occluders. Moving receivers sample the stored map at their current world position. Each light shadows only its direct contribution. Emission, ambient light and other lights are independent. Each light can use one shadow mode. Different lights can mix [dynamic](scene.md#dynamic-shadows) and baked modes.

## Plan a bake

Use `shadow.validateBake` before assigning. It runs the geometry and raster checks in the worker without writing assets or changing the scene. Inspect `valid`, `errors` and `warnings` even when the request succeeds. Invalid request shapes still return API errors. The result includes the proposed projection, caster count, clipped IDs and estimated RGBA8 texture bytes. The scene budget accounts for identical maps. Validation costs roughly one bake.

```jsonl
{"operation":"shadow.validateBake","params":{"lightId":"object-2","resolution":1024,"coverage":{"mode":"fit","padding":1}}}
{"operation":"shadow.bake","params":{"lightId":"object-2","resolution":1024,"coverage":{"mode":"fit","padding":1},"assign":true}}
```

Choose either `maxDistance` or `coverage`. Fit finds the smallest cube centered at the authored light that contains all selected triangle vertices in light space, then adds padding in meters on each side (default 0.25). The light stays in place. The minimum half-width is 0.1 m. Fitted values above 1000 m fail. **Fit covers casters.** Leave extra space for shadows reaching distant receivers, or specify an explicit half-width. With manual coverage even partly clipped casters appear in `clipped`.

Geometry participates when visible, `castShadow:true` and `bakeShadow:true`. The last flag defaults to true. Set `bakeShadow:false` to keep a dynamic caster out of all bakes, including group selections. Selecting an excluded leaf explicitly is an error. Receiver flags remain independent. For example, use this patch for a moving door.

```json
{"operation":"scene.update","params":{"id":"<door ID>","castShadow":true,"bakeShadow":false,"receiveShadow":true}}
```

Selected casters with saved transform drivers, movable bodies or visibility triggers on themselves or their ancestors produce warnings. These checks cannot predict future ad hoc actions. A 2048² map produces a memory warning. A bake can proceed with warnings.

## Projection lock

A baked assignment reserves the light and its group ancestors against runtime movement, even when shadows are globally disabled. Remove transform animations (including tracks bound to controls), motion, navigation, pressable drivers, dynamic or releasable bodies, tracking parents and position-changing triggers on this chain before assigning. The lock conservatively covers whole transform tracks, including rotations that might preserve the ray. Runtime teleport and position actions fail with `POSITION_OWNED`. A prior temporary position override is cleared when the lock takes effect. `entity.capabilities` reports the teleport restriction.

Saved pose and parent edits are still possible. A changed projection suppresses shadows until aligned or rebaked. Visibility, intensity and color do not invalidate the projection. Detach every baked map depending on a group to release its lock.

## Bake several lights

```jsonl
{"operation":"shadow.bakeAll","params":{"resolution":1024,"coverage":{"mode":"fit","padding":1},"assign":true}}
{"operation":"shadow.bakeAll","params":{"staleOnly":true,"assign":true}}
```

Omit `lightIds` for every directional light, including hidden and currently unshadowed ones. Otherwise pass distinct IDs in the desired processing order. The result has one entry in `results` per generated map and a list of `skipped` IDs. By default `assign` is false. With assignment enabled, all light edits save together after every bake succeeds. On failure, earlier generated files can remain unused. The previous assignments remain intact.

Without overrides each internal map reuses its selection, terrain flag, resolution and coverage policy. Other lights use their existing coverage when available, otherwise fit. Resolution defaults to 1024 for lights without a baked map. Options override the corresponding fields for every selected light. `staleOnly:true` selects changed inputs or incompatible poses on internal assignments. It skips current maps and maps without bake provenance. To change settings on a current map, omit `staleOnly`. If a previously selected ID was deleted, supply a replacement selection or bake that light individually.

## Admin coverage preview

```jsonl
{"operation":"input.setMode","params":{"mode":"admin"}}
{"operation":"shadow.visualize","params":{"enabled":true,"lightId":"object-2","maxDistance":8}}
{"operation":"shadow.visualize","params":{"enabled":false}}
```

The cyan wireframe shows the projection, the yellow arrow the light ray. Green boxes mark included geometry, orange marks other geometry and red marks clipped casters. A terrain clip appears in the validation report. Request a new preview after moving objects. The lines sample viewer bounds once and disappear outside Admin. Clearing or reloading the scene discards them.

Omit range and selection options to inspect an assigned projection. That view uses recorded membership and clipping when available. External maps have no recorded casters. Supply `maxDistance` or `coverage` to preview a proposed bake using the same selection options as validation. The overlay belongs to the current viewer and never changes the saved scene.

## Edge filtering and bias

Replace the whole shadow setting, preserving both IDs when adjusting an internal map.

```json
{"operation":"scene.update","params":{"id":"object-2","light":{"shadow":{"mode":"baked","shadowId":"<shadowId>","bakeId":"<bakeId>","softness":1,"bias":-0.0002,"normalBias":0.01}}}}
```

| Field | Units and range | Default |
| --- | --- | --- |
| filter | `linear` blends four depth comparison results per sample using bilinear weights. `nearest` uses one comparison per sample. | `linear` |
| softness | Sample spacing in texels, 0–3. Positive values use nine samples per shaded fragment. | 0, one sample |
| bias | Normalized depth offset, −0.01 to 0.01 | −0.0002 |
| normalBias | Surface normal offset in meters, 0–0.1 | min(0.015, half-width / resolution) |

A slightly more negative bias can reduce self-shadow speckles. Excessive offsets separate shadows from their casters. Tuning these values requires no new depth data. Rebaking with assignment preserves the controls.

## Manage stored maps

```jsonl
{"operation":"shadow.usage"}
{"operation":"shadow.delete","params":{"shadowId":"<shadowId>"}}
{"operation":"shadow.delete","params":{"shadowId":"<shadowId>","preview":false,"revision":"<delete preview revision>"}}
{"operation":"shadow.prune"}
{"operation":"shadow.prune","params":{"preview":false,"revision":"<prune preview revision>"}}
```

Usage reports binary bytes, bake IDs and saved light IDs per map. Optionally filter by `shadowId`. Deletion and pruning default to preview. Review `candidates` and `protected` before committing the same operation with its revision. Changed selections require another preview. Assigned maps remain protected even when hidden or disabled. Pruning includes unassigned uploads and unassigned bake results. It removes each unused map and its bake records. Protection covers only the active saved scene. Back up the entire scene directory before retiring assets needed by separate manifests.

Pruning works one map at a time and stops on a filesystem failure. Read `deleted`, `failed`, `reason` and `remaining` before retrying. Recheck usage after an interrupted request.

## Bake and assign

On a fresh scene, inspect the default directional light with `scene.list`. These examples assume its ID is `object-2`. Send each line separately to the local client. The server saves assignments automatically.

```jsonl
{"operation":"environment.update","params":{"shadows":{"enabled":true,"floorReceives":true,"terrainReceives":true}}}
{"operation":"scene.create","params":{"type":"box","position":[0,1,-2],"castShadow":true,"receiveShadow":true}}
{"operation":"shadow.bake","params":{"lightId":"object-2","resolution":1024,"maxDistance":8}}
{"operation":"shadow.get","params":{"shadowId":"<shadowId>"}}
{"operation":"shadow.inspect","params":{"lightId":"object-2","shadowId":"<shadowId>","bakeId":"<bakeId>","details":true}}
{"operation":"scene.update","params":{"id":"object-2","light":{"shadow":{"mode":"baked","shadowId":"<shadowId>","bakeId":"<bakeId>"}}}}
{"operation":"diagnostics.sceneLoad"}
{"operation":"diagnostics.capture"}
```

Substitute both IDs from the bake. Use `shadow.list` for the catalog of immutable maps. Save the returned bake ID for delayed assignment. A depth map can have multiple bake records. For a replacement in one request use

```json
{"operation":"shadow.bake","params":{"lightId":"object-2","resolution":512,"maxDistance":8,"assign":true}}
```

- The coverage cube is centered on the light's authored world position, with half-width `maxDistance` in meters (0.1–1000). Its depth follows the light's normalized world ray. Ancestor scale does not resize coverage.
- The default selection includes visible authored casters unless excluded by `bakeShadow:false`. Optional `casterIds` selects specific geometry or entire group subtrees by managed ID. Hidden ancestors hide descendants. Collections include all placements. Overlapping selections count once. Use `includeTerrain:true` for the full active heightfield. The flat floor never casts.
- The CPU worker samples base transforms and pivots, excluding animation, runtime spawns, physics and viewer overrides. Tracking-dependent frames must be detached before baking. Single-sided geometry casts from back faces as in the dynamic pass. Terrain casts from both sides. Translucent silhouettes are solid. Limits are 2 million triangles and 250 million candidate pixel tests per bake. Use fewer casters or lower resolution for expensive scenes.
- Baking holds the authored edit queue through optional assignment. A viewer is unnecessary. Failed work cannot replace the saved assignment. Unreferenced immutable assets can remain after failure. Check `scene.get` after transport interruption. Upload and bake are standalone operations. Light assignments support normal atomic batches.
- Set `light.shadow` to `null` to detach, or to `{"mode":"dynamic","quality":"high","maxDistance":8,"updateHz":15}` for live shadows. The global switch gates all modes and retains assignments. Up to 8,388,608 distinct baked pixels can be assigned together.

## Inspect and recover

`shadow.inspect` with `lightId` checks the saved assignment. With `details:true` it includes the original dependencies and selection. Use `scene.dependencies` with kind `shadow` or `bake` and its ID to find users.

| Field | Meaning |
| --- | --- |
| availability | Ready when the binary validates against its content ID. Unavailable assets need restoration or replacement. |
| compatibility | The light center and direction must match the projection. New incompatible assignments fail. Subsequent movement suppresses shadowing while incompatible. Color and intensity do not affect it. |
| freshness | Current when the selected visible casters, world transforms, geometry, sidedness, instance payloads and selected terrain match the bake fingerprint. Changed inputs make the map stale. Without provenance freshness is unknown. |

A stale map stays visible until replaced. Use the same selection when rebaking. New casters affect automatic selection or selected subtrees. Receiver-only edits and temporary runtime motion leave the fingerprint alone. A baked caster that moves leaves a stationary shadow. Exclude moving parts or use dynamic shadows. No automatic bake or dynamic fallback runs.

`diagnostics.sceneLoad` reports viewer resource status and evaluated compatibility. An unavailable map leaves its light unshadowed. Restore missing files and reload or remove the broken assignment. `diagnostics.profile` counts actual live shadow passes. Loaded maps are shared across lights and eyes, work after disconnection and are released after their last user. Screenshots sample the same depth bytes in their own context.

## External upload and VRSM v1

Run `python3 examples/shadow-map.py /tmp/example.vrsm` to generate a square occluder at Z = 1. This example assumes a receiving plane at Z = 0. Use the returned ID without a bake ID.

```jsonl
{"operation":"shadow.upload","params":{"path":"/tmp/example.vrsm"}}
{"operation":"scene.create","params":{"type":"light","position":[0,0,0],"light":{"kind":"directional","direction":[0,0,-1],"color":"#ffffff","intensity":2,"shadow":{"mode":"baked","shadowId":"<shadowId>"}}}}
```

Local upload copies the file. Download via `GET /shadows/<shadowId>`. Copy all of `scene-data/` for portability, including `shadows/<shadowId>/depth.bin` and `shadows/bakes/<bakeId>/inputs.json`. IDs are SHA-256 hex digests of each file. The scene contains references only.

All multibyte fields are little-endian. No padding or trailing bytes.

| Offset | Value |
| ---: | --- |
| 0 | ASCII VRSM |
| 4 | uint16 version 1 |
| 6 | uint8 projection 1 (orthographic) |
| 7 | uint8 encoding 1 (UNORM16) |
| 8 | uint16 width and uint16 height, equal powers of two from 64 to 2048 |
| 12 | uint32 face count 1. Other projections and six-face maps are reserved. |
| 16 | Three finite float64 center coordinates, each within ±10,000,000 m |
| 40 | Three finite float64 ray components, unit length within 1e-8 |
| 64 | float64 half-width d |
| 72 | Row-major uint16 depths, X fastest, bottom row first |

In right-handed Y-up world space let F be the ray and R the normalized cross product of F and +Y (use +Z as the reference for vertical rays). U = R × F. Project the displacement from center onto R, U and F. Divide each coordinate by 2d and add 0.5 to obtain texture U, V and depth. Sample pixel centers. Store the nearest in-range depth rounded after multiplying by 65535. Empty pixels are 65535. By default the viewer uses nearest comparisons, a normalized bias of −0.0002 and normal offset min(0.015 m, d / resolution). The file contains no renderer-specific matrices or shader code.
