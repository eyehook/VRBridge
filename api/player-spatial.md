# Player movement and spatial queries

[API overview](../API.md) · [Moving the player](#moving-the-player) · [Riding a moving group](#riding-a-moving-group) · [Spatial queries](#spatial-queries) · [Segment casts and line of sight](#segment-casts-and-line-of-sight)

## Moving the player

Use player movement actions in a trigger’s ordered `actions` list or run one immediately through `action.execute`. Positions are absolute world XYZ in meters and place the virtual player rig origin, which is the floor-level reference in XR. The physical headset and controller offsets and the player's facing direction are preserved.

```json
{"operation":"action.execute","params":{"actions":[{"type":"player.teleport","position":[0,2,-6]}]}}
```

A ride starts immediately at the first position sampled by the motion profile, moves locally in the viewer, and stays at its final position. Use a linear path for straight segments or Catmull–Rom for a smooth curve. The action accepts the same [motion profiles as object paths](animation.md#path-animation). A constant speed is in meters per second. Use spatial speed for speed changes along the route, or distance-time keyframes to set timing and station dwells. Supply exactly one of `path` and `pathId`. Saved paths are world-only. Supplying a space or an unknown ID fails validation.

The [shared ride example](../examples/shared-ride.json) creates a deck, a world path and a manual trigger. Invoke the returned `depart` alias with `trigger.invoke`. The actions start the deck and rider on the same route at 1 m/s. Sharing geometry gives each its own playhead. Admin or tracking loss can pause the ride while the animation continues. For coupled motion through interruptions use [a moving group](#riding-a-moving-group). The saved trigger keeps only the path ID. Loaded rides run offline and active rides retain their geometry even if an unreferenced path is deleted. Deleting a referenced path fails atomically. Ordered runtime actions keep completed effects if a later action fails.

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

## Riding a moving group

The [banked ride example](../examples/banked-ride.json) is an atomic batch. Preview its `params` with `scene.validateBatch`, apply with `scene.applyBatch`, then pass the returned `aliases.depart` as the `id` to `trigger.invoke`. The car and seat share one animated parent. A 27.7-second circuit includes a climb, banked turns and a two-second station dwell. The animation completion trigger releases the rider. Invoke departure again to repeat.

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
- **Ownership.** A new attachment replaces the current ride. The seat requires unit world scale, no scale tracks on itself or its ancestors, and no player reference ancestor. A player position control conflicts with attachment. Give the moving group a single position track and use tangent orientation with [banking](animation.md#path-animation) for a coaster.
- **Interruptions.** Optional `suspendWithPlayer.animationId` selects a position track on the group or an ancestor. Admin, settings and missing headset tracking hold that track and its synchronized followers at the last evaluated phase. Recovery resumes playback only if the automatic pause still owns it. A subsequent explicit pause keeps the drive paused. Control-bound tracks cannot be suspended. Other tracks keep their own clocks. Without this option the seat continues moving. Losing the server connection leaves playback local.
- **Release.** `{"type":"player.detach"}` keeps the rig origin and horizontal heading, removing pitch and bank. Vertical headings use the last valid yaw, initially zero. Supply `position` for a world exit instead. Detaching an unattached rig has no effect. Teleport, stop and independent path movement also release the rig. Release leaves the car free to move. Use an animation pause to stop the car with the rider aboard.
- **Inspection.** Call `player.inspectAttachment` without parameters. It returns runtime `attached`, `suspended`, `suspensionReason` and, while attached, `targetId` and rig world `position` and `rotation`. A selected drive adds `animationId` and `playback`. Path drives include sampled `distance`, profile `speed` adjusted for playback, and `rollDegrees`. Use `scene.inspectTransform` for the live car and `trigger.inspect` for action errors. Deleting the target or selected drive releases the rig and reports `releaseReason`. Saved triggers retain their bindings until a dependency is deleted. A fresh viewer starts detached.

## Spatial queries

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

## Segment casts and line of sight

```json
{"operation":"spatial.cast","params":{"set":"occluders","from":[0,1,0],"to":[0,1,-8],"exclude":["volume-self"]}}
```

Volume casts, cast expressions, controller cast filters and volume line-of-sight triggers share `set`, `from` and `to`. Endpoints accept literal points, references with optional offsets and ray–plane intersections. Nested casts and event contacts are excluded from endpoints. `spatial.query.position` also accepts a cast expression. Only event actions can read a captured contact.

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

Apply [the shooting gallery](../examples/shooting-gallery.json) as a batch. Aim either controller along its local negative Z axis at one of the two targets and press the trigger. Each target has 5 HP. The head, torso, and limb apply 5, 2, and 1 damage respectively. The authored guard rejects subsequent hits at zero HP, and the falling threshold disables all three of that target's volumes, plays its defeat track, and adds one to scene `score`. Inspect health with `state.inspect` and a group owner. The center wall remains an occluder. Reload the saved scene in a fresh viewer to restore startup health, score, and detection.
