# VRBridge handoff

Last updated December 9, 2026. Branch `main`. Version `0.1.23`.

This push removes the VR screenshot feature, including the browser capture operation, the screenshot HTTP endpoint, and the server-side PNG writer. The API and README reflect the removal. The old local screenshot and its directory were deleted.

## Verification

- All 11 automated tests passed using the bundled Node runtime. The loopback transport test verifies that `POST /screenshot` returns `404` and that `GET /pose` still returns the expected response when disconnected.
- The running bridge omitted `diagnostics.capture` from its operation list and returned `NOT_FOUND` for the old screenshot endpoint.
- Git whitespace checks passed.

## Remaining Quest 3 verification

- Check the floor-to-center guide visually after reloading the Quest page. Exercise A cancellation in both phases, grip press and release, trigger holds, and loss and recovery of controller tracking.
- Walk, turn, and recenter while placing marks to check alignment with the floor and scene. Check that the confirmed mark remains after disconnecting and reconnecting the bridge without reloading the browser.
- Finish prior Quest regression checks for the transcript panel and B toggle, controller grips, fresh poses, device-relative placement, and USB reattachment.
