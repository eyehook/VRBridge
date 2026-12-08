# VRBridge handoff

Last updated December 8, 2026. Branch `main`. Version `0.1.9`.

This push moves transcript selection into the Mac bridge and removes the registration endpoint and Codex registration instructions.

## Current state

- Run `./start.sh` or double-click `Start-VR.command` for Quest USB forwarding. Open the printed localhost URL in Quest Browser and select **Enter VR**. Use `./start.sh --desktop` for a Mac-only preview.
- The bridge serves the scene, WebSocket, and color API on Mac loopback. A server restart resets the square to white.
- The server checks today's local Codex sessions folder once a second and mirrors the most recently modified uncompressed rollout from any project. It clears the panel if today has no matching file. Chat registration has been removed.

## Verification

- JavaScript syntax and Git whitespace checks passed.
- In the subsequent live voice session, the connected browser acknowledged the red resend and the user confirmed it appeared red in VR.
- A loopback integration check with synthetic session files verified discovery after startup, modification-time ordering, automatic switching, skipping compressed files, fallback after deletion, clearing the panel, removal of the registration endpoint, and color acknowledgment.

## Remaining verification

- Restart VRBridge and verify automatic switching in Quest Browser with two real Codex chats. Project-specific selection can be added if needed.
