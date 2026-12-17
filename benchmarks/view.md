# Viewing distance and fog · 0.3.31

## Desktop check, December 17, 2026

Headless Chrome on Apple M2 (ANGLE Metal), WebGL at 512 × 512, 90° vertical field of view. A black 40 m square facing the camera at 10 m filled the viewport. With white fog from 10 to 15 m, the center and right edge red channels were 0 and 234 of 255. Both were 0 with fog off. This checks radial interpolation across a large triangle at constant forward depth.

Adding 1,024 instanced standard-material cubes at 9 m and using a 30 m far plane, four runs of 40 frames each gave median times of 0.6, 0.5, 0.4 and 0.4 ms with fog off, on, on and off. Each run warmed up once. Timing includes two synchronous pixel reads per frame. The spread and clock precision preclude resolving a fog overhead. Particle shader variants compiled but the timing workload contained no live particles.

## Quest 3 qualification pending

No headset was attached and the local bridge was offline. The shader adds an interpolated camera-space position, length, smoothstep and color blend when enabled. It adds no render pass. Increasing the far plane can increase visible geometry and overdraw. Fully fogged geometry still draws.

On Quest 3, use a fixed refresh rate and render scale. Repeat the same 60-second head sweep three times per setting after warmup. Use a 400 m square terrain, 10,000 instances distributed to 350 m, opaque landmarks at 100 and 300 m, a gradient sky and 2,000 overlapping normal and additive particles. Compare 50 m and 350 m with fog off, then 350 m with fog from 100 to 300 m. Record median and p95 GPU and application frame times, missed frames, draw calls and triangles. Record first-toggle stalls separately. Verify both eyes during lateral motion, clear sky, particle fade, live reset and reload. Repeat on flat ground with automatic clipping.
