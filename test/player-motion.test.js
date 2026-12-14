import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, PerspectiveCamera, Scene, Vector3 } from 'three';
import { createRegistry } from '../client/operations.js';
import { createPlayerMotion } from '../client/player-motion.js';
import { createSceneRenderer } from '../client/scene.js';
import { createParentTracking } from '../client/tracking.js';
import { createSceneState } from '../server/scene.js';

const route = {
  type: 'player.followPath',
  path: { points: [[0, 2, 0], [0, 5, 0], [4, 5, 0]], interpolation: 'linear', closed: false },
  motion: { mode: 'distance-time', units: 'normalized', keyframes: [
    { time: 0, distance: 0 }, { time: 2, distance: 3 / 7 },
    { time: 3, distance: 3 / 7 }, { time: 5, distance: 1 },
  ] },
};

test('player movement follows 3D path timing and supports stop, replacement and restart', () => {
  const position = new Vector3();
  const jumps = [];
  const motion = createPlayerMotion((positionOnPath, jump) => {
    position.copy(positionOnPath);
    if (jump) jumps.push(position.toArray());
  });
  assert.equal(motion.placed, false);
  motion.execute(route);
  assert.equal(motion.riding, true);
  assert.deepEqual(position.toArray(), [0, 2, 0]);
  motion.advance(1);
  assert.deepEqual(position.toArray(), [0, 3.5, 0]);
  motion.advance(1.75);
  assert.deepEqual(position.toArray(), [0, 5, 0]);
  assert.throws(() => motion.execute({ ...route, path: { ...route.path, points: [[0, 0, 0], [0, 0, 0]] } }),
    { code: 'INVALID_PARAMETERS' });
  motion.advance(1.25);
  assert.deepEqual(position.toArray(), [2, 5, 0]);
  motion.execute({ type: 'player.stop' });
  motion.advance(3);
  assert.deepEqual(position.toArray(), [2, 5, 0]);
  motion.execute(route);
  motion.advance(12);
  assert.deepEqual(position.toArray(), [4, 5, 0]);
  assert.equal(motion.riding, false);
  assert.equal(motion.placed, true);
  motion.execute(route);
  motion.execute({ type: 'player.teleport', position: [2, 12, -8] });
  motion.advance(3);
  assert.deepEqual(position.toArray(), [2, 12, -8]);
  assert.deepEqual(jumps, [[0, 2, 0], [0, 2, 0], [0, 2, 0], [2, 12, -8]]);
  motion.reset();
  assert.equal(motion.placed, false);
});

test('a position jump refreshes tracked parenting before the next XR sample', () => {
  const rig = new Group();
  const camera = new PerspectiveCamera();
  const parentTracking = createParentTracking(createRegistry(), rig, camera, () => ({}));
  const pose = { transform: { position: { x: 0.1, y: 1.6, z: 0 }, orientation: rig.quaternion } };
  const input = { handedness: 'left', gripSpace: {} };
  const frame = { session: { inputSources: [input] }, getPose: () => pose };
  parentTracking.update(frame, {}, pose);
  rig.position.set(3, 4, -5);
  rig.updateMatrixWorld(true);
  parentTracking.translate(rig.position, true);
  const read = (ref, key = 'matrix') => new Vector3().setFromMatrixPosition(parentTracking.frames.get(ref)[key]).toArray();
  assert.deepEqual(read('player'), [3, 4, -5]);
  assert.deepEqual(read('headset'), [3.1, 5.6, -5]);
  assert.deepEqual(read('leftController', 'yawMatrix'), [3.1, 5.6, -5]);
  assert.equal(parentTracking.frames.get('rightController').status, 'unavailable');
});

test('player actions validate, persist as bindings, and execute locally from triggers', async () => {
  const scene = new Scene();
  const position = new Vector3();
  const motion = createPlayerMotion(next => position.copy(next));
  const render = createSceneRenderer(scene, new Map(), { playerMotion: motion });
  const registry = createRegistry();
  render.registerBehaviors(registry);
  let rendered;
  let saved;
  const state = createSceneState({ maxObjects: 10, maxDimension: 10, maxScale: 10 }, {
    initial: { objects: [], nextId: 0 },
    save: async value => { saved = structuredClone(value); },
    publish: message => { rendered = render(message); },
    queryViewer: (operation, params) => registry.dispatch({ operation, params }),
  });
  async function call(operation, params) {
    const result = await state.execute(operation, params);
    await rendered;
    return result;
  }
  async function run(operation, params) {
    const reply = await call(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }

  const invalid = { ...route, motion: { mode: 'constant-speed', speed: Number.MIN_VALUE } };
  const bind = actions => ({ source: { type: 'manual' }, actions });
  assert.equal((await call('action.execute', invalid)).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('trigger.create', bind([invalid]))).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('action.execute', { type: 'player.teleport', position: [0, 1, Infinity] })).error.code,
    'INVALID_PARAMETERS');

  const obj = await run('scene.create', { type: 'box' });
  const teleport = { type: 'player.teleport', position: [2, 8, 1] };
  const trigger = await run('trigger.create', bind([{ type: 'entity.setVisible', target: obj.id, value: false }, teleport, route]));
  await run('scene.delete', { id: obj.id });
  assert.deepEqual(saved.behaviors.trigger[0].definition.actions, [teleport, route]);
  assert.equal((await run('trigger.invoke', { id: trigger.id })).completed, 2);
  assert.deepEqual(position.toArray(), [0, 2, 0]);
  motion.advance(1);
  assert.deepEqual(position.toArray(), [0, 3.5, 0]);
  assert.equal((await run('action.execute', teleport)).applied, true);
  assert.deepEqual(position.toArray(), [2, 8, 1]);
  assert.equal(motion.riding, false);
  assert.equal(Object.hasOwn(saved, 'playerMotion'), false);
  await run('action.execute', route);
  await run('scene.clear', {});
  assert.equal(motion.riding, false);
});

test('vehicle and rider share a saved world route after restart and disconnect', async () => {
  const limits = { maxObjects: 10, maxDimension: 10, maxScale: 10 };
  let saved;
  const state = createSceneState(limits, { initial: { objects: [], nextId: 0 },
    save: async data => { saved = structuredClone(data); }, publish() {} });
  async function run(op, params) {
    const reply = await state.execute(op, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const { id: pathId } = await run('path.create', { name: 'lift', path: route.path });
  const ride = { type: route.type, pathId, motion: route.motion };
  const bind = actions => ({ source: { type: 'manual' }, actions });
  for (const bad of [{ ...ride, space: 'parent' }, { ...ride, path: route.path }, { ...ride, pathId: 'missing' }]) {
    assert.equal((await state.execute('trigger.create', bind([bad]))).success, false);
  }
  const trigger = await run('trigger.create', bind([ride]));
  assert.equal((await state.execute('path.delete', { id: pathId })).success, false);
  const { id } = await run('scene.create', { type: 'box' });
  const track = await run('animation.create', { targetId: id, property: 'position', pathId, motion: route.motion });
  await run('trigger.replace', { id: trigger.id, definition: bind([{ type: 'animation.play', target: track.id }, ride]) });
  assert.equal((await run('scene.dependencies', { kind: 'path', id: pathId })).inbound.length, 2);
  assert.equal((await run('scene.summary', {})).triggers[0].actions[1].pathId, pathId);
  const restored = createSceneState(limits, { initial: saved });
  const position = new Vector3();
  const playerMotion = createPlayerMotion(next => position.copy(next));
  const render = createSceneRenderer(new Scene(), new Map(), { playerMotion });
  const registry = createRegistry();
  render.registerBehaviors(registry);
  render.registerDiagnostics(registry);
  await render(structuredClone(restored.snapshot().next().value[0]));
  const invoke = await registry.dispatch({ operation: 'trigger.invoke', params: { id: trigger.id } });
  assert.equal(invoke.result.completed, 2);
  playerMotion.advance(1);
  render.tick(invoke.result.actionMs + 1000);
  const sample = await registry.dispatch({ operation: 'scene.inspectTransform', params: { id } });
  assert.ok(position.distanceTo(new Vector3().fromArray(sample.result.world.position)) < 1e-6);
  assert.deepEqual(position.toArray(), [0, 3.5, 0]);
});
