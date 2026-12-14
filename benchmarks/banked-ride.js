import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { Group, PerspectiveCamera, Scene } from 'three';
import { createRegistry } from '../client/operations.js';
import { createPlayerMotion } from '../client/player-motion.js';
import { createSceneRenderer } from '../client/scene.js';
import { createParentTracking } from '../client/tracking.js';
import { createSceneState } from '../server/scene.js';

const { operation, params } = JSON.parse(await readFile(new URL('../examples/banked-ride.json', import.meta.url)));
const state = createSceneState({ maxObjects: 32, maxDimension: 10, maxScale: 10 }, {
  initial: { objects: [], nextId: 0 }, save: async () => {}, publish() {},
});
const batch = await state.execute(operation, params);
assert.ok(batch.success, JSON.stringify(batch.error));
const { drive, depart } = batch.result.aliases;
const { duration } = (await state.execute('animation.get', { id: drive })).result;
const registry = createRegistry();
const rig = new Group();
const tracking = createParentTracking(registry, rig, new PerspectiveCamera(), () => ({}));
const pose = { transform: { position: { x: 0, y: 1.55, z: 0 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } };
const frame = { session: { inputSources: ['left', 'right'].map(handedness => ({ handedness, gripSpace: {} })) },
  getPose: () => pose };
const playerMotion = createPlayerMotion((position, jump, controlled, rotation) => {
  rig.position.copy(position);
  rig.quaternion.copy(rotation);
  rig.updateMatrixWorld(true);
  tracking.rebase(true);
});
const render = createSceneRenderer(new Scene(), tracking.frames, { playerMotion });
render.registerBehaviors(registry);
await render(structuredClone(state.snapshot().next().value[0]));
const start = await registry.dispatch({ operation: 'trigger.invoke', params: { id: depart } });
assert.equal(start.result.completed, 2);
const times = [];
for (let i = 0; i < 11000; i++) {
  const now = start.result.actionMs + duration * 1000 * i / 11000;
  tracking.update(frame, {}, pose);
  const before = performance.now();
  render.tick(now);
  if (i >= 1000) times.push(performance.now() - before);
}
assert.ok(playerMotion.attachment);
times.sort((a, b) => a - b);
console.log({ cpu: cpus()[0].model, node: process.version, duration, medianMs: times[5000], p95Ms: times[9500] });
