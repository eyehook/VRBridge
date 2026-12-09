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

## Live operations

Run `./start.sh` for Quest USB forwarding or `./start.sh --desktop` for a Mac preview. Send commands from the Mac to the printed loopback URL, which defaults to `http://localhost:8080`. Check `GET /state` for `connected`. One browser controls the active session. Close other viewers before issuing Quest-specific commands.

Use `POST /execute` with a JSON operation and optional params. Start with `api.describe` when capabilities are uncertain.

```sh
curl --silent --show-error --fail-with-body --max-time 6 \
  -H 'Content-Type: application/json' \
  --data '{"operation":"api.describe"}' http://localhost:8080/execute
```

Use `scene.list` to identify managed objects when IDs are uncertain. Match by name, type, material, or position and clarify ambiguous matches before mutating. Pass the returned ID to `scene.get`, `scene.update`, or `scene.delete`. For relative size changes, read the current scale and update all three components. List or inspect objects after an interrupted or timed-out mutation before attempting it again.

Positions are meters in the active application world, with Y up and initial forward along negative Z. Rotations are unit quaternions in `[x,y,z,w]` order. For placement at a controller, use `{"relativeTo":"leftController","offset":[0,0,0]}` as the position. For one meter in front of the headset, use `{"relativeTo":"headset","offset":[0,0,-1]}`. An immersive session supplies the tracked devices through `player.getPose`. Use the compatibility `GET /pose` when asked for the current headset pose alone. [API.md](API.md) documents the operations and diagnostic shortcuts.

Fulfill runtime requests through the API while leaving source, version, and the browser session alone. Confirm success only after the client returns `success:true` or the compatibility route returns a confirmed result. Report structured failures, including disconnected or unavailable tracking. A timeout or interrupted connection leaves the outcome unconfirmed.
