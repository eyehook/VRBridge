# Particles

[API overview](../API.md) · [Particle emitters](#particle-emitters) · [Particle bursts](#particle-bursts) · [Example emitters](#example-emitters) · [Glossary](#glossary)

## Particle emitters

Create an emitter through `scene.create` with `type: "particleEmitter"`. Supply ordinary entity fields such as `name`, `position`, `rotation`, `scale`, `visible`, `pivot`, and `parent`. Set emission, motion, and appearance in the `particles` object. `scene.get` and `scene.list` return the authored settings. `scene.update` merges the supplied fields of `particles` and replaces each supplied range, shape, turbulence object, or track in full. Use `scene.delete` to remove the emitter and release its viewer resources.

| Fields | Interpretation |
| --- | --- |
| `enabled`, `emissionRate`, `capacity`, `prewarm`, `seed` | Births per second, fixed slot capacity, optional prewarm, and a uint32 random seed. Capacity is 1–50,000 per emitter and 200,000 across the scene. The default emitter is enabled with 1,024 slots and 100 births per second. |
| `spawnShape` | `point`, `rectangle` with width and depth, `disk` with radius, or `box` with width, height, and depth. Shapes are centered on the emitter’s local geometry origin and sampled uniformly. Rectangles and disks lie in local XZ. Dimensions are in meters. |
| `direction`, `spread`, `speed` | A nonzero local vector, a cone half-angle of 0–180 degrees sampled uniformly over solid angle, and initial speed in m/s. Shape and direction are independent. |
| `lifetime`, `size`, `color`, `opacity` | Seconds, meter diameter, hex RGB, and alpha in [0,1]. These fields and `speed` take a fixed value or `{"min": value, "max": value}`. Color endpoints interpolate in linear RGB. Initial attributes are sampled independently at birth. |
| `gravity`, `wind`, `drag` | Acceleration vector, ambient air velocity vector, and drag coefficient in inverse seconds. Motion solves `dv/dt = gravity + drag × (wind − v)`. At zero drag, wind has no effect and motion is ballistic. |
| `turbulence` | `{"amplitude": 0.15, "frequency": 0.5}` applies smooth, seeded displacement in meters and cycles per second. Each axis can move by up to twice the amplitude from its base trajectory. Displacement starts at zero. |
| `sizeTrack`, `colorTrack`, `opacityTrack` | Up to eight `{"time": number, "value": value}` keys per track. Times strictly increase from 0 to 1 in normalized particle age. Tracks linearly interpolate between keys and hold the first and last values outside their intervals. They multiply the birth size, linear RGB, and alpha. Empty tracks use a multiplier of one. |
| `appearance`, `blending`, `depthTest`, `depthWrite` | `hard` or `soft` circles, `normal` or `additive` blending, and depth settings. Depth testing defaults to true and depth writing to false. |
| `simulationSpace`, `velocityInheritance` | `local` or `world`. Velocity inheritance applies only to world births and ranges from zero (default) to one. |

In **local space**, spawn positions, motion, gravity, wind, and turbulence are evaluated in emitter coordinates. The current world matrix transforms all local particles and scales their diameter by the geometric mean of its axis scales. In **world space**, each birth captures the evaluated emitter matrix including parenting and animation. The matrix transforms spawn positions and initial velocities, and its scale sets the birth diameter. Gravity, wind, and turbulence then use world axes and units. World births within one frame use the same evaluated transform.

Velocity inheritance in world space uses the change in position of each sampled spawn point between consecutive evaluated matrices. This includes tangential velocity from rotation of the emitter or its parent. Spawn-point velocities above 30 m/s are ignored. Frame gaps, explicit emitter or hierarchy edits, session transitions, and reference-space resets invalidate the history. Tracked parents reuse their last valid pose during tracking loss, with velocity inheritance suspended until consecutive current samples are available. Emission waits for a first valid pose and begins without a backlog. Visibility affects rendering independently of birth scheduling.

Birth settings apply to new particles. Motion fields, lifetime tracks, and render settings affect living particles immediately. Editing motion fields can jump their positions. Editing the seed restarts the random sequence for future births. Changing capacity or simulation space rebuilds the particle buffer and prewarms again if applicable. Prewarm runs when an enabled emitter with a positive rate first has a valid transform and is unpaused. It populates an approximate steady state using sampled ages, constrained by capacity. In world space all prewarmed births use the current transform.

| Operation | Behavior |
| --- | --- |
| `scene.update` with `{"particles":{"enabled":false}}` | Stop continuous births and let existing particles expire while unpaused. Re-enable to resume births. |
| `particles.pause` with `{"id":"object-1"}` | Freeze particle age and births. Local particles continue following the emitter transform. |
| `particles.play` or `particles.resume` with an ID | Continue the clock independently of enablement. |
| `particles.reset` with an ID | Clear particles, clock, schedule, random sequence, and skipped count. Preserve pause and enabled state. Continuous emission restarts without prewarm. |
| `particles.stats` with an ID | Read enablement, paused state, space, rate, capacity, skipped births, particle attribute buffer size, and submitted slots. The hardware point-size range in pixels appears after the first draw. Requires a connected viewer. |

The saved scene contains emitter definitions and ordinary animation tracks. The bridge restores emitters unpaused on startup. A viewer reload starts a fresh particle population, and a socket reconnect in the same viewer can retain the population and bridge playback state. Ordinary animation loading remains unchanged.

The viewer submits an emitter’s occupied buffer extent. The shader discards expired slots, so `submittedSlots` can exceed the living count. Continuous emission probes up to eight slots for each birth and skips the birth if none is available. This can skip births while other slots are free. It limits continuous emission to 2,048 births per render frame and discards missed demand after gaps over 250 ms. The clock advances across those gaps while unpaused, so old particles can still expire. Each slot uses 56 bytes of vertex attributes in CPU storage and the matching GPU buffer. Draws cease once the last possible particle has expired.

Points are sized independently for each XR eye and clamped to the WebGL context’s point-size range. Large or close particles can appear smaller than their authored meter size. Transparent points use emitter-level sorting, so overlapping alpha-blended points can show ordering artifacts. Soft circles and large projected points are particularly sensitive to fragment overdraw. Measure practical budgets on the target headset.

### Particle bursts

Use a `particles.burst` action to spawn particles once at a world position. Create a reusable world-space emitter with continuous emission disabled, then substitute its returned ID in the preview.

```json
{"operation":"scene.create","params":{"type":"particleEmitter","name":"Contact sparks","particles":{"simulationSpace":"world","enabled":false,"capacity":64,"spawnShape":{"type":"point"},"speed":{"min":0.45,"max":1.65},"spread":70,"lifetime":0.25,"seed":207}}}
```

```json
{"operation":"action.execute","params":{"actions":[{"type":"particles.burst","target":"<emitter ID>","count":12,"position":[0,1.5,-2]}]}}
```

In the ordered actions of a [plane-filtered controller trigger](triggers.md#shared-position-expressions), a [cast-filtered controller trigger](player-spatial.md#segment-casts-and-line-of-sight) or a [motion collision trigger](physics.md#kinematic-motion-and-collision-events), use the sampled contact instead.

```json
{"type":"particles.burst","target":"<emitter ID>","count":12,"position":{"ref":"contactPosition"}}
```

The reference uses the current event's `match.position` in world meters. Earlier actions can move a participant without changing that point. The viewer performs no additional cast. Other sources, `trigger.invoke`, `action.execute` cannot supply a contact. A literal world position works in any action list.

For cast-filtered controller or motion collision triggers, optionally aim the burst cone along the sampled outward world-space surface normal.

```json
{"type":"particles.burst","target":"<emitter ID>","count":12,"position":{"ref":"contactPosition"},"direction":{"ref":"contactNormal"}}
```

The emitter's `spread` remains the cone half-angle. For an outward spray use a spread of 90 degrees or less. A cast samples the detection volume's surface, including rotation and nonuniform scale. A cast starting inside or on a volume reports a zero-distance hit without a normal. If a directional burst reaches such a hit it fails with `CONTACT_NORMAL_UNAVAILABLE`. Omitting `direction` uses the emitter's configured world-axis direction. The sampled normal also appears in `spatial.cast.hit` and cast trigger diagnostics when available. Burst diagnostics include the resolved `direction` for an overridden cone.

- Set `count` to an integer from 1 through 256 within the target's capacity. Saved actions require a world-space emitter. The server rejects incompatible capacity and space edits until those bindings are changed. Deleting the emitter removes its dependent actions.
- The point is the origin of the configured spawn shape. Offsets and direction use world axes and unit scale. A point shape starts every particle at the provided coordinate. Bursts ignore emitter motion and velocity inheritance. They use the same seeded sequence, lifetime, speed, size, appearance and forces as continuous births.
- Bursts preserve the clock, continuous schedule and living particles. Paused emitters return `EMITTER_PAUSED`. Enablement only gates continuous emission. Bursts share capacity in action order and skip excess births without failing, even when no slots remain. Skipped particles consume no burst random draws.
- `action.execute` results and `trigger.inspect.last` include a `bursts` array. Each completed burst reports its zero-based action `index`, emitter `target`, `position`, `requested`, `spawned` and `skipped`. Failures stop the list.
- `particles.stats.lastBurst` reports the most recent successful burst, including a fully skipped one. `skippedBirths` includes burst and continuous skips. Reset, buffer replacement and a fresh viewer clear the population and omit `lastBurst`. Saved scenes contain only the definitions.

See the [gallery example](../examples/duck-gallery/scene-data/scene.json) and [measurements](../benchmarks/particle-bursts.md).

### Example emitters

Send one of these objects as the `params` for `scene.create`. Move or resize the effects with normal scene operations.

**Player-following snow**

```json
{
  "type": "particleEmitter",
  "name": "Snowfall",
  "position": [0, 7, 0],
  "parent": {"kind": "reference", "reference": "player", "orientationInheritance": "none"},
  "particles": {
    "simulationSpace": "world", "capacity": 6000, "emissionRate": 650, "prewarm": true,
    "spawnShape": {"type": "rectangle", "width": 14, "depth": 14},
    "direction": [0, -1, 0], "spread": 8,
    "lifetime": {"min": 6, "max": 9}, "speed": {"min": 0.65, "max": 1.1},
    "size": {"min": 0.012, "max": 0.03}, "drag": 0.45, "wind": [0.45, -0.8, 0.1],
    "turbulence": {"amplitude": 0.15, "frequency": 0.5},
    "opacityTrack": [{"time": 0, "value": 0}, {"time": 0.12, "value": 1}, {"time": 0.85, "value": 1}, {"time": 1, "value": 0}]
  }
}
```

**Fountain**

```json
{
  "type": "particleEmitter", "name": "Fountain", "position": [0, 0.15, -3],
  "particles": {
    "simulationSpace": "world", "spawnShape": {"type": "disk", "radius": 0.1},
    "emissionRate": 400, "direction": [0, 1, 0], "spread": 20,
    "speed": {"min": 4, "max": 6}, "gravity": [0, -9.81, 0], "lifetime": 1.05,
    "size": 0.035, "color": {"min": "#58b8f0", "max": "#e6f8ff"}
  }
}
```

**Smoke on a moving group**

Replace `Train` with the label of an existing animated group and adjust the local position for its chimney.

```json
{
  "type": "particleEmitter", "name": "Train smoke", "position": [0, 2, 0],
  "parent": {"kind": "group", "id": "Train", "orientationInheritance": "full"},
  "particles": {
    "simulationSpace": "world", "velocityInheritance": 0.5, "emissionRate": 55,
    "spawnShape": {"type": "disk", "radius": 0.12}, "lifetime": {"min": 3, "max": 4},
    "size": 0.16, "color": "#777777", "opacity": 0.32, "appearance": "soft",
    "drag": 0.7, "wind": [0.7, 0.25, 0], "gravity": [0, 0.25, 0],
    "turbulence": {"amplitude": 0.24, "frequency": 0.45},
    "sizeTrack": [{"time": 0, "value": 0.5}, {"time": 1, "value": 5}],
    "opacityTrack": [{"time": 0, "value": 0.65}, {"time": 0.2, "value": 1}, {"time": 1, "value": 0}]
  }
}
```

**Controller aura**

```json
{
  "type": "particleEmitter", "name": "Grip aura", "position": [0, 0, -0.08],
  "parent": {"kind": "reference", "reference": "rightController", "orientationInheritance": "full"},
  "particles": {
    "simulationSpace": "local", "spawnShape": {"type": "box", "width": 0.22, "height": 0.22, "depth": 0.22},
    "appearance": "soft", "blending": "additive", "color": "#37d8ff",
    "speed": 0.14, "spread": 180, "lifetime": 0.75, "size": 0.045,
    "opacityTrack": [{"time": 0, "value": 0}, {"time": 0.25, "value": 1}, {"time": 1, "value": 0}]
  }
}
```

## Glossary

- **Emitter** — A managed scene entity whose configuration determines when particles are born and how they move and render.
- **Capacity** — Maximum number of allocated particle slots. The emission rate determines how frequently the emitter tries to fill them.
- **Prewarm** — Initialize a population with distributed ages so an enabled effect can appear established immediately.
- **Simulation space** — Coordinate system in which particles move between birth and expiration.
- **Lifetime track** — Keyframes indexed by normalized particle age that scale size, color, or opacity.
- **Submitted slots** — The vertex range sent to the GPU for the current draw, including any expired slots that the shader clips.
