# Physical controls

[API overview](../API.md) · [Bounded controls and reversible playback](#bounded-controls-and-reversible-playback) · [Physical pressables](#physical-pressables) · [Three-button panel](#three-button-panel) · [Glossary](#glossary)

## Bounded controls and reversible playback

A control integrates signed rates from physical buttons and tracked thumbstick axes in the viewer. Use it for a winch, adjustable instrument or shared animation playhead. Create independent `once` tracks first. Map each track from its first to last sample across the full range. For example, a needle and a water color track can have different durations.

```json
{
  "operation":"control.create",
  "params":{
    "name":"Depth in meters","min":0,"max":3000,"initial":20,
    "inputs":[
      {"pressable":"<ascend ID>","rate":-12.5},
      {"pressable":"<descend ID>","rate":12.5}
    ],
    "tracks":["<needle animation ID>","<water animation ID>"]
  }
}
```

For continuous motion, use a thumbstick input in `control.create`. This example maps a position track with X offsets from −0.805 to +0.805 meters to the paddle range.

```json
{
  "name":"Paddle X","min":-0.805,"max":0.805,"initial":0,
  "inputs":[{"thumbstick":{"hand":"left","axis":"x"},"rate":2,"deadZone":0.15}],
  "tracks":["<position animation ID>"]
}
```

Use `left` or `right` and `x` (positive right) or `y` (positive down). A negative rate reverses the mapping. The optional `deadZone` defaults to 0.15 and accepts 0 through 0.99. Inside or on the boundary the axis contributes zero. Outside it, magnitude scales linearly from zero at the boundary to the full signed rate at maximum deflection. Releasing the stick holds the value when no other input contributes. Suspended frames, Admin and unavailable tracking contribute zero. The next active sample uses the current deflection, even if held.

Mix pressables and axes in the same input list. Each hand and axis pair can appear once per control. Axis input leaves locomotion and direction triggers independent. Disable walking with `scene.setLocomotion` when reserving the left stick for a stationary experience. Use `scene.summary` for bound axes, `control.get` for rates and dead zones, and `input.getThumbsticks` for tracking availability. Control timing fields describe pressable events only.

Rates are units per second. The viewer sums active rates and clamps the integrated value to the range. Opposite equal rates cancel. Release, Admin and tracking cancellation remove the corresponding input. Frame steps are capped at 100 ms to limit jumps after a stall. Each bound track samples at `fraction × duration` in the same frame, including on reversal. Track speed does not affect this mapping.

- `control.create`, `get`, `list`, `replace` and `delete` follow the same saved-definition conventions as pressables. Use 1–32 unique inputs and up to 256 unique tracks. Bind at least one track or the player position. Synchronized followers and tracks already bound elsewhere are ineligible. Deleting a referenced track or pressable removes the control. The definition persists. A fresh viewer or replacement definition starts at the initial value.
- Add `"playerPosition":{"atMin":[0,0,0],"atMax":[0,-300,0]}` to drive the player rig between two absolute world positions in meters. The viewer interpolates the rig position linearly across the control range and preserves the player's facing direction and tracked offsets. Use `"tracks":[]` for a rig-only control. Parent a cabin or platform to the `player` reference to carry it and its pressables with the rig. A scene can have one player-position binding.
- While bound, the control owns rig movement. Joystick locomotion pauses and player movement actions return `PLAYER_CONTROLLED`. `control.setValue` seeks the rig directly. Removing the binding leaves the rig at its current position and releases it for other movement.
- `control.inspect` takes `{"id":"<control ID>"}` and returns live `value`, requested `rate`, normalized `fraction` and `timing`. `control.setValue` takes the same ID plus a numeric `value` for a temporary clamped seek. Active inputs continue integrating. Both operations require a viewer.
- The binding overrides underlying playback while attached. Server animation reads and transforms do not report this viewer-local override. Use control inspection for current progress. Temporary playback actions on bound tracks fail. Removing a binding exposes underlying playback again.
- `pressable.inspect` includes `timing.contactMs` and `timing.activationMs` after contact. The latter stays null until threshold crossing. A control's latest activation records those timestamps, the pressable ID, `actionMs` when the input is processed and `firstChangedFrameMs` when a bound property first changes during the hold. A flat segment, opposing hold or limit can leave the latter null. Subtract activation time from the first change for viewer processing latency. All values use the viewer's monotonic millisecond clock and exclude display presentation time.

## Physical pressables

In Default mode, push a tracked controller hand pill through the front of a pressable’s contact box. The target follows the capsule surface along the configured axis. Each managed entity or group can have one pressable. Author the housing and cap as ordinary scene geometry. Attach the pressable to the cap or to a group whose children should move together.

Call `pressable.create` with a definition like this one for a panel facing the user:

```json
{
  "name": "Start cap",
  "target": "object-2",
  "shape": {"type": "box", "dimensions": [0.115, 0.095, 0.1]},
  "offset": [0, 0, -0.035],
  "axis": [0, 0, -1],
  "travel": 0.02,
  "threshold": 0.015,
  "returnSpeed": 0.1,
  "debug": false,
  "enabled": true
}
```

- `axis` is a nonzero direction in the target’s local coordinates. The bridge normalizes it. Contact-box depth points along this axis, and the negative-depth face is the pressing surface. Box X is target local Y crossed with the axis, using local X instead when `abs(axis.y) >= 0.99`. Box Y completes the right-handed frame.
- `offset` locates the box center in target-local coordinates relative to the resting pivot. It defaults to `[0,0,0]`. The example puts the front face 0.015 m in front of the pivot at unit scale. Box dimensions follow target and parent scale. Turn on `debug` to display the resting box.
- `travel` and `threshold` are absolute world meters. Threshold must be at or below travel. `returnSpeed` is world meters per second. The cap follows the deepest qualifying hand while contact lasts and returns at the configured speed afterward.
- A hand must cross the front face within its footprint. A side or rear entry alone cannot start contact. The hand can move laterally or beyond maximum travel while it still overlaps the box. Size box depth for the planned stroke and overtravel. Contact is sampled once per frame.
- The resting pose includes the target’s authored transform, its animation, and its evaluated parent. Displacement is applied after the base pose. Children and spatial triggers see the displaced pose. `scene.getTransform` includes the sampled pressable offset while a viewer is connected and reports the base pose offline.

Bind any existing action through `trigger.create`:

```json
{
  "source": {"type": "pressable", "pressable": "<pressable ID>", "event": "press"},
  "actions": [{"type": "entity.setVisible", "target": "object-3", "value": true}]
}
```

| Event | When it fires |
| --- | --- |
| `contact` | The first valid hand acquires contact. |
| `press` | Depression reaches the threshold. Holding or handing off to the other controller cannot fire another press during the same contact. |
| `release` | The final hand physically leaves contact. A partial press can still release. |
| `cancel` | Active contact is interrupted by loss of the last tracked hand, Admin or settings, disabling, editing the definition, or a player position jump. |

The next activation requires a fresh contact cycle. After loading, cancellation, or re-enabling, a hand already inside must withdraw and cross the front face again. Bind cleanup to both `release` and `cancel` for a held effect. Previously fired actions remain in effect until changed by another action or a scene reload.

`pressable.create`, `get`, `list`, `replace`, and `delete` follow the same signatures as volumes. Enable or disable through `pressable.replace` with the full definition and the new `enabled` value. Enablement defaults to true. Definitions and bindings save automatically. Removing a pressable or its target removes the associated triggers. The cap starts at rest after reload. `pressable.inspect` takes `{id}` and queries the viewer for contact, activation, depression, effective enablement, and the last cancellation reason (`trackingLost`, `admin`, `disabled`, `edited`, or `repositioned`). A definition read through `pressable.get` is available offline.

### Three-button panel

The [panel example](../examples/pressable-panel.json) is a ready-to-submit `scene.validateBatch` request. To build it atomically, switch the outer operation to `scene.applyBatch`. To repeat the example in one scene, give the groups unique labels.

The left indicator turns on at contact. The center and yawed right indicators require a full press. All three turn off on release or cancellation. Start in Default, approach from the front and try a partial press, a held press with a two-hand handoff, a side or rear brush, and an interruption through Admin. Animate the tilted mount to check that its resting box follows the parent. Toggle `debug` on a pressable to see its pressing surface, and use `pressable.inspect` to compare observed travel and event state.

## Glossary

- **Pressable** is a saved component that moves a managed entity along a local axis in response to a tracked hand pill.
- **Resting frame** is the evaluated target pose before its own pressable displacement.
- **Contact cycle** starts at the first qualifying hand contact and ends on release or cancellation. It permits one activation.
