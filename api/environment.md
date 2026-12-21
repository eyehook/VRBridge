# Environment and locomotion

[API overview](../API.md) · [Flat floor appearance](#flat-floor-appearance) · [Heightmap terrain](#heightmap-terrain) · [Sky appearance](#sky-appearance) · [Controller input modes](#controller-input-modes) · [Walkable surfaces](#walkable-surfaces) · [Stairs, ramp and overlapping decks](#stairs-ramp-and-overlapping-decks) · [Thumbstick movement and input](#thumbstick-movement-and-input)

## Flat floor appearance

Read `environment.get` for the saved `floor`, `floorVisible`, `terrain`, `sky`, `viewDistance`, `fog` and `shadows`. `environment.update` replaces only supplied sections, together in one save. `environment.reset` restores the grid, visible floor, no terrain, default sky, automatic clipping and no fog. Select specific sections with `{"sections":["sky","terrain"]}`. All seven survive `scene.clear`.

### Shadows

```json
{"operation":"environment.update","params":{"shadows":{"enabled":true,"floorReceives":true,"terrainReceives":true}}}
```

Supply all three booleans together. `environment.reset` with `{"sections":["shadows"]}` restores `enabled:false`, `floorReceives:true`, `terrainReceives:true`. Disabling shadows preserves individual [light and geometry settings](scene.md#dynamic-shadows). When enabled, a receiving flat floor uses scene lighting with its saved color or texture, so it can darken without illumination. Otherwise the flat floor remains unlit. Terrain stays lit and can receive shadows independently. Neither surface casts dynamically. [Directional baking](shadows.md) can include terrain explicitly. The grid is unchanged.

Set the camera far plane and radial fog together in meters.

```json
{"operation":"environment.update","params":{"viewDistance":350,"fog":{"color":"#bacbd8","startDistance":100,"endDistance":300}}}
```

- `viewDistance` sets the forward clipping distance on both desktop and Quest. It must exceed the 0.05 m near plane and can be at most 2,000,000 m. The default `null` uses 30 m on desktop and 50 m in VR on flat ground. With terrain both use the horizontal diagonal plus 50 m.
- `fog` defaults to `null` (off). Supply all three fields to enable it. Use a six-digit hex color and `0 ≤ startDistance < endDistance ≤ viewDistance`. Start and end must remain distinct at single precision. Automatic mode uses the shorter applicable range across both viewers. On flat ground set an explicit viewing distance for fog beyond 30 m.
- Fog increases smoothly from zero to full strength with straight-line distance from each eye or the desktop camera. It covers world geometry, ground, terrain, instances and particles. Additive particles fade out. The infinite sky remains clear. Match the fog color to the horizon to soften the transition at the far plane.
- Updates take effect live and save with the scene. The server checks the combined settings, including terrain changes. Shorten or disable fog in the same request when reducing the range. Use `{"fog":null}` to disable fog alone or `{"sections":["fog","viewDistance"]}` with `environment.reset` to restore both defaults.

The scene starts with a one-meter grid at world Y = 0. Read its saved appearance with `environment.get`. Use `environment.update` with one of these payloads.

| Parameters | Appearance |
| --- | --- |
| `{"floor":{"color":"#506437"}}` | Solid color |
| `{"floor":{"textureId":"<ID from texture.list>","tileSize":2}}` | Texture repeated every two meters along X and Z |
| `{"floor":null}` | Default grid |

Textures use the existing upload API. Tile size is in meters and can range from 0.01 to 1,000. Tiles are anchored to the world as the floor recenters during walking. The floor appearance is saved with the scene and survives `scene.clear`. The flat floor is at Y = 0. When a heightmap is active, its surface uses the same color or texture. A null floor appearance gives the terrain the default solid floor color.

To hide the flat ground plane and its grid, send:

```json
{"operation":"environment.update","params":{"floorVisible":false}}
```

Use `floorVisible:true` to show the flat floor with its saved appearance. `environment.get` reads the saved preference, which defaults to true and survives `scene.clear`. An active heightmap displays its own surface and always covers the flat floor. The visibility setting affects rendering. Movement and spatial marking can still use the invisible flat surface at Y = 0.

## Heightmap terrain

Import a single gzip-compressed, row-major grid of little-endian unsigned 16-bit elevations. The first sample is the northwestern or minimum-X/Z corner. Columns run along positive X, rows along positive Z, and the grid contains exactly `rows × columns` samples. The import limit is 22 million samples and 48 MiB compressed. Use `terrain.list` to find uploaded terrain IDs.

```json
{"operation":"terrain.upload","params":{"path":"/absolute/path/to/height.u16.gz","manifest":{"columns":5324,"rows":3916,"spacingMeters":1,"elevationOffsetMeters":542,"elevationScaleMeters":0.01}}}
```

Select the asset with a world-space XYZ origin and a world-space XZ spawn inside the map. At a sample, world Y is `origin[1] + elevationOffsetMeters + sample × elevationScaleMeters`. The example subtracts the grid's elevation offset so the lowest representable sample is at world Y = 0.

```json
{"operation":"environment.update","params":{"terrain":{"terrainId":"<ID from terrain.list>","origin":[0,-542,0],"spawn":[2600,1900]}}}
```

`environment.get` returns the saved selection. The viewer keeps the current surface and player position while loading, then places the player at the new spawn. A load failure leaves the current surface in place and the viewer reports a loading error. Use `environment.update` with `{"terrain":null}` to restore the flat floor. Existing scene objects keep their authored positions.

```json
{"operation":"terrain.getHeight","params":{"x":2600,"z":1900}}
```

The server returns `{"available":true,"y":42.5}`, `{"available":false,"reason":"outside"}`, or `{"available":false,"reason":"noTerrain"}`. Queries work with the viewer disconnected. The server samples the saved selection and caches its decoded grid after the first in-bounds query. A query can reflect a new saved terrain while the viewer is still displaying the previous terrain during loading or after a load failure. The server uses the same triangle interpolation as browser ground-following and Spatial Mark Mode. Thumbstick movement stops at the map edge unless walkable geometry extends beyond it, and the seated height offset stays additive. Spatial Mark Mode first intersects the terrain, then uses its ordinary vertical adjustment.

## Sky appearance

Use `environment.get` to read the saved sky and `environment.update` to apply a color gradient or a static panorama.

```json
{"operation":"environment.update","params":{"sky":{"horizon":"#cad5de","overhead":"#18366f"}}}
```

The sky blends from the horizon color when looking straight ahead horizontally to the overhead color straight up. Below the horizon, the background uses the horizon color. Use the same color for both fields for a solid sky, or pass `{"sky":null}` to restore the default blue-gray background. The sky is saved with the scene and survives `scene.clear`.

For a star field or cloud panorama, upload a seamless 360° equirectangular image with a 2:1 width-to-height ratio through the texture API. The center of the image faces the initial forward direction when yaw is zero. The optional yaw rotates the sky around world Y, in degrees from −360 to 360. The panorama stays fixed in world direction at infinite distance as you walk or turn.

```json
{"operation":"environment.update","params":{"sky":{"textureId":"<ID from texture.list>","yaw":90}}}
```

## Controller input modes

Use `input.getMode` without parameters to read the controller mode. Use `input.setMode` with `{"mode":"admin"}` or `{"mode":"default"}` to switch it. Both return `{"mode":"default"}` or `{"mode":"admin"}` from the connected viewer. Each immersive session starts in Default. Admin routes controller buttons to the built-in tools and suppresses controller button events for future scene triggers. Returning to Default closes Admin Settings and cancels an unfinished mark while retaining the confirmed position. Held buttons must be released before they can act in the new mode.

## Walkable surfaces

Use `scene.create` or `scene.update` to set two independent booleans on any individual primitive or uploaded `mesh`. Both default to `false`, including in older scenes. Inspect them through `scene.get` or `scene.list`. They save with the object. Groups, instance collections, scatter, lights and emitters do not accept either flag. Group transforms and visibility affect their children. A hidden object or one under a hidden ancestor is excluded, as is deleted geometry.

- `walkable` lets upward-facing triangles support thumbstick walking. For uploaded geometry, wind the triangles counterclockwise as viewed from above. Shading normals and double-sided rendering do not change support.
- `collidable` blocks the vertical line from the player's feet to tracked head height including the seated offset. Use it for walls and low ceilings. Set both flags on solid stairs and decks so their tops support walking and their sides and undersides block passage. A reachable riser clears the feet during a step. With only `walkable` set, the player can pass through the geometry on a different supporting surface. These flags do not configure motion collision triggers.

The viewer samples below the proposed headset X/Z. It chooses the highest eligible surface within **0.25 m up or down** from the last resolved foot height, including terrain or the default Y = 0 ground when no heightmap is active. Hiding the decorative flat floor leaves that ground in place. Slopes up to **45°** qualify. A high bridge stays out of reach from below. On the bridge the same rule keeps the player above the lower floor. Leave headroom below collidable floors.

Each input displacement is divided into increments of at most 2.5 cm. At an unsupported edge the viewer tries sliding along X then Z, otherwise it stops. The rig eases toward each new support height while the next step uses the exact height. There is no fall or automatic descent. Removing support can leave the player stranded until a reachable surface is restored or the player is repositioned. Walking runs locally after load, including during disconnection, and never saves player motion.

### Stairs, ramp and overlapping decks

Send these `scene.create` parameters individually in order. Start at the origin facing negative Z. Two 18 cm box steps lead to a 30° plane ramp. Its 6 m length gains 3 m and ends at the upper platform. The lower floor continues underneath the platform. Approach it from the side to walk below the deck.

```json
[
  {"type":"box","name":"Lower floor","position":[0,-0.1,-5],"geometry":{"width":8,"height":0.2,"depth":12},"walkable":true,"collidable":true},
  {"type":"box","name":"Step 1","position":[0,0.09,-1.15],"geometry":{"width":2,"height":0.18,"depth":0.3},"walkable":true,"collidable":true},
  {"type":"box","name":"Step 2","position":[0,0.18,-1.45],"geometry":{"width":2,"height":0.36,"depth":0.3},"walkable":true,"collidable":true},
  {"type":"plane","name":"Ramp","position":[0,1.86,-4.198076],"rotation":[-0.5,0,0,0.8660254],"geometry":{"width":2,"height":6},"walkable":true,"collidable":true},
  {"type":"box","name":"Upper platform","position":[0,3.26,-8.796152],"geometry":{"width":4,"height":0.2,"depth":4},"walkable":true,"collidable":true}
]
```

To remove foot support while keeping a solid obstruction, send `scene.update` with `{"id":"<platform ID>","walkable":false}`.

Use static geometry. Moving surfaces do not carry players. This check has no shoulder radius and does not constrain physical room-scale movement, teleportation or scripted rides. Features narrower than a sampling increment can be missed by foot sampling. Walls use a continuous sweep within each increment. Dense meshes use a local triangle index. Simple surfaces still cost less to load and test.

Use `{"operation":"player.inspectLocomotion"}` for a read-only viewer sample. Desktop or unavailable headset tracking returns `available:false` with `reason:"trackingUnavailable"`. With tracking, `footY` is the resolved world foot height and `displayY` the smoothed ground height before the seated offset. The viewer probes the current headset X/Z at that foot height without moving the rig. `support` is `terrain`, `floor`, `entity` (with `entityId`), `unsupported` or `placed` for a scripted placement. `slopeDegrees` is null without support. `candidates` counts nearby surface meshes in that probe.

`lastBlocked` starts null and retains the last rejected substep, including before sliding. It resets on a position jump, terrain reset or XR session change. `edge` means no reachable support, `steep` an excessive grade, and `step` an excessive rise. For a swept collision the resolver classifies elevated bounds as `ceiling`, a walkable obstacle extending above the step limit as `step`, and other obstructions as `wall`. These are geometric classifications. A single combined mesh can give less specific results. A disconnected bridge cannot request diagnostics. Walking continues locally.

## Thumbstick movement and input

`scene.getLocomotion` reads the saved walking and smooth turning settings. Each has an independent `enabled` flag and `speed`. Walking uses the left stick and measures speed in meters per second (greater than 0, up to 20). Smooth turning uses horizontal deflection on the right stick and measures speed in degrees per second (greater than 0, up to 360). Scenes without saved settings use enabled walking at 5 m/s and enabled turning at 90°/s.

`scene.setLocomotion` takes a partial configuration in `locomotion`. Include only the fields you want to edit. Changes save with the scene and apply to the connected viewer. Pass `{"locomotion":null}` to restore defaults. `scene.clear` preserves these settings. They govern thumbstick movement only. Room-scale motion, teleporting, and scripted rides work independently.

To set an explicit spawn for the next immersive session, send `{"locomotion":{"spawn":[2,0,-3]}}` to `scene.setLocomotion`. X and Z locate the floor point beneath the first tracked headset pose. Y is the authored floor height in world meters. The player retains their tracked head height and seated offset. Choose a point with walkable support and enough clearance. The XYZ spawn takes precedence over the terrain's XZ spawn. Set `spawn:null` to restore the scene's default without changing walking or turning. Changing the saved spawn leaves the current session in place.

This `scene.setLocomotion` payload disables walking while retaining smooth turning.

```json
{ "locomotion": { "walking": { "enabled": false } } }
```

`input.getThumbsticks` reads the latest sample from the connected viewer. Each hand, `left` and `right`, returns `{"available":true,"x":0,"y":0,"pressed":false}` for a tracked stick or `{"available":false}` when unavailable. Axes range from −1 to 1, with right and down positive. The sample includes the physical click and is available in either input mode. Without a connected viewer, the operation returns `DISCONNECTED`.

This `trigger.create` source runs the trigger's actions locally when the left stick enters the right direction in Default mode.

```json
{ "type": "thumbstick", "hand": "left", "direction": "right", "event": "enter" }
```

Directions are `left`, `right`, `up`, and `down`. Each direction independently enters at 0.65 and exits at 0.45 of deflection along its axis, so a diagonal can enter two directions. Use an `exit` trigger to clean up a held effect. Tracking loss, session end, and entering Admin emit exits for active directions. A direction must return to or below its release threshold before a held stick can enter again after tracking resumes or Default mode returns. Thumbstick triggers work independently of the saved walking and turning flags. For physical stick clicks, use the existing controller button source with `"button":"thumbstick"`.
