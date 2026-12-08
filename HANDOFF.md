# VRBridge handoff

Last updated December 8, 2026. Branch `main`. Version `0.1.5`.

## Changes in the first push

- Default to USB forwarding with `adb reverse`, matching the other VR projects. Added a Finder launcher and kept Wi-Fi HTTPS as an option.
- The launcher can find a supported Node runtime even when the terminal cannot find Node on PATH.
- Added executable `start.sh` to validate setup, start the bridge in the foreground, print API and Quest URLs, and handle Ctrl+C.
- Added the milestone 1 Three.js scene for desktop and immersive WebXR.
- Added the Node bridge with live color updates, per-command acknowledgments, timeout and disconnect responses, and state sync on reconnect.
- Documented the desktop, Quest HTTPS/WSS, Quest USB localhost, and Codex runtime flows.

## Current state

- Run `./start.sh` for Quest USB, `./start.sh --desktop` for Mac-only preview, or `./start.sh --https` for the optional Wi-Fi workflow in `README.md`.
- `server/index.js` serves the scene and WebSocket on the same origin. Use local curl requests for `GET /state` and `POST /color`.
- `client/client.js` renders the square and applies and acknowledges commands without reloading.
- The bridge keeps the desired and last acknowledged colors in memory. The starting color after a server restart is white.

## Verification

- The user confirmed the end-to-end test on Quest 3 over USB. Codex sent purple from chat and green from realtime voice. The running client acknowledged both changes without a page reload.
- Verified ADB reverse on the connected Quest 3 using a temporary port, checked the live loopback scene and API, and stopped the server with SIGINT. An unauthorized-device simulation returned the USB debugging instructions.
- Verified the bundled Node fallback with Node absent from PATH, using the launcher and local HTTPS certificate from this checkout.
- Launched from outside the repository using a temporary certificate, verified the printed LAN URL and HTTPS API, and confirmed shutdown on SIGINT. Checked the missing dependency, missing certificate, and port conflict diagnostics.
- On the Mac, headless Chrome loaded over HTTPS/WSS. A curl command turned the rendered square from white to blue, and `GET /state` returned the acknowledged blue.
- Restarted the bridge, submitted green while the browser was disconnected, and verified that the same page reconnected, acknowledged green, and rendered it.
- Verified invalid color rejection, mismatched acknowledgment rejection, disconnected requests, and timeout responses with the last acknowledged color preserved.

## Next work

- The Quest USB workflow passed the milestone test. Quest browser certificate handling for optional Wi-Fi HTTPS remains unverified.
