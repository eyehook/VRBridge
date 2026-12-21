# Persistent directional shadows

Use baked shadows for fixed lights and fixed occluders. Moving receivers sample the stored map at their current world position. Each light shadows only its direct contribution. Emission, ambient light and other lights are independent. Each light can use one shadow mode. Different lights can mix [dynamic](scene.md#dynamic-shadows) and baked modes.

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
- The default selection includes all visible authored geometry marked `castShadow`. Optional `casterIds` selects specific geometry or entire group subtrees by managed ID. Hidden ancestors hide descendants. Collections include all placements. Overlapping selections count once. Use `includeTerrain:true` for the full active heightfield. The flat floor never casts.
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

In right-handed Y-up world space let F be the ray and R the normalized cross product of F and +Y (use +Z as the reference for vertical rays). U = R × F. Project the displacement from center onto R, U and F. Divide each coordinate by 2d and add 0.5 to obtain texture U, V and depth. Sample pixel centers. Store the nearest in-range depth rounded after multiplying by 65535. Empty pixels are 65535. The viewer uses nearest comparisons, a normalized bias of −0.0002 and normal offset min(0.015 m, d / resolution). The file contains no renderer-specific matrices or shader code.
