# VRBridge handoff

Last updated December 9, 2026. Branch `main`. Version `0.1.24`.

This push adds rendered 1280 × 720 screenshots from the centered headset view or desktop camera. JSON commands start the capture and report its status. The browser uploads raw PNG bytes over HTTP, and the server returns the saved Mac path under the Git-ignored `screenshots/` directory. The API reference and README document the flow.

## Verification

- All 11 automated tests passed using the bundled Node runtime. The loopback test covers capture discovery, status, upload origin checks, exact saved bytes, duplicate uploads, and failed captures.
- Headless Chrome rendered and uploaded a desktop PNG end to end. The live VRBridge session also returned a saved PNG after the sphere was placed at the confirmed mark, and the user confirmed the capture worked.
- Git whitespace checks passed and the screenshot output directory was confirmed ignored.

## Remaining Quest 3 verification

- Check the floor-to-center guide visually after reloading the Quest page. Exercise A cancellation in both phases, grip press and release, trigger holds, and loss and recovery of controller tracking.
- Walk, turn, and recenter while placing marks to check alignment with the floor and scene. Check that the confirmed mark remains after disconnecting and reconnecting the bridge without reloading the browser.
- Finish prior Quest regression checks for the transcript panel and B toggle, controller grips, fresh poses, device-relative placement, and USB reattachment.
