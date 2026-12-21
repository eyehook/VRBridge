# Directional shadow maps · 0.3.52

## Architecture

The server validates portable VRSM data and serializes authored edits during an isolated CPU bake. The worker uses the shared hierarchy and primitive definitions. The geometry fingerprint and scene-specific dependencies are in a separate hashed bake record, so identical depth bytes deduplicate across selections. Assignment uses the usual validated save path. Inspection reads saved inputs on demand. The viewer independently checks the evaluated light pose.

Each viewer loads a reference-counted texture. Projection and decoding are shared with the worker. The renderer feeds the existing per-light depth comparison and removes baked lights from refresh scheduling. Both eyes can use the same texture. Capture uses an isolated texture with the same pixels. No runtime authoring service or executable scene payload is needed. See [the API and limits](../api/shadows.md).

## Desktop observation · December 20, 2026

Apple M2, headless Chrome, requested 1280 × 720 window. Local stationary orrery with 217 objects, 228 placements, 87 caster objects or collections, 25 receivers, hemisphere, luminous Sun with an unshadowed point light, and a directional light centered at [0,3,-11] with ray [0.45,-1,-0.34] normalized. Coverage half-width 14 m, 1024² map, dynamic cap 15 Hz. Desktop rig teleported to [0,2.45,-1.4] for an unobstructed view. Each row is one warm 15-second diagnostics.profile sample with 901 frames, roughly 60 Hz, 164 main draws and 12,654 triangles. For the motion comparison only, rotate the Mercury drive cylinder around Y once every five seconds.

| Mode | Moving cylinder | Frame interval median / p95 ms | CPU median / p95 ms | Shadow draws | Updates/s |
| --- | --- | --- | --- | ---: | ---: |
| Off | No | 16.7 / 16.7 | 1.4 / 2.9 | 0 | 0 |
| Dynamic | No | 16.7 / 16.8 | 1.4 / 2.8 | 0 | 0 |
| Baked | No | 16.7 / 16.7 | 1.1 / 2.8 | 0 | 0 |
| Dynamic | Yes | 16.7 / 16.7 | 2.9 / 4.7 | 17,139 | 13.12 |
| Baked | Yes | 16.7 / 16.7 | 3.0 / 3.8 | 0 | 0 |

The stationary dynamic map already reuses its first pass. Motion caused repeated invalidations with median 1.2 ms CPU submission per dynamic update. Baking removes that work but freezes the cylinder silhouette. These single observations do not establish a frame rate gain. The temporary track was removed.

A repeat bake including worker startup and deduplicated storage without assignment took 64.2 ms. Fresh Chrome profiles recorded 47.0 ms baked and 29.1 ms dynamic for the viewer snapshot operation. This excludes page startup, later instance messages and first GPU draw. VRSM size is 2,097,224 bytes. Estimated RGBA8 texture payload is 4 MiB plus a CPU copy. Actual GPU allocations and GPU timings were not measured. A 1280 × 720 baked PNG was byte-identical after restart. Only 18 RGB pixels differed between baked and dynamic captures at the same stationary pose.

## Outstanding checks

Repeat the table on Quest 3 at 90 Hz. Record GPU and CPU timings, first render, missed frames, stereo alignment, memory during replacement and capture, and time to usable scene. Walk a receiving mesh through shadows after disconnect. Verify terrain at tile boundaries and projection edges. Desktop testing covered local cached rendering and asset failures. Headset behavior remains unverified.
