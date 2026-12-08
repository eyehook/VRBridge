# VRBridge

VRBridge runs a small WebXR scene and a local command API on your Mac. The desktop and Quest browser clients receive updates over WebSocket and acknowledge them after setting the square's material color.

## One-time setup

Install Node.js 22 or newer with npm, then run `npm ci` from the repository root. With dependencies already installed, the launcher can also use the Node runtime bundled with ChatGPT on macOS when a suitable system Node is unavailable.

## Start VRBridge on Quest 3 over USB

Enable Quest Developer Mode and install Meta Quest Developer Hub or Android Platform Tools. Connect the Mac and Quest with a USB data cable. Unlock the headset and approve USB debugging when prompted.

From the repository root:

```sh
./start.sh
```

You can also double-click `Start-VR.command` in Finder. The launcher establishes the ADB reverse mapping, starts the bridge in the foreground, and prints the browser and Codex API URLs. In Quest Browser, open <http://localhost:8080/> and select **Enter VR**. The address is forwarded from the headset to the Mac over USB. The browser treats localhost as a secure context for WebXR.

Keep the cable connected. Press **Ctrl+C** to stop the server. Only one project can serve port 8080 at a time. Stop the other project's launcher first, or use `PORT=8090 ./start.sh` and open the port it prints.

For a desktop-only preview, run `./start.sh --desktop` and open <http://localhost:8080/> on the Mac.

## Test commands from the Mac

```sh
curl --silent --show-error --fail-with-body http://localhost:8080/state
curl --silent --show-error --fail-with-body --max-time 6 \
  -H 'Content-Type: application/json' \
  --data '{"color":"#0000ff"}' http://localhost:8080/color
curl --silent --show-error --fail-with-body http://localhost:8080/state
```

`POST /color` accepts six-digit hexadecimal RGB. A valid request returns `accepted`, `connected` at dispatch, `acknowledged`, `commandId`, `requestedColor`, and a `reason` of `acknowledged`, `disconnected`, or `timeout`. The request returns on the first matching client acknowledgment or after three seconds. Invalid input gets a 4xx response. The server remembers the requested color when no client responds. Each newly connected client receives and acknowledges that color automatically.

`GET /state` reports `connected`, `requestedColor`, and `appliedColor`. The applied color is the latest acknowledged color, or null before any acknowledgment. While disconnected, a non-null applied color represents the last confirmation. State resets when the server restarts.

## Use Codex

With the bridge and scene running, ask Codex **“Change the square to blue.”** Then ask **“What color is the square?”** Codex uses the commands in [AGENTS.md](AGENTS.md) and reports the acknowledgment. The running scene stays open throughout. Close desktop clients if you want to establish that an acknowledgment came from Quest specifically.

## Troubleshooting

- **Quest cannot open the page.** Check that the USB cable is connected and open the Quest URL printed by the launcher.
- **Enter VR stays disabled.** Open the launcher URL in Quest Browser. The desktop preview displays the scene without a headset.
- **ADB shows unauthorized or no devices.** Unlock the headset, approve the USB debugging prompt, and check the cable and Developer Mode. If multiple devices appear, disconnect the others before running the launcher.
- **curl times out.** Check the bridge terminal and the port printed by the launcher. If the bridge responds with `acknowledged: false`, read its `reason` and check the client's connection indicator.

## Mirror a Codex chat in VR

Start VRBridge normally, then start a chat in the VRBridge project and send your first message. The project instructions tell Codex to register that chat with the running bridge. The last registered chat is the one displayed. If you restart the bridge while staying in the same chat, ask Codex to mirror this chat again.

The panel appears to the right of the square when text is available. It wraps at 80 columns and displays the latest 40 lines. Your messages have a dark blue background. The bridge checks the selected local chat log once a second and forwards changes to connected viewers. Voice text can appear only after Codex writes it to the log. Any connected VRBridge viewer can see the mirrored text. The bridge does not capture audio or create a transcript file.
