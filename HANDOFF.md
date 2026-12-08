# VRBridge handoff

Last updated December 8, 2026. Branch `main`. Version `0.1.6`.

## Current state

- Run `./start.sh` or double-click `Start-VR.command` for Quest USB forwarding. Open the printed localhost URL in Quest Browser and select **Enter VR**.
- Run `./start.sh --desktop` for a Mac-only preview. Both modes serve the scene, WebSocket, and command API on Mac loopback.
- The bridge keeps the desired and last acknowledged colors in memory. The starting color after a server restart is white.
- This batch removes the Wi-Fi launcher mode, LAN binding, TLS configuration, and related setup instructions. The obsolete local certificate, private key, and empty certificate directory were removed.

## Verification

- On the connected Quest, verified that the default launcher creates an ADB reverse mapping on a temporary port.
- Verified that the server listens on loopback, serves the scene, and reports a WebSocket client's color acknowledgment through the local command API. Verified that the former launcher option is rejected.
- Confirmed red and yellow commands received acknowledgments from the running browser. The bridge accepts the first browser acknowledgment.

## Remaining verification

- The user previously confirmed live color changes in Quest Browser over USB. A fresh in-headset test against this batch remains to be verified.
