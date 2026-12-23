# VRBridge API

Agent entry point for scene authoring and runtime operations. Use the operation schemas for exact fields and the capability guides for semantics, constraints and examples.

## Start here

1. Call `api.describe` with `{"detail":"summary"}` to discover supported operations, or with `{"namespace":"scene","detail":"summary"}` to narrow discovery. Fetch a full schema only for the operation you intend to use.
2. Read `scene.summary` for the saved hierarchy and behaviors. Use filtered `scene.list`, `scene.get`, or behavior-specific reads for details. Use `diagnostics.status` before tracking or live operations.
3. Resolve entity IDs and inspect current transforms before editing. Use [coordinate and placement rules](api/scene.md#coordinates-and-placement) for positions, rotations and references.
4. For multiple persistent edits, upload required assets, preview with `scene.validateBatch`, then submit identical parameters to `scene.applyBatch`. Check `result.valid` for previews.
5. Check `success`, structured errors, and any operation-specific result fields. For `action.execute`, also check `result.error`. After an interrupted mutation, inspect the saved or live state before retrying.

Persistent writes save on the server. Saved triggers and actions run locally in the viewer, including after disconnect.

On the default port, use the local client documented in [AGENTS.md](AGENTS.md). For example, pass this single JSON argument to the client or `POST /execute`.

```json
{"operation":"api.describe","params":{"operation":"scene.create"}}
```

## Capability guides

| Task | Read | Operations to discover |
| --- | --- | --- |
| Inspect, create, edit, group, clone, import or export entities | [Scene authoring](api/scene.md) | `scene`, `group`, `parent`, `material`, `entity.capabilities` |
| Configure floor, terrain, sky, lighting, walking and controllers | [Environment and locomotion](api/environment.md), [lighting](api/scene.md#lighting) | `environment`, `terrain`, `input`, `player` |
| Validate, fit, preview, bake or prune directional shadows | [Persistent shadows](api/shadows.md) | `shadow`, `scene.update`, `diagnostics.sceneLoad` |
| Bake navigation surfaces or move animated characters and autonomous agents | [Navigation](api/navigation.md) | `navigation`, `action.execute` |
| Bind events, teleport entities, use timers and expressions | [Triggers and actions](api/triggers.md) | `volume`, `trigger`, `timer`, `action.execute` |
| Play spatial or ambient audio | [Sound effects](api/sound.md) | `sound`, `action.execute` |
| Move or attach the player, perform casts and line-of-sight tests | [Player movement and spatial queries](api/player-spatial.md) | `player`, `spatial`, `action.execute` |
| Store values, evaluate conditions and detect thresholds | [Scene state and conditions](api/state.md) | `state`, `trigger`, `action.execute` |
| Simulate bodies, collisions and reactive motion | [Physics and reactive motion](api/physics.md) | `physics`, `motion`, `spatial` |
| Add push buttons, sliders and reversible playback | [Physical controls](api/controls.md) | `pressable`, `control` |
| Create emitters and bursts | [Particles](api/particles.md) | `particles`, `scene.create`, `action.execute` |
| Import and animate Blender models, control character poses and gaze | [Skeletal and morph animation](api/animation.md#blender-models), [Live character control](api/animation.md#live-character-control) | `model`, `group`, `animation`, `action.execute` |
| Animate transforms and routes | [Animation](api/animation.md) | `animation`, `clip`, `path` |
| Reuse, capture or spawn assemblies | [Assemblies and spawning](api/assemblies.md) | `assembly`, `spawn`, `action.execute` |
| Upload textures or meshes and create efficient repeated geometry | [Textures, meshes and instancing](api/assets.md) | `texture`, `mesh`, `instances` |
| Read tracking, profile frames or capture screenshots | [Tracking and diagnostics](api/diagnostics.md) | `player`, `diagnostics` |

## HTTP routes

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
| 409 | `OBJECT_LIMIT`, `TEXTURE_NAME_EXISTS` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 415 | `UNSUPPORTED_CONTENT_TYPE` |
| 500 | `EXECUTION_FAILED`, `INTERNAL_ERROR` |
| 502 | `INVALID_RESPONSE` |
| 503 | `DISCONNECTED`, `INTERRUPTED`, `BUSY`, `TRACKING_UNAVAILABLE`, `MARK_UNAVAILABLE` |
| 504 | `TIMEOUT` |

### Operation conventions

Use `id` to identify an existing resource, `key` for a state variable and `target` for an action recipient. A group ID can also be a label where documented. `get` reads an authored resource and `inspect` samples runtime state. Explicit player and input queries such as `player.getPose` are live. Animation reads also include playback information.

Use `list` for collections, `create` for new definitions, `update` for patches, `replace` for complete definitions, `delete` for removal and `reset` to restore initial or default settings.

See [migration from older requests](api/scene.md#migration-from-older-requests) when updating pre-0.3.2 authoring files.

### Discovery, limits and readiness

`api.describe` accepts optional filters. Use `{"detail":"summary"}` for names and descriptions, `{"namespace":"scene"}` for one family or `{"operation":"scene.create"}` for one complete schema. Filters intersect. Unmatched filters give an empty list. The default detail is `full`. Validation errors identify invalid fields and numeric limits when the operation can identify a unique schema branch.

`api.capacity` reads the saved scene without a viewer. Each of `objects`, `instances`, `lights`, `particles` (reserved capacity) and the individual `behaviors` categories reports `used`, `limit` and `remaining`. Groups and lights count toward objects. A 94-box building with seven groups needs 101 available objects. Check `maxDimension`, `maxScale`, `maxRequestBytes` (JSON), `maxBatchOperations` (validation and apply) and `maxBatchActions` (viewer actions) separately. Counts are a snapshot and reserve no capacity.

`diagnostics.status` returns `serverVersion`, `connected`, `viewerVersion`, `sceneLoaded`, `immersive`, `trackingAvailable` and `lastError`. A response confirms server reachability. Disconnected viewer fields are null. With a connected viewer it samples current readiness without waiting for asset loading. Tracking describes headset pose availability during XR and is null before sampling or outside XR. Scene readiness means a snapshot was applied. Inspect individual resource failures through `diagnostics.sceneLoad`. A failed status probe records its error code in `lastError`. A scene synchronization failure records its reason there. Startup failures before connection appear on the page, including an explicit reload prompt on version mismatch.
