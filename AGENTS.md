# VRBridge project instructions

Read [HANDOFF.md](HANDOFF.md) and check Git status before starting work.

## Versioning

- Maintain the project version in [VERSION](VERSION) using `major.minor.patch`.
- Increment the patch once for each completed batch of edits, including documentation-only changes, and include the version change with the edits.
- Change the major or minor version only for an intentional release. Reset the components to its right to zero.

## Before every GitHub push

1. Refresh `HANDOFF.md` with the date, branch, version, changes included in the push, verification performed, and remaining work. Keep it current and use Git history for older details.
2. Commit the refreshed handoff and verify that it is included in the commits being published. Do this for every branch publishing commits, including feature branches and documentation-only pushes.
3. Push the branch.

## Live square commands

Treat color requests and color questions as runtime interactions. Leave the source, version, and browser session alone. Use the running bridge on the Mac. Use the API URL printed by `./start.sh`, which defaults to `http://localhost:8080`.

To change a color, interpret the request as six-digit RGB and send it to the bridge. For “Change the square to blue” run:

```sh
curl --silent --show-error --fail-with-body --max-time 6 \
  -H 'Content-Type: application/json' \
  --data '{"color":"#0000ff"}' http://localhost:8080/color
```

To answer what color the square is, query:

```sh
curl --silent --show-error --fail-with-body --max-time 6 \
  --cacert certs/vrbridge.crt http://localhost:8080/state
```

If the user started `./start.sh --https`, use `https://localhost:8080` and add `--cacert certs/vrbridge.crt` from the repository root. For a CA-signed certificate, use the issuing CA file.

Confirm application only when the POST returns `acknowledged: true`. When several browsers are open, the acknowledgment can be from any one of them. Keep only the headset tab open when confirmation must come from the Quest. If curl cannot reach the bridge, say so. Report a disconnected client or an acknowledgment timeout explicitly and explain that accepted requests remain queued as the desired color for synchronization. For GET, report `appliedColor` as the last acknowledged color. A null value means no color has been confirmed, and `connected: false` means the last acknowledgment is only historical.
