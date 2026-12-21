# Tracking and diagnostics

[API overview](../API.md) · [Tracking](#tracking) · [Frame profiling](#frame-profiling) · [Screenshots](#screenshots)

## Tracking

`player.getPose` returns `timestamp` in browser Unix epoch milliseconds, `referenceSpace` equal to `local-floor`, and `headset`, `leftController`, and `rightController`. Controllers use the WebXR grip pose. Each available device has `available: true`, `position`, `orientation`, and WebXR's `emulatedPosition` flag. An unavailable device has `available: false` and null position and orientation. Each request samples a fresh immersive frame when available.

`GET /pose` returns `{"pose":{"referenceSpace":"local-floor","position":{"x":0,"y":1.6,"z":0},"orientation":{"x":0,"y":0,"z":0,"w":1},"emulatedPosition":false}}` on success, or a null `pose` and a `reason` when unavailable.

The optional `snapshotMs` in `diagnostics.sceneLoad` measures the last full viewer snapshot application, including asset requests during that operation. It excludes browser startup, subsequent streamed updates and first GPU draw. Shadow resources report evaluated light compatibility.

## Frame profiling

Send `{"operation":"diagnostics.profile"}` to read the active viewer’s profiling snapshot. It reports a rolling window of up to 15 seconds of scene rendering, capped at 4,096 frames. A connected viewer is required. Admin Settings pauses sampling on all tabs. The **Debug** tab shows the same snapshot. **Reset** clears it, and sampling begins fresh after settings close. The first scene frame after resuming establishes the next timing baseline.

| Fields | Meaning |
| --- | --- |
| `status`, `source`, `windowMs` | Collection state, desktop or XR source, and rolling window duration. Changing sessions or XR refresh rate starts a new sample. |
| `frameCount`, `intervalCount` | Sampled scene frames and valid intervals between frames. |
| `frameIntervalMs` | Median, 95th percentile, and worst time between frame callbacks. |
| `cpuFrameMs` | Median, 95th percentile, and worst CPU-side elapsed time in the scene callback through render submission. |
| `refreshRateHz`, `estimatedMissedFrames` | XR session refresh rate when available and an estimate from gaps between scene frames. |
| `drawCalls`, `triangles`, `instances` | Last scene frame’s renderer draw and triangle counts and the number of managed mesh instances, including those outside the view. XR renderer counts can include work for both eyes. |
| `shadowDrawCalls` | Total shadow pass draws across the sampled window, separate from last-frame draw calls. |
| `shadowUpdatesHz` | Sum of light map updates per sampled second. One six-view point refresh counts once. Zero without elapsed time. |
| `shadowCpuMs` | Median, p95 and worst CPU elapsed time for shadow checks and submission on frames refreshing maps. Null when no map refreshed. Excludes GPU completion and screenshots. |

Unavailable measurements are `null`. For a comparison, reset, close settings, and render the same view for 15 seconds. Open Debug to freeze the result, then repeat from the same viewpoint.

## Screenshots

Send `{"operation":"diagnostics.capture"}` to `POST /execute`. The result contains `{"captureId":"<uuid>","status":"pending"}`. The active browser renders a 1280 × 720 PNG from the centered headset pose in immersive mode or the desktop camera in preview mode. It captures the currently selected VRBridge view, including the transcript view if open.

Send `{"operation":"diagnostics.captureStatus","params":{"captureId":"<uuid>"}}` to `POST /execute` to check the job. The result includes the capture ID and one of these statuses.

| Status | Result fields |
| --- | --- |
| `pending` | The browser is rendering or uploading, or the server is saving the file. |
| `ready` | `path` is the absolute Mac path to the saved PNG. |
| `failed` | `error` describes the failure. |

The browser transfers raw PNG bytes with a same-origin `POST /screenshot/<captureId>` and `Content-Type: image/png`. Each upload is limited to 5 MiB. The bridge creates the Git-ignored `screenshots/` directory when it first saves an image. Filenames include a UTC timestamp and capture ID. Up to four captures can be pending at once. A capture that never uploads expires after one minute. Status is kept in memory for up to ten minutes and the files remain on disk.
