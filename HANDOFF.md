# VRBridge handoff

Last updated December 11, 2026. Branch `main`. Version `0.2.19`.

VRBridge saves detection volumes and trigger definitions in the scene manifest. Each trigger owns an ordered list of typed actions. The viewer evaluates controller, spatial, and manual triggers locally and applies temporary visibility, animation, particle, and trigger changes. Reloading restores authored state. The live API exposes discovery, inspection, rearming, and manual action execution.

Spatial triggers test explicit pairs of evaluated points or local boxes against sphere, box, or negative-Z cone volumes. Volumes use existing entity pivots or tracked references as anchors. Use an empty group when a volume needs its own transform, parenting, or animation.

Default routes controller events to scene bindings. Entering Admin or losing a controller releases outstanding Default-mode presses. Admin retains spatial marking and the transcript. Returning to Default requires a fresh press and preserves confirmed marks.

## Verification

- All 36 tests passed with `node --test`, including oriented-box and cone overlap, spatial initialization and tracking recovery, synthetic controller release, trigger persistence on restart, and browser-only action effects.
- In the live Quest scene, the user confirmed that both trigger-held hand flames worked with full velocity inheritance, that the cube smoke switched on and off at the five-meter boundary, and that Admin marking and the return to Default worked. The live scene is stored locally and is outside the Git commit.
- Git whitespace checks passed.

## Remaining work

- On Quest, exercise an automatic door and parented vision cone. Verify Admin entry while a press action is active and measure frame time with a small number of enabled trigger pairs amid many unrelated scene objects.
- On Quest, verify disable and re-enable with a dissipating plume, then test the fountain, animated smoke, and rotating sprinkler. Measure frame time, draw calls, buffer uploads, and memory stability while varying particle size, blending, and overlapping emitter count.
- Exercise the elevator and compare parent-space and world-space paths on Quest. Measure headset frame performance for representative animated scenes.
- Exercise nested groups, grouped instance collections, and large animated collections on Quest.
- Check saved animation behavior across a bridge server restart on Quest.
- Expose headset rendering diagnostics, measure representative instance counts and mesh complexity, and exercise textured instances and geometry replacement on Quest.
- Finish Quest regression checks for the transcript toggle, mark cancellation, controller tracking, recentering, and USB reattachment.
- Height-offset maps remain deferred.
