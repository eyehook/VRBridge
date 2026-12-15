# Articulated humanoid scene feedback

## Load the scene

The original authored scene remains in the local checkout. The portable example, now rebuilt with shared clips and a reusable assembly, is [examples/articulated-humanoid/scene-data/scene.json](examples/articulated-humanoid/scene-data/scene.json). To restore it in a compatible VRBridge checkout, stop the bridge, move any existing `scene-data/` directory aside, and copy the example's entire `scene-data/` directory into the checkout root. Start with `./start.sh --desktop` for desktop or `./start.sh` for Quest USB and open the printed URL. The scene uses built-in primitives, lights, and floor, so the manifest is the only file required. See the [VRBridge backup instructions](README.md).

| Figure | Authored behavior |
| --- | --- |
| Rust, left | A nine-second loop with two head turns, a right-arm wave, a shallow waist bow, and a return to rest. |
| Teal, farther back | A smooth closed circuit with 14 gait cycles per lap, roughly 0.73 m/s. Upright path orientation follows the heading. The hips bob and the knees, ankles, arms, and elbows move in phase with the gait. |
| Violet, right | Walks 2.46 m to a fixed stop, turns toward the initial viewing position, waves, returns its arm to rest, then turns and walks back. It turns at the start to repeat the sequence. |

## Findings from the original exercise

### What worked

- Nested groups provided local pivots for rigid segments. A waist rotation carried the torso, head, and arms together, and a knee rotation carried the shin and foot. Hands followed the forearms. All three figures share the same proportions and stand about 1.83 m tall at rest.
- Batch aliases let the author bind each mesh and track to its parent or target in a single atomic edit. The final 117-operation creation payload validated at approximately 243 KB. The saved scene contains 45 box meshes, 42 groups, two lights, and 29 animation tracks.
- A closed Catmull–Rom route with upright orientation supplied continuous circuit motion. Normalized distance-time values let the circuit duration match an integer number of gait cycles without passing a separately calculated arc length to the API.
- After a fresh bridge start the desktop viewer loaded all 89 managed entities and the API reported all 29 tracks playing without a playback command. With the bridge stopped, two successive desktop captures showed the circuit walker at different positions and poses while the viewer reported a disconnect.

### Limitations and compromises

- **Missing capability — runtime foot contact and pose solving.** The public API has no humanoid rig, inverse-kinematics constraint, or foot lock. The walk uses sampled hip, knee, and ankle angles calculated during authoring. The stance foot moves backward relative to the character at nominal travel speed. This reduces sliding on straight sections. The circuit curve, interpolation between samples, and the greeting figure's starts and stops can still produce slip. The fixed-foot turns in the greeting loop visibly change orientation in place by construction. The scene has no stepping turn, weight transfer, or terrain adaptation.
- **Missing capability — shared skeletal playback and transitions.** The documented synchronization set applies to path followers. There is no shared clip or playhead for a group of mixed joint tracks. The three characters have separate timelines. Within each figure, authored durations and phases coordinate the channels. The greeting sequence is a fixed choreography, with the gait blended down near its stops and a precomputed heading toward the initial view. It does not dynamically aim at the current player position or respond to a moved destination.
- **Construction choice — rigid primitives.** Block limbs emphasize joint motion and keep geometric cost low. Hands have no wrist animation and the featureless head makes its yaw subtler than it would be with a directional face. The greeting root starts and stops at path keyframes, so the body has sharper acceleration changes than the limbs suggest. There are no props or route markers.
- **Implementation defects.** No engine defect was isolated. The initial render exposed an authoring unit error. The axis-angle tracks used degrees before conversion to the documented radians. Correcting those inputs produced the intended articulated gait. The oversized first request was rejected with HTTP 413, consistent with the advertised byte limit.

### Authoring friction and proposed improvements

| Observation | Proposal and wider use |
| --- | --- |
| A simple rig took 14 groups and 15 geometry records per figure. Joint coordinates, child offsets, and target references had to be authored separately. | Support a declarative reusable hierarchy template with named pivots and instance-local overrides. The same facility would help robots, windmills, doors, and repeated mechanisms. |
| Each joint track carries its own time grid. The initial dense batch was 268,905 bytes and exceeded the 262,144-byte limit. Reducing circuit samples from 16 to 12 per gait cycle brought the payload under the cap. Retiming still requires coordinated edits to separate tracks. | Add multi-target transform clips with a shared clock, reusable bindings, and a compact time grid. Per-clip playback and playback inspection would also help coordinated machinery, displays, and stage cues. |
| The circuit uses a common nominal rate for route and gait, and the greeting turn requires a separate authored yaw track. Changes to speed, distance, or stop placement can require reauthoring both limb and root data. | Let a clip use traveled distance as its phase source. Provide declarative, optional orientation overrides during a dwell. Distance-driven playback would also synchronize wheels, treads, and conveyor parts. |
| Nominal stance compensation leaves foot slip on curves and can only approximate contacts at sampled times. | Consider bounded, opt-in two-joint constraints with an explicit contact target and a diagnostic for unreachable targets. The same constraint would help articulated machinery and characters on uneven ground. |

These proposals would store bindings, clocks, and constraints in the saved definition and evaluate them in the viewer after disconnect. Summary reads should identify templates, clip bindings and constraint status, with joint data available on request. Diagnostics should distinguish authored targets from evaluated poses and report unsatisfied constraints. Benchmark representative rigs and sample counts on Quest before adding runtime work, including frame intervals, CPU time, missed frames, and memory.

### Verification and performance

The desktop viewer reported 901 sampled frames in its rolling 15-second window. CPU frame time was 0.50 ms median and 0.80 ms p95. Frame interval was 16.7 ms median and 17.6 ms p95. The view was narrow and culled some figures, so the profile is a desktop observation of that view. Full-scene timing, immersive missed frames, and comfort remain unmeasured on Quest 3. The offline visual check directly covered the circuit walker. All three figures use the same local track evaluation mechanism.


## Milestone update

The first revised example used one assembly template with three presets. The stationary figure uses one timed clip. The circuit derives gait phase from traveled distance. The greeting figure maps its limb motion to the approach and return segments and uses elapsed time at each stop for the turn and wave. The template, all three instances, and playback definitions are saved in the example manifest. The template request was about 75 KB with compact JSON. It includes the body definition and all three presets.

The example reopened with 89 managed entities, 29 tracks, and three playing clips. The viewer renderer applied that snapshot and evaluated 960 frames with no further server messages. A headless Apple M2 run under Node 24.24.0 evaluated the same workload at a simulated 60 Hz. Across 2,880 measured viewer ticks after 960 warmup ticks, CPU time was 0.013 ms median and 0.015 ms p95. This measures viewer logic without GPU rendering. The browser timing measurements above apply to the original scene. Immersive performance and residual foot slip on Quest 3 still need measurement. The update leaves foot locking and inverse kinematics for a future milestone.


## Reusable clips and layer update

The portable scene now saves the three motions as separate clip assets. Each asset binds by named joints to its own instance of the shared body template. The circuit uses 0.82 m per gait cycle and fits the final partial cycle to the route seam. A regression test binds the same asset to two existing groups and evaluates a saved, masked crossfade in the viewer. The masked arm blends while the other arm retains its current pose. Viewer inspection reports the active blend and per-channel weights. The portable example still runs its original three automatic choreographies. Quest 3 qualification remains outstanding.
