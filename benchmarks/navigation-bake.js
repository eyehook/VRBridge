import { cpus } from 'node:os';
import { capture, runBake } from '../server/navigation.js';
import { objects } from '../test/navigation-fixtures.js';

const settings = {
  name: 'Layered courtyard', bounds: { min: [-10, -1, -11], max: [10, 7, 9] }, resolution: 0.25,
  profile: { radius: 0.1, height: 1.2, maxSlopeDegrees: 35, maxStep: 0.2, maxDrop: 0.35 },
};
console.log(cpus()[0].model, process.version);
for (const rows of [[], objects.slice(0, 5)]) {
  const start = performance.now();
  const input = await capture({ objects: rows }, settings);
  const { counts } = await runBake({ ...input, settings });
  console.log({ surfaces: rows.length, ...counts, ms: performance.now() - start });
}
