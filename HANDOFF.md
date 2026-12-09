# VRBridge handoff

Last updated December 9, 2026. Branch `main`. Version `0.1.20`.

This push publishes Milestone 3, Spatial Mark Mode. On the right controller, A starts or cancels placement, two trigger presses lock the floor coordinates and confirm height, and holding grip snaps the adjustable coordinates to a 0.25-meter grid. The vertical guide runs from the floor to the preview cube's center. The confirmed green mark stays available while placing a replacement and survives bridge reconnects within the same client. The application owns the marking visuals, so they survive scene clearing.

`player.getMarkedPosition` reports the confirmed position. Scene create and update accept `markedPosition` with world-space offsets resolved once. README, AGENTS, and API document the workflow. The existing launcher and generic bridge transport still serve the application.

## Verification

- All 11 automated tests passed, including the mark state machine, snapped guide endpoints, invalid tracking and pointing, one-time placement, scene clearing, and the HTTP/WebSocket transport and asset serving. JavaScript syntax, launcher shell syntax, and Git whitespace checks passed.
- In a live Quest session, voice commands placed a sphere at one mark, placed a second sphere with twice the diameter at a new mark, then used the current mark to identify and delete the smaller sphere.

## Remaining Quest 3 verification

- Check the floor-to-center guide visually after reloading the Quest page. Exercise A cancellation in both phases, grip press and release, trigger holds, and loss and recovery of controller tracking.
- Walk, turn, and recenter while placing marks to check alignment with the floor and scene. Check that the confirmed mark remains after disconnecting and reconnecting the bridge without reloading the browser.
- Finish prior Quest regression checks for the transcript panel and B toggle, controller grips, fresh poses, screenshots, device-relative placement, and USB reattachment.
