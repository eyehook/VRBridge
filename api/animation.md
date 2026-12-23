# Animation

[API overview](../API.md) · [Blender models](#blender-models) · [Live character control](#live-character-control) · [Transform animation](#transform-animation) · [Pivots and authored transforms](#pivots-and-authored-transforms) · [Keyframes and playback](#keyframes-and-playback) · [Shared transform clips](#shared-transform-clips) · [Reuse clips on existing groups](#reuse-clips-on-existing-groups) · [Weights and crossfades](#weights-and-crossfades) · [Route phases and dwells](#route-phases-and-dwells) · [Inspect evaluated playback](#inspect-evaluated-playback) · [Direction and speed](#direction-and-speed) · [Examples](#examples) · [Path animation](#path-animation) · [Saved paths and synchronized followers](#saved-paths-and-synchronized-followers)

## Blender models

Export a single self-contained glTF 2.0 binary (.glb) from Blender. Give animated nodes and actions distinct names. Include the armature, mesh, skinning and animations. Include shape keys for facial or other morph animation. Bake constraints into keyframes. Exclude cameras and lights. Use in-place locomotion when a VRBridge path or navigation agent moves the group. Internal root movement stays inside the model.

Import a file on the Mac once. The response lists its content ID, mesh, bone and morph counts, plus clip names, durations in seconds and animated node names. Use `model.list` for stored IDs and `model.get` with an `id` for the same summary. Use these returned names for bindings and masks.

```json
{"operation":"model.import","params":{"path":"/absolute/path/worker.glb"}}
```

For a model with Idle and Walk actions, supply the returned ID in this batch. Preview with `scene.validateBatch` and submit the same parameters to `scene.applyBatch`. A model is an instance on a managed group. Multiple groups can reuse one model. Each has its own pose, morph influences and playheads.

```json
{
  "operation": "scene.applyBatch",
  "params": {
    "operations": [
      {"operation":"group.create","as":"actor","params":{"label":"Worker","modelId":"<model ID>","position":[0,0,-3],"castShadow":true}},
      {"operation":"animation.create","as":"idle","params":{"targetId":{"$ref":"actor"},"property":"model","modelClip":"Idle","startup":"playing","loop":"repeat"}},
      {"operation":"animation.create","as":"walk","params":{"targetId":{"$ref":"actor"},"property":"model","modelClip":"Walk","startup":"paused","loop":"repeat","weight":0}}
    ]
  }
}
```

Use the returned idle and walk animation IDs in a trigger or a temporary action.

```json
{"operation":"action.execute","params":{"actions":[{"type":"animation.crossfade","from":"<idle ID>","target":"<walk ID>","duration":0.3}]}}
```

- `animation.play`, `pause`, `resume`, `stop` and `seek` take the same IDs. Stop pauses at time zero. A paused pose still contributes at its current weight. Set weight to zero to remove its contribution.
- Use `mask:["Spine","Arm"]` on a model binding to include exactly those animated nodes. List descendants individually. For a gesture that replaces locomotion on the arms, exclude the arms from the remaining locomotion binding or fade a separate arms binding down. A weight of 1 has no priority over another weight of 1.
- `blend:"normal"` is the default. `blend:"additive"` applies changes from the model clip's first pose. For authored transform channels the reference is the authored pose. A weight of 0 disables the contribution while its clock continues.
- Use `animation.get` for the definition and bridge clock. Use `animation.inspect` for viewer timing, effective weight and fade progress. The group transform is the managed spatial anchor. Internal bones and morphs are visual and do not move physics bodies, navigation agents, or collision volumes.
- Set `castShadow` or `receiveShadow` on the group for dynamic shadows. Model internals do not participate in server geometry baking. Author separate managed collision or walkable geometry as needed.
- Capture the group with `assembly.capture` to spawn it from an action. The viewer loads template models before use. After loading, disconnecting the bridge does not prevent play, fades or spawning.

### Live character control

Use `model.get` with the asset ID to discover `jointNames` and `morphMeshes`. Names are the imported names, which can differ from Blender names. Then use `model.inspectPose` with a managed model group's entity ID to read current local bone quaternions, morph weights, active joint and morph overrides, current gaze target and joints, and gaze tracking status (`inactive`, `tracking` or `unavailable`). The group must be loaded in the viewer.

All of these model actions work in `action.execute` and saved triggers. Their effects are temporary and are applied after the ordinary model animation mixer. Names must identify distinct joints or mesh/morph pairs. They affect each model instance independently and leave its managed transform and physics unchanged.

| Action | Parameters and behavior |
| --- | --- |
| `model.setPose` | `target` (model group ID), `joints` (1–128 `{joint,rotation}` entries). Rotations are unit quaternions `[x,y,z,w]`, applied as local offsets to the evaluated animation. Use `rotation:null` to release a joint to the underlying animation. |
| `model.setMorphs` | `target`, `morphs` (1–128 `{mesh,morph,value}` entries). Values range from 0 to 1. Use `value:null` to release a morph to the underlying animation. |
| `model.setGaze` | `target`, `lookAt` (world XYZ or entity/player/headset/controller anchor), `joints` (1–16 `{joint,forward,maxAngle?,weight?}` entries), optional `speed` in degrees per second (default 180). `forward` is the joint's local forward vector with components from −1 to 1. The viewer aims parent joints before descendants and limits each to `maxAngle` degrees (default 60), then applies its `weight` (default 1). |
| `model.clearGaze` | `target`. Gradually returns all gaze joints to their underlying animated orientation at the configured speed. |
| `model.resetPose` | `target`, optional `duration`. Releases joint and morph overrides and clears gaze. |

For pose and morph actions, `duration` defaults to 0.2 seconds and specifies the transition from the current override. Use `hold` for an optional interval at the requested pose, followed by `release` seconds of blending back to the animation (default 0.2). Without `hold`, the override persists until replaced or released. A duration of zero changes the pose or morph on the next evaluation. Only listed joints or morphs change. Higher-level gestures can use a sequence of actions or existing model clips with a mask and additive blending.

Gaze continuously follows the target's current world anchor, even when the authoring connection is unavailable. When tracking is unavailable, the viewer reports `unavailable` and smoothly returns the gaze joints toward their underlying pose. Tracking resumes automatically when the target returns. A new gaze request replaces the previous target and joint selection. Gaze is applied after joint offsets. Use the joint's actual local forward axis, which depends on the imported rig. Both eye and head controls are optional.

For example, on the Marlow rig the head faces local positive Z and the eye bones face local positive Y in the rest pose. Substitute the managed Marlow group ID from `scene.list`.

```json
{"operation":"action.execute","params":{"actions":[
  {"type":"model.setGaze","target":"<Marlow group ID>","lookAt":{"ref":"headset"},"joints":[
    {"joint":"Head","forward":[0,0,1],"maxAngle":55},
    {"joint":"EyeL","forward":[0,1,0],"maxAngle":25},
    {"joint":"EyeR","forward":[0,1,0],"maxAngle":25}]},
  {"type":"model.setMorphs","target":"<Marlow group ID>","morphs":[
    {"mesh":"Marlow","morph":"BrowLift.L","value":0.8},
    {"mesh":"Marlow","morph":"BrowLift.R","value":0.8}],"duration":0.2,"hold":0.6,"release":0.3}
]}}
```

A brief local head nod can be applied while the model's idle clip continues:

```json
{"operation":"action.execute","params":{"actions":[
  {"type":"model.setPose","target":"<model group ID>","joints":[{"joint":"Head","rotation":[0.173648,0,0,0.984808]}],"duration":0.2,"hold":0.1,"release":0.3}
]}}
```

If gaze is active on the same head, it may compensate for the nod. Clear gaze or direct gaze only through the eyes when making gestures with the head. Check `result.error` after `action.execute`, including when `success:true`. Inspect the current pose after a subsequent frame. Invalid saved rig bindings are rejected, and saved triggers reference their model and target entities for dependencies and cloning. Loading a saved scene starts with its authored animation state; compatible reconnects preserve temporary overrides. The feature works locally after disconnection. Use a finite `hold` for temporary gestures and expressions.

For automatically blended walking driven by navigation displacement, use the [animated character navigation binding](navigation.md#animated-characters).

### Model clips on a route

A model channel in `animation.create` uses the selected model's own key times. Supply one phase per motion segment. This example repeats a one-second gait every 1.4 m and holds the first pose at the station. Replace the clip name and end time with values from `model.get`. Use a separate zero-weight player for a gesture during the dwell.

```json
{
  "operation": "animation.create",
  "params": {
    "times":[0,1], "startup":"playing", "loop":"once",
    "route":{
      "targetId":"Worker",
      "path":{"points":[[0,0,-3],[0,0,-10]],"interpolation":"linear","closed":false},
      "motion":{"mode":"distance-time","keyframes":[{"time":0,"distance":0},{"time":5,"distance":7},{"time":7,"distance":7}]}
    },
    "channels":[{"targetId":"Worker","property":"model","modelClip":"Walk","phases":[
      {"mode":"distance","from":0,"to":1,"metersPerCycle":1.4},
      {"mode":"time","from":0,"to":0}
    ]}]
  }
}
```

### Model storage and limits

The server stores the original GLB at `scene-data/models/<id>/model.glb`. Copy the whole scene directory to preserve assets. The source path is only used at import. A missing or damaged referenced model prevents startup. Model assets remain available after their instances are deleted. Selecting just one model group without managed children in `scene.exportGlb` returns its original GLB with all clips. Mixed model and scene export is unsupported.

Use up to 32 MiB, 128 nodes, 128 mesh primitives, 100,000 triangles, 32 clips, four influences per vertex and 64 morph targets per primitive. Use embedded PNG or JPEG up to 2048 pixels per side and 8 MiB each, within the 16-megapixel decoded texture budget. The importer accepts core glTF with optional unlit materials and texture transforms. Required extensions, compressed geometry and external resources are unsupported. Use [editable rigid import](scene.md#import-glb-as-native-scene-data) for individually managed rigid parts.

## Transform animation

A **keyframe** specifies a value at a time in seconds. A **track** animates an object, group, or collection using keyframes or a path. The **playhead** is the current time within a track. Use an explicit weight to combine independent keyframe tracks on the same property. Tracks have independent timing. Transform tracks combine in the evaluated transform.

### Pivots and authored transforms

The optional `pivot` is a point in local geometry coordinates and defaults to `[0,0,0]`. The authored `position` places that pivot in the parent frame, which is world space for root entities. Rotation and scale act about the pivot, and a position track moves the pivot and its geometry together. An instance collection uses the same convention for its overall transform and keeps its instance transforms collection-local.

Set `pivot` on creation or through `scene.update`. A pivot edit without a supplied `position` adjusts the authored position to preserve visible placement at the sampled pose. An absolute path continues to place the new pivot on its route. Subsequent motion uses the new pivot. Supplying `position` explicitly places the new pivot at that position.

`scene.get` returns the authored transform. `scene.getTransform` returns both authored and evaluated transforms. A position edit shifts relative position keyframes without changing their playhead. An absolute path track places the evaluated pivot at its sampled point. A rotation edit changes the base orientation, and a scale edit changes the base size.

### Keyframes and playback

Set `startup` to `playing` or `paused` to specify the initial clock at creation and on reload. Every player defaults to paused at zero, regardless of loop mode. Runtime playback changes are temporary.

- Position values are offsets in meters. They default to parent coordinates. With `space: "local"`, offsets are rotated by the target's authored rotation. With `space: "world"`, offsets are converted to parent coordinates once when submitted. A keyframe can instead supply a world or tracked `destination`. VRBridge resolves it once into the parent frame and stores the offset from the authored position. Later position edits shift the path.
- Rotation values are relative unit quaternions in `[x,y,z,w]` order, interpolated along the shortest arc. Supply an `axis` and signed radians for explicit direction and revolution count. Rotation defaults to object-local axes. Use `space: "parent"` for parent axes, or `space: "world"` to convert the axes using the parent's orientation when the keyframes are submitted. Parent rotation and scale continue to affect all samples.
- Group scale keyframes use a single positive factor, such as `{"time":2,"value":1.5}`. Mesh and collection scale keyframes use three positive factors, multiplied component by component with the authored scale.
- With `property: "color"`, values are absolute material colors in `#RRGGBB` form. This works on primitives, uploaded meshes, and instance or scatter collections. A collection shares one animated color across its instances. Colors interpolate in linear RGB unless the outgoing segment uses `step`. The track overrides the authored material color during playback and while paused. `scene.get` reports the authored material, which becomes visible when the track is deleted. The animated material color multiplies any vertex colors and color texture.
- Tracks take 2 to 256 keyframes at strictly increasing times, starting at zero and ending within 86,400 seconds. The last time defines the duration. The HTTP request size limit also applies. For an authored starting pose, use a zero offset, identity quaternion or zero radians, and unit scale factors.
- Track `easing` defaults to `linear`. A keyframe can override easing for its outgoing segment with `linear`, `ease-in`, `ease-out`, `ease-in-out`, or `step`. Step holds the starting value through the segment until the next keyframe. Repeat a value to hold it for any duration.
- `loop` defaults to `once`, which holds the last value on completion. `repeat` starts over at zero, and `ping-pong` alternates direction. To make repeat seamless, match the endpoint poses. A signed turn of one full revolution can end at the same orientation as it started. Playback `speed` ranges from 0.01 to 100 and defaults to 1.

| Operation | Parameters and behavior |
| --- | --- |
| `animation.create` | Accepts synchronized channels, path followers or a single track. For a single track supply `targetId`, `property`, and `modelClip`, `keyframes`, a position track with `motion` and `path` or `pathId`, or a position track with `translation`. Returns the track at time zero. |
| `animation.update` | Takes `id` and can change `name`, `easing`, `speed`, `loop`, or replace `keyframes`, `path`, `motion`, `orientation`, `translation`, or `duration` as applicable. A speed change preserves the current playhead. |
| `animation.get` | Takes `id` and returns the definition, duration, and live playback state, time, and direction. Path tracks also report their length. |
| `animation.list` | Lists player summaries with channel IDs, duration and playback, optionally filtered by `targetId`. Use `animation.get` for full details. |
| `animation.play` | Starts or continues playback and restarts a completed track from zero. |
| `animation.pause` / `animation.resume` | Hold the current pose or continue a paused track from its playhead. |
| `animation.stop` | Pause at time zero. |
| `animation.seek` | Takes a `time` in seconds. Playing tracks keep playing. Paused or completed tracks hold the requested pose. All selected tracks must contain the requested time. |
| `animation.delete` | A player or channel `id` removes the whole player and its channels atomically. |

Playback operations select a player or member channel with `id`, all players touching an object with `targetId`, or every player with `all:true`. Each selected player acts as a unit. The result contains every affected track. To reset a track and hold it at its starting pose, pause it and seek to zero. Deleting an object or clearing the scene removes its tracks.

The server saves track definitions automatically. Reload resets each clock to its authored startup state. A viewer reconnect to a running bridge receives the live timing anchors and picks up playback in progress. The browser evaluates transforms locally and receives scene messages only when definitions or playback controls change.

### Shared transform clips

Use `animation.create` to create several position, rotation, scale, or color channels with one clock. Supply `times` once and one value per time in each transform channel’s `values` array. A channel can override `times` with its own grid ending at the same duration. Times are strictly increasing seconds starting at zero. A channel takes the same `targetId`, `property`, optional `axis`, and optional `space` as a keyframe track. Signed axis values are radians. Clip-level `easing` applies to every channel. A clip takes 2–2,048 times and 1–256 channels, subject to target property conflicts and the request byte limit.

```json
{
  "operation": "animation.create",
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

The result contains a player `id` and its `tracks`. This form defaults to `loop:"repeat"`. Use `animation.update` to change shared `speed` or `startup`. Changing startup leaves live playback unchanged. Recreate the player to change its channel layout.

#### Reuse clips on existing groups

Save a clip asset with `clip.create`, passing a unique `name` and a `clip` object in the same form as `animation.create`. In the asset, each `targetId` is a symbolic key such as `head` or `rightShoulder`. Use `clip.list` to read required keys and `clip.get` to inspect the full definition.

**Storage.** The bridge requires scene format 11, including for scenes without animation. Other formats are rejected and left intact. Stop the bridge and copy the entire `scene-data/` directory before upgrading or moving a scene. Older bridge versions cannot read format 11. Refresh existing browser tabs when upgrading.

Format 11 stores clock settings once per player and groups its channels together. It stores SHA-256 references in place of track keyframe arrays and clip definitions, including captured tracks and assembly presets. Each reference names `clips/<digest>.json.gz`, containing lossless JSON with a 64 MiB uncompressed limit per file. Restore missing or damaged files from the same backup before restarting. The bridge verifies the uncompressed bytes and loads all referenced data before serving the scene. It stages new files before replacing the manifest and retires obsolete files after commit. An interrupted process can leave unreferenced files.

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

#### Weights and crossfades

Set `weight` from 0 to 1 on a clip or as a `clip.bind` override. The default is 1. Distinct clips may animate the same property. Contributions with total weight below 1 leave the remainder to the authored pose. Higher totals normalize the contributions. For example, positions 10 and 20 with weights 1 and 0.5 give 13.33 on an object at zero. Rotations use quaternion interpolation in saved channel order. Root paths and continuous translations retain exclusive ownership of their properties. A mask only changes selected weights. Fade the corresponding source channels down to fully replace their contribution.

Use these viewer actions, either in a saved trigger or in `action.execute`. Here `target` and `from` are **animation IDs or member track IDs** from their respective clips, and the optional `targets` mask contains entity IDs. With no mask, all transform channels in the destination clip are selected. Durations are wall-clock seconds.

- `animation.setWeight` takes `target`, `weight`, optional `duration`, optional `targets`, and optional `play:true` to restart the target clip from zero. A gesture can fade up on upper-body joints while lower-body gait keeps running. To fade it out, use another action with weight zero. A finite clip can fire that action on its completion event.
- `animation.crossfade` takes `from`, `target`, `duration`, and optional `targets`. It blends matched channels, ending with source weight zero and destination weight one. By default it restarts an ordinary destination clip and continues a routed destination from its current playhead. Set `restart` to override that choice. Matched source channels must begin at full weight and destination channels must begin at zero weight in another clip. Affected channels cannot be retargeted during an active fade. Unselected channels and both clips' clocks remain independent of the weight mask.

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

The definition saves initial weights and channel order. Live weight changes and playback are viewer-local. Saved triggers can perform fades after disconnect. A fresh load reconstructs the authored weights and clocks.

#### Route phases and dwells

A clip may include `route: {targetId, path, motion, orientation?}` to move its root along a world route. The route determines the clock duration. Routed clips support `repeat` and `once`. Channels without `phases` follow elapsed time directly and need the shared time grid to end at the route duration.

For retimable channels, supply one phase per compiled motion segment. Each phase maps a segment to a range `from` and `to` in the shared keyframes. Both may be equal to hold a pose, or descend to play a range in reverse. With a distance-time profile, there is one segment for each pair of adjacent motion keys. With constant speed there is one segment. With spatial speed, each moving interval and each positive-duration dwell produces a segment.

- `mode:"distance"` follows progress along a moving segment, including changes in travel speed. Use `cycles` to repeat a gait range an integer number of times across that segment. Match the poses at the two ends of a repeating range.
- `mode:"time"` follows elapsed time within the segment. Use it for a timed gesture or a turn during a dwell. For explicit turns, set route orientation to `independent` and include a rotation channel for the root. For travel heading derived from the path, use `upright` and leave the root rotation unbound.

For fixed stride length, use `metersPerCycle` in a distance phase in place of `cycles`. Travel distance sets phase directly, so changing route length changes the resulting step count. The last partial cycle can be handled in two ways.

- `stop:{"mode":"finish"}` fits the final partial cycle into the distance left in that segment. Earlier complete cycles retain the requested stride length.
- `stop:{"mode":"blend","distance":0.3,"pose":2}` blends from the current gait toward the pose sampled at clip time 2 over the last 0.3 m. Use the same pose at the start of the following dwell for a continuous transition.

For example, a distance-time profile with an approach followed by a dwell can use the first second of a clip for the gait and seconds 1–3 for a gesture. A channel on that clip can set `phases:[{"mode":"distance","from":0,"to":1,"cycles":3},{"mode":"time","from":1,"to":3}]`. The gesture stretches or compresses to fit the dwell. Match poses where phase ranges meet to avoid a jump.

Call `animation.update` with the clip ID, replacement `motion`, and optional `path` or `orientation`. It resets the clock to zero and preserves whether it was playing. Phase counts and dwell compatibility must remain valid. A duration change requires phases on every channel. To change the phase layout, create a replacement clip. Route phase evaluation and interpolation run in the viewer from saved data.

#### Inspect evaluated playback

Call `animation.inspect` with the clip ID or a member track ID. The result is sampled in the viewer and reports playback status, time, the active route segment and distance, and whether the route is dwelling. Each transform channel reports sampled keyframe time and current weight. Route-driven channels include cycle phase and stop blend weight. Active weight fades include their endpoints and progress. The operation requires a connected viewer. Use `animation.list` for the saved clip membership and the server's playback clock.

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

`animation.get` reports the authored profile, derived `length`, and forward traversal `duration`. Use `animation.update` to replace the relevant `path`, `motion`, or `orientation` object. Supply replacement points when changing space. Updates keep the current playhead time within the new duration, so editing a route or a dwell can change the current pose immediately.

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
| `animation.create` | Takes a `pathId`, a shared `motion` profile, and 1 to 256 `followers`. Accepts optional `loop`, `speed`, and `easing` for the set. Creates all tracks together, initially paused at zero, and returns `id` and `tracks`. |

Create a route and keep the returned ID.

```json
{"operation":"path.create","params":{"name":"Station Loop","path":{"interpolation":"catmull-rom","closed":true,"points":[[0,0,0],[10,0,0],[10,0,-6],[0,0,-6]]}}}
```

Bind three existing groups. The repeated distance at times 4 and 6 holds every follower for two seconds.

```json
{
  "operation": "animation.create",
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

Pass the returned `id` to `animation.play`, `animation.pause`, `animation.resume`, or `animation.seek`. A viewer action targeting one follower track applies to the whole set in the viewer.

Each follower takes a `targetId` and accepts an optional `name`, `orientation`, and signed `distanceOffset` in meters. The offset defaults to zero. It is added along the path's authored direction, so negative offsets trail the lead during forward travel. Closed paths wrap around the seam and open paths clamp at either endpoint. Use `path.sample` with the same distance convention when placing sleepers or other scenery.

For an independently controlled object, use `animation.create` with `property: "position"`, `pathId`, and `motion`. Saved path geometry and synchronized follower definitions are fixed at creation. Delete and recreate the affected tracks to change a follower set. Deleting any member removes the entire follower set. Deleting all tracks leaves the path available for reuse. `scene.clear` removes paths and tracks from the saved scene. On server restart, follower sets use the same start rules as other tracks.
