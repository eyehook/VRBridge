import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Matrix4, Scene, Vector3 } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createParentTracking } from '../client/tracking.js';
import { resolvePosition } from '../client/position.js';
import { createSceneState } from '../server/scene.js';

const set = (target, position) => ({ type: 'entity.setPosition', target, position });
const pivot = target => ({ ref: 'entity', id: target });
const plane = { type: 'rayPlane', plane: { point: [0,0,0], normal: [0,2,0] }, maxDistance: 5 };
const ray = { ...plane, ray: { source: 'leftController' } };
const source = { type: 'controller', hand: 'left', button: 'primary', event: 'press', intersection: plane };
const near = (a, b) => assert.ok(Math.hypot(...a.map((x,i) => x-b[i])) < 1e-8, a + ' vs ' + b);

test('current grip and target ray remain distinct through rig movement and tracking loss', () => {
  const rig = new Group();
  const tracking = createParentTracking(createRegistry(), rig, new Group());
  const grip = new Group(), pointer = new Group();
  grip.position.set(3,2,1);
  grip.rotation.y = Math.PI / 2;
  pointer.position.set(0,2,0);
  pointer.rotation.x = -Math.PI / 4;
  const input = { handedness: 'left', gripSpace: grip, targetRaySpace: pointer, targetRayMode: 'tracked-pointer' };
  tracking.update({ session: { inputSources: [input] }, getPose: transform => ({ transform }) }, {}, { transform: rig });
  const resolve = ({ ref }) => {
    const frame = tracking.frames.get(ref);
    return frame.status === 'current' && frame.matrix;
  };
  near(resolvePosition({ ref: 'leftController', offset: [0,0,-1] }, resolve), [2,2,1]);
  near(resolvePosition(ray, resolve), [0,0,-2]);
  tracking.translate({ x: 1, y: 0, z: 0 }, true);
  near(resolvePosition(ray, resolve), [1,0,-2]);
  assert.throws(() => resolvePosition({ ...ray, maxDistance: 1 }, resolve), { code: 'OUT_OF_RANGE' });
  tracking.update();
  assert.throws(() => resolvePosition(ray, resolve), { code: 'TRACKING_UNAVAILABLE' });
});

test('world pivot assignment, same-list reads, reset, misses and immutable contact', async () => {
  const registry = createRegistry();
  const matrix = new Matrix4().makeRotationX(-Math.PI / 4).setPosition(0,2,0);
  const frames = new Map([['leftControllerRay', { status: 'current', matrix }]]);
  const teleports = [];
  const playerMotion = { followControl() {}, stop() {}, execute(action) {
    teleports.push(action.position);
    matrix.setPosition(4,2,0);
  } };
  const render = createSceneRenderer(new Scene(), frames, { playerMotion });
  render.registerBehaviors(registry);
  render.registerDiagnostics(registry);
  async function run(operation, params) {
    const reply = await registry.dispatch({ requestId: 'test', operation, params });
    assert.ok(reply.success, JSON.stringify(reply.error));
    return reply.result;
  }
  const read = id => run('scene.inspectTransform', { id });
  const group = { type: 'group', position: [0,0,0], scale: 1, visible: true, rotation: [0,0,0,1] };
  const hit = { ref: 'contactPosition' };
  const actions = [{ type: 'player.teleport', position: hit }, set('b', hit), set('c', ray)];
  const trigger = [{ id: 'x', definition: { source, actions, once: true, cooldown: 10 } }];
  await render({ type: 'scene.snapshot', behaviors: { trigger }, objects: [
    { ...group, id: 'a', scale: 2, position: [1,0,0], rotation: [0,1,0,0] },
    { ...group, id: 'b', parent: { kind: 'group', id: 'a', orientationInheritance: 'full' } },
    { ...group, id: 'c' },
  ] });
  const batch = actions => run('action.execute', { actions });
  const result = await batch([set('b', [3,4,6]), set('c', pivot('b')), set('a', [2,0,0])]);
  assert.equal(result.completed, 3);
  near((await read('c')).world.position, [3,4,6]);
  near((await read('b')).positionOverride, [-1,2,-3]);
  near((await read('b')).world.position, [4,4,6]);
  await run('action.execute', { actions: [{ type: 'entity.resetPosition', target: 'b' }] });
  near((await read('b')).world.position, [2,0,0]);
  const event = [{ hand: 'left', button: 4, event: 'press' }];
  matrix.setPosition(0,-1,0);
  render.tick(0, event);
  const missed = await run('trigger.inspect', { id: 'x' });
  assert.equal(missed.lastIntersection.code, 'NO_INTERSECTION');
  assert.equal(missed.consumed, false);
  assert.equal(missed.cooldownRemaining, 0);
  const failed = await batch([set('a', [1,0,0]), set('c', ray), set('c', [0,0,0])]);
  assert.equal(failed.error.index, 1);
  assert.equal(failed.error.code, 'NO_INTERSECTION');
  assert.equal(failed.remaining, 1);
  near((await read('c')).world.position, [3,4,6]);
  matrix.setPosition(0,2,0);
  render.tick(20, event);
  render.tick(30, event);
  assert.equal(teleports.length, 1);
  near(teleports[0], [0,0,-2]);
  near((await read('b')).world.position, [0,0,-2]);
  near((await read('c')).world.position, [4,0,-2]);
  matrix.setPosition(1000001,2,0);
  assert.equal((await batch([set('c', ray)])).error.code, 'POSITION_OUT_OF_BOUNDS');
});

test('a grip ray places a dot at the end of the rendered segment', async () => {
  const registry = createRegistry();
  const grip = new Matrix4().makeRotationX(-Math.PI / 4).setPosition(1, 2, 3);
  const targetRay = new Matrix4().makeRotationX(-Math.PI / 2).setPosition(0, 2, 0);
  const scene = new Scene();
  const render = createSceneRenderer(scene, new Map([
    ['rightController', { status: 'current', matrix: grip }],
    ['rightControllerRay', { status: 'current', matrix: targetRay }],
  ]));
  render.registerBehaviors(registry);
  const box = { type: 'box', geometry: { width: 0.01, height: 0.01, depth: 0.5 },
    position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1], visible: true,
    material: { color: '#ff0000', roughness: 0.5, metalness: 0, opacity: 1 } };
  await render({ type: 'scene.snapshot', objects: [{ ...box, id: 'beam' }, { ...box, id: 'dot' }] });
  const projection = { ...plane, ray: { source: 'rightController', pose: 'grip' } };
  const segment = { type: 'entity.setSegment', target: 'beam', fromController: 'rightController',
    position: pivot('dot') };
  const execute = actions => registry.dispatch({
    requestId: 'segment', operation: 'action.execute', params: { actions },
  });
  const reply = await execute([set('dot', projection), segment]);
  assert.equal(reply.success, true, JSON.stringify(reply));
  assert.equal(reply.result.completed, 2, JSON.stringify(reply));
  const [beam, dot] = scene.children.filter(child => child.isMesh);
  near(dot.getWorldPosition(new Vector3()).toArray(), [1, 0, 1]);
  near(beam.localToWorld(new Vector3(0, 0, -0.25)).toArray(), [1, 2, 3]);
  near(beam.localToWorld(new Vector3(0, 0, 0.25)).toArray(), [1, 0, 1]);
  grip.makeRotationX(Math.PI / 4).setPosition(1, 2, 3);
  assert.equal((await execute([set('dot', projection), segment])).result.error.code, 'NO_INTERSECTION');
});

test('saved expressions validate owners in either edit order and remap internal references', async () => {
  const bridge = createSceneState({ maxObjects: 32, maxScale: 20, maxDimension: 20 },
    { initial: { objects: [], nextId: 0 }, save: async () => {}, publish() {} });
  const run = async (op, params) => {
    const reply = await bridge.execute(op, params);
    assert.ok(reply.success, JSON.stringify(reply.error));
    return reply.result;
  };
  const { id } = await run('group.create', { label: 'Assembly' });
  const child = await run('scene.create', { type: 'box', parent: { kind: 'group', id } });
  const define = position => ({ source: { type: 'manual' }, actions: [set(child.id, position)] });
  for (const invalid of [pivot('missing'), { ref: 'contactPosition' }, { ...ray, plane: { point: [0,0,0], normal: [0,0,0] } }]) {
    assert.equal((await bridge.execute('trigger.create', define(invalid))).success, false);
  }
  const trigger = await run('trigger.create', define(pivot(id)));
  const clone = await run('scene.clone', { id, behaviors: 'internal', offset: [1,0,0] });
  const copy = await run('trigger.get', { id: clone.ids[trigger.id] });
  assert.deepEqual(copy.definition.actions, [set(clone.ids[child.id], pivot(clone.ids[id]))]);
  const track = { targetId: child.id, property: 'position', keyframes: [
    { time: 0, value: [0,0,0] }, { time: 1, value: [1,0,0] }] };
  assert.equal((await bridge.execute('animation.create', track)).error.code, 'POSITION_OWNED');
  await run('trigger.delete', { id: trigger.id });
  await run('animation.create', track);
  assert.equal((await bridge.execute('trigger.create', define(pivot(id)))).error.code, 'POSITION_OWNED');
});

test('one reference syntax for marked positions, offset casts, queries and detach actions', async () => {
  const registry = createRegistry();
  let mark, exit;
  const playerMotion = { stop() {}, followControl() {}, execute(action) { exit = action.position; } };
  const render = createSceneRenderer(new Scene(), new Map(), { playerMotion, readMark: () => mark });
  render.registerBehaviors(registry);
  render.registerDiagnostics(registry);
  const group = { type: 'group', visible: true, scale: 1, rotation: [0,0,0,1] };
  const wall = { anchor: pivot('wall'), querySets: ['test'], shape: { type: 'sphere', radius: 1 } };
  await render({ type: 'scene.snapshot', objects: [
    { ...group, id: 'wall', position: [0,0,-4] },
    { ...group, id: 'origin', position: [0,0,0], scale: 3, rotation: [0,1,0,0] },
  ], behaviors: { volume: [{ id: 'v', definition: wall }] } });
  const call = (operation, params) => registry.dispatch({ requestId: 'point', operation, params });
  const execute = actions => call('action.execute', { actions });
  const from = { ref: 'markedPosition' };
  const segment = { set: 'test', from, to: { ...pivot('origin'), offset: [0,0,6] } };
  const cast = { type: 'cast', ...segment };
  assert.equal((await call('spatial.cast', segment)).error.code, 'MARK_UNAVAILABLE');
  mark = [0,0,0];
  const { result: { hit } } = await call('spatial.cast', segment);
  near(hit.position, [0,0,-3]);
  const query = await call('spatial.query', { set: 'test', position: cast, shape: { type: 'sphere', radius: 0.1 } });
  assert.equal(query.result.matches[0].id, 'v');
  const result = await execute([{ type: 'player.detach', position: cast }, set('origin', { ...cast, set: 'empty' }),
    set('origin', [10,0,0])]);
  near(exit, hit.position);
  assert.equal(result.result.completed, 1);
  assert.equal(result.result.error.code, 'NO_INTERSECTION');
  assert.equal(result.result.remaining, 1);
  const read = await call('scene.inspectTransform', { id: 'origin' });
  near(read.result.world.position, [0,0,0]);
  assert.equal((await execute([set('origin', { ...cast, from: cast })])).error.code, 'INVALID_PARAMETERS');
  assert.equal((await execute([{ type: 'player.detach', preserveWorld: true }])).error.code, 'INVALID_PARAMETERS');
});

test('cast dependencies survive cloning and cascade cleanup lists deleted IDs', async () => {
  const bridge = createSceneState({ maxObjects: 32, maxScale: 20, maxDimension: 20 },
    { initial: { objects: [], nextId: 0 }, save: async () => {}, publish() {} });
  async function run(op, params) {
    const reply = await bridge.execute(op, params);
    assert.ok(reply.success, JSON.stringify(reply.error));
    return reply.result;
  }
  const { id } = await run('group.create', { label: 'Probe' });
  const child = await run('scene.create', { type: 'box', parent: { kind: 'group', id } });
  const cast = { type: 'cast', from: pivot(child.id), to: [1,0,0], set: 'walls' };
  const definition = { source: { type: 'manual' }, actions: [set(id, cast)] };
  const { id: trigger } = await run('trigger.create', definition);
  const dependencies = await run('scene.dependencies', { id: child.id });
  assert.ok(dependencies.inbound.some(edge => edge.field === 'actions[0].position.from.id'));
  const { ids } = await run('scene.clone', { id, behaviors: 'internal', offset: [1,0,0] });
  const copy = await run('trigger.get', { id: ids[trigger] });
  assert.deepEqual(copy.definition.actions[0].position.from, pivot(ids[child.id]));
  const { revision } = await run('scene.delete', { id: ids[id], preview: true });
  const removed = await run('scene.delete', { id: ids[id], cascade: true, revision });
  assert.deepEqual(removed.deletedIds, [ids[id], ids[child.id]]);
  await run('scene.delete', { id: child.id });
  assert.deepEqual(await run('trigger.list', {}), []);
  assert.equal((await bridge.execute('trigger.create', definition)).error.code, 'OBJECT_NOT_FOUND');
});
