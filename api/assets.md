# Textures, raw meshes and instancing

[API overview](../API.md) · [Textures](#textures) · [Raw meshes](#raw-meshes) · [VRBM version 1](#vrbm-version-1) · [Explicit mesh instancing](#explicit-mesh-instancing) · [Procedural scatter](#procedural-scatter)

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

Use `instances.create` with a registered `meshId` and optional `name`, `position`, `rotation`, `scale`, `material`, `visible`, [`castShadow`, `receiveShadow`](scene.md#dynamic-shadows), and `instances`. The collection starts at the world origin by default and uses the same material fields as `scene.create`. Each instance uses that mesh and material. Ordinary mesh objects can use the same uploaded mesh and texture IDs. Deleting scene objects leaves uploaded assets available for reuse.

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
