# VRBridge handoff

Last updated December 9, 2026. Branch `main`. Version `0.1.25`.

This push adds a persistent catalog for named PNG and JPEG color textures in the Git-ignored `uploads/` directory. JSON operations register and list textures and assign them by ID on scene objects. The browser fetches raw image bytes over HTTP and shares the loaded texture across objects using the same ID. The API reference and README cover registration, assignment, and removal from materials.

## Verification

- All 11 automated tests passed using the bundled Node runtime. The loopback test covers texture registration, duplicate names, invalid sources, listing after source removal, and exact binary bytes.
- Headless Chrome rendered a cube before and after texture assignment and confirmed that removing the texture restored the original image.
- The live Quest session confirmed API success for registering oak and checkerboard textures, applying them to a cube and sphere, and switching the cone from oak to checkerboard.
- Git whitespace checks passed and the upload directory was confirmed ignored.

## Remaining Quest 3 verification

- Check the floor-to-center guide visually after reloading the Quest page. Exercise A cancellation in both phases, grip press and release, trigger holds, and loss and recovery of controller tracking.
- Walk, turn, and recenter while placing marks to check alignment with the floor and scene. Check that the confirmed mark remains after disconnecting and reconnecting the bridge without reloading the browser.
- Finish prior Quest regression checks for the transcript panel and B toggle, controller grips, fresh poses, device-relative placement, and USB reattachment.
