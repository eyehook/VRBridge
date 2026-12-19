# Animation

[API overview](../API.md) · [Transform animation](#transform-animation) · [Pivots and authored transforms](#pivots-and-authored-transforms) · [Keyframes and playback](#keyframes-and-playback) · [Shared transform clips](#shared-transform-clips) · [Reuse clips on existing groups](#reuse-clips-on-existing-groups) · [Layers and crossfades](#layers-and-crossfades) · [Route phases and dwells](#route-phases-and-dwells) · [Inspect evaluated playback](#inspect-evaluated-playback) · [Direction and speed](#direction-and-speed) · [Examples](#examples) · [Path animation](#path-animation) · [Saved paths and synchronized followers](#saved-paths-and-synchronized-followers)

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

The public API still returns expanded definitions on detailed reads. Binding compiles samples in the target frame. Identical compiled sequences share storage even across unrelated clips. Timing and playback remain per binding. Replacing samples affects only the edited tracks, and deleting a source clip leaves already compiled tracks playable. Viewer snapshots and incremental messages each include their required sequences once. No asset requests are needed during playback. See [measurements](../benchmarks/animation-assets.md).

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

### Direction and speed

Create a position track with a `translation` containing a nonzero XYZ `direction` and a `speed` of 0.001–1,000 meters per second. The bridge normalizes the direction. Translation adds a world-space offset to the object's authored position. For a parented object, the base position follows its parent while the translation offset retains its world direction and length.

```json
{"operation":"animation.create","params":{"targetId":"object-1","property":"position","translation":{"direction":[0,0,-1],"speed":2},"duration":3}}
```

The track starts paused. Pass its returned ID to `animation.play` to move six meters along negative Z and hold the end position. Set `duration` to a positive number of playback seconds up to 86,400. To move indefinitely, omit `duration` or use `null`, then use `animation.pause` to hold the current position. The top-level `speed` remains the playback multiplier and defaults to 1. `animation.update` can replace `translation` or set a new `duration`; the offset is recalculated at the resulting playhead. A finite track can drive a [completion trigger](triggers.md#scene-triggers-and-actions).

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
