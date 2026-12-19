# Assemblies and spawning

[API overview](../API.md) · [Assembly templates](#assembly-templates) · [Capturing behaving assemblies](#capturing-behaving-assemblies) · [Viewer-local spawning and retirement](#viewer-local-spawning-and-retirement) · [Reconnect and runtime diagnostics](#reconnect-and-runtime-diagnostics)

## Assembly templates

Use `assembly.create` to save a hierarchy with template-local node keys. Start with one root group. Each remaining node names an earlier group with `parent` and uses local coordinates. Nodes support groups and built-in primitives with inline untextured materials. Optional `clips` presets use the shared clip schema with node keys in `targetId`. The server validates nodes and presets before saving the template.

```json
{
  "operation": "assembly.create",
  "params": {
    "name": "Hinged arm",
    "nodes": [
      {"key": "root", "type": "group"},
      {"key": "hinge", "type": "group", "parent": "root", "position": [0, 1.3, 0]},
      {"key": "bar", "type": "box", "parent": "hinge", "position": [0, -0.2, 0],
       "geometry": {"width": 0.1, "height": 0.4, "depth": 0.1}}
    ],
    "clips": [
      {"key": "swing", "clip": {"times": [0, 1, 2], "channels": [
        {"targetId": "hinge", "property": "rotation", "axis": [0, 0, 1], "values": [0, 1, 0]}
      ]}}
    ]
  }
}
```

Pass its ID to `assembly.instantiate` with a unique root `label`. Optional `position`, `rotation`, and uniform `scale` override the root transform. Optional `paint` entries each name a primitive `key` and a partial `material` to override. Select one preset with `clip`. The result contains the created root ID, a `nodes` map from template keys to created IDs, and the optional `clipId`.

Preset routes use world coordinates. To reuse a routed preset elsewhere, supply a `route` override with the new `path` and `motion`, and optionally `orientation`. The route still binds to the same template node. Instantiation is atomic and creates independently editable scene objects and tracks. Editing or deleting a created instance does not change the template or other instances.

`assembly.list` summarizes the saved template library and its preset keys. Use `assembly.get` for nodes and presets. `assembly.delete` removes the template while leaving created instances intact. `scene.clear` removes the template library. Template creation and instantiation accept batch aliases for their returned IDs. The [articulated humanoid example](../examples/articulated-humanoid/scene-data/scene.json) uses one template and three reusable clip assets bound to independent instances.

## Capturing behaving assemblies

Use `assembly.capture` to save a group's authored startup values, even while a viewer is playing. This batch adds another target to the [shooting gallery](../examples/shooting-gallery.json). The [regenerating target example](../examples/assembly-capture.json) also works in an empty scene.

```json
{
  "operation": "scene.applyBatch",
  "params": {
    "operations": [
      {"operation":"assembly.capture","as":"target","params":{"name":"Gallery target","group":"Left gallery target"}},
      {"operation":"assembly.instantiate","params":{"id":{"$ref":"target"},"label":"Third target","position":[3,0,-5]}}
    ]
  }
}
```

- Supply a unique `name` and a saved `group` ID or label. The library holds 64 templates with up to 128 nodes each. Capture includes nested groups, built-in primitives and individual uploaded meshes. It freezes resolved material settings and shares the underlying mesh and texture assets. A nested root keeps its authored world pivot and transform. Detach tracked parents first.
- Capture includes group state, volumes anchored to or owned by the subtree, motion, pressables and tracks targeting its nodes. Include every member of a synchronized clip or follower set. Lights, emitters, instance collections, control bindings, navigation agents and temporary timer names are unsupported. Remove these components or select a smaller supported subtree.
- Triggers with local sources follow their bindings. Manual, timer and update triggers also qualify through local action or condition references. Include additional triggers or standalone saved timers by passing ID arrays in `triggers` and `timers`. Selected triggers bring along saved timers they reference and those timers' expiration triggers, recursively. Inspect the selection before copying a timer shared with other groups. Each collection keeps its saved order. The gallery's general controller triggers stay scene-wide.
- `assembly.get` returns the full definition. In captures, `self` names the local root group that owns all captured behaviors. Explicit state and volume owners can still name nested groups. Use the local IDs in `nodes`, `animations` and `behaviors` to follow links. Unscoped state always means scene state. Persistent instances resolve local references to ordinary saved IDs. The `self` target of `spawn.despawn` addresses the live copy.
- `assembly.instantiate` requires the template ID and a unique root label. Optional world pivot `position`, unit quaternion `rotation` and positive uniform `scale` replace the root values. Child transforms remain local. World paths and world-space actions retain their original coordinates. Captures restore all tracks with fresh playback and accept no preset, route or paint overrides. The result includes the root `id`, the `nodes` mapping and an `ids` mapping including tracks, synchronization groups and behaviors. State starts from authored values with fresh generations. Live damage, timer countdowns and playback positions stay with the source.
- `assembly.list` reports revision, node and track counts, preset keys, typed state fields by local owner and behavior counts. Call `assembly.dependencies` with `{"id":"<template ID>"}` for shared assets and external bindings, including owner-qualified state. Keep the entire `scene-data/` directory together when moving a scene. Paths live in the manifest. Include the scene’s clips, meshes, textures and sounds directories. Restore missing assets before loading. Replace or delete dependent templates before removing their required bindings.
- `assembly.replace` takes an existing `id` and either capture parameters or declarative `nodes` and optional `clips`. Omit `name` to keep it. Revisions start at 1, including for legacy templates. Each successful replacement advances the revision by one. Previous instances remain independent. Failed validation or persistence leaves the old definition intact. Use `scene.validateBatch` and `scene.applyBatch` for atomic preview and application.

## Viewer-local spawning and retirement

Use the [offline wave example](../examples/spawn-waves.json) in an empty scene. It captures a box with a three-second lifetime, removes the source and starts a four-second repeating wave. After loading, the viewer runs each wave locally. The server saves the template, budgets and wave trigger. Live copies never appear in the saved hierarchy.

Use `assembly.spawn` in a trigger or in `action.execute`. Substitute an ID from `assembly.list`.

```json
{"operation":"action.execute","params":{"actions":[{"type":"assembly.spawn","target":"<assembly ID>","position":[2,0,-5],"rotation":[0,0,0,1],"scale":1}]}}
```

- The required position is the world pivot. It accepts the same position expressions as `entity.setPosition`, including contact positions in eligible triggers. Rotation defaults to the identity unit quaternion and uniform scale defaults to 1. Scale must be positive and within `api.capacity`'s `maxScale`. These settings replace the root transform. World paths keep their authored coordinates. Declarative templates spawn their hierarchy without a clip preset. Capture a bound group for playback. State always starts at authored values.
- Each success adds an entry to `result.spawns` with the viewer-local `id`, zero-based action `index` and optional nested `path`. Trigger results appear in `trigger.inspect.last`. Check `result.error` even on success. The first failing action stops the list. Earlier successes remain, with `completed` and `remaining` counting top-level actions. Capacity failures use `SPAWN_CAPACITY`. Missing preloaded assets or failed setup produce `SPAWN_INITIALIZATION_FAILED` and release the failed copy's resources.
- Copies have independent group state, playback, volumes, saved timers, cooldowns, one-shot flags and threshold baselines. Explicit external references and scene state remain shared. Autonomous triggers start on the next advancing frame. Events already sampled keep their original targets. Within each phase, saved definitions precede copies in creation order, then local definition order. Timer deadlines still take precedence. A zero-delay timer cannot recursively start another generation in the same frame.
- Put `{"type":"spawn.despawn","target":{"ref":"self"}}` in a trigger before capture. When a spawned trigger executes this action, the viewer immediately removes the whole copy, stops its action list and discards queued work for its IDs. A saved source or persistent instance has no spawn context and returns `SPAWN_CONTEXT_REQUIRED` if it reaches this action. Remove source-only cleanup triggers after capture as in the example. For completion-based retirement, use a finite `loop:"once"` track and start it with `animation.play`. A cleanup timer can provide a fallback.
- For manual removal use `{"operation":"action.execute","params":{"actions":[{"type":"spawn.despawn","target":{"ref":"spawn","id":"spawn-1"}}]}}`. Explicit spawn IDs are only valid for immediate retirement. Retired IDs never return to service in that viewer. A stale ID reports `SPAWN_NOT_FOUND`.
- `spawn.list` accepts optional `assemblyId`, `limit` (1–32, default 16) and `after` (the previous page's `next`). Each item reports ID, assembly ID, revision, live lifecycle and resolved placement at creation. `spawn.inspect` takes `{"id":"spawn-1","components":true}` and adds owned state values with runtime owner IDs. Omit `components` to skip the local-key to runtime-ID mapping. Use mapped IDs with diagnostics such as `volume.inspect`, `timer.inspect` and `trigger.inspect`. Use `scene.dependencies` with `kind:"assembly"` to find saved trigger links.
- `spawn.getLimits` reads the saved budgets. `spawn.setLimits` replaces all three, including in atomic batches. Defaults are `{"live":32,"perFrame":4,"perAssembly":16}`. Each is a positive integer with respective maxima 32, 4 and 31. The per-assembly cap applies separately to each assembly across revisions. A copy may contain up to 512 nodes, tracks, state fields and behavior records combined. Each live copy retains its own revision data until retirement. Defeated copies count until removed. Retirement frees a live slot immediately. Only an advancing frame renews the creation budget.

### Reconnect and runtime diagnostics

The viewer keeps live IDs, original revisions, timers, state and playback on compatible edits and same-session reconnects. Replacing an assembly affects subsequent creations. Removing it prevents new creations. Existing copies keep their mesh, texture and decoded audio resources until the last user releases them. Lower budgets stop new admissions while over budget. A missing external binding or a redeclared external state key retires the affected copy with reason `dependencyChanged`. A scene clear, including one missed while offline, or a fresh session resets copies and counters. A new browser starts at the saved startup state.

Send `{"operation":"spawn.stats","params":{}}` for a viewer observation with `source:"runtime"`. A disconnected viewer returns `DISCONNECTED`. Use `assembly.list` and `spawn.getLimits` for saved definitions and budgets.

- `active`, `peak`, `created`, `retired` and `failed` count live copies, high-water mark, successful creations, retirements and failed viewer creation attempts. Server validation failures never reach the viewer.
- `hits` counts qualified controller trigger matches before guards, attributed to the hit copy when possible. `crossings` counts matching spawned threshold transitions. `discarded` counts stale dispatches and invalidated due spawn timers. `errors` counts failed spawned trigger action batches. A failed nested creation can increment both `failed` and `errors`. Each live `spawn.inspect` includes these four counters in `metrics` and the most recent `lastError` when present.
- `history` contains the latest 64 events in order, including hit volume and position, threshold key, direction and value, execution errors, creation failures and retirements. Retirement reasons are `explicit`, `self` and `dependencyChanged`. The latter includes the affected dependency. Retired IDs remain unavailable for inspection.
- `registrations` counts all viewer nodes, animations, triggers, volumes and timers including saved ones. Compare with an empty wave. `createMs` and `retireMs` hold the last 64 successful individual creation and direct retirement CPU durations in milliseconds, oldest first. These include registration updates and exclude batched dependency cleanup, rendering and transport. Browser clock precision applies. See the [endurance workload and measurements](../benchmarks/spawning.md).
