# Triggers and actions

[API overview](../API.md) · [Scene triggers and actions](#scene-triggers-and-actions) · [Teleporting entities](#teleporting-entities) · [Shared position expressions](#shared-position-expressions) · [Batched actions](#batched-actions) · [Frame updates](#frame-updates) · [Timers](#timers) · [Random numeric expressions](#random-numeric-expressions)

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

Box and sphere volumes can also join named sets for [spatial queries](player-spatial.md#spatial-queries).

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
- A controller source looks like `{"type":"controller","hand":"right","button":"primary","event":"press"}`. Available buttons are `trigger`, `grip`, `touchpad`, `thumbstick`, `primary`, and `secondary`, where exposed by the device. On Quest, primary and secondary are A/B on the right and X/Y on the left. Entering Admin, losing an input source, or ending a session sends releases for outstanding Default-mode presses. A [cast filter](player-spatial.md#segment-casts-and-line-of-sight) evaluates again at release. Use an unfiltered release for cleanup that must run even if tracking or the hit changes. Admin suppresses subsequent controller events. Returning to Default requires a fresh press.
- Use a [thumbstick direction source](environment.md#thumbstick-movement-and-input) for stick enter and exit events.
- Use `{"type":"animation","animation":"<animation ID>","event":"complete"}` to run actions on the frame a finite, one-shot animation naturally reaches its end. This works for translations, paths, and keyframes. Pausing, seeking to the endpoint, and scrubbing with a physical control do not emit completion. Looping and indefinite tracks have no completion event. Playing a completed track starts a new run that can emit completion again. Completion shares the controller and spatial event phase and runs in trigger creation order.
- Use `{"type":"manual"}` for a trigger that fires only through `trigger.invoke`. Manual invocation respects enablement, one-shot consumption, and cooldown. Manual invocation is unavailable for updates, navigation events, controller cast or intersection filters and triggers requiring frame time, a matched target or contact.
- Use `{"type":"timer","timer":"<saved timer ID>"}` for a trigger that fires when a timer expires. See [timers](#timers).
- Use a [state threshold source](state.md#state-threshold-triggers) to fire when a numeric state value reaches or crosses a boundary.
- Triggers default to enabled and repeatable. Set `once:true` to consume a trigger on its first firing, or set `cooldown` in seconds to ignore events during an interval after firing. `trigger.rearm` clears both consumption and cooldown. Enablement changes preserve consumption. Within an event phase, triggers run in creation order. Controller and spatial events run before pressable events. Pressable cancellations and releases run before contact, then press. Actions run in list order and the list stops on the first failure. `trigger.inspect` reports overlap, effective enablement, consumption, remaining cooldown, and the last action outcome.

| Action types | Target and additional fields |
| --- | --- |
| `animation.play`, `animation.pause`, `animation.resume`, `animation.stop`, `animation.seek` | Animation ID. Stop pauses at zero. Seek takes `time` in seconds. |
| `animation.setWeight`, `animation.crossfade` | Blend [transform clip weights](animation.md#weights-and-crossfades), optionally masking the affected joints. |
| `particles.play`, `particles.pause`, `particles.resume`, `particles.reset` | Emitter object ID. |
| [`sound.play`, `sound.stop`](sound.md#sound-effects) | Play an uploaded sound with optional volume, anchor and channel, or stop a named channel. |
| [`particles.burst`](particles.md#particle-bursts) | World-space emitter ID, integer `count`, a [position expression](#shared-position-expressions) and optional contact-normal direction for cast or collision triggers. |
| `particles.setEnabled` | Emitter object ID and boolean `value`. Existing particles can finish their lifetime. |
| [`entity.teleport`](#teleporting-entities) | Move an entity pivot to a world point through its position owner. |
| [`entity.setPosition`, `entity.resetPosition`](#shared-position-expressions) | Managed entity or group ID. Set takes a world `position`. |
| `entity.setSegment` | Root box ID, `fromController` (leftController or rightController), and a world `position` for the end. |
| `entity.setVisible` | Managed object ID and boolean `value`. |
| `volume.enable`, `volume.disable` | Volume ID. Change live detection and query participation. |
| `trigger.setEnabled` | Trigger ID and boolean `value`. |
| [`physics.release`, `physics.restore`](physics.md#releasable-bodies) | Array of distinct releasable physics IDs in `targets`. |
| [Motion actions](physics.md#motion-actions) | Set, scale, stop or reset motion. Collision triggers can also reflect or slide. |
| `player.teleport` | Absolute world `position` of the player rig origin. Ends an active ride. |
| `player.followPath` | Inline 3D world `path` or saved world `pathId`, plus `motion`. Starts a new ride. |
| `player.stop` | Ends the ride at its current position or releases the current attachment. |
| `player.attach` | Group `targetId`, optional `localTransform` and `suspendWithPlayer`. See [riding a moving group](player-spatial.md#riding-a-moving-group). |
| `player.detach` | Releases the rig upright at its current position or an explicit world `position`. |
| `state.*` | A declared key and any operands required by the action. See [scene state](state.md#scene-state). |

An authored visibility or emission edit takes precedence over a temporary action on the same property. Unrelated edits leave temporary overrides in effect. The API's authored scene reads continue to return saved values. Use `action.execute` with a one-element `actions` array to test it in the viewer.

Both `volume` and `trigger` support `create`, `get`, `list`, `replace`, and `delete`. Create takes the definition directly and returns `{id, definition}`. Replace takes `{id, definition}` and replaces the definition. Get and delete take `{id}`. See `api.describe` for all fields and validation limits.

### Teleporting entities

Call `entity.capabilities` with a managed ID or group label. This reads the saved definition without a viewer. The returned `id` is the entity ID to use in actions.

```json
{"operation":"entity.capabilities","params":{"id":"Runner"}}
```

Example result

```json
{"id":"object-12","source":"savedScene","capabilities":{"teleportable":{"supported":true,"provider":"navigation"}}}
```

Use `entity.teleport` in a saved trigger or `action.execute`. Supply the entity ID, even when a navigation agent or dynamic body controls it. The viewer evaluates the [position expression](#shared-position-expressions) once and moves the world pivot immediately, preserving rotation, parent and scale. Placement is temporary and does not test a swept path or guarantee free space.

```json
{"operation":"action.execute","params":{"actions":[{"type":"entity.teleport","target":"object-12","position":[3,0,-4]}]}}
```

| Provider | Effect |
| --- | --- |
| `entity` | Uses the same parent-local override as `entity.setPosition`. Clear with `entity.resetPosition`. Kinematic colliders follow on the next physics step. |
| `navigation` | Subtracts the agent offset to find its foot point. Requires a ready surface within snap range. Places the requested pivot and preserves yaw. Active movement, traversal and pursuit request a fresh route toward the current goal. Planning can project the foot onto the surface. Stopped or finished agents remain idle. Use `navigation.reset` to restore the saved start and destination. |
| `physics` | Wakes a dynamic body, clears pending force and both velocities, and updates the colliders. Use `physics.teleport` with a body ID to retain velocity. |

A position animation, motion, pressable, fixed body or fixed or dynamic descendant can prevent teleportation. Discovery then returns `{"supported":false,"reason":"..."}` under `capabilities.teleportable`. Incompatible actions fail validation with `POSITION_OWNED`. Editing the scene can change the provider.

Discovery cannot guarantee live tracking, surface readiness or reachability. Check `result.error` for action failures and `trigger.inspect` for saved triggers. Use `scene.inspectTransform` for the live pivot and `navigation.inspect` for later planning results. See the [interface architecture](../INTERFACES.md).

### Shared position expressions

Use a world point in `entity.teleport.position`, `entity.setPosition.position`, `player.teleport.position`, `player.detach.position` or `particles.burst.position`. The viewer evaluates the point once when each action runs. Earlier actions in the list can change what a later expression sees. All results are XYZ meters with Y up, bounded to ±1,000,000 per component.

| Input | Meaning |
| --- | --- |
| `[2,0,-3]` | Literal world point. Only `player.teleport` accepts random numeric components here. |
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
    {"type":"particles.burst","target":"<emitter ID>","count":12,"position":{"ref":"contactPosition"}}
  ]
}
```

A filter miss skips the firing, preserving `once` and cooldown. Check `trigger.inspect.lastIntersection` for the latest eligible sample's `position` or failure `code`, and `last.match.position` for the last firing. Manual invocation cannot supply a filtered event. An expression failure during an action leaves that action unapplied, keeps earlier effects and stops the list. Check `last.error` or the batch error for the index, code and message.

**Move a pivot temporarily.** Supply a managed ID as `target`. The viewer converts the world point into the effective parent frame, preserving rotation, scale and parent linkage. The child then follows its parent. Use `{"type":"entity.resetPosition","target":"<ID>"}` to remove the override. Position animation (including paused paths), motion, navigation agents and pressables on the target reject both actions with `POSITION_OWNED`. Rotation and scale tracks can coexist.

`scene.inspectTransform` reports the optional local `positionOverride` alongside the evaluated `world.position`. Authored reads retain the startup position. Same-session reconnects retain overrides. Changing the target's authored position, pivot or parent, assigning a conflicting owner or loading a fresh instance clears the override. Inspect dependencies with `scene.dependencies` and the complete expression with `trigger.get`. Internal clones remap entity IDs. Position references follow ordinary action cleanup on deletion.

### Batched actions

`action.execute` takes `{"actions":[...]}` with 1–32 ordinary actions. Trigger lists use the same executor. Playback actions share one viewer clock sample and update only affected index entries. The result reports `completed`, `actionMs`, and `remaining` (unattempted actions after the failed one, otherwise zero). On failure read `error.index` (zero-based), `error.code` and `error.message`. A one-element list follows the same rules. Inspect `result.error` even with `success:true`. A trigger that did not fire returns `{"fired":false}`. A fired trigger includes the batch result and optional match. Trigger inspection records that result in `last`, initially null. Check the result even when the request succeeds. Earlier effects remain applied. Malformed requests fail validation before execution. `trigger.inspect` includes the start timestamp in `last.actionMs`.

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

### Random numeric expressions

Use `{"ref":"random"}` in a supported numeric action field to draw a number in the viewer when the action runs. For example, a trigger can assign a new value to a declared numeric state key:

```json
{"type":"state.set","key":"roll","operand":{"ref":"random","range":[0,10],"seed":42}}
```

`range` defaults to `[0,1]`. Sampling is uniform from the lower endpoint inclusive to the upper endpoint exclusive. Endpoints must be finite, strictly increasing and within the limits of the receiving field. Supply a range explicitly if the field cannot accept the default range. Supported fields are numeric state operands and clamp bounds, `timer.create` delay and interval, `animation.seek` time, `player.teleport` position components, `motion.setVelocity` components and `motion.scaleVelocity` factor. Action-specific checks still apply to sampled values. For example, a sampled zero divisor fails the action.

Each expression occurrence owns an independent sequence. Set an optional unsigned 32-bit `seed` to reproduce that sequence across fresh loads. The viewer chooses the seed when omitted. A reconnect or trigger rearm preserves the runtime sequence. A fresh scene load or replacement of a trigger definition starts its sequences again. An action draws once per occurrence when reached, even if applying the sampled value subsequently fails. To reuse one draw, store it in numeric state and read that key from subsequent actions.

`trigger.inspect` reports a `random` array for triggers with random expressions. Each row has a zero-based action `index`, a JSON Pointer `path` within that action, the effective `seed`, the number of `draws` and the `last` sample (null before the first draw). `action.execute` accepts the same expressions, starts fresh sequences and returns diagnostics for the request. Saved triggers continue drawing locally if the bridge disconnects.
