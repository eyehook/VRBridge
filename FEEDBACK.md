# Duck gallery | VRBridge 0.2.94

[Saved gallery](examples/duck-gallery/scene-data/scene.json) · December 14, 2026

## Play

The local startup scene is ready. Run `./start.sh`, open the printed URL on Quest and enter VR in Default mode. On a fresh checkout, copy `examples/duck-gallery/scene-data` to the repository root as `scene-data` before starting. Back up any existing startup scene before replacing it.

The toy starts in your right hand. Both toy assemblies pitch 45 degrees down from the controller grip. The muzzle, tracer and collision segment inherit the same tilt. Pull the trigger on the other hand to take it, then pull again to fire. Five ducks cross the back of the booth. A hit tips a duck down while its carriage keeps moving. Each duck returns upright behind the left housing and re-enters on its next lap.

The conveyor and knockdown arrangement draw on [Ohio Art's mechanical duck gallery](https://toytales.ca/carnival-shooting-gallery-from-ohio-art-co-1960s/) and this [motorized carnival gallery with targets that reset every revolution](https://www.1stdibs.com/furniture/folk-art/carnival-art/motorized-carnival-shooting-gallery/id-f_3042312/).

## API changes

- **Controller cast filters.** A saved controller trigger can now specify `source.cast` with `from`, `to`, `set`, and `volume`. It fires only when that volume is the nearest available hit on the segment. The gallery shares a cast across the active hand's five filters. The side housings and lower shield are occluders in the same query set. See [segment casts](API.md#segment-casts-and-line-of-sight).
- **Cast diagnostics and relationships.** `trigger.inspect.lastCast` records the latest evaluated cast, including a miss or unavailable endpoint. Successful hits also appear in `last.match`. `scene.summary` and `scene.dependencies` expose the saved links. Editing a referenced volume to remove its required set is rejected. Deleting the referenced volume or an endpoint removes dependent filters.
- **Four-sided cones.** `cone.geometry.radialSegments` accepts 3–96. The default remains 24, including for old scenes. The gallery uses 4 to draw a very thin square-pyramid tracer. Collision uses its centerline against authored query volumes.

## Authoring feedback

A saved one-shot carriage track can restart itself on completion and reset its hinge in the same action list. Staggered startup timers establish the spacing. Trigger visibility and enablement let two grip-mounted copies act as one transferable toy. Both techniques run entirely in the viewer and the saved scene has no external asset dependencies.

A viewer-local pose snapshot action would let short-lived effects stay exactly on their sampled firing line. The 80 ms tracer currently follows the grip while visible. The hit test samples the barrel pose at the trigger event. A generic nearest-hit dispatch with a result binding could also replace one filter per target and drive visuals such as a tracer that ends at the contact point.

Keep future extensions declarative, optional and validated. Preserve saved ordering for ties and expose configured links through scene queries and evaluated results through runtime diagnostics.

## Verification

The gallery was validated and saved in one public API batch. A headless viewer restored the saved scene and simulated transfer, a hit, a miss, flash timing, hinged knockdown, recycling, another hit and unavailable tracking without a bridge connection. The enabled filters share one segment query per press against nine volumes. The author tested the gallery on Quest and reported satisfactory results. No numerical Quest frame times or input-to-flash latency figures were recorded here.

On December 14, 2026, the [controller cast benchmark](benchmarks/controller-casts.js) measured 0.0045 ms median and 0.0070 ms p95 CPU time per synthetic release on Apple M2 with Node 24.22.3. After 300 warmups, 1,000 releases each evaluated five filters against nine spheres, five moving. The benchmark verified one shared cast and one action per release. It excludes rendering, tracking and display latency. Run `node benchmarks/controller-casts.js` to repeat it.
