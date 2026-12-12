# VRBridge handoff

Last updated December 12, 2026. Branch `main`. Version `0.2.35`.

This push includes reusable paths and synchronized followers, VRBM vertex colors and material color tracks, dry-run scene validation, and the 15-second profiler with an Admin Debug tab. The API and desktop instructions cover the new workflows.

`scene.validateBatch` dry-runs up to 64 ordered authoring operations with the existing scene rules. Aliases can reference earlier successful creates. The operation reports indexed results and leaves scene state, files, and viewer publication untouched. Live execution uses the existing individual operations.

Material color tracks accept absolute hex keyframes and use the existing animation clock and controls. Signal lenses can switch instantly with step easing or fade in linear RGB. The viewer evaluates the color alongside transforms and restores the authored material color when the track is removed. Collections animate one shared material color.

VRBM accepts optional linear RGB vertex colors. Standalone meshes, explicit instances, and scatter use the same colored geometry with one material. White material color preserves the palette. The mesh catalog reports color availability for new and previously saved uploads.

Named world-space paths save once and support Mac-side distance queries even with the viewer disconnected. Independent tracks can reference them. Synchronized follower sets share a motion profile and playback controls, with signed distance offsets and per-follower orientation. The viewer shares path geometry across tracks. Closed paths wrap offsets through the seam.

Terrain accepts one gzip-compressed 16-bit height grid and a manifest. The browser builds stitched LOD meshes, follows the sampled surface during thumbstick movement, and uses the same surface for spatial marking. The server answers height queries from the saved selection, even with the viewer disconnected, and caches the selected grid after the first in-bounds query. The saved floor appearance also styles terrain. Scatter recipes can reference a terrain asset and origin to fit instance heights on the server. The fit is reproduced on restart. Scatter accepts a radius for a circular footprint or width and depth for a rectangular footprint.

The flat floor accepts a saved color, a world-aligned repeating texture from the existing asset store, or null for the default grid. It remains at world Y = 0 and survives `scene.clear`. The sky saves either a horizon-to-overhead gradient or a static 2:1 panorama with optional yaw. Null restores the default solid background.

Admin B opens an upright settings panel with VR, Debug, and Console tabs. Debug and `diagnostics.profile` report a rolling 15 seconds of scene frame intervals, CPU callback times, renderer counts, managed instances, and estimated missed frames when XR refresh rate is available. All settings tabs freeze the sample. Debug Reset clears it and collection resumes when settings close. The VR tab applies a 0–2 m seated height adjustment to the shared XR rig in 0.05 m steps. The modal uses a local Tactile source copy. Edits update a draft until the panel closes, which applies and saves the settings together. Console uses the existing transcript poller, which continues while the modal is closed.

Deleting a scene dependency removes affected trigger actions and removes triggers that lose their source or final action. The same cleanup runs when loading an older scene. The loopback verification confirmed that the connected viewer receives the cleanup and that surviving actions work after deletion and restart.

VRBridge saves detection volumes and trigger definitions in the scene manifest. Each trigger owns an ordered list of typed actions. The viewer evaluates controller, spatial, and manual triggers locally and applies temporary visibility, animation, particle, and trigger changes. Reloading restores authored state. The live API exposes discovery, inspection, rearming, and manual action execution.

Spatial triggers test explicit pairs of evaluated points or local boxes against sphere, box, or negative-Z cone volumes. Volumes use existing entity pivots or tracked references as anchors. Use an empty group when a volume needs its own transform, parenting, or animation.

Default routes controller events to scene bindings. Entering Admin or losing a controller releases outstanding Default-mode presses. Admin settings pause locomotion and spatial marking. Returning to Default closes settings, requires a fresh press, and preserves confirmed marks.

## Verification

- All 49 tests passed with `node --test`. Profiling tests cover 15-second retention, XR timing, pause and reset without a false frame gap, the Debug button through controller ray input, and the loopback profile query. The dry-run test checks alias resolution, missing assets, hierarchy and animation conflicts, continued validation after failure, and isolation from the scene manifest, viewer, and live ID counter. The color track test checks step boundaries, linear RGB, coexistence with three transform tracks after restart, and restoration of authored color when the track is removed. The vertex color test checks invalid RGB values, older catalog metadata, restart and download, shared standalone and instanced geometry, and live replacement between colored and uncolored meshes. The loopback tests also verify three synchronized followers at a bend, a station dwell, and the closed seam, coordinated viewer actions and playback, independent path reuse, and persistence over a bridge restart. The loopback test verifies concurrent offline terrain height queries after restart, origin changes, and terrain reset. Terrain scatter checks cover world-space elevation fitting with yaw and scale, persistence, refitting after a move, and return to flat scatter. Circular checks cover radius validation, terrain fitting, instance counts, and restart persistence. Floor checks covered live changes, world-aligned tiling across recentering, texture validation and isolation, grid reset, and restart persistence. Sky checks covered live updates, panorama validation, restart persistence, and reset. Settings tests covered local storage validation, all 41 slider values during one simulated XR drag with the rig held steady, applying and saving on panel close, discarding pending edits, controller and player frames, parented objects, Console updates, and asset serving. The loopback test covers trigger cleanup in the viewer, cascading removal, preservation of surviving actions, and stale definitions on restart.
- Headless Chrome loaded and rendered the complete 5,324 × 3,916 Snow Mountain base heightmap, verified a height query against the source grid, and reset to the flat floor. It also verified the sky gradient, panorama rendering and rotation, floor rendering, and reset. It also passed the desktop settings toggle, tab selection, dragging to 2.00 m, saving only when the panel closes, persistence after reload, and transcript polling while closed.
- On Quest, the user confirmed that a circular grass patch with a 10 m radius and 3,142 terrain-fitted tufts worked in the live scene.
- On Quest, the user confirmed that spatial marking hits the hillside and thumbstick movement stops at the terrain edge. The pine grove and grass patch fit the terrain, and the hills, sky, and vegetation returned after stopping and restarting the bridge and reloading the viewer. These scene assets are stored locally in Git-ignored scene data.
- In the live Quest scene, the user confirmed that both trigger-held hand flames worked with full velocity inheritance, that the cube smoke switched on and off at the five-meter boundary, and that Admin marking and the return to Default worked. For Admin Settings, the user also confirmed the seated height offset and live Console updates on Quest. The live scene is stored locally and is outside the Git commit.
- Git whitespace checks passed.

## Remaining work

- On Quest, compare a single vertex-colored fir collection with the original trunk, needle, and snow collections from the same view. Check appearance and record draw counts and frame timings.

- On Quest, run a lead vehicle and two followers around a closed circuit with a station dwell. Check orientation and spacing across the seam and observe frame timing.

- On Quest, check panorama seams and sharpness and floor texture appearance while walking across recenter boundaries. Measure frame timing across terrain LOD transitions and check the seated offset while walking uphill and downhill on Quest.

- On Quest, exercise an automatic door and parented vision cone. Verify Admin entry while a press action is active and measure frame time with a small number of enabled trigger pairs amid many unrelated scene objects.
- On Quest, verify disable and re-enable with a dissipating plume, then test the fountain, animated smoke, and rotating sprinkler. Measure frame time, draw calls, buffer uploads, and memory stability while varying particle size, blending, and overlapping emitter count.
- Exercise the elevator and compare parent-space and world-space paths on Quest. Measure headset frame performance for representative animated scenes.
- Exercise nested groups, grouped instance collections, and large animated collections on Quest.
- Check saved animation behavior across a bridge server restart on Quest.
- On Quest, compare 15-second profiler samples from the same viewpoint. Check reported refresh rate, frozen Debug values, reset, and resume. Measure representative instance counts and mesh complexity, and exercise textured instances and geometry replacement.
- On Quest, verify the Admin B toggle, tab ray targets, Console readability, and a full slider drag while seated. Confirm the height applies only after closing the panel. Check reported poses, a controller-parented object, marking, locomotion, recentering, browser restart, and USB reattachment.
