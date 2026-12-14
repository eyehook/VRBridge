// Measure local scene ticks without graphics submission or a live bridge.
import { cpus } from 'node:os';
import { Scene } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';

const bridge = createSceneState({ maxObjects: 128, maxDimension: 20, maxScale: 20 },
  { initial: { objects: [], nextId: 0 }, async save() {}, publish() {} });
async function call(operation, params) {
  const reply = await bridge.execute(operation, params);
  if (!reply.success) throw new Error(reply.error.message);
  return reply.result;
}
const settings = {
  name: 'Courtyard', bounds: { min: [-10,-1,-10], max: [10,7,10] }, resolution: 0.25,
  profile: { radius: 0.3, height: 1.2, maxSlopeDegrees: 30, maxStep: 0.2, maxDrop: 0.3 },
};
const { mapId } = await call('navigation.bake', settings);
const groups = [];
for (let i = 0; i < 8; i++) {
  groups.push(await call('group.create', { label: 'Agent ' + i, position: [-8,0,i-4] }));
}
const original = globalThis.fetch;
let downloads = 0;
globalThis.fetch = async url => {
  downloads++;
  return new Response(await bridge.navigationAsset(url.split('/').pop()));
};
console.log(cpus()[0].model, process.version);
try {
  const ids = [];
  for (const [count, blockers] of [[0,0],[1,0],[8,0],[8,8]]) {
    if (blockers) {
      for (let i = 0; i < blockers; i++) {
        const { id } = await call('scene.create', { type: 'box', collidable: true, position: [-4,2,i-4] });
        await call('animation.create', { targetId: id, property: 'position',
          keyframes: [{ time: 0, value: [0,0,0] }, { time: 10, value: [0,1,0] }] });
      }
      await call('navigation.bake', { ...settings, mapId });
    }
    while (ids.length < count) {
      const i = ids.length;
      const { id } = await call('navigation.create', { groupId: groups[i].id, mapId, speed: 0.8,
        destination: [8,0,i-4], arrivalRadius: 0, autoStart: true, faceRoute: true });
      ids.push(id);
    }
    const render = createSceneRenderer(new Scene()), registry = createRegistry();
    render.registerBehaviors(registry);
    downloads = 0;
    await render(bridge.snapshot().next().value[0]);
    const timings = [];
    for (let i = 0; i <= 900; i++) {
      const before = performance.now();
      render.tick(i * 1000 / 90);
      timings.push(performance.now() - before);
    }
    for (const id of ids) {
      const reply = await registry.dispatch({ operation: 'navigation.inspect', params: { id } });
      if (reply.result?.status !== 'moving' || Math.abs(reply.result.traveled - 8) > 0.001) throw new Error('Unexpected motion');
    }
    const first = timings.shift();
    timings.sort((a, b) => a - b);
    console.log({ count, blockers, downloads, first, p95: timings[854], worst: timings.at(-1) });
  }
} finally {
  globalThis.fetch = original;
}
