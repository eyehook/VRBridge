import { cpus } from 'node:os';
import { createRouter } from '../client/navigation-route.js';
import { verifyPayload } from '../server/navigation-storage.js';
import { capture, runBake } from '../server/navigation.js';
import { objects } from '../test/navigation-fixtures.js';

const settings = {
  name: 'Layered courtyard', bounds: { min: [-10, -1, -11], max: [10, 7, 9] }, resolution: 0.25,
  profile: { radius: 0.1, height: 1.2, maxSlopeDegrees: 35, maxStep: 0.2, maxDrop: 0.35 },
};
const input = await capture({ objects: objects.slice(0, 5) }, settings);
const { counts, bytes, checksum } = await runBake({ ...input, settings });
const summary = { ...settings, ...counts, mapId: 'courtyard', generation: 1 };
const start = performance.now();
const router = createRouter(summary, verifyPayload({ summary, checksum, fingerprint: input.fingerprint }, bytes));
console.log(cpus()[0].model, process.version, { ...counts, loadMs: performance.now() - start });
for (const query of [
  { start: [-9.94,0,8.93], destination: [9.94,0,-10.93] },
  { start: [0,0,0], destination: [0,3.36,-8] },
]) {
  const samples = [];
  let route;
  for (let i = 0; i < 105; i++) {
    const before = performance.now();
    route = router.find(query);
    if (!route.found) throw new Error(route.reason);
    if (i >= 5) samples.push(performance.now() - before);
  }
  samples.sort((a, b) => a - b);
  console.log({ ...query, waypoints: route.waypoints.length, length: route.length,
    medianMs: samples[49], p95Ms: samples[94], worstMs: samples[99] });
}
