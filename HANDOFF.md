# VRBridge handoff

Last updated December 9, 2026. Branch `main`. Version `0.1.26`.

This push moves API discovery and parameter validation to the server. Browser operations use shared schemas, and `api.describe` works without a connected viewer. The server checks the viewer version during session bootstrap and WebSocket connection. Restart the bridge and reload the viewer after updating.

## Verification

- All 11 automated tests passed using the bundled Node runtime. The loopback test covers discovery without a viewer, server-side validation, and rejection of missing or mismatched viewer versions.
- A matching headless Chrome viewer connected, applied and removed a texture, and saved screenshots.
- The live Quest session confirmed headset-relative placement, texture registration and assignment, scene deletion, creation of the oak cabin, and a saved headset screenshot.
- Git whitespace checks passed.

## Remaining Quest 3 verification

- Check the floor-to-center guide visually after reloading the Quest page. Exercise A cancellation in both phases, grip press and release, trigger holds, and loss and recovery of controller tracking.
- Walk, turn, and recenter while placing marks to check alignment with the floor and scene. Check that the confirmed mark remains after disconnecting and reconnecting the bridge without reloading the browser.
- Finish prior Quest regression checks for the transcript panel and B toggle, controller grips, fresh poses, device-relative placement, and USB reattachment.
