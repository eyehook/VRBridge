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

You can also double-click `Start-VR.command` in Finder. The launcher establishes the ADB reverse mapping, starts the bridge in the foreground, and prints the browser and Codex API URLs. In Quest Browser, open <http://localhost:8080/> and select **Enter VR**. The address is forwarded from the headset to the Mac over USB. Browser localhost is a secure context for WebXR, so the USB setup needs no HTTPS certificate.

Keep the cable connected. Press **Ctrl+C** to stop the server. Only one project can serve port 8080 at a time. Stop the other project's launcher first, or use `PORT=8090 ./start.sh` and open the port it prints.

For a desktop-only preview, run `./start.sh --desktop` and open <http://localhost:8080/> on the Mac.

## Optional Quest 3 setup over Wi-Fi

Use `./start.sh --https` to serve HTTPS/WSS over Wi-Fi. Put the Mac and Quest on the same private network and find the Mac's Wi-Fi IP in **System Settings → Wi-Fi → Details → TCP/IP**. Create a local certificate from the repository root, replacing the example IP with yours.

```sh
LAN_IP=192.168.1.42
mkdir -p certs
cat > certs/openssl.cnf <<CONFIG
[req]
distinguished_name = dn
x509_extensions = extensions
prompt = no
[dn]
CN = VRBridge Local Development
[extensions]
subjectAltName = DNS:localhost,IP:127.0.0.1,IP:${LAN_IP}
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
CONFIG
openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
  -keyout certs/vrbridge.key -out certs/vrbridge.crt -config certs/openssl.cnf
chmod 600 certs/vrbridge.key
```

Repeat certificate setup if the IP changes or the certificate expires.

With the certificate in place, run `./start.sh --https` and open the **Quest 3 browser** URL it prints. If Quest Browser rejects the local certificate, use the USB workflow above. [Meta WebXR sample and HTTPS setup](https://github.com/meta-quest/webxr-first-steps#readme)

## Test commands from the Mac

```sh
curl --silent --show-error --fail-with-body http://localhost:8080/state
curl --silent --show-error --fail-with-body --max-time 6 \
  -H 'Content-Type: application/json' \
  --data '{"color":"#0000ff"}' http://localhost:8080/color
curl --silent --show-error --fail-with-body http://localhost:8080/state
```

If using the optional HTTPS launcher, switch the URLs to `https://localhost:8080` and add `--cacert certs/vrbridge.crt` from the repository root. For a CA-signed certificate, use the issuing CA file.

`POST /color` accepts six-digit hexadecimal RGB. A valid request returns `accepted`, `connected` at dispatch, `acknowledged`, `commandId`, `requestedColor`, and a `reason` of `acknowledged`, `disconnected`, or `timeout`. The request returns on the first matching client acknowledgment or after three seconds. Invalid input gets a 4xx response. The server remembers the requested color when no client responds. Each newly connected client receives and acknowledges that color automatically.

`GET /state` reports `connected`, `requestedColor`, and `appliedColor`. The applied color is the latest acknowledged color, or null before any acknowledgment. While disconnected, a non-null applied color represents the last confirmation. State resets when the server restarts.

## Use Codex

With the bridge and scene running, ask Codex **“Change the square to blue.”** Then ask **“What color is the square?”** Codex uses the commands in [AGENTS.md](AGENTS.md) and reports the acknowledgment. The running scene stays open throughout. Close desktop clients if you want to establish that an acknowledgment came from Quest specifically.

## Troubleshooting

- **Quest cannot open the page.** Check the Mac's current LAN IP, port, firewall, and Wi-Fi client isolation. If the Mac IP changed, create a new certificate with the updated IP in its subject alternative names.
- **The page loads but keeps retrying.** For LAN use, confirm the URL starts with HTTPS and inspect the browser console for WSS or certificate failures. Try the USB localhost path if the headset refuses the local certificate.
- **Enter VR stays disabled.** Use Quest Browser with HTTPS or USB-forwarded localhost. On a desktop without an XR device, the regular scene still works.
- **ADB shows unauthorized or no devices.** Unlock the headset, approve the USB debugging prompt, and check the cable and Developer Mode. If multiple devices appear, disconnect the others before running the launcher.
- **curl times out or reports a certificate error.** Check the bridge terminal, port, scheme, and certificate file. If the bridge responds with `acknowledged: false`, read its `reason` and check the client's connection indicator.
