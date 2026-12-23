# Navigation

[API overview](../API.md) · [Recast navigation](#recast-navigation) · [Try the two scouts](#try-the-two-scouts) · [Bake a surface](#bake-a-surface) · [Query saved geometry](#query-saved-geometry) · [Group agents](#group-agents) · [Animated characters](#animated-characters) · [Actions, events and diagnostics](#actions-events-and-diagnostics)

## Recast navigation

Use `api.describe` with `{"namespace":"navigation"}` to discover saved operations and live diagnostics. Discover actions under `action.execute` and event sources under `trigger.create`. The bridge builds world-space surfaces in a worker. Once the viewer has loaded the local WebAssembly and surface resources, simulation, pursuit and events continue offline.

### Try the two scouts

Use [the pursuit example](../examples/recast-pursuit.json) in an empty scene. It contains three separate requests.

1. Preview the first batch with `scene.validateBatch`, then submit it with `scene.applyBatch`. Keep `result.aliases.gateBody` and `result.aliases.beacon`.
2. Substitute the physics ID for `<gateBody>` in the second request. Send it and keep `result.id`.
3. In the last batch replace both occurrences each of `<map>` and `<beacon>` with the surface ID and beacon entity ID. Preview and apply. Inspect either `result.aliases.first` or `result.aliases.second` with `navigation.inspect`.

The blue and pink scouts pursue a gold beacon around a divider. Hold right A in Default mode to slide the orange gate aside. Release to return it. Disconnect after loading and repeat. The gate uses a kinematic body. A saved timer starts the moving beacon. The [measurements](../benchmarks/recast.md) include a headless browser check.

### Bake a surface

```json
{
  "operation":"navigation.bake",
  "params":{"settings":{
    "name":"Atrium",
    "bounds":{"min":[-10,-1,-10],"max":[10,6,10]},
    "resolution":0.2,
    "profiles":[
      {"id":"walker","radius":0.3,"height":1.7,"step":0.2,"slope":35,"abilities":["ladder","drop"]},
      {"id":"cart","radius":0.6,"height":1.2,"step":0.1,"slope":15}
    ],
    "areas":[{"id":"mud","bounds":{"min":[-1,-1,-3],"max":[1,1,3]}}]
  }}
}
```

| Operation | Input and behavior |
|---|---|
| `navigation.bake` | Supply `settings` and optionally an existing `id` to fully replace. Returns `{id,definition}`. |
| `navigation.rebuild` | Supply `{id}` to refresh geometry with the saved settings. Reuses matching padded tile layers and publishes a complete new generation. |
| `navigation.getMap`, `navigation.listMaps` | Send `{id}` or `{}` for settings, generation, content hash, compressed bytes, tile count, rebuilt tile count and worker bakeMs. |
| `navigation.deleteMap` | Send `{id}` after removing its agents. Returns `{id}`. |

**Maps are snapshots.** Run rebuild after static edits. Authored geometry edits do not update existing surfaces automatically. Changes to large meshes can invalidate every tile touched by their bounds. Rebuild still extracts inputs and checks the complete result. Baking, rebuilding and deleting maps are standalone edits. Scene mutations serialize during a bake. Publication is atomic. A failed bake leaves the previous generation in place. Transfer the entire scene directory including `surfaces/`. For a missing or damaged asset use a full bake with the existing ID and settings.

- Use increasing world XYZ bounds in meters, Y up. Leave headroom and space below the floor. Resolution is horizontal cell size from 0.05 to 1 m. Tiles contain 48 × 48 cells. Vertical spacing is 0.05 m. Expect voxel rounding including a possible 0.05 m lift at the feet. Narrow gaps and small steps can disappear.
- Give each profile a unique ID, upright radius, height, maximum symmetric step in meters and slope in degrees from 0 through 89. Radius and height round up, step rounds down. Height is 0.15–10 m and radius up to 16 horizontal cells. Use explicit directed links for larger drops.
- `ground` defaults to true and uses the current terrain or flat Y = 0, independently of grid visibility. `surfaces` defaults to true and includes visible stationary walkable and collidable primitives and uploaded meshes. Use upward winding for support. Collidable-only triangles obstruct. Rasterized sheets can limit clearance. Tracked parents, transform animation, motion, pressables, agents, trigger repositioning and moving physics exclude affected visual geometry. Instance collections require separate proxy geometry.
- `colliders:[{"physics":"<body ID>","walkable":false}]` takes fixed Rapier bodies. It replaces visual input under the selected target. Nonsensor boxes, capsules, spheres, cylinders, convex hulls and triangle meshes use collider dimensions and offsets in meters. Rounded shapes use tessellation. Physics masks do not determine traversal rights.
- `areas` labels walkable spans inside world boxes in array order. Later boxes win. The default area is `ground`. For links supply e.g. `{"id":"up","kind":"ladder","from":[0,0,0],"to":[2,3,0],"radius":0.4,"bidirectional":false}` in `links`. The profile must list the kind in `abilities`. Both ends need nearby support within attachment radius and compatible height. Test both directions. A link that cannot attach supplies no crossing.
- `obstacles:[{"physics":"<body ID>"}]` selects live dynamic or kinematic bodies with one nonsensor box, sphere, capsule or cylinder. The viewer uses conservative world boxes expanded horizontally by agent radius. Keep obstacles small and slow. Sampling runs at 5 Hz with a half-cell position threshold. Carving, replanning and steering do not provide continuous physical collision detection. A moving platform cannot provide moving support.

Use `api.capacity` for `behaviors.navMap` and `behaviors.navigation`. Limits are eight maps, four profiles each, 64 agents total, 14 named areas, 64 links, 128 fixed bodies and 16 moving obstacles per map. Allow 1,024 tiles per profile, 2,048 across the scene, four layers per tile, 300,000 triangles per bake, 12 million overlapping triangle visits and 32 MiB uncompressed per map. The viewer loads all saved surfaces. Prefer small bounds on headsets.

### Query saved geometry

```json
{"operation":"navigation.findPath","params":{"mapId":"<map>","profile":"walker","start":[-5,0,0],"destination":[5,0,0],"costs":[{"area":"mud","cost":8}]}}
```

All six queries require `mapId` and `profile`. Optional `snap` limits the 3D projection distance in meters, default 1. `exclude:["mud"]` forbids an area. `costs` gives area multipliers from 1 to 1,000. Omitted costs are 1. Queries use saved surfaces and omit viewer obstacles.

- `navigation.findPath` takes foot-level `start` and `destination`. Success returns `found:true`, world `points`, geometric `length` and `links` with ID, zero-based takeoff index and exit. Length includes link chords. Funnel smoothing is on by default. Set `smooth:false` to include polygon crossings. Partial corridors never count as success.
- `navigation.nearestPoint` takes `position` and returns the projected `position` on success. Connectivity is independent.
- `navigation.randomReachable` takes `start`, positive `radius` and uint32 `seed`. It samples up to 32 times within the directed neighborhood and checks 3D radius. Reusing a seed on the same surface repeats the sample.
- `navigation.raycast` takes `start` and `destination`. On success read `blocked`, horizontal `distance`, `fraction` (0–1), and `xz` at the first boundary or endpoint. A positive-distance hit also returns the boundary `normal`.
- `navigation.distanceToWall` takes `start` and positive `radius`. It returns the nearest boundary `position`, inward `normal` and horizontal `distance`. An empty disk returns `found:false, reason:"noWall"`. The search examines up to 2,048 connected ground polygons and respects partial tile portals.
- `navigation.moveAlongSurface` takes `start` and `destination` up to 10 horizontal meters apart after snapping. It returns a surface-height `position` and `reached` for XZ agreement within 1 mm. A constrained result may stop short or slide along a boundary. This read-only operation leaves agents in place.
- `found:false` reports `noStart`, `noDestination`, `disconnected`, `sampleLimit`, `noHeight`, `noWall` or `budget`. Sampling and search limits leave reachability unresolved. Query capacity is 4,096 nodes, 1,024 corridor polygons and 512 output points.

These three local tests start on the profile's projected surface. They respect excluded areas and baked clearance, ignore area prices, and skip jumps and other off-mesh links. Destination Y does not select another floor. Use `navigation.findPath` for a route between floors and `physics.raycast` for a 3D visibility check.

```json
{"operation":"navigation.raycast","params":{"mapId":"<map>","profile":"walker","start":[-4,0,0],"destination":[4,0,0]}}
```

### Group agents

```json
{"operation":"navigation.create","params":{"target":"<group>","mapId":"<map>","profile":"walker","destination":{"ref":"entity","id":"<marker>"},"pursue":true,"autoStart":true,"speed":2,"acceleration":6,"turnSpeed":180,"arrival":0.3,"separation":2}}
```

Use an upright root group ID and a foot-level destination or an anchor. The root pivot is `offset` meters above the foot, default zero. One agent owns position and yaw. Animated children, model animation channels and kinematic physics followers are allowed. The movement-facing direction defaults to `forward:"negativeZ"`. Use `forward:"positiveZ"` for a character whose model faces local positive Z. Remove the agent before adding a conflicting transform driver. Dynamic and fixed bodies cannot own the root or its descendants. Agent speed is m/s. Defaults are 8 m/s² acceleration, 360°/s yaw toward travel, 0.1 m arrival radius and separation weight 2. Separation fades near the destination. Agents share avoidance within a map and profile, with up to 16 filter combinations. They accept the same snap, exclusion and cost options as saved queries.

Manual startup is the default. An anchor is sampled when planning. With `pursue:true` use an anchor, sampled every `interval` seconds (default 0.4, minimum 0.1). A displacement of at least 0.1 m triggers a replacement plan. A pursuing agent holds near its target and resumes when it moves. Optionally set `followDistance` in meters to maintain a separate approach distance along the walkable route during pursuit, including around dividers. The agent reduces its speed as it approaches that distance and adds 0.1 m of hysteresis while holding. One-shot destinations still use `arrival`. Missing anchors end the request. Finished or stopped agents leave the crowd.

Use `navigation.get`, `navigation.delete` with `{id}`, `navigation.list` with `{}` and `navigation.replace` with `{id,definition}`. These IDs identify bindings. Agent edits work in batches and internal clones share the map. Remove agent bindings before assembly capture. Inspect `scene.summary` and `scene.dependencies` with kind `navigation` or `navMap`. Keep map and physics references valid. Replacing a map or binding restarts affected agents from the authored pose and startup policy. Compatible reconnects preserve live progress.

### Animated characters

Bind locomotion directly to a navigation agent on a model group. Use `model.get` to discover the model's named clips. Both clips must exist and be distinct. Use an in-place walking clip and a stationary idle clip. `metersPerCycle` is the horizontal world distance covered by one full walking cycle at the group's intended scale. `blendDuration` is the fade time in seconds (default 0.25, range 0–10). The viewer advances the walking phase by actual horizontal crowd displacement, derives a smoothed speed, and blends toward walking as the agent accelerates and back to idle when it slows or stops. The idle clock continues independently, and idle channels absent from the walk clip stay fully active during walking, so face, eye and finger animation can continue. Traversal links do not advance the walking cycle. Teleport and reset clear gait progress. For ladder, jump and other traversal animations, author separate behaviors.

```json
{"operation":"navigation.create","params":{
  "target":"<model group>","mapId":"<map>","profile":"walker",
  "destination":{"ref":"headset"},"pursue":true,"autoStart":false,
  "speed":1,"acceleration":2.5,"turnSpeed":180,"arrival":0.1,
  "followDistance":1.3,"snap":2.4,"forward":"positiveZ",
  "locomotion":{"idle":"Idle","walk":"Walk","metersPerCycle":1,"blendDuration":0.3}
}}
```

The locomotion binding owns the base skeletal pose. Remove normal model animation bindings on that group before creating it. Additive model clips and temporary `model.setPose`, `model.setMorphs` and `model.setGaze` actions can continue to control gestures and expressions while walking. Use `navigation.inspect` to read the live smoothed `speed`, normalized gait `phase` and `walkWeight` when locomotion is configured. The same behavior resumes offline after assets are loaded and returns to the saved startup policy on reload. The source model, map and agent settings are saved with the scene.

Marlow's updated model uses `Idle` and a one-second `Walk` with a nominal one-meter cycle. He faces positive Z. The saved Marlow agent uses manual startup, 1 m/s walking speed, a 1.3 m follow distance and 0.1 m destination arrival radius. Aim pursuit at the headset to include physical room-scale motion. Set `snap` to cover the height of the headset when the navigation surface is flat. On multiple floors prefer a floor-level anchor or constrain the projection so it cannot select the wrong floor.

### Actions, events and diagnostics

```json
{"operation":"action.execute","params":{"actions":[{"type":"navigation.goTo","target":"<agent>","position":[3,0,-4]}]}}
```

Use the agent ID as `target`. `navigation.start` uses the saved destination. `navigation.reset` restores the authored root position and yaw, discards the current route and starts a fresh request using the saved destination and pursuit setting. It is a temporary action and works even when `autoStart` is false. `navigation.goTo` takes a [shared position expression](triggers.md#shared-position-expressions). `navigation.pursue` takes an `anchor`. `navigation.wander` takes `radius` and `seed` for one random trip. `navigation.stop` cancels and holds. A new request supersedes the previous one. Neither cancellation nor supersession fires a terminal event. Check action errors separately from later planning results.

Use a trigger source such as `{"type":"navigation","navigation":"<agent>","event":"arrived"}`. One-shot trips fire `arrived`. Failed initial plans fire `unreachable`. Failed replans, obstacle errors or three seconds without progress can fire `blocked`. Pursuit entering holding does not fire arrival. The viewer queues terminal events in agent order, then evaluates matching triggers in saved order after timers and before updates. Inspect `trigger.inspect.last.match` for event, foot position and request number. Link traversal leaves the crowd and replans on landing. Ladders interpolate linearly, drops accelerate vertically, jumps add a 0.5 m parabolic arc, and portals move immediately. Check authored clearance for the entire crossing. Link travel is kinematic and unswept.

| Viewer operation | Result |
|---|---|
| `navigation.inspect` with `{id}` | Current request, foot, sampled destination, latest planned points, status and optional reason or resetReason. Status can be idle, planning, moving, traversing, holding, arrived, blocked or unreachable. With a locomotion binding, also returns `locomotion` with smoothed speed, phase and walk weight. |
| `navigation.stats` with `{}` | Loaded profile surfaces, compressed asset bytes, agent and pending counts, last navigation frame, query, crowd and obstacle milliseconds, cumulative tile updates and errors. Bytes exclude live WASM memory. |
| `navigation.debug` with `{"enabled":true,"mapId":"<map>","profile":"walker"}` | Draw a temporary wireframe snapshot and return the triangle count. Repeat after carving to refresh. Use `{"enabled":false}` to release it. |
