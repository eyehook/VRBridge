# Physics and reactive motion

[API overview](../API.md) · [Rigid-body physics](#rigid-body-physics) · [Authoring and ownership](#authoring-and-ownership) · [Releasable bodies](#releasable-bodies) · [Live collider queries](#live-collider-queries) · [Physics actions and events](#physics-actions-and-events) · [Diagnostics](#diagnostics) · [Kinematic motion and collision events](#kinematic-motion-and-collision-events) · [Motion actions](#motion-actions) · [Mapping contact position to actions](#mapping-contact-position-to-actions) · [Sweep rules and limits](#sweep-rules-and-limits)

## Rigid-body physics

Use `api.describe` with namespace `physics` for saved operations and live diagnostics. Discover action variants under `action.execute` and collision sources under `trigger.create`. All physics runs locally after startup. No floor or body is implicit.

The following atomic batch drops a ball onto a fixed slab. The first contact gives the ball an upward impulse.

```json
{"operation":"scene.applyBatch","params":{"operations":[
  {"operation":"scene.create","as":"slab","params":{"type":"box","position":[0,-0.5,-3],"geometry":{"width":6,"height":1,"depth":6}}},
  {"operation":"physics.create","params":{"target":{"$ref":"slab"},"body":"fixed","colliders":[{"shape":"box","size":[6,1,6]}]}},
  {"operation":"scene.create","as":"ball","params":{"type":"sphere","geometry":{"radius":0.5},"position":[0,2,-3]}},
  {"operation":"physics.create","as":"fall","params":{"target":{"$ref":"ball"},"body":"dynamic","mass":1,"ccd":true,"colliders":[{"shape":"sphere","radius":0.5}]}},
  {"operation":"trigger.create","params":{"source":{"type":"physics","physics":{"$ref":"fall"},"event":"start"},"once":true,"actions":[{"type":"physics.applyImpulse","target":{"$ref":"fall"},"vector":[0,5,0]}]}}
]}}
```

### Authoring and ownership

- `physics.getSettings` reads world gravity. `physics.setSettings` takes `{"gravity":[0,-9.81,0]}` in m/s² (the default). Changes wake dynamic bodies. Clearing the scene restores default gravity.
- `physics.create` takes a definition and returns `{id,definition}`. `physics.list` returns saved rows in order. Use `physics.get` or `physics.delete` with `{id}`, and `physics.replace` with `{id,definition}`. The ID identifies the behavior. Its `target` is a managed mesh or group ID. Use one body per target and an optional `name`. Use `scene.summary` for compact links and `scene.dependencies` with kind `physics` for references.
- Set `body` to `fixed` for stationary geometry, `dynamic` for simulated motion, `kinematic` to follow evaluated transforms or `releasable` for a body that can transfer from its animated hierarchy into simulation. Fixed and dynamic bodies require stationary parent groups. Remove transform tracks, motion, pressables, navigation agents and position actions on those targets and their ancestors. Use kinematic bodies on driven targets. Existing spherical motion probes retain their declared responses.
- The initial body frame uses the target's world geometry origin and orientation after pivot placement. Distances are meters, Y up. Collider sizes and offsets are explicit meters independent of visual scale, including assembly placement scale. Use unit quaternions [x,y,z,w]. Dynamic and releasable options include `mass` (1 kg divided equally among colliders), `gravityScale` (1), `linearDamping` and `angularDamping` (0), world `velocity` in m/s and `angularVelocity` in rad/s (zero vectors), `ccd` (false), `canSleep` (true) and `sleeping` (false).
- Supply 1–16 `colliders`. Each has a `shape`. A box takes full `size` [x,y,z], a sphere takes `radius`, a capsule or cylinder takes `radius` and Y-axis `height` (exclude capsule caps). A convex hull takes `shape:"convex"` and 4–256 noncoplanar `vertices` as triples. A fixed or kinematic `trimesh` takes 3–4096 vertices and 1–8192 `triangles` as zero-based index triples.
- Each collider accepts local `offset` and `rotation`, `friction` (0.5), `restitution` (0–1, default 0), `sensor` (false) and unsigned 16-bit `membership` and `filter` masks (65535). Each membership must intersect the other's filter. Sensors report overlaps without contact response. Use a dynamic participant for collision events.
- Saved batches, internal behavior clones, captures and spawned copies preserve definitions and remap references. Removing a body prunes dependent triggers or actions. A fresh load starts from authored conditions. Reconnect preserves matching bodies. Changing the body definition or authored transform chain recreates the body. Simulation never writes back to the scene.

### Releasable bodies

Create a releasable body for each independently moving part. It follows the authored hierarchy and evaluated animation until release. Its colliders are disabled while attached, including for casts and collision events. Supply convex colliders in explicit world meters, as for a dynamic body. The target can have transform animation, and its ancestors can animate or navigate. Direct motion, pressable and navigation drivers, tracked ancestry and nested independent physics bodies are incompatible.

```json
{"operation":"physics.create","params":{"target":"object-8","body":"releasable","mass":1,"colliders":[{"shape":"sphere","radius":0.12}]}}
```

Use the returned physics IDs in either a saved trigger or `action.execute`.

```json
{"operation":"action.execute","params":{"actions":[{"type":"physics.release","targets":["<head physics ID>","<torso physics ID>"]}]}}
```

`physics.release` accepts 1–128 distinct releasable physics IDs. It samples every attached part's evaluated world geometry origin, rotation and scale before enabling any bodies. All listed bodies transition together. Already released bodies retain their state. Authored velocity and angular velocity initialize each release (default zero). Once released, parent movement and animation no longer drive the part's world transform. The saved hierarchy remains intact, including visibility inheritance and authored scale for subsequent restoration. Existing dynamic physics actions can manipulate released bodies. `physics.reset` returns a released body to its release pose. Use `physics.restore` to return it to the hierarchy.

```json
{"operation":"action.execute","params":{"actions":[{"type":"physics.restore","targets":["<head physics ID>","<torso physics ID>"]}]}}
```

Restore disables the colliders and returns each part to its authored hierarchy at the currently evaluated animation pose. It is safe to restore an already attached body. Use ordinary animation and navigation actions to reset an assembly's playback and root position. The parts reuse their allocated bodies, so repeated cycles do not accumulate remains. Explicit fixed ground colliders are needed for simulated parts to land. `physics.inspect` reports `mode` as `attached` or `released` for these bodies. Attached poses report the evaluated geometry origin and rotation and zero simulated velocities. Compatible reconnects preserve released state, while fresh sessions start attached. Changes to the body definition or authored transform chain reset its state.

### Live collider queries

```json
{"operation":"physics.raycast","params":{"from":{"ref":"headset"},"to":[0,1,-6],"mask":1}}
```

```json
{"operation":"physics.shapeCast","params":{"from":[0,1,0],"to":[0,1,-6],"shape":{"type":"capsule","radius":0.3,"height":1.1}}}
```

The viewer tests a finite segment against current Rapier collider poses, including fixed, kinematic and dynamic bodies. It does not advance time. Supply distinct `from` and `to` points using the same literals, references or ray–plane intersections as `spatial.cast`. Unavailable references fail the operation. Render meshes and volume sets have no effect.

- `physics.raycast` returns `{source:"runtime",hit}` with the closest hit or null.
- `physics.raycastAll` returns `{source:"runtime",hits,truncated}`. Each collider contributes at most one hit. Results sort by distance, then lexicographic physics ID and zero-based collider index. The same tie rule selects the closest hit. `maxHits` defaults to 64 and accepts 1–256. Truncation limits the response size. Each call can test every eligible collider.
- `physics.shapeCast` returns the closest hit for a translating sphere (`type:"sphere",radius`), Y-axis capsule (`type:"capsule",radius,height`, excluding caps) or box (`type:"box",dimensions:[x,y,z]` in full meters). Optional top-level `rotation` is a fixed unit quaternion, default identity.

Hits contain `physics` (body ID), `target`, `collider` (index), `distance` in meters and world `position`. For sweeps this is the moving shape's center at impact. A world-space surface `normal` is included when defined. Starting inside a solid can return zero distance without a normal. Filter by `exclude` (saved physics IDs), `sensors:true` to include sensors, and `mask` (0–65535, default 65535). A collider qualifies when at least one membership bit matches. Its pairwise collision filter applies to simulation only.

For local visibility transitions use a `lineOfSight` trigger with `geometry:"physics"`. Omit `set`. The same three filters apply, and bodies directly owned by the two endpoint entities are automatically excluded. Unavailable or coincident endpoints reset the baseline. The first conclusive sample establishes visibility. Subsequent changes fire `clear` or `blocked` locally, including while disconnected.

```json
{"operation":"trigger.create","params":{"source":{"type":"lineOfSight","geometry":"physics","from":{"ref":"headset"},"to":{"ref":"entity","id":"beacon"},"event":"blocked"},"actions":[{"type":"entity.setVisible","target":"indicator","value":false}]}}
```

### Physics actions and events

Use a dynamic or currently released physics ID as `target` in a trigger action or `action.execute`. Supply a world `vector` for `physics.applyImpulse` (N·s), `physics.applyForce` (N for the next step), `physics.setVelocity` (m/s) and `physics.setAngularVelocity` (rad/s). Use `physics.teleport` with world `position` and optional `rotation` to move while retaining velocity. `physics.reset` restores initial pose, velocities and sleep setting. `physics.wake` and `physics.sleep` take only the target and type.

After motion and navigation, the viewer samples kinematic poses and advances at 60 Hz, dropping excess whole steps beyond five per frame. Dynamic visuals interpolate the last two poses. Use source `{"type":"physics","physics":"<body ID>","event":"start"}` or event `end`. Each collider pair can generate its own transition. The viewer queues transitions in step and engine delivery order, then dispatches matching triggers in saved order before the regular trigger pass. Actions run outside the solver. Retiring a body can discard pending events. No contact or matched-target substitutions are supplied.

Volumes, casts, sight and walking support retain their own geometry contracts. Keep explicit volume and surface declarations where needed. Physics bodies do not automatically block player movement.

### Diagnostics

`physics.inspect` with `{id}` returns the current simulated world position, rotation, velocity, angularVelocity and sleeping flag. Use `scene.inspectTransform` on the entity for its displayed pivot. `physics.stats` reports bodies, colliders, active and sleeping dynamic counts, last frame interval (frameMs), steps, stepMs including pose sampling, eventMs including dispatch, cumulative droppedSteps, spawnMs and removalMs, and viewer JS heapBytes when available (null otherwise). Pair with `diagnostics.profile` for missed frames. See [physics measurements](../benchmarks/physics.md).

## Kinematic motion and collision events

Use a motion for an entity or group whose velocity can change in response to events. A motion adds a viewer-local world offset to the evaluated pivot. The sphere centered there is a collision probe independent of rendered geometry. No contacts are tested until a collision trigger declares a pair.

Create the motion with `motion.create` and use the returned ID in `trigger.create`. These example parameter objects launch a probe and deflect it off a thin panel.

```json
{
  "target": "object-3", "name": "Probe", "radius": 0.05,
  "velocity": [2, 0, 0]
}
```

```json
{
  "name": "Panel contact",
  "source": {
    "type": "collision", "motion": "<motion ID>",
    "targets": [{
      "anchor": {"ref":"entity","id":"object-4"},
      "dimensions": [0.02, 2, 2]
    }]
  },
  "actions": [{"type":"motion.reflect","target":"<motion ID>"}]
}
```

- `motion.create` takes a managed target ID, world radius in meters (0.001–1,000), optional name and optional world XYZ velocity in meters per second (each component −1,000 through 1,000, default zero). One motion per target. A stationary motion can wait for a controller or timer to launch it.
- `motion.list` and `motion.get` return saved definitions. `motion.replace` replaces one with `{id, definition}` and restarts it from zero offset. `motion.delete` takes `{id}`, removes its offset and cleans up dependent sources and actions. Deleting the driven object removes its motion. Use `scene.summary` for links, `trigger.get` for target details and `scene.validateBatch` to dry-run edits.
- `motion.inspect` takes `{id}` and reports viewer availability of the driven pivot, world offset, velocity, latest contact and cumulative `limitedSteps`. The latest contact includes the trigger ID. `trigger.inspect` reports the same contact fields under `last.match` alongside the action outcome. Contact fields are the zero-based target `index`, `anchor`, `event`, world contact `position`, outward unit `normal`, incoming `relativeVelocity` (mover minus target), and `timeOfImpact` in seconds from the start of the current frame. No contact yet gives `last:null`.
- Saved definitions start a fresh viewer at zero offset and authored velocity. Reconnecting the same viewer preserves unchanged motion state. Gameplay and inspection never write live positions back to the scene. Authored transform reads exclude these offsets.

### Motion actions

Each action takes a motion ID in `target`. Actions run in authored order. A collision that only updates state or visibility lets the mover continue through the target.

| Action | Effect |
| --- | --- |
| `motion.setVelocity` | Replace velocity with `velocity:[x,y,z]`. In a collision use `"velocity":{"ref":"relativeVelocity"}` to read the incoming relative velocity. |
| `motion.scaleVelocity` | Multiply current velocity by signed `factor` from −1,000 through 1,000. |
| `motion.stop` | Hold the current offset with zero velocity. |
| `motion.reset` | Restore zero offset and authored velocity. Resetting the colliding motion ends its current step. |
| `motion.setDirection` | Aim at a [contact-dependent angle](#mapping-contact-position-to-actions) while preserving speed. Collision triggers only. |
| `motion.reflect` | Reflect current world velocity across the contact plane, preserving speed. Collision triggers only. |
| `motion.slide` | Remove the component along the contact normal. Collision triggers only. |

Results above 2,000 m/s fail without changing velocity. Contact-dependent actions require a real collision and cannot run via manual invocation. Other actions also work with `action.execute`. A collision trigger can hide a matched managed target using `entity.setVisible` with `{"ref":"matchedTarget"}`. Visibility alone leaves detection active. Use `once:true` to consume a trigger on contact.

### Mapping contact position to actions

A collision reports `normalizedContact` in both `trigger.inspect` under `last.match` and `motion.inspect` under `last`. This XYZ tuple gives the contact point in the struck shape's local frame at impact. The origin is the collider center including its offset. Each component ranges from −1 to +1. A box uses its scaled half-extents, so a hit halfway to the right along its top face has X = 0.5 and Y = 1. A sphere uses its world radius. A moving target uses its interpolated center at the time of impact.

Use a mapping in a collision trigger to interpolate between two numeric endpoints. The selected local axis (`x`, `y` or `z`) maps −1 to the first value, 0 to the midpoint and +1 to the second. Reversing the endpoints reverses the mapping. All actions in the sequence read the original contact.

```json
{
  "type": "motion.setDirection",
  "target": "<motion ID>",
  "direction": [0, 1, 0],
  "axis": [0, 0, -1],
  "angleDegrees": {"ref":"normalizedContact","axis":"x","range":[-60,60]}
}
```

This aims upward on a center strike and up to 60° left or right at the edges. The action normalizes the world-space base direction and rotation axis, rotates the direction by the mapped angle using the right-hand rule and preserves the motion's current speed. A stopped motion remains stopped. Both vectors require length at least 1e-12 and components within ±1,000.

The same mapping works for `motion.scaleVelocity.factor` and numeric `state.set` or `state.add` operands. For example, `{"type":"state.set","key":"reading","operand":{"ref":"normalizedContact","axis":"y","range":[0,100]}}` records a contact height from 0 to 100. Use a declared numeric key. Endpoints must be within ±360 for degrees, ±1,000 for factors and ±1 billion for state. These mappings require an actual collision and cannot be invoked manually.

### Sweep rules and limits

Use an ordered `targets` list of 1–1,024 entries. Each entry has a managed entity or tracked reference anchor, optional local `offset`, and either local box `dimensions` or a sphere `radius` in world meters. Boxes use the evaluated orientation and scale. A sphere sweep tests faces, edges and rounded corners. Tests report approaching contacts. Initial penetration has no automatic separation response. Missing tracking suspends affected pairs.

After controls and before ordinary spatial and controller dispatch, the viewer steps motions in creation order. For each motion it chooses the earliest impact, breaking ties by trigger creation order and then target order. It runs actions immediately and sweeps the remaining time with the new velocity. After eight contacts in a frame it drops any remaining time for that motion and increments `limitedSteps`. Cooldown and one-shot consumption apply across an entire trigger. State thresholds still sample final values after timers.

The sweep covers the motion's own translation. Parent changes and separate animation tracks reposition its base before the sweep. Target centers interpolate linearly between sampled frames using the current orientation and size. A teleport can therefore appear as rapid movement. Rotational sweeps, gravity, impulses, friction and coupled rigid-body simulation are outside this model. Reflection uses the world velocity of the action target and does not transfer momentum automatically.
