# Prism | VRBridge 0.2.65

[Saved game](examples/prism/scene-data/scene.json) · December 13, 2026

## Play

The local scene-data directory is ready. On another checkout, stop the bridge, back up any existing scene-data directory and copy examples/prism/scene-data into the project root as scene-data. Run `./start.sh`, open the printed URL on Quest and enter VR in Default mode.

Press right A to serve. Tilt the left stick to slide the paddle. Tilt farther to move faster and release to stop in place. Catch the white ball and clear all 24 prisms. Hit the center to send it straight up. Aim toward either edge for a wider angle, up to 60° from vertical. Mint lights count hits and pink bars show remaining lives. After a miss press A again. The paddle disappears on victory or after three misses. Reload the viewer for a new round.

## What worked

Prism uses only public operations. Its saved scene needs no external assets or helper process. One motion drives the ball. Each brick has a one-shot collision trigger that reflects the ball, hides the brick and increments the score. Thresholds light the score strip and stop play on victory. The paddle uses [contact mapping](API.md#mapping-contact-position-to-actions) to set the return angle without changing ball speed. The drain resets the motion and costs one life.

## Suggested improvements in priority order

1. **Contact response implemented in 0.2.63.** [Kinematic motion and collision events](API.md#kinematic-motion-and-collision-events) replace four nested translations and their direction switches. The contact normal distinguishes side, face and corner strikes. The same API supports sensors, sliding and stopping. The sweep assumes linear target translation and samples orientation once per frame.
2. **Continuous control implemented in 0.2.62.** One [bounded control](API.md#bounded-controls-and-reversible-playback) replaces the four lane triggers. The paddle starts centered, ignores the first 15% of left stick X deflection and moves at up to 2 m/s. Its center stops at ±0.805 m so the edges meet the rails.
3. **Per-target consumption and reset.** Support once per target on ordered spatial lists and a local action to rearm a named set of triggers. Matched visibility already works, but list-wide consumption cannot count each brick once. A replay binding also needs to restore visibility, state and playheads. Keep consumption viewer-local and inspectable per target.
4. **Authoring and diagnostics.** Document the full definition wrapper for trigger.update with an example. Add a compact relationship query showing trigger names and resolved target names alongside IDs. Validation accepted a rail bound to a lane marker and a loss action bound to the wrong trigger. Both were valid references. A named summary would make these mistakes easier to spot.

Keep extensions optional, server-validated and serializable with existing defaults. Run them in the viewer without connectivity. Preserve authored ordering on reload and separate live diagnostics from saved configuration.

## Verification and limits

After a bridge restart, headless Chrome restored one motion, one paddle track and 57 triggers. A right-side paddle placement and a serve through the API produced two brick hits with three lives remaining. The latest contact reported a downward normal and no step limit was reached.

In 0.2.64, seven paddle positions produced the expected return angles with unchanged speed. Mapping tests also covered moving, rotated, scaled and offset targets. Automated play with simulated thumbstick input at 90 Hz cleared all 24 bricks on one serve without reaching the contact budget. A separate centered-paddle run missed the first return and verified life loss and serve reset. A frame-boundary regression test guards against counting a pass-through twice.

On Apple M2 with Node.js 24.22.3, 128 controls with one bound track each and alternating ±0.6 deflection took 1.87 µs median and 1.99 µs p95 per update across 100 batch averages of 1,000 updates after warmup. This measures integration and playhead writes only, excluding XR sampling, transform evaluation and rendering.

On Apple M2 with Node.js 24.22.3, a simulated 90 Hz winning round measured 6.21 µs median and 11.63 µs p95 for 10,058 viewer ticks after the first 1,000 ticks. This includes scene evaluation, controls, collision tests and trigger actions. It excludes GPU rendering, WebXR sampling and display latency.

On Quest 3, verify physical controls and disconnected play. Compare idle and active frame times, missed frames and stick-to-paddle latency with 24 bricks, then repeat with denser targets and simultaneous contacts.
