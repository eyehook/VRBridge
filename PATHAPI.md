# Group navigation API

December 14, 2026 · VRBridge 0.2.108 · Host qualification complete · Quest pending

Try the [courtyard demo](API.md#try-the-courtyard) and see the [qualification report](benchmarks/navigation-release.md) for measured costs and limits.

See [implementation milestones](PATHMILESTONE.md) for sequencing and acceptance tests. The [map operations](API.md#navigation-maps) ship in 0.2.104. Version 0.2.105 adds [route queries](API.md#navigation-route-queries) and [debug overlays](API.md#navigation-diagnostics-and-overlay). Version 0.2.106 adds [bindings and offline group movement](API.md#group-navigation). Version 0.2.107 adds [live blockers and navigation events](API.md#live-blockers-and-navigation-events).

A managed group can move toward a destination at an authored speed. The viewer finds a traversable route and follows it locally. Existing path animations remain the tool for authored routes and timing, such as a banked coaster circuit.

## Navigation maps

Bake a named map for a bounded region of the scene and one agent profile. Authors select the region and sampling resolution. The agent profile supplies a radius, height, maximum slope, maximum step height, and maximum drop. Different profiles can bake maps for a small rover and a wider vehicle in the same region.

- Terrain and primitives or meshes marked `walkable` provide candidate support. An object can provide support and also be `collidable`. A floor supports an agent standing above it, while a stair riser can block an agent whose step height is too small.
- Primitives and meshes marked `collidable` affect body and overhead clearance. An edge between samples must have sufficient clearance along the crossing, and its slope, step, and drop must fit the profile.
- Keep vertically distinct surfaces at the same horizontal location. A route can cross a bridge while a separate route passes below it.
- Start with a sampled graph over static, evaluated authored geometry. Expose bake settings, routes, and connectivity diagnostics through the API. Keep the internal graph representation private.
- Save the baked map with the scene, including its profile, coordinate frame, bake inputs, and source revision. Persist it atomically. A failed bake keeps the previous map. If an edit invalidates a map, mark it stale and require an explicit rebake before it accepts new routes. A running group using that map stops and reports the invalidation when the viewer receives the edit.

### Map inputs

Use a world-space bounding box in meters, Y up. The sample grid starts at the minimum X/Z corner. Test support and clearance against nearby geometry even when its origin is outside the bounds. Use the active terrain or the implicit Y = 0 ground when terrain is absent. Hiding the decorative floor does not remove that ground.

Use visible authored geometry and its full ancestor transforms. Walkable support must be static. Reject moving support, including support under a driven ancestor. Treat collidable geometry driven by transform animation, motion, pressables, navigation or tracked parents as live blockers, including descendants of driven groups. Also treat a collidable object whose visibility can change through actions as a live blocker. Reject runtime visibility changes to baked support. An edit that changes this classification invalidates affected maps. A live blocker cannot serve as support. Exclude the navigating group and its descendants from its own clearance checks. A binding that turns static geometry into a live blocker requires a rebake before travel.

Model the agent as an upright cylinder. Check its base footprint, body and headroom throughout a crossing. Test slope in degrees and step and drop independently in meters. A legal descent can have an illegal reverse ascent. Connected region counts refer to mutually reachable samples. Different regions may still have a one-way route between them.

Example bake request for a courtyard with an eight-meter vertical range.

```json
{
  "operation": "navigation.bake",
  "params": {
    "name": "Courtyard",
    "bounds": { "min": [-10, -1, -10], "max": [10, 7, 10] },
    "resolution": 0.25,
    "profile": {
      "radius": 0.3, "height": 1.2, "maxSlopeDegrees": 30,
      "maxStep": 0.2, "maxDrop": 0.3
    }
  }
}
```

Require finite numbers, strictly increasing bounds, positive dimensions and resolution, slope in [0, 90), and nonnegative step and drop. Omit `mapId` to create a map. Supply the existing ID with complete settings to rebake it. A successful replacement retains that ID and changes its generation. Use the returned ID in subsequent requests. Example IDs below are placeholders.

## Proposed operations

| Operation or action | Behavior |
| --- | --- |
| `navigation.bake` | Create or replace a saved map from a region, sample resolution, and agent profile. Return a summary with bounds, source revision, and counts of navigable layers and connected regions. |
| `navigation.getMap`, `navigation.listMaps`, `navigation.deleteMap` | Read saved settings and compact summaries or delete an unreferenced map by ID. Reject deletion while bindings depend on it. |
| `navigation.debug` | Toggle a viewer-only overlay for a selected map region or binding. Show layer connectivity, failed clearance tests and the current route. |
| `navigation.findPath` | Query a map with a start and destination. Return the resolved endpoints, route waypoints, and length in meters, or a reason the query failed. |
| `navigation.create` | Save a group binding with a map, initial destination, speed in meters per second, and arrival radius. Start automatically when requested. |
| `navigation.goTo` | Temporarily replace a binding's destination and request a route from the group's current evaluated position. Available in trigger action lists and through `action.execute`. |
| `navigation.stop` | Hold the group at its current world position. A later `navigation.goTo` starts from there. |
| `navigation.get`, `navigation.list`, `navigation.replace`, `navigation.delete` | Read or edit saved bindings. Inspect map references and group dependencies through existing scene inspection operations. |
| `navigation.inspect` | Read the viewer's current destination, position, route progress, and any failure. Return full waypoints only when requested. |

Map and binding reads use saved data. Include map ID, generation, source revision, freshness and stale reason in summaries. Use a fingerprint of relevant bake inputs to determine freshness across edits and restarts. Validate content and format before using a saved payload. Keep old maps readable for diagnosis when stale. Reject new route queries against stale maps. Rebaking never silently resumes a stopped group.

### Query a route

```json
{
  "operation": "navigation.findPath",
  "params": {
    "mapId": "navigation-map-courtyard",
    "start": [0, 0, 0],
    "destination": [4, 0, -6],
    "snapDistance": 0.35
  }
}
```

This read-only server query uses world XYZ points and the baked map alone. It works without a viewer. Report `found`, map generation and requested endpoints. Include resolved endpoints when available and ordered waypoints and length on success. Use `found:false` with a reason such as `outsideBounds`, `noSupport`, `insufficientClearance` or `noRoute` for geometric failures. Invalid requests, unavailable maps, stale data and search budget exhaustion are explicit operation errors. The viewer uses the same route rules locally without issuing this request.

### Bind a group

For example, a group can start toward a charging station using a saved courtyard map.

```json
{
  "operation": "navigation.create",
  "params": {
    "groupId": "group-rover",
    "mapId": "navigation-map-courtyard",
    "destination": { "kind": "entity", "id": "object-charging-station" },
    "speed": 0.8,
    "pivotOffset": [0, 0.4, 0],
    "faceRoute": true,
    "snapDistance": 0.35,
    "arrivalRadius": 0.2,
    "autoStart": true
  }
}
```

Use `navigation.create` for a saved binding and `navigation.replace` with `{id, definition}` for a full replacement. Require a positive speed and nonnegative arrival radius. Default `autoStart` and `faceRoute` to false and `pivotOffset` to zero. For a point destination supply an XYZ array in place of the entity reference. Use ground-level markers beside solid targets when their pivots are inaccessible.

Use these temporary actions in existing action lists or through `action.execute`. The target is a binding ID. These actions acknowledge a request immediately. Inspect the result of planning later.

```json
[
  { "type": "navigation.goTo", "target": "navigation-rover", "destination": [4, 0, -6] },
  { "type": "navigation.stop", "target": "navigation-rover" }
]
```

The actions above are alternatives. Executing both in order cancels the request.

## Route and movement semantics

- Accept a world position or a managed entity reference as the destination. Initially, sample an entity's evaluated pivot when each route is requested. Continuous pursuit can be a later extension.
- Resolve the endpoints to navigable support within a bounded search distance. Return the original and resolved positions so authors can tell whether a destination snapped elsewhere. Prefer the nearest eligible surface and use stable tie-breaking. Report an unreachable destination when there is no route.
- Move the group in world meters at the configured speed, following support height and preserving the group's upright orientation. Offer optional yaw along the route. Keep the movement frame at the agent's ground contact point with a configurable offset to the group pivot.
- Give navigation exclusive control of group position while bound. Reject competing position animations, position controls, and reactive motions on the same group. For the first version, require a root group so parent movement cannot change the route frame.
- Check upcoming movement against current blockers. Stop on the last valid pose and report `blocked` if a movable obstacle obstructs the baked route. Leave automatic detours and periodic replanning for a later iteration.
- Expose `idle`, `planning`, `moving`, `arrived`, `blocked`, and `unreachable` states, with specific reasons for failures such as an unavailable or stale map. Provide saved trigger sources for `arrived`, `blocked`, and `unreachable`. Emit each transition once per movement request. A trigger can play an arrival animation, wait and retry, or choose a different destination.
- Keep progress and runtime destinations local to the viewer. A fresh load starts from the authored group pose and startup destination. Reconnecting the same viewer preserves its progress where possible.

### Decisions for the first implementation

- Default `snapDistance` to one map resolution. Use a nonnegative world-space distance. Reject points outside the bounds. Resolve each endpoint independently by 3D distance, breaking ties by world X, Z, then Y. Validate the connector and never snap through a solid or across a gap. Do not choose a more distant deck just because it is reachable. Keep a valid starting pose continuous with the route.
- Use the shortest validated 3D path with stable ties. The pivot offset is the vector from ground contact to the group pivot in yaw-local axes, measured in world meters. With `faceRoute`, turn local −Z toward horizontal travel and keep the last heading on vertical segments. Require an upright root with one binding. Reserve its position and yaw for the binding lifetime, including while stopped. Reject root transform drivers and reparenting in either edit order. Child animations remain available.
- Advance once per frame before spatial tests using the same 0.1 second cap as [frame updates](API.md#frame-updates). Arrive when remaining route length is within the arrival radius. Never skip a wall by using straight-line proximity. Hold the resulting pose.
- A new request supersedes the prior request. Stop cancels planning or movement and returns to `idle`. Neither cancellation emits a terminal event. A moving obstruction yields `blocked`. Planning failures yield `unreachable` with a reason. Invalidation during planning or travel yields `blocked` with `mapStale` or `mapReplaced`. A request against a stale map fails explicitly before acceptance. If startup cannot begin, report the reason in inspection and remain idle.
- Reject removal of a referenced binding, group or destination until its dependents are edited or removed. Include references from both conditional branches. Preserve surviving requests on reconnect. Replacement resets the binding to its authored startup state and reports the reset.

### Events and inspection

Example `trigger.create` source for the end of a trip.

```json
{ "type": "navigation", "navigation": "navigation-rover", "event": "arrived" }
```

Allow `arrived`, `blocked` and `unreachable`. Queue each terminal transition once per request. Dispatch in binding creation order after timers and before update triggers, then in saved trigger order for each binding. A handler's new request starts no earlier than the next movement phase. Include request ID, event, position and optional reason in `trigger.inspect.last.match`.

Use `navigation.inspect` with `{id}` for runtime state, request ID, map generation, sampled destination, resolved endpoints, foot and pivot positions, traveled and remaining meters, last terminal event, blocker ID and failure or reset reason when applicable. Request `includeWaypoints:true` for route detail. Return `DISCONNECTED` without a viewer. Keep overlays and runtime observations out of saved scenes.

## Authoring tools and later extensions

Start with a debug overlay for the planned route, snapped endpoints, reachable regions, and clearance failures. This makes it possible to distinguish a destination outside the map from a doorway that is too narrow. Later extensions could add areas with different traversal costs, bounded replanning for moving targets, and explicit links for doors, elevators, or other transitions the static bake cannot infer. Shared routing and agent avoidance can follow once single-agent behavior is profiled.

## Architectural review

- **Offline operation and portability.** Routing, movement, and navigation triggers run in the viewer with the baked map after disconnect. The scene and its map data transfer together without relying on local file paths.
- **Declarative authoring.** Maps, profiles, destinations, and triggers use validated public operations and saved data. Generic group navigation requires no scene-specific runtime code.
- **Inspection and lifecycle.** Keep saved map and binding summaries separate from viewer-local route and movement diagnostics. Expose dependencies so deleted group, map, and destination references can be rejected or cleaned up consistently.
- **Determinism and integrity.** Use stable ordering for equally good routes. Validate map bounds, resolution, agent profile, speed, and references. Save a bake or binding replacement atomically.
- **Target performance.** Measure bake duration and map size separately from viewer route latency, memory, frame-time spikes, and missed frames. On Quest, test a single agent, concurrent route requests, layered terrain, and runtime blocking. These measurements remain outstanding.

See the existing [walking surfaces](API.md#walkable-surfaces), [moving player](API.md#moving-the-player), and [architectural review checklist](CONSTITUTION.md#architectural-review-checklist).
