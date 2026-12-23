# VRBridge project instructions

Read [CONSTITUTION.md](CONSTITUTION.md) once before starting VRBridge work in a conversation. Refer back to relevant sections if the constitution changes or a specific question warrants it.

Read [HANDOFF.md](HANDOFF.md) and check Git status before starting work.

All architectural decisions, implementations, API extensions, and scene-authoring activities must comply with [CONSTITUTION.md](CONSTITUTION.md). If a requested capability cannot be implemented without violating the constitution, identify the conflict and propose a compliant alternative. Do not silently circumvent constitutional requirements.

Use the [architectural review checklist](CONSTITUTION.md#architectural-review-checklist) when proposing or reviewing a capability.

## Versioning

- Maintain the project version in [VERSION](VERSION) using `major.minor.patch`.
- Increment the patch once for each completed batch of edits, including documentation-only changes, and include the version change with the edits.
- Change the major or minor version only for an intentional release. Reset the components to its right to zero.

## Before every GitHub push

1. Refresh `HANDOFF.md` with the date, branch, version, changes included in the push, verification performed, and remaining work. Keep it current and use Git history for older details.
2. Commit the refreshed handoff and verify that it is included in the commits being published. Do this for every branch publishing commits, including feature branches and documentation-only pushes.
3. Push the branch.

## Live operations

Run `./start.sh` for Quest USB forwarding or `./start.sh --desktop` for a Mac preview. For the default loopback port (8080), invoke the preapproved client directly from the Mac for status checks and operations. In Codex's shell tool, request execution outside the sandbox and use the literal absolute path `/Users/mm/.codex/bin/vrbridge-local` as the command. The allow rule in `default.rules` matches that path. Shell expansion with `$HOME` or `~` can prevent the match. Run the client with no arguments to check `connected`.

Pass one JSON argument with an operation and optional params to execute it. Start with `api.describe` when capabilities are uncertain.

```sh
/Users/mm/.codex/bin/vrbridge-local
/Users/mm/.codex/bin/vrbridge-local '{"operation":"api.describe"}'
```

For a custom port or a compatibility route the client does not expose, use the printed loopback URL directly. One browser controls the active session. Close other viewers before issuing Quest-specific commands.

Use `scene.list` to identify managed objects when IDs are uncertain. Match by name, type, material, or position and clarify ambiguous matches before mutating. Pass the returned ID to `scene.get`, `scene.update`, or `scene.delete`. For relative size changes, read the current scale and update all three components. List or inspect objects after an interrupted or timed-out mutation before attempting it again.

Positions are meters in the active application world, with Y up and initial forward along negative Z. Rotations are unit quaternions in `[x,y,z,w]` order. For placement at a controller, use `{"ref":"leftController","offset":[0,0,0]}` as the position. For one meter in front of the headset, use `{"ref":"headset","offset":[0,0,-1]}`. An immersive session supplies the tracked devices through `player.getPose`. Use the compatibility `GET /pose` when asked for the current headset pose alone. Start with [API.md](API.md) for operation discovery and follow the guide for the capability you need. Use `api.describe` with an exact operation name for its current schema.

For a controller mode change, call `input.setMode` with `{"mode":"admin"}` or `{"mode":"default"}`. Use `input.getMode` to check the current mode. Each immersive session starts in Default.

In Admin mode, press right-controller **A** to enter Spatial Mark Mode. Aim the target ray at world Y = 0 and press the right trigger to lock X and Z. Aim along the vertical guide to adjust Y, then release and press the trigger again to confirm the green mark. Hold the right grip to snap the adjustable coordinates to the world-aligned 0.25 m grid. Release grip for continuous placement. Press **A** during either phase to cancel and restore the previous mark.

For “Where is the mark?”, call `player.getMarkedPosition` without params. Read `available` and `position` from the result. It returns the confirmed world position while a replacement is in progress. For “Create a red sphere at the mark,” “Move the blue box to the mark,” or “Create a cube half a meter above the mark,” use `{"ref":"markedPosition","offset":[0,0,0]}` directly in `scene.create` or `scene.update`. Use world offset `[0,0.5,0]` for the cube. Query coordinates when needed for a calculation, such as deriving the height and center for “Create a cylinder extending from the ground to the mark.”

Fulfill runtime requests through the API while leaving source, version, and the browser session alone. Confirm success only after the client returns `success:true` or the compatibility route returns a confirmed result. Report structured failures, including disconnected or unavailable tracking. A timeout or interrupted connection leaves the outcome unconfirmed.

Use `environment.update` with `{"floorVisible":false}` to hide the flat ground plane and grid. Use `{"floorVisible":true}` to show the saved appearance. Settings survive `scene.clear`. Read all seven sections with `environment.get`. Set `viewDistance` and `fog` together when changing the range. Use null for automatic clipping or disabled fog, respectively.

Use `scene.validateBatch` for previews and `scene.applyBatch` with the same params for atomic edits. Upload assets first. Use `scene.create` with `type:"light"` and a `light` definition. Filtered `scene.list` returns `items` and an optional `next` cursor. Use `scene.dependencies` for relationships, `scene.delete` with `preview:true` before cascades and `scene.clone` for independent copies. See [authoring](api/scene.md#assembly-authoring).

## Live character control

Use `model.get` to discover the model asset's joint and morph names and `model.inspectPose` with the managed model group ID to read its evaluated pose. Use `action.execute` with `model.setGaze`, `model.setPose`, or `model.setMorphs` to direct a character without changing its saved animation. Use `model.clearGaze` and `model.resetPose` to restore the underlying animation. Set `hold` and `release` for finite gestures and expressions. When directing Marlow, use the imported joint names `Head`, `EyeL`, and `EyeR` with local gaze forward axes `[0,0,1]`, `[0,1,0]`, and `[0,1,0]`, respectively. Aim at `{"ref":"headset"}` to follow the user. See [live character control](api/animation.md#live-character-control).

For character travel, find the saved navigation agent by `navigation.list` and match its `definition.target` to the model group ID. Use `action.execute` with `navigation.pursue` and `anchor:{"ref":"headset"}` for “follow me,” `navigation.goTo` with a world position or `{"ref":"markedPosition"}` for “walk to the mark,” and `navigation.stop` for “stop walking.” Inspect `navigation.inspect` for planning, holding, arrival, failure, and evaluated gait. Marlow's walking clip has a one-meter cycle; his current saved agent has a 1.3 m pursuit distance and 0.1 m arrival radius. The locomotion binding blends idle and walk automatically while gaze and expressions remain independently controllable. See [animated characters](api/navigation.md#animated-characters).

## Scene triggers and actions

Use `volume.create` for a detection volume and `trigger.create` to bind an event to an ordered action list. Anchor a volume to an empty managed group when it needs independent placement or animation. Use current evaluated world poses for spatial tests. Use paired controller press and release triggers for held effects. Entering Admin or losing a controller releases outstanding Default-mode presses.

Trigger definitions and authored initial settings save automatically. Use `trigger.inspect` for viewer state and `action.execute` with `{"actions":[...]}` to test actions. Check `result.error` even on success. Use `{"ref":"entity","id":"<ID>"}` for anchors and pivot references. Spatial and collision triggers require a `targets` array. Action effects are temporary. Use ordinary authored operations when a change should survive reload. See [scene triggers and actions](api/triggers.md#scene-triggers-and-actions).

Use `player.teleport` in an action list for an absolute world rig position. Use `player.followPath` with a saved world `pathId` or inline world `path` and a motion profile for a ride. Use `player.stop` to hold the current position. Pass even a single movement action in the `actions` array of `action.execute`. See [moving the player](api/player-spatial.md#moving-the-player).

Use `spatial.cast` with world `from`, `to` and a volume query `set`. Check `unavailable` before assuming a clear segment. Use a `lineOfSight` trigger for local clear or blocked transitions. Use `player.inspectLocomotion` for live support, slope and the last blocked step.

## Physical pressables

Use `pressable.create` to make an existing entity or group move along a local axis under either tracked hand pill in Default mode. Set a local box and offset in the resting frame, and use world meters for travel and activation threshold. Specify return speed in world meters per second. Use `debug:true` to see the box. Enable or disable by replacing the definition through `pressable.replace`.

Bind `contact`, `press`, `release`, and `cancel` through `trigger.create` with `{"type":"pressable","pressable":"<ID>","event":"press"}` as the source. Bind cleanup for a held effect to both `release` and `cancel`. Use `pressable.inspect` for runtime contact, depression, activation, and cancellation. See the [physical pressables guide](api/controls.md#physical-pressables) and [three-button panel](examples/pressable-panel.json).

## Object grouping

Use a group when several entities form one assembly that should move, rotate, scale, or animate together. For example, group a windmill's tower and rotor, then put the blades in a nested rotor group so the rotor can spin independently while the windmill moves. Use an instance collection for repeated copies of the same mesh and material. Include the collection in a group when it is part of a larger assembly.

Give each group a unique, descriptive label. Use `group.create` with the root entities' IDs or group labels in `children`, and verify membership with `group.get` using `{"id":"<group ID or label>"}`. Let the pivot default to the center of the assembly's bounds unless it needs a specific point, such as a rotor axle. Set the world location of that pivot with `position` when creating the group.

Use `parent.set` to move distinct `children` directly between parents or set `parent:null` to detach them to the root. Supply `parent: { "kind": "group", "id": "<group ID or label>" }` for a group or `parent: { "kind": "reference", "reference": "player" }` for a player reference. Both preserve the child's current world pivot by default. Use `localTransform` on `parent.set` to set an explicit offset. Use a single positive number for group scale and for group scale keyframe values. Use `group.ungroup` when the children should remain, and `scene.delete` with `cascade:true` only when the group and all descendants should be removed. See [object grouping](api/scene.md#object-grouping) for the API and transform rules.

## Repeated meshes

Reuse one uploaded `meshId` for all copies that share geometry and material. For an area fill such as a field of grass, use `instances.create` with a `recipe` containing a seed, area, and density. For specified placements such as a row of chairs, use `instances.create` or append placements to an existing collection with `instances.add`. Use `scene.update` to move or rotate the entire collection. Set `material.doubleSided` to `true` for thin meshes that should be visible from both sides.

Use `scene.list` or `scene.get` to check the managed collection and its instance count. Request individual transforms through `instances.get` only when needed. See the [procedural scatter](api/assets.md#procedural-scatter) and [explicit instancing](api/assets.md#explicit-mesh-instancing) examples.
