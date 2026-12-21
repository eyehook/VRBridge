# VRBridge

VRBridge lets Codex discover and execute operations in a running browser application over local HTTP and WebSocket. The included Three.js application is a WebXR sandbox with managed primitives, a reference grid, lighting, and an optional Codex transcript panel.

Use [persistent shadow maps](api/shadows.md) to bake a fixed directional light or import a depth map. Use `shadow.validateBake` to check coverage, `shadow.visualize` to preview in Admin, and `shadow.bakeAll` to update multiple directional lights. Moving receivers can cross the stored shadows without another depth pass. See the [desktop comparison](benchmarks/baked-shadows.md).

## Start on Quest 3

Install Node.js 22 or newer and run `npm ci` once. The launcher can also use the Node runtime bundled with ChatGPT on macOS.

Enable Quest Developer Mode, install Meta Quest Developer Hub or Android Platform Tools on the Mac, and connect the headset with a USB data cable. Unlock the Quest and approve USB debugging. Run `./start.sh` or double-click `Start-VR.command`. Open the printed localhost URL in Quest Browser and choose **Enter VR**. ADB reverse forwards the port over USB, and browsers recognize localhost as a secure context for WebXR.

Use the left thumbstick for headset-relative walking at up to 5 m/s. Use the right thumbstick horizontally for smooth turning at up to 90°/s. The default floor grid marks one-meter squares. You can hide it, use a solid color, or add a repeating texture with the [floor appearance API](api/environment.md#flat-floor-appearance). The [sky appearance API](api/environment.md#sky-appearance) sets the horizon and overhead colors or an uploaded 360° panorama.

Each VR session starts in **Default**, with right **A** and **B** available for scene bindings. Ask Codex “Switch to Admin mode” to use the built-in controller tools or “Switch to Default mode” to return. Returning to Default closes settings and cancels any unfinished mark, preserving the last confirmed mark.

### Admin Settings

In **Admin**, press right **B** to open or close settings. Aim with the right controller and use the trigger to select **VR**, **Debug**, or **Console**. The panel pauses locomotion and spatial marking while open. It opens upright in front of you.

**Debug** shows the last 15 seconds of scene profiling and pauses collection while settings are open. Select **Reset**, then close settings to start a fresh sample. The connected viewer also exposes these values through `diagnostics.profile`.

**VR** opens first. Drag **Height offset** from 0.00 to 2.00 m in 0.05 m steps. The offset raises the entire tracked player frame. For example, a 1.20 m tracked headset height plus 0.50 m gives a 1.70 m world-space headset height. The slider shows the pending value while you edit. Closing settings with **B** or by returning to Default applies the change and saves it in browser storage for this VRBridge origin. Leaving the browser page or ending the XR session discards any pending changes. Scene operations leave the preference intact.

**Console** shows the latest transcript. The viewer continues fetching updates while settings are closed or another tab is selected. The last tab selection lasts for the current page session.

### Spatial Mark Mode

1. In **Admin**, press **A** on the right controller. Aim its pointer at the floor or active terrain to position the red wireframe cube.
2. Press the right trigger to lock X and Z. Aim along the vertical guide to adjust height, then release and press the trigger again to confirm. The cube turns green and the pointer and guide disappear.
3. Hold the right grip in either phase to snap the adjustable coordinates to the world-aligned 0.25 m grid. Release it to resume continuous placement. Press **A** during either phase to cancel and restore the previous green mark.

Ask Codex “Where is the mark?” to call `player.getMarkedPosition` with no parameters. It returns `{available, position}`, with a world-space `[x,y,z]` in meters or `null` before the first confirmation. A replacement preview leaves the previous mark available to Codex.

For “Create a red sphere at the mark,” “Move the blue box to the mark,” or “Create a cube half a meter above the mark,” Codex can pass `{"ref":"markedPosition","offset":[0,0,0]}` as the `scene.create` or `scene.update` position. Use `[0,0.5,0]` for half a meter above. Offsets use world axes and resolve once, so later marks leave placed objects in place. “Create a cylinder extending from the ground to the mark” also needs the mark's height to calculate the cylinder dimensions and center.

For a Mac-only preview, run `./start.sh --desktop` and open the printed URL in a browser. Positions and scene operations work in the desktop view. Press the **B** key to toggle the desktop settings preview, which opens on Console. Use the mouse to select tabs and adjust the slider. Tracked poses and device-relative placement require an immersive session.

Reload the page to pick up browser file changes. Restart the bridge after changing server code or `VERSION`, then reload the viewer. The server rejects viewers whose page version differs from the running bridge. The bridge defaults to port 8080. Use `PORT=8090 ./start.sh` to select another port, and Ctrl+C to stop. For HTTPS and WSS, set `VRBRIDGE_TLS_CERT` and `VRBRIDGE_TLS_KEY` to PEM files for a localhost certificate trusted by both devices before launching.

## Heightmap terrain

Upload and select a [heightmap](api/environment.md#heightmap-terrain) to replace the flat floor. The viewer uses the saved floor color or texture, and thumbstick movement follows the terrain. The seated offset adds height above the local surface.

## Interactive scenes

In Default mode, push a pressable with either tracked hand pill. Ask Codex to attach a pressable to a cap or group and bind actions to contact, press, release, or cancellation. See the [physical pressables guide](api/controls.md#physical-pressables) and [three-button panel](examples/pressable-panel.json).

Ask Codex to teleport the player or bind a 3D ride to a scene trigger. Rides can change elevation and use speed profiles or timed stops while preserving the headset’s tracked orientation. See [moving the player](api/player-spatial.md#moving-the-player).

Ask Codex to add a scene trigger, such as opening a door when the player enters a volume or turning an emitter on while a controller button is held. Trigger definitions are saved automatically. Effects run in the viewer and reset when the scene reloads. See [scene triggers and actions](api/triggers.md#scene-triggers-and-actions).

## Discover and run operations

Run these commands on the Mac. Use the API URL printed by the launcher.

```sh
curl --silent --show-error --fail-with-body http://localhost:8080/state

curl --silent --show-error --fail-with-body http://localhost:8080/execute \
  -H 'Content-Type: application/json' \
  --data '{"operation":"api.describe"}'

curl --silent --show-error --fail-with-body http://localhost:8080/execute \
  -H 'Content-Type: application/json' \
  --data '{"operation":"scene.create","params":{"type":"sphere","material":{"color":"#ff0000"},"position":{"ref":"headset","offset":[0,0,-1]}}}'
```

Use an absolute position such as `[0,1.5,-2]` for the desktop preview. Use `scene.list` to find object IDs, then pass an ID to `scene.get`, `scene.update`, or `scene.delete`. The bridge saves the scene in the Git-ignored `scene-data/` directory. Reloading the viewer or restarting the bridge restores saved objects. Run `scene.clear` to empty the saved scene. For details, see the [API reference](API.md).

Ask Codex to take a screenshot to capture a PNG from the centered headset view or desktop camera. The browser uploads the PNG to the Mac, and Codex can retrieve its local path through `diagnostics.captureStatus`. Captures are saved in the Git-ignored `screenshots/` directory. See the [screenshot API](api/diagnostics.md#screenshots).

Give Codex a PNG or JPEG and ask it to upload the image as a named texture, apply the texture to a scene object, or list the available textures. VRBridge saves its own copy and the catalog under `scene-data/textures/`. See the [texture API](api/assets.md#textures).

Upload WAV or MP3 effects with [the sound API](api/sound.md#sound-effects). Play them from a controller or physical button, attach a looping sound to an animated group, or test a clip with `action.execute`. Click the viewer or enter VR to enable audio.

To back up the scene, stop VRBridge and copy the entire `scene-data/` directory. To restore it, put that directory back before starting the bridge. Move or delete the directory while the bridge is stopped to start with an empty scene and asset library. Screenshots stay in `screenshots/`. Include the `clips/` directory when copying animated scenes.

## Repeated meshes

Use `instances.create` to make a collection from an uploaded mesh and `instances.add` to append explicit local transforms. Move the collection with `scene.update` or edit individual instances by stable ID. See the [instancing API](api/assets.md#explicit-mesh-instancing) for bulk binary uploads and scene inspection.

Use `instances.create` with a `recipe` for deterministic procedural placement of an uploaded mesh across a rectangular area. See the [scatter API](api/assets.md#procedural-scatter) for density, rotation, and scale controls.

Use [atomic batches](api/scene.md#validate-a-planned-scene-update) to build a complete assembly in one save. See [assembly authoring](api/scene.md#assembly-authoring) for shared materials, subtree queries, dependency previews and cloning.

## Parenting

Meshes, groups, instance collections, and particle emitters can follow another group, the player’s locomotion frame, the headset, or a controller grip. Use the child’s local transform to set its offset. Choose full orientation inheritance, yaw only, or position following without parent rotation. See [parenting operations and examples](api/scene.md#parenting).

The bridge reads and writes only manifest format 11 and leaves incompatible manifests intact. New scenes start with one hemisphere and one directional light. Use the [lighting API](api/scene.md#lighting) to edit them or attach a point light to a moving group.

At startup the bridge checks referenced meshes, textures, and terrain. Warnings identify unavailable assets and their affected scene components. Missing meshes are omitted from rendering, object textures fall back to the base material, and unavailable floor and sky textures use their default appearances. Unavailable active terrain falls back to the flat floor. Scatter collections that depend on unavailable terrain keep their recipes, but their placements are unavailable until the terrain is restored and the bridge restarted, or the recipe is replaced. These fallbacks preserve the saved asset references.

## Particle emitters

Use `scene.create` with `type: "particleEmitter"` to make snowfall, fountains, smoke, or attached auras. The emitter follows the same parenting and animation rules as meshes. Choose local space to carry existing particles with the emitter or world space to leave them behind as it moves.

Use `scene.update` to tune emission and appearance or set `particles.enabled` to false so the effect dissipates. `particles.pause`, `particles.resume`, and `particles.reset` control the simulation independently of the emitter’s transform animation. See the [particle emitter API and examples](api/particles.md#particle-emitters).

## Animated models

Use [model.import](api/animation.md#blender-models) for a self-contained Blender GLB with skeletal, rigid or shape-key animation. Create groups sharing the model ID and bind named clips with independent timing, masks and weights. Format 11 replaces ordered layers with weighted blending. See the [headless benchmarks and pending Quest checks](benchmarks/native-animation.md).

## Transform animation

Ask Codex to spin an object once every five seconds, move it to a spatial mark, or make an entire instance collection sway. Position, rotation, and scale tracks can play together. Set a custom pivot for a hinge, a clock hand, or growth from the base of an object. Pause or seek to inspect a pose. Delete a track to remove it from the scene and reveal the authored value.

Use a linear or Catmull–Rom path to move a mesh, group, or instance collection at a fixed speed, slow down for a stop and dwell, or reach points at exact times. Follow the path in 3D or keep the target upright. Routes can stay in world coordinates or move with a parent frame. See the [path animation examples](api/animation.md#path-animation).

VRBridge saves track definitions automatically. All players start paused at zero on creation and reload unless you set `startup:"playing"`. Reconnecting a viewer to a running bridge continues live playback. See the [animation API](api/animation.md#transform-animation).

## Architecture

- The HTTP and WebSocket transport manages authentication, application connection, heartbeats, correlation IDs, cancellation, and deadlines. It delivers viewer commands, an initial scene snapshot, and subsequent scene changes.
- The server owns the operation list, validates parameters, and answers `api.describe`. The server and browser use shared schemas for browser operations. The browser dispatches those operations to its local handlers.
- The server owns and saves scene objects. The viewer renders those objects, manages GPU resources, and supplies live tracking and the spatial mark. The server and viewer share an evaluator, and the viewer runs animation in its render loop using server timing anchors. A separate application module supplies static assets and the legacy pose HTTP adapter. Future apps can use the same transport and register other handlers.

The server adds `requestId` and `timeoutMs` when forwarding each HTTP request. The browser returns the same ID in a success or error envelope. The transport routes the response back to that HTTP caller. It sends a cancellation message if the caller disconnects or the deadline expires. The browser retries connections with a fresh bootstrap and never replays operations.

### Register a custom operation

Define the operation in `client/api-schema.js` and include it in the server catalog in `server/api.js`. Register the handler with the browser registry passed to `connectApplication`. Keep handlers local and return JSON-serializable data. Asynchronous handlers can use their second argument, an `AbortSignal`, to stop work before applying a mutation.

```js
export const echoOperation = {
  name: 'demo.echo',
  description: 'Return the supplied text.',
  parameters: { type: 'object', properties: { text: { type: 'string', maxLength: 100 } },
    required: ['text'], additionalProperties: false },
  response: { type: 'string' },
};

// In the browser application, import echoOperation and attach its handler.
registry.registerDefinition(echoOperation, ({ text }) => text);
```

After the server restarts, `api.describe` advertises `demo.echo`. Reload the viewer to enable its handler.

## Security and limits

VRBridge uses Mac loopback with ADB forwarding for Quest. The HTTP control API rejects browser-originated requests and requires a loopback host. The application bootstrap supplies a random per-process WebSocket token through a same-origin request. An upgrade needs both the matching origin and token. The trust boundary includes local processes and the USB-forwarded client. A single active application receives operations and retries when disconnected. Close the desktop preview before testing Quest to give the headset the active connection.

Remote requests can invoke only registered operations with validated data. The default request limit is 256 KiB, the operation deadline is three seconds, and at most 32 operations may be in flight. Change `VRBRIDGE_MAX_REQUEST_BYTES` or `VRBRIDGE_TIMEOUT_MS` before launch to tune payload or deadline limits. Scene defaults are 1,024 managed objects, 10 meters per geometry dimension, and a scale of at most 20 per axis. Override them with `VRBRIDGE_MAX_OBJECTS`, `VRBRIDGE_MAX_DIMENSION`, or `VRBRIDGE_MAX_SCALE`. Discovery reflects the active object, dimension and scale limits.

## Troubleshooting and verification

- If Quest cannot load the app, check the cable, Developer Mode, debugging authorization, and printed URL. Disconnect extra ADB devices if the launcher reports more than one.
- If **Enter VR** stays disabled, open the printed localhost URL in Quest Browser and verify certificate trust when using HTTPS.
- If the viewer keeps retrying, close any other VRBridge tab. Check `GET /state` before sending operations.
- If a mutation times out or the connection drops, inspect with `scene.list` or `scene.get` before trying again. The mutation may have completed before its response was lost.
- Run `npm test` for registry, scene, tracking, and loopback transport tests. Follow the Quest steps in [HANDOFF.md](HANDOFF.md) for physical-device verification.

The viewer refreshes the transcript about once a second. The Console tab mirrors the latest modified Codex rollout from today's local sessions directory. It clears when no matching rollout is available and can include chats from any project. Set `VRBRIDGE_TRANSCRIPT_FILE` before launch to use a specific local rollout.
