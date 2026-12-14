# VRBridge handoff

Last updated December 13, 2026. Branch `main`. Version `0.2.91`.

## Rollercoaster handoff

- Implemented the shared car and rider frame using an animated group, a seat group and runtime `player.attach` and `player.detach` actions. Independent `player.followPath` retains its existing semantics. See [riding a moving group](API.md#riding-a-moving-group).
- Tangent path tracks, synchronized followers and `path.sample` share distance-based roll. Closed paths validate bank continuity modulo 360°. Trigger bindings persist with dependency inspection, cloning, deletion cleanup and atomic validation. The viewer owns attachment, tracking and interruption state. Use `player.inspectAttachment` to inspect them.
- [Hillside circuit](examples/banked-ride.json) provides a complete example batch. Invoke the returned `depart` trigger to board and run one circuit. Arrival releases the rig upright after a two-second dwell.
- Remaining work includes Quest frame timing, headset and hand alignment, tracking recovery, station release and comfort checks on climbs, drops and banked turns. See [measurement notes](benchmarks/banked-ride.md).

## Current state

- The latest spatial work added shared saved paths for player rides, segment casts, line-of-sight triggers, and locomotion diagnostics. See [API.md](API.md#segment-casts-and-line-of-sight).
- The [Hillside startup scene](examples/hillside/scene-data/scene.json) matches the local `scene-data/scene.json`. On a fresh checkout, copy `examples/hillside/scene-data/` to the repository root. Run `./start.sh`, enter VR in Default mode and press right A to ride. The manual departure trigger is also available.

## Verification

- Reopened the startup scene from disk and simulated two right A departures through automatic release using the viewer runtime.
- All 132 Node tests passed including loopback transport, example validation, restore and offline playback, roll interpolation, frame alignment, automatic and explicit pauses, restart, reconnect and dependency cleanup.
- `node benchmarks/banked-ride.js` measured the local CPU update on Apple M2. `git diff --check` passed.
- The user confirmed the Hillside ride works well. Detailed Quest measurements remain outstanding.
