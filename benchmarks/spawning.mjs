// Run with node --expose-gc benchmarks/spawning.mjs. CPU only, no GPU or bridge transport.
import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { Scene } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';
import gallery from '../examples/shooting-gallery.json' with { type: 'json' };

const server = createSceneState({ maxObjects: 128, maxDimension: 10, maxScale: 20 },
  { initial: { objects: [], nextId: 0 }, async save() {}, publish() {} });
const { aliases } = (await server.execute(gallery.operation, gallery.params)).result;
const templates = [];
for (const name of ['left', 'right']) {
  const { result } = await server.execute('assembly.capture', { name, group: aliases[name] });
  templates.push(result.id);
}
const registry = createRegistry();
const scene = new Scene();
const render = createSceneRenderer(scene);
render.registerBehaviors(registry);
await render(server.snapshot().next().value[0]);
const baseline = scene.children.length;
const run = async actions => {
  const result = await registry.dispatch({ requestId: 'bench', operation: 'action.execute', params: { actions } });
  assert.equal(result.result.error, undefined);
  return result.result;
};
const stats = async () => (await registry.dispatch({ requestId: 'stats', operation: 'spawn.stats', params: {} })).result;
const initial = (await stats()).registrations;
const heap = [];
let peak;
const samples = { createFour: new Float64Array(4000), tick32: new Float64Array(500), retireFour: new Float64Array(4000) };
let created = 0, retired = 0;
let frame = performance.now();
for (let iteration = -10; iteration < 500; iteration++) {
  const ids = [];
  for (let i = 0; i < 8; i++) {
    render.tick(frame += 16);
    const actions = Array.from({ length: 4 }, (_, j) => ({
      type: 'assembly.spawn', target: templates[i % 2], position: [i * 2, 0, -8 - j * 2],
    }));
    const start = performance.now();
    const { spawns } = await run(actions);
    if (iteration >= 0) samples.createFour[created++] = performance.now() - start;
    ids.push(...spawns.map(entry => entry.id));
  }
  assert.equal(ids.length, 32);
  const start = performance.now();
  render.tick(frame += 16);
  if (iteration >= 0) samples.tick32[iteration] = performance.now() - start;
  if (iteration === 0) peak = (await stats()).registrations;
  while (ids.length) {
    const actions = ids.splice(0, 4).map(id => ({ type: 'spawn.despawn', target: { ref: 'spawn', id } }));
    const start = performance.now();
    await run(actions);
    if (iteration >= 0) samples.retireFour[retired++] = performance.now() - start;
  }
  assert.equal(scene.children.length, baseline);
  const result = await stats();
  assert.deepEqual(result.registrations, initial);
  assert.equal(result.active, 0);
  if (global.gc && (iteration + 1) % 50 === 0) {
    global.gc();
    heap.push(process.memoryUsage().heapUsed);
  }
}
console.log({ initial, peak, heap });
console.log(cpus()[0].model, process.version);
for (const [name, values] of Object.entries(samples)) {
  values.sort((a, b) => a - b);
  console.log(name, values.length, 'p50/p95/p99 ms', ...[0.5, 0.95, 0.99].map(q => values[Math.ceil(q * values.length) - 1].toFixed(3)));
}
