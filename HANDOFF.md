# VRBridge handoff

Last updated December 11, 2026. Branch `main`. Version `0.2.17`.

Particle emitters are managed scene entities with common parenting, orientation inheritance, transform and path animation, and manifest format 5 persistence. Births reuse a fixed-size buffer. The shader evaluates expiration, motion, and lifetime appearance. World births capture the evaluated emitter transform and can inherit the velocity of the actual spawn point. Local particles follow the current emitter transform. Burst operations are deferred.

Enabled emitters start unpaused and can prewarm. Enablement controls births independently of simulation playback. Runtime particle populations and pause state are omitted from saves. Ordinary animation startup is unchanged. Repeat and ping-pong tracks start playing at zero, and one-shot tracks load paused at zero. See [particle emitters](API.md#particle-emitters) for API examples, limits, and statistics.

## Verification

- All 32 tests passed with `node --test`, including particle capacity and recycling, pause and enablement, tangential velocity, tracking reacquisition, resource disposal, live transport, and persistence.
- A headless Chrome WebGL pixel check verified hard and soft points, shader compilation, and expiration.
- In the live Quest session, the user confirmed player-following snowfall with world-space flakes, controller-aimed sparks with full velocity inheritance, a local-space aura, and pause and resume on both sparklers. The user reported that one soft smoke plume looked good without a noticeable performance penalty. The viewer reported a point-size range of 1–1,023 pixels.
- Git whitespace checks passed.

## Remaining work

- On Quest, verify disable and re-enable with a dissipating plume, then test the fountain, animated smoke, and rotating sprinkler. Measure frame time, draw calls, buffer uploads, and memory stability while varying particle size, blending, and overlapping emitter count.
- Exercise the elevator and compare parent-space and world-space paths on Quest. Measure headset frame performance for representative animated scenes.
- Exercise nested groups, grouped instance collections, and large animated collections on Quest.
- Check saved animation behavior across a bridge server restart on Quest.
- Expose headset rendering diagnostics, measure representative instance counts and mesh complexity, and exercise textured instances and geometry replacement on Quest.
- Finish Quest regression checks for the transcript toggle, spatial mark grid and cancellation, controller tracking, recentering, device-relative placement, and USB reattachment.
- Height-offset maps remain deferred.
