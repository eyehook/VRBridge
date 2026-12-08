# VRBridge handoff

Last updated December 8, 2026. Branch `main`. Version `0.1.8`.

## Current state

- Run `./start.sh` or double-click `Start-VR.command` for Quest USB forwarding. Open the printed localhost URL in Quest Browser and select **Enter VR**. Use `./start.sh --desktop` for a Mac-only preview.
- The bridge serves the scene, WebSocket, and command API on Mac loopback. A server restart resets the square to white.
- On the first user turn in a VRBridge chat, `AGENTS.md` instructs Codex to register its chat ID with the running bridge. The bridge locates that chat's local log, checks it once a second, and mirrors saved text in the panel next to the square. A new registration replaces the previous chat.
- This push adds chat registration, read-only polling of existing Codex session files, transcript delivery over WebSocket, the VR transcript panel, and setup instructions in the README.

## Verification

- Previously verified Quest USB forwarding and live color acknowledgments.
- Confirmed that a local Codex chat log contains saved voice transcript entries. Verified initial transcript delivery, updates after complete writes, readable-message filtering, and loopback-only WebSocket access.
- Verified automatic registration at the bridge API, discovery after late log creation, repeat registration, chat switching, invalid and browser-origin request rejection, and live color acknowledgment.
- In a live desktop chat, registration succeeded after the Mac bridge started and local network access was granted. The user observed the transcript and square updating during voice. The connected browser acknowledged the red and white commands.
- Before publishing, checked JavaScript syntax for all four changed modules and ran `git diff --check`.

## Remaining verification

- Verify first-turn registration in a fresh desktop chat with the bridge already running. Measure voice update latency and check readability during a longer Quest Browser session.
