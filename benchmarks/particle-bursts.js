// CPU scheduling only. The virtual clock advances by one frame per call.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Group } from 'three';
import { createParticleRenderer } from '../client/particle-renderer.js';

const scene = JSON.parse(await readFile(new URL('../examples/duck-gallery/scene-data/scene.json', import.meta.url)));
const { particles } = scene.objects.find(o => o.particles);
const origin = [1, 1.5, -3];
const normal = process.argv.includes('--contact-normal') ? [0.6, 0, 0.8] : undefined;
for (const interval of [350, 1000 / 90]) {
  const emitter = createParticleRenderer(new Group());
  emitter.configure(particles);
  emitter.tick(0, true, true);
  const samples = [];
  let skipped = 0;
  for (let i = 1; i <= 12000; i++) {
    const time = i * interval;
    const start = performance.now();
    const result = emitter.burst(12, origin, time, normal);
    emitter.tick(time, true, true);
    const elapsed = performance.now() - start;
    if (i > 2000) {
      samples.push(elapsed);
      skipped += result.skipped;
    }
  }
  assert.equal(skipped > 0, interval < 350);
  samples.sort((a, b) => a - b);
  console.log({ interval, contactNormal: Boolean(normal), skipped, medianMs: samples[5000], p95Ms: samples[9500] });
  emitter.dispose();
}
