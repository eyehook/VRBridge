# VRBridge handoff

Last updated December 14, 2026. Branch `main`. Version `0.2.95`.

## Basic sound support

- [Sound effects](API.md#sound-effects) covers WAV and MP3 upload, listing, deletion and inspection. Include `scene-data/sounds/` when moving a scene. The viewer preloads up to 64 clips totaling 120 seconds.
- Use `sound.play` and `sound.stop` in trigger lists or through `action.execute`. The viewer supports 16 overlapping voices, named channels, loops and spatial anchors that follow evaluated transforms. Playback runs offline and remains temporary.
- Saved triggers protect referenced assets. Inspect links through `scene.summary` and `scene.dependencies`. Use `sound.inspect` for activation and playback state and `diagnostics.sceneLoad` for asset failures.

## Verification and remaining work

- All 139 Node tests passed, including upload and restart, dependency protection, controller and pressable playback, offline restore, animated parents, cloning and tracking interruptions. Git whitespace checks passed.
- [Chrome benchmark](benchmarks/sound.md) decoded both formats and verified stereo output. On Apple M2, updating 16 moving sources took 0.020 ms median and 0.030 ms p95.
- Verify Quest audio activation, direction, tracking recovery, frame timing and press-to-audio latency with one and sixteen voices. The desktop benchmark excludes audio mixing and device latency.
