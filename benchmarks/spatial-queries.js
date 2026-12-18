// Disposable world, real operation validation, in-process viewer, no network.
import assert from 'node:assert/strict';
import { Scene } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';

async function measure(count) {
  const registry = createRegistry();
  const render = createSceneRenderer(new Scene(), new Map());
  render.registerBehaviors(registry);
  const state = createSceneState(
    { maxDimension: 100, maxObjects: 256, maxScale: 20 },
    {
      initial: { objects: [], nextId: 0 },
      save: async () => {},
      publish: () => {},
      queryViewer: (operation, params) => registry.dispatch({ operation, params }),
    },
  );
  async function run(operation, params) {
    const reply = await state.execute(operation, params);
    assert.ok(reply.success, reply.error?.message);
    return reply.result;
  }
  for (let i = 0; i < count; i++) {
    const { id: target } = await run('scene.create', {
      type: 'box',
      position: [i % 16, 1, Math.floor(i / 16) * 2],
    });
    await run('physics.create', { target, body: 'fixed', colliders: [{ shape: 'box', size: [0.5, 2, 0.5] }] });
  }
  for (const message of state.snapshot()) await render(...message);
  const segment = { from: [-5, 1, 0], to: [20, 1, 0] };
  const tests = [
    ['physics.raycast', segment],
    ['physics.raycastAll', segment],
    ['physics.shapeCast', { ...segment, shape: { type: 'sphere', radius: 0.25 } }],
  ];
  if (count === 1) {
    const { id: mapId } = await run('navigation.bake', {
      settings: {
        name: 'Test',
        bounds: { min: [-10, -1, -10], max: [10, 5, 10] },
        resolution: 0.2,
        profiles: [{ id: 'walker', radius: 0.3, height: 1.7, step: 0.2, slope: 30 }],
      },
    });
    const selection = { mapId, profile: 'walker', start: [-2, 0, 0] };
    tests.push(
      ['navigation.raycast', { ...selection, destination: [12, 0, 0] }],
      ['navigation.distanceToWall', { ...selection, radius: 12 }],
      ['navigation.moveAlongSurface', { ...selection, destination: [3, 0, 0] }],
    );
  }
  for (const [op, params] of tests) {
    const times = [];
    for (let i = 0; i < 550; i++) {
      const start = performance.now();
      const r = await run(op, params);
      if (i >= 50) times.push(performance.now() - start);
      assert.ok(r.hit || r.hits?.length || r.found);
    }
    times.sort((a, b) => a - b);
    console.log(count, op, ...[249, 474, 494].map(i => times[i].toFixed(4)));
  }
  await render({ type: 'scene.clear' });
}
console.log('colliders operation p50_ms p95_ms p99_ms');
for (const count of [1, 32, 128]) await measure(count);
