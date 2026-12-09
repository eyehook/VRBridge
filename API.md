# VRBridge API

Send requests from the Mac to the loopback URL printed by the launcher. The default is `http://localhost:8080`. The API returns JSON.

| Method and path | Purpose |
| --- | --- |
| `GET /state` | Check browser connectivity and square color. |
| `POST /color` | Set the desired square color and wait for a browser acknowledgment. |
| `GET /pose` | Sample the headset pose on demand. |
| `POST /screenshot` | Save one PNG from the immersive headset view. |

## Check the square

```sh
curl --silent --show-error --max-time 6 http://localhost:8080/state
```

The response contains `connected`, `requestedColor`, and `appliedColor`. The applied color is the last color acknowledged by any connected browser. It is null before the first acknowledgment. If `connected` is false, any applied color is historical.

## Set the square color

```sh
curl --silent --show-error --max-time 6 \
  -H 'Content-Type: application/json' \
  --data '{"color":"#ff0000"}' http://localhost:8080/color
```

Use six-digit RGB. An accepted request returns HTTP 200 with `accepted`, `connected`, `acknowledged`, `commandId`, `requestedColor`, and `reason`. The reason is `acknowledged`, `disconnected`, or `timeout`. Any connected browser can acknowledge the change. If no browser confirms it, the desired color remains queued for synchronization.

## Sample the headset pose

Enter immersive VR in Quest Browser, then query the bridge from the Mac.

```sh
curl --silent --show-error --max-time 6 http://localhost:8080/pose
```

The bridge asks connected viewers to sample the next immersive WebXR frame and returns the first available pose. A desktop preview cannot supply a pose. Keep only the intended immersive viewer open if multiple headsets are connected. Each request samples once, with no continuous pose stream.

A successful response returns HTTP 200.

```json
{
  "pose": {
    "referenceSpace": "local-floor",
    "position": { "x": 0.12, "y": 1.63, "z": -0.08 },
    "orientation": { "x": 0, "y": 0, "z": 0, "w": 1 },
    "emulatedPosition": false
  }
}
```

Position is in meters in the browser's floor-relative WebXR reference space. Positive Y points up and forward at the origin is negative Z. Orientation is a quaternion in x, y, z, w order. If `emulatedPosition` is true, the browser estimated the position. The response describes the viewer's head pose.

| HTTP status | Response | Meaning |
| --- | --- | --- |
| 503 | `{"pose":null,"reason":"disconnected"}` | No viewer was connected when queried. |
| 503 | `{"pose":null,"reason":"pose-unavailable"}` | No responding viewer supplied a tracked pose. Enter VR or restore tracking and retry. |
| 504 | `{"pose":null,"reason":"timeout"}` | The bridge was still waiting for a viewer after three seconds. |

## Capture a VR screenshot

Enter immersive VR in Quest Browser, then run this on the Mac.

```sh
curl --silent --show-error --max-time 6 -X POST http://localhost:8080/screenshot
```

The viewer renders the VRBridge scene from the left eye on the next available WebXR frame. If the session supplies only one view, it uses that view. The PNG has a maximum side length of 1024 pixels and shows the app scene. Quest system overlays are outside this capture.

HTTP 200 returns a `screenshot` field containing the absolute path to `screenshots/latest.png`. Each successful capture replaces that Git-ignored file.

| HTTP status | Reason when `screenshot` is null |
| --- | --- |
| 503 | `disconnected` if no viewer is connected, or `screenshot-unavailable` if no viewer supplies a usable capture. |
| 504 | `timeout` if the bridge is still waiting after three seconds. |
| 500 | `save-failed` if the bridge cannot save the PNG. |
