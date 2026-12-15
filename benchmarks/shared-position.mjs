// CPU-only viewer workload. No GPU, WebXR pose acquisition or transport.
import { cpus } from 'node:os';
import { Matrix4, Scene } from 'three';
import { createSceneRenderer } from '../client/scene.js';
import { createRegistry } from '../client/operations.js';

const matrix = new Matrix4().makeRotationX(-Math.PI / 4).setPosition(0, 1, 0);
const render = createSceneRenderer(new Scene(), new Map([['leftControllerRay', { status: 'current', matrix }]]));
const registry = createRegistry();
render.registerBehaviors(registry);
const objects = Array.from({ length: 32 }, (_, i) => ({
  id: 'marker-' + i, type: 'group', scale: 1, position: [0,0,0], rotation: [0,0,0,1], visible: true,
}));
const source = { type: 'controller', hand: 'left', button: 'primary', event: 'press',
  intersection: { type: 'rayPlane', plane: { point: [0,0,0], normal: [0,1,0] }, maxDistance: 30 } };
const actions = objects.map(({ id }, i) => ({ type: 'entity.setPosition', target: id,
  position: i ? { ref: 'entityPosition', target: objects[i-1].id } : { ref: 'contactPosition' } }));
await render({ type: 'scene.snapshot', objects, behaviors: { trigger: [{ id: 'test', definition: { source, actions } }] } });
const events = [{ hand: 'left', button: 4, event: 'press' }];
const samples = [];
for (let i = 0; i < 11000; i++) {
  matrix.elements[12] = i % 10;
  const start = performance.now();
  render.tick(i * 1000 / 72, events);
  if (i >= 1000) samples.push(performance.now() - start);
}
const result = await registry.dispatch({ requestId: 'check', operation: 'trigger.inspect', params: { id: 'test' } });
if (result.result?.last?.completed !== 32) throw Error(JSON.stringify(result));
samples.sort((a,b) => a-b);
console.log(cpus()[0].model, process.version, 'median ms', samples[5000], 'p95 ms', samples[9500]);
