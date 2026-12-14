# VRBridge handoff

December 14, 2026 · `main` · `0.3.0`

## Changes in this push

Version 0.3.0 marks the group navigation release. This push also removes the retired feedback notes and records the Quest rover checks below.

## Verified on Quest

- The courtyard rover traveled four meters, reached its destination, and ran both arrival actions. The arrival counter was one.
- A closing door stopped the rover and fired one blocked event. The rover held position after the door reopened. A new request reached the destination and fired one arrival event.
- The temporary door test scene elements were removed. The original courtyard map was rebaked and its route was verified. The courtyard scene remains in local `scene-data/` for `./start.sh`.

The [navigation qualification report](benchmarks/navigation-release.md#quest-procedure-and-release-gate) tracks the separate Quest performance measurements, which remain open.
