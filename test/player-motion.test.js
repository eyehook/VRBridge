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
  rig.rotation.z = Math.PI / 2;
  rig.updateMatrixWorld(true);
  parentTracking.rebase(true);
  for (const device of ['headset', 'leftController']) {
    assert.ok(new Vector3(...read(device)).distanceTo(new Vector3(1.4, 4.1, -5)) < 1e-8);
  }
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
  assert.equal((await call('action.execute', { actions: [invalid] })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('trigger.create', bind([invalid]))).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('action.execute', { actions: [{ type: 'player.teleport', position: [0, 1, Infinity] }] })).error.code,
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
  assert.equal((await run('action.execute', { actions: [teleport] })).completed, 1);
  assert.deepEqual(position.toArray(), [2, 8, 1]);
  assert.equal(motion.riding, false);
  assert.equal(Object.hasOwn(saved, 'playerMotion'), false);
  await run('action.execute', { actions: [route] });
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

test('banked ride batch restores offline, follows the seat and suspends one shared clock', async t => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const { readFile } = await import('node:fs/promises');
  const { operation, params } = JSON.parse(await readFile(new URL('../examples/banked-ride.json', import.meta.url)));
  const limits = { maxObjects: 32, maxDimension: 10, maxScale: 10 };
  let saved;
  const state = createSceneState(limits, { initial: { objects: [], nextId: 0 },
    save: async data => { saved = structuredClone(data); }, publish() {} });
  async function run(operation, params) {
    const reply = await state.execute(operation, params);
    assert.ok(reply.success, JSON.stringify(reply.error));
    return reply.result;
  }
  const preview = await run('scene.validateBatch', params);
  assert.ok(preview.valid, JSON.stringify(preview));
  const { aliases } = await run(operation, params);
  const drive = await run('animation.get', { id: aliases.drive });
  const restored = createSceneState(limits, { initial: saved });
  const playerMotion = createPlayerMotion(() => {});
  const render = createSceneRenderer(new Scene(), new Map(), { playerMotion });
  const registry = createRegistry();
  render.registerBehaviors(registry);
  render.registerDiagnostics(registry);
  await render(structuredClone(restored.snapshot().next().value[0]));
  async function live(operation, params = {}) {
    const reply = await registry.dispatch({ operation, params });
    assert.ok(reply.success, JSON.stringify(reply.error));
    return reply.result;
  }
  const inspect = () => live('player.inspectAttachment');
  assert.equal((await inspect()).attached, false);
  const depart = () => live('trigger.invoke', { id: aliases.depart });
  const start = await depart();
  assert.equal(start.completed, 2, JSON.stringify(start));
  const tick = (seconds, reason) => {
    now = start.actionMs + seconds * 1000;
    render.tick(now, [], reason);
  };
  tick(11);
  const moving = await inspect();
  assert.ok(moving.speed > 0 && moving.rollDegrees > 0, JSON.stringify(moving));
  const seat = await live('scene.inspectTransform', { id: aliases.seat });
  assert.deepEqual(moving.position, seat.world.position);
  const { samples } = await run('path.sample', { id: aliases.route, distances: [moving.distance], orientation: drive.orientation });
  samples[0].rotation.forEach((v, i) => assert.ok(Math.abs(v - moving.rotation[i]) < 1e-6));
  tick(12, 'admin');
  tick(16, 'trackingLost');
  assert.equal((await inspect()).suspensionReason, 'trackingLost');
  tick(17);
  assert.deepEqual((await inspect()).position, moving.position);
  tick(18);
  assert.ok((await inspect()).distance > moving.distance);
  tick(6 + drive.duration - 1);
  assert.equal((await inspect()).speed, 0);
  assert.equal((await inspect()).attached, true);
  tick(6 + drive.duration + 0.1);
  assert.equal((await inspect()).releaseReason, 'detached');
  assert.equal((await depart()).completed, 2);
  tick(40, 'admin');
  await live('action.execute', { actions: [{ type: 'animation.pause', target: aliases.drive }] });
  tick(41);
  assert.equal((await inspect()).playback, 'paused');
  await live('action.execute', { actions: [{ type: 'player.teleport', position: [1, 2, 3] }] });
  assert.equal((await inspect()).attached, false);
});

test('seat labels, offsets, dependencies, control conflicts and live deletion', async () => {
  const playerMotion = createPlayerMotion(() => {});
  const render = createSceneRenderer(new Scene(), new Map(), { playerMotion });
  const registry = createRegistry();
  render.registerBehaviors(registry);
  let rendered;
  const state = createSceneState({ maxObjects: 10, maxDimension: 10, maxScale: 10 }, {
    initial: { objects: [], nextId: 0 }, save: async () => {},
    publish: message => { rendered = render(message); },
    queryViewer: (operation, params) => registry.dispatch({ operation, params }),
  });
  async function run(op, params = {}) {
    const reply = await state.execute(op, params);
    await rendered;
    assert.ok(reply.success, JSON.stringify(reply.error));
    return reply.result;
  }
  const { id } = await run('group.create', { label: 'Seat', position: [2, 1, 0], rotation: [0, 1, 0, 0] });
  const attach = { type: 'player.attach', targetId: 'Seat', localTransform: { position: [0, 1, -1] } };
  const trigger = await run('trigger.create', { source: { type: 'manual' }, actions: [attach] });
  assert.equal(trigger.definition.actions[0].targetId, id);
  assert.equal((await run('scene.dependencies', { kind: 'entity', id })).inbound[0].from.id, trigger.id);
  for (const [op, params] of [
    ['action.execute', { actions: [{ ...attach, localTransform: { rotation: [0, 0, 0, 0] } }] }],
    ['action.execute', { actions: [{ ...attach, suspendWithPlayer: { animationId: 'unknown' } }] }],
    ['parent.set', { children: [id], preserve: 'local', parent: { kind: 'reference', reference: 'player' } }],
    ['scene.update', { id, scale: 2 }],
    ['control.create', { min: 0, max: 1, initial: 0, inputs: [{ thumbstick: { hand: 'left', axis: 'x' }, rate: 1 }],
      tracks: [], playerPosition: { atMin: [0,0,0], atMax: [1,0,0] } }],
    ['animation.create', { targetId: id, property: 'scale', keyframes: [{ time: 0, value: 1 }, { time: 1, value: 2 }] }],
  ]) assert.equal((await state.execute(op, params)).success, false, op);
  await run('action.execute', { actions: [attach] });
  assert.deepEqual((await run('player.inspectAttachment')).position, [2, 2, 1]);
  await run('scene.delete', { cascade: true, id });
  assert.deepEqual(await run('trigger.list'), []);
  assert.equal((await run('player.inspectAttachment')).releaseReason, 'OBJECT_NOT_FOUND');
});

test('suspension freezes banked followers as a set, including after reconnect', async t => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const state = createSceneState({ maxObjects: 10, maxDimension: 10, maxScale: 10 },
    { initial: { objects: [], nextId: 0 }, save: async () => {}, publish() {} });
  const run = async (op, params) => {
    const reply = await state.execute(op, params);
    assert.ok(reply.success, JSON.stringify(reply.error));
    return reply.result;
  };
  const { id: pathId } = await run('path.create', { name: 'Line', path: {
    interpolation: 'linear', closed: false, points: [[0, 0, 0], [0, 0, -10]],
  } });
  const { id: seat } = await run('group.create', { label: 'Lead' });
  const { id: tail } = await run('group.create', { label: 'Rear' });
  const orientation = { mode: 'tangent', roll: { points: [{ distance: 0, degrees: 0 }, { distance: 10, degrees: 90 }] } };
  const { tracks } = await run('animation.create', { pathId, motion: { mode: 'constant-speed', speed: 1 },
    followers: [{ targetId: seat, orientation }, { targetId: tail, orientation, distanceOffset: -1 }] });
  const drive = tracks[0].id;
  const playerMotion = createPlayerMotion(() => {});
  const render = createSceneRenderer(new Scene(), new Map(), { playerMotion });
  const registry = createRegistry();
  render.registerBehaviors(registry);
  render.registerDiagnostics(registry);
  const reconnect = () => render(structuredClone(state.snapshot().next().value[0]));
  await reconnect();
  const { result } = await registry.dispatch({ operation: 'action.execute', params: { actions: [
    { type: 'player.attach', targetId: seat, suspendWithPlayer: { animationId: drive } },
    { type: 'animation.play', target: drive },
  ] } });
  assert.equal(result.completed, 2);
  const rear = async () => (await registry.dispatch({ operation: 'scene.inspectTransform', params: { id: tail } })).result.world;
  render.tick(now += 3000);
  const before = await rear();
  assert.equal(before.position[2], -2);
  render.tick(now += 500, [], 'trackingLost');
  await reconnect();
  render.tick(now += 5000);
  assert.deepEqual(await rear(), before);
  render.tick(now += 1000);
  assert.equal((await rear()).position[2], -3);
  assert.equal(playerMotion.inspectSeat().position[2], -4);
});
