# VRBridge handoff

Last updated December 11, 2026. Branch `main`. Version `0.2.22`.

Admin B now opens an upright settings panel with VR and Console tabs. The VR tab applies a 0–2 m seated height adjustment to the shared XR rig in 0.05 m steps. The modal uses a local Tactile source copy. Edits update a draft until the panel closes, which applies and saves the settings together. Console uses the existing transcript poller, which continues while the modal is closed.

Deleting a scene dependency removes affected trigger actions and removes triggers that lose their source or final action. The same cleanup runs when loading an older scene. The loopback verification confirmed that the connected viewer receives the cleanup and that surviving actions work after deletion and restart.

VRBridge saves detection volumes and trigger definitions in the scene manifest. Each trigger owns an ordered list of typed actions. The viewer evaluates controller, spatial, and manual triggers locally and applies temporary visibility, animation, particle, and trigger changes. Reloading restores authored state. The live API exposes discovery, inspection, rearming, and manual action execution.

Spatial triggers test explicit pairs of evaluated points or local boxes against sphere, box, or negative-Z cone volumes. Volumes use existing entity pivots or tracked references as anchors. Use an empty group when a volume needs its own transform, parenting, or animation.

Default routes controller events to scene bindings. Entering Admin or losing a controller releases outstanding Default-mode presses. Admin settings pause locomotion and spatial marking. Returning to Default closes settings, requires a fresh press, and preserves confirmed marks.

## Verification

- All 38 tests passed with `node --test`. Settings tests covered local storage validation, all 41 slider values during one simulated XR drag with the rig held steady, applying and saving on panel close, discarding pending edits, controller and player frames, parented objects, Console updates, and asset serving. The loopback test covers trigger cleanup in the viewer, cascading removal, preservation of surviving actions, and stale definitions on restart.
- Headless Chrome passed the desktop settings toggle, tab selection, dragging to 2.00 m, saving only when the panel closes, persistence after reload, and transcript polling while closed.
- In the live Quest scene, the user confirmed that both trigger-held hand flames worked with full velocity inheritance, that the cube smoke switched on and off at the five-meter boundary, and that Admin marking and the return to Default worked. For Admin Settings, the user also confirmed the seated height offset and live Console updates on Quest. The live scene is stored locally and is outside the Git commit.
- Git whitespace checks passed.

## Remaining work

- On Quest, exercise an automatic door and parented vision cone. Verify Admin entry while a press action is active and measure frame time with a small number of enabled trigger pairs amid many unrelated scene objects.
- On Quest, verify disable and re-enable with a dissipating plume, then test the fountain, animated smoke, and rotating sprinkler. Measure frame time, draw calls, buffer uploads, and memory stability while varying particle size, blending, and overlapping emitter count.
- Exercise the elevator and compare parent-space and world-space paths on Quest. Measure headset frame performance for representative animated scenes.
- Exercise nested groups, grouped instance collections, and large animated collections on Quest.
- Check saved animation behavior across a bridge server restart on Quest.
- Expose headset rendering diagnostics, measure representative instance counts and mesh complexity, and exercise textured instances and geometry replacement on Quest.
- On Quest, verify the Admin B toggle, tab ray targets, Console readability, and a full slider drag while seated. Confirm the height applies only after closing the panel. Check reported poses, a controller-parented object, marking, locomotion, recentering, browser restart, and USB reattachment.
