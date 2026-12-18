# Recast navigation architecture

December 18, 2026 · 0.3.43 · See the [public contract](API.md#recast-navigation) and [integrated measurements](benchmarks/recast.md).

VRBridge uses one engine for agent navigation. The clean implementation supersedes the original migration proposal. Existing player locomotion and authored animation paths remain independent. Old navigation assets and actions are unsupported.

## Data flow

1. [Authoring](server/navigation.js) validates named profiles, area filters, link permissions, root ownership, obstacle sources and quotas. The scene queue serializes edits during a bake. A [Node worker](server/nav-bake.js) extracts indexed world geometry, hashes the padded inputs of each tile and rasterizes new layers. Rebuilds reuse matching layer data. Every generation reconstructs and checks complete native surfaces before publication.
2. [Scene storage](server/scene-storage.js) stages content-addressed gzip resources under surfaces and replaces the manifest atomically. Shared bytes survive until their final reference is retired. A saved scene records immutable geometry snapshots, explicit physics inputs and startup behavior. Static modifications require an explicit rebuild. The downloadable asset contains bounded height, area and connectivity planes. No scene delivers executable modules or raw native pointers.
3. [The shared adapter](client/nav-surface.js) uses [vendored core and WASM 0.44.0](vendor/recast-0.44.0/README.md). It reconstructs Detour tile caches, attaches profile-permitted links and applies area filters. It checks partial results, truncation and final polygon identity before accepting paths. Browser and server own independent native objects. The server caches one saved query surface. Each viewer verifies all resources before local use. A failed surface reports an error through navigation.stats.
4. [Viewer navigation](client/nav-runtime.js) coordinates one DetourCrowd per profile and uses movement proposals to set upright group poses. The viewer evaluates animation, controls, pressables and motion first. It samples kinematic obstacles from evaluated meshes and dynamic ones from the last completed Rapier step. Each active surface processes at most one cache update per frame. Travel pauses on that surface until the queue drains. Four plan attempts rotate across agents per frame. Crowds step at 60 Hz with up to four steps. The viewer updates agent transforms before Rapier samples kinematics. Trigger actions run outside both solvers.
5. Authored bindings own startup settings. Live requests, planning state, crowd membership, carves, terminal events and wireframes stay local. Compatible reconnects preserve progress. Edits that reset agents report the reset through inspection. API discovery, compact summaries, dependency reads and live diagnostics separate persistent and evaluated state.

## Qualification boundaries

Profile and tile limits constrain memory and work. Main-thread queries and surface reconstruction are synchronous and can still exceed a frame. Profile crowds avoid only their own members. Swept rigid-body collision, moving support and avoidance during a link are outside this contract. The [Quest procedure](benchmarks/recast.md#quest-3-release-checks) remains open. No constitutional amendment is needed.

## Historical comparison

The following observations predate the implementation. The disposable probe used a different payload and omitted application work. Use the integrated benchmark for current behavior.

## Evidence from a disposable probe

Apple M2, Node 24.24.0, arm64. Each Recast row ran once in a fresh process with @recast-navigation/core, generators and wasm at 0.44.0. These are host feasibility measurements. The retired release suite provides historical grid medians for the first three layouts. For 500 m I reran the retired navigation-tiles.js workload and repeated its adaptive case alone for peak memory and warm queries. Values in pairs are grid / Recast.

| Side and requested spacing (m) | Bake ms | Peak process MiB through bake | Payload bytes | Recast import + query setup ms | Recast first / warm p95 route ms |
|---|---:|---:|---:|---:|---:|
|20 / 0.25|97 / 10|132.5 / 76.7|436700 / 4680|0.33|0.831 / 0.031|
|80 / 0.25|6381 / 42|384.5 / 91.0|8480415 / 33176|0.43|1.094 / 0.061|
|80 / 0.50|1662 / 16|197.9 / 86.2|2037202 / 13272|0.41|0.963 / 0.026|
|500 / 0.25|3021 / 669|289.9 / 103.3|5110116 / 501120|0.74|0.988 / 0.188|

For 500 m the grid took 147 ms to validate and load, 7.85 ms for the first route and 1.53 / 1.86 ms warm median / p95. Recast warm median was 0.082 ms. Earlier release viewer planning numbers include motion and scheduling and cannot stand in for query latency.

**Measurement boundaries.** Grid includes worker startup, source geometry and validation where applicable, plus publication in the historical cases. Recast times cover generateTiledNavMesh through exportNavMesh on prepared triangles. Add 17–24 ms for init. Binary sizes omit connector data, manifests, cache layers and application code. Import skips integrity checks. RSS includes Node and native allocations. Neither RSS nor these timings predict browser residency or integrated speedup.

To repeat, triangulate a Y-up ground square and use the release deck boxes or the 500 m fixture's first step with their respective profiles. Use Y bounds −1 to 6, 64 cells per tile, horizontal spacing as listed, vertical spacing 0.05, height 24 cells, climb 4, radius rounded up in cells, remaining generator defaults. Import the export, allow 8192 query nodes and 2048 corridor and straight points. Run computePath 101 times, separating the first and checking final XZ within 1 cm. Use (−8,0,0) to (8,0,0) or the published 500 m diagonal. This checks open routes only. The latter path had three points versus the grid's 677.28 m stair-step path. No path optimality or deck parity follows.

On the 80 m fine case, separately generateTileCache and alternate 50 adds and removals of one radius 1 m, height 2 m cylinder at the origin. Drain update until upToDate each time. Median / p95 / worst ms were 0.087 / 0.237 / 0.785 for add and 0.071 / 0.189 / 0.220 for removal. This measures processing through completion, excluding initial cache generation, route repair and verification of the carved footprint.

On the imported static mesh use one new Crowd per count for 600 steps at 60 Hz. Alternate sides at X ±12 m, another metre outward per 16 agents, Z cycling −8 through 7, targeting opposite X ±12 at unchanged Z. Radius 0.3, height 1.2, speed 2, acceleration 8, update flags 31, separation weight 2, collision range 3 and optimization range 9. Time update alone in increasing count order. First use includes warmup. These runs establish cost, not completion or avoidance quality.

| Agents | Median ms | p95 ms | Worst ms |
|---:|---:|---:|---:|
|1|0.002|0.004|1.074|
|8|0.018|0.041|0.397|
|32|0.057|0.105|0.172|
|64|0.179|0.249|0.306|
|128|0.474|0.601|0.720|

**Counterexample.** Place a 1.6 m square deck, top Y 0.30, centered at X 4, Z 0 on 20 m ground. Use 0.10 by 0.05 m cells, radius one cell, height 24 and query both directions between (4,0.30,0) and (6,0,0). At climb four cells both convenience calls returned success but stopped short (descending ended at X 4.70). At seven both traversed. Neither gives the requested 0.20 step and 0.35 drop. Ground also appeared at Y 0.05. Preserve actual foot heights separately.
