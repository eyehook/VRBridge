# VRBridge handoff

Last updated December 8, 2026. Branch `main`. Version `0.1.11`.

This push adds on-demand headset pose and screenshot queries, documents them in `API.md`, and keeps captured PNGs out of Git.

## Current state

- Run `./start.sh` or double-click `Start-VR.command` for Quest USB forwarding. Open the printed localhost URL in Quest Browser and select **Enter VR**. Use `./start.sh --desktop` for a Mac-only preview.
- The bridge serves the scene, WebSocket, and color API on Mac loopback. A server restart resets the square to white.
- `GET /pose` requests a single immersive WebXR viewer pose in floor-relative coordinates. `POST /screenshot` renders one eye's app view and replaces the Git-ignored `screenshots/latest.png`. [API.md](API.md) documents the bridge endpoints.
- The server checks today's local Codex sessions folder once a second and mirrors the most recently modified uncompressed rollout from any project. It clears the panel if today has no matching file. Chat registration has been removed.

## Verification

- JavaScript syntax and Git whitespace checks passed.
- Synthetic WebSocket viewers verified pose responses, concurrent queries, unavailable and disconnected viewers, timeout handling, loopback HTTP guards, and color acknowledgments.
- A loopback test verified PNG saving and overwrite in a temporary checkout, rejection of invalid captures, viewer availability, and continued pose responses.
- Captured a screenshot from the live Quest session and displayed it in chat. The user confirmed it looked correct.

## Remaining verification

- Restart VRBridge and verify automatic switching in Quest Browser with two real Codex chats. Project-specific selection can be added if needed.
- Verify `GET /pose` in an actual Quest Browser immersive session while moving and turning the headset.
- Compare captures before and after turning the headset to verify viewpoint changes.
