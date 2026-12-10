# VRBridge handoff

Last updated December 10, 2026. Branch `main`. Version `0.1.27`.

This push adds raw mesh upload and download, mesh discovery, and creation and geometry replacement for managed mesh objects. The viewer shares geometry between copies and releases it when the last copy is removed. Uploads persist under `uploads/meshes/`. [API.md](API.md) documents the VRBM binary format and API. Restart the bridge and reload the viewer after updating.

## Verification

- All 12 automated tests passed. The loopback integration test uploads and downloads an arch byte for byte, places copies at a simulated mark, replaces one copy's geometry, and verifies that failed replacement leaves the object intact.
- The live Quest session confirmed mesh creation at spatial marks, rotation and scaling of a torus, creation of a humanoid and a bronze ribbon sculpture, reuse of the sculpture mesh for a second copy, movement of that copy to a new mark, and a saved headset screenshot.
- Git whitespace checks passed.

## Remaining work

- Exercise mesh geometry replacement and textured raw meshes on Quest. GLB import and GPU instancing are future work.
- Verify the floor-to-center guide, A cancellation in both phases, grip snapping, trigger holds, and loss and recovery of controller tracking.
- Verify alignment while walking, turning, and recentering, and preservation of the confirmed mark across a bridge reconnect without a viewer reload.
- Finish Quest regression checks for the transcript panel and B toggle, controller grips, fresh poses, device-relative placement, and USB reattachment.
