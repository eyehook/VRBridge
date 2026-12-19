# Entity interfaces

An interface defines an action that different kinds of entities can perform with the same inputs and observable result. A provider is the part of the viewer responsible for carrying it out. The first interface is `Teleportable`. See the [public API](api/triggers.md#teleporting-entities) for requests and provider behavior.

## Contract and registration

1. Define an explicit action name and a closed parameter schema in [behavior-schema.js](client/behavior-schema.js). Register discovery in [api-schema.js](client/api-schema.js). Both are exposed through `api.describe`. There is no open-ended method invocation.
2. Define the capability in [capabilities.js](client/capabilities.js) as a pure function of the entity ID, hierarchy, authored tracks and behavior definitions. It returns one provider or an unsupported result with a reason. Inspect only inputs needed for the capability. Do not depend on registration order, elapsed time or viewer connectivity.
3. Use the same function for saved discovery, validation of actions and viewer dispatch. A viewer resolves against its local definitions, including live copies. The server checks compatible ownership again when edits affect saved triggers. Changing to another compatible provider changes future dispatch. An incompatible edit must fail atomically.
4. Implement each provider inside the subsystem that owns the state. Dispatch explicitly in [scene.js](client/scene.js). Each provider checks live prerequisites before moving. A provider failure must never fall back to another implementation.
5. Test identical public inputs across providers, ordered results, rejection, persistence and offline operation. Before adding an interface, define what happens with multiple candidate providers. Require an explicit component target if an entity alone cannot identify one.

Scenes store only declarative actions and references. They contain no functions, provider selections or capability lists. Existing scenes need no migration. New actions require a viewer that implements them. A loaded scene can continue dispatching them without the bridge. Temporary results never change the saved startup state.

## Teleportable

The common result is immediate placement of a world-space pivot, preserving orientation, scale and hierarchy. Subsequent actions can observe the placement. The action gives no guarantee that later motion, simulation or parent movement will leave it there. It does not sweep for collisions.

The resolver rejects a position track, motion, a pressable, a fixed body or an ancestor that must remain stationary for a fixed or dynamic body. Dynamic physics and navigation are exclusive providers. A kinematic body follows the evaluated pose at its normal physics step. When no exclusive owner is present, the standard entity provider uses the existing temporary position override.

The navigation provider checks the surface before dropping a route. It converts the pivot to a foot point, preserves yaw and resubmits active movement from that point. Route completion is asynchronous. An idle agent stays idle. The physics provider converts the pivot to the rigid body's geometry origin, clears forces and velocities and synchronizes colliders and interpolation. Component-specific actions retain their own contracts.

## Cost and verification

Resolution runs on discovery, validation and invocation. It adds no per-frame scan. An invocation can scan tracks, relevant behavior definitions and the ancestors of non-kinematic bodies. Consider indexing only if measured workloads justify it.

On December 18, 2026, an Apple M2 Mac running Node 24.24.0 measured 0.320 ms median and 0.612 ms p95 per batch of 12 actions targeting ten moving Recast agents, a dynamic body and an ordinary group. The test warmed up ten batches and timed 100 more with four untimed ticks between batches. Timings cover in-process server validation and viewer execution, excluding HTTP, later route planning and rendering.

Run `node --test --test-name-pattern='mixed teleport' test/recast.test.js` to repeat. On Quest 3, measure frame times, missed frames and input latency during simultaneous teleports and subsequent replanning. Hardware qualification remains open.
