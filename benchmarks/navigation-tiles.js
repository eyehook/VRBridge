import { cpus } from 'node:os';
import { capture, runBake } from '../server/navigation.js';
import { validateGraph } from '../client/navigation-format.js';
import { createRouter } from '../client/navigation-route.js';
import { settings } from './navigation-cases.js';
import { objects } from '../test/navigation-fixtures.js';

console.log(cpus()[0].model, process.version);
for (const resolution of [2, 0.25]) {
  const config = { ...settings, resolution, bounds: { min: [-250,-1,-250], max: [250,5,250] } };
  const start = performance.now();
  const input = await capture({ objects: [objects[1]] }, config);
  const { bytes, counts } = await runBake({ ...input, settings: config });
  const baked = performance.now();
  const graph = JSON.parse(new TextDecoder().decode(bytes));
  const summary = { ...config, ...counts };
  validateGraph(graph, summary, input.fingerprint);
  const router = createRouter(summary, graph);
  const ready = performance.now();
  const route = router.find({ start: [-249,0,-249], destination: [249,0,177] });
  if (!route.found) throw new Error(route.reason);
  console.log({ resolution, ...counts, bakeMs: baked - start, loadMs: ready - baked,
    routeMs: performance.now() - ready, length: route.length, peakRssKiB: process.resourceUsage().maxRSS });
}
