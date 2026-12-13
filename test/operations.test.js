import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene, Object3D, Euler, Quaternion, Vector3 } from 'three';
import { createHandMarkers } from '../client/hand-markers.js';
import { pollTranscript } from '../client/transcript.js';
import { placeSettings } from '../client/admin-settings.js';
import { applyHeightOffset } from '../client/settings.js';
import { createLocomotion } from '../client/locomotion.js';
import { createRegistry, object } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';
import { createParentTracking, createTracking } from '../client/tracking.js';

const dispatch = registry => (operation, params = {}, signal) =>
  registry.dispatch({ requestId: 'test', operation, params }, signal);
const limits = { maxObjects: 5, maxDimension: 10, maxScale: 20 };

function setup(sample = async () => ({ headset: { available: false } })) {
  const scene = new Scene();
  const infrastructure = new Object3D();
  scene.add(infrastructure);
  const render = createSceneRenderer(scene);
  let rendered;
  const state = createSceneState(limits, {
    initial: { objects: [], nextId: 0 },
    save: async () => {},
    publish(change) { rendered = render(change); },
    async queryViewer() {
      return { success: true, result: {
        referenceSpace: 'local-floor', timestamp: 0,
        leftController: { available: false, position: null, orientation: null },
        rightController: { available: false, position: null, orientation: null },
        ...await sample(),
      } };
    },
  });
  return {
    async call(operation, params = {}) {
      const result = await state.execute(operation, params);
      await rendered;
      return result;
    },
    scene, infrastructure,
  };
}

test('registry discovers custom operations and checks their inputs', async () => {
  const registry = createRegistry();
  registry.register('demo.echo', 'Echo a number', object({ value: { type: 'number' } }, ['value']),
    { type: 'number' }, ({ value }) => value);
  assert.throws(() => registry.register('demo.echo'));
  const call = dispatch(registry);
  const { operations } = (await call('api.describe')).result;
  assert.deepEqual(operations.map(entry => entry.name), ['api.describe', 'demo.echo']);
  assert.deepEqual(await call('demo.echo', { value: 3 }), { requestId: 'test', success: true, result: 3 });
  assert.equal((await call('demo.echo', { value: Infinity })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('demo.echo', JSON.parse('{"value":1,"__proto__":2}'))).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('demo.missing')).error.code, 'UNKNOWN_OPERATION');
});

test('all primitives are managed independently of infrastructure and disposed', async () => {
  const { call, scene, infrastructure } = setup();
  let geometries = 0;
  let materials = 0;
  for (const type of ['box', 'sphere', 'cylinder', 'cone', 'plane']) {
    const { result } = await call('scene.create', { type });
    assert.equal(result.type, type);
    const mesh = scene.children.at(-1);
    mesh.geometry.addEventListener('dispose', () => { geometries++; });
    mesh.material.addEventListener('dispose', () => { materials++; });
  }
  assert.equal((await call('scene.create', { type: 'box' })).error.code, 'OBJECT_LIMIT');
  const { result: objects } = await call('scene.list');
  assert.equal(new Set(objects.map(({ id }) => id)).size, 5);
  assert.equal((await call('scene.delete', { id: objects[0].id })).result.deleted, true);
  assert.equal((await call('scene.get', { id: objects[0].id })).error.code, 'OBJECT_NOT_FOUND');
  assert.deepEqual((await call('scene.clear')).result, { removed: 4 });
  assert.deepEqual((await call('scene.list')).result, []);
  assert.equal(geometries, 5);
  assert.equal(materials, 5);
  assert.deepEqual(scene.children, [infrastructure]);
});

test('numeric primitives render with bounded, editable tessellation', async () => {
  const { call, scene } = setup();
  const types = [
    'circle', 'ring', 'capsule', 'torus', 'torusKnot', 'tetrahedron', 'octahedron',
    'dodecahedron', 'icosahedron', 'roundedBox', 'teapot',
  ];
  for (const type of types) {
    const { result } = await call('scene.create', { type });
    assert.equal(result.type, type);
    const geometry = scene.children.at(-1).geometry;
    assert.ok(geometry.getAttribute('position').array.every(Number.isFinite), type);
    assert.equal((await call('scene.delete', { id: result.id })).success, true);
  }

  const { result: initial } = await call('scene.create', { type: 'torus', geometry: { radius: 0.4 } });
  const previousMesh = scene.children.at(-1);
  let disposed = false;
  previousMesh.geometry.addEventListener('dispose', () => { disposed = true; });
  for (const geometry of [{ tubularSegments: 97 }, { radialSegments: 8.5 }, { outerRadius: 0.9 }]) {
    assert.equal((await call('scene.update', { id: initial.id, geometry })).error.code, 'INVALID_PARAMETERS');
  }
  assert.equal(disposed, false);
  const { result: changed } = await call('scene.update', { id: initial.id, geometry: { tubularSegments: 48 } });
  assert.deepEqual(changed.geometry, { ...initial.geometry, tubularSegments: 48 });
  assert.equal(disposed, true);
  assert.equal(scene.children.at(-1).geometry.index.count, 2 * previousMesh.geometry.index.count);
  assert.equal((await call('scene.create', { type: 'ring', geometry: { innerRadius: 0.2 } })).error.code,
    'INVALID_PARAMETERS');
  assert.equal((await call('scene.create', { type: 'roundedBox', geometry: { radius: 0.2 } })).error.code,
    'INVALID_PARAMETERS');
});

test('invalid inputs have no side effects and partial material updates merge', async () => {
  const { call } = setup();
  for (const params of [
    { type: 'box', geometry: { radius: 1 } }, { type: 'sphere', geometry: { radius: 0 } },
    { type: 'plane', geometry: { width: 11 } }, { type: 'sphere', scale: [1, 21, 1] },
    { type: 'cylinder', geometry: { radiusTop: 0, radiusBottom: 0 } },
    { type: 'box', rotation: [0, 0, 0, 0] }, { type: 'box', material: { opacity: -1 } },
    { type: 'box', constructor: 'Mesh' },
  ]) assert.equal((await call('scene.create', params)).error.code, 'INVALID_PARAMETERS');
  assert.deepEqual((await call('scene.list')).result, []);
  const { result: initial } = await call('scene.create', { type: 'sphere', material: { color: '#FF0000', opacity: 0.4 } });
  const { id } = initial;
  assert.equal((await call('scene.update', { id, visible: false, rotation: [0, 0, 0, 0] })).error.code, 'INVALID_PARAMETERS');
  assert.deepEqual((await call('scene.get', { id })).result, initial);
  assert.equal((await call('scene.update', { id, geometry: {} })).error.code, 'INVALID_PARAMETERS');
  const { result: updated } = await call('scene.update', { id, material: { metalness: 1 }, visible: false });
  assert.deepEqual(updated, { ...initial, material: { ...initial.material, metalness: 1 }, visible: false });
});

test('relative placement resolves world coordinates once and unavailable tracking rejects', async () => {
  const headset = { available: true, position: [0, 2, 0], orientation: [0, Math.SQRT1_2, 0, Math.SQRT1_2], emulatedPosition: false };
  const { call } = setup(async () => ({ headset }));
  const target = { relativeTo: 'headset', offset: [0, 0, -1] };
  const { result } = await call('scene.create', { type: 'box', position: target });
  assert.ok(Math.abs(result.position[0] + 1) < 1e-12);
  assert.equal(result.position[1], 2);
  headset.position = [3, 2, 0];
  assert.deepEqual((await call('scene.get', { id: result.id })).result.position, result.position);
  const { result: updated } = await call('scene.update', { id: result.id, position: target });
  assert.ok(Math.abs(updated.position[0] - 2) < 1e-12);
  Object.assign(headset, { available: false, position: null, orientation: null });
  delete headset.emulatedPosition;
  assert.equal((await call('scene.update', { id: result.id, position: target })).error.code, 'TRACKING_UNAVAILABLE');
});

test('XR devices are sampled synchronously in the current frame and stop reporting after session end', async () => {
  const registry = createRegistry();
  const leftGrip = {};
  const reference = {};
  const pose = {
    transform: { position: { x: 1, y: 2, z: 3 }, orientation: { x: 0, y: 0, z: 0, w: 1 } },
    emulatedPosition: false,
  };
  const session = Object.assign(new EventTarget(), {
    inputSources: [{ handedness: 'left', gripSpace: leftGrip }],
    requestAnimationFrame(callback) {
      return setImmediate(() => {
        let valid = true;
        callback(0, {
          session, getViewerPose(space) {
            assert.equal(space, reference);
            return pose;
          },
          getPose(grip, space) {
            assert.equal(valid, true);
            assert.equal(grip, leftGrip);
            assert.equal(space, reference);
            return pose;
          },
        });
        valid = false;
      });
    },
    cancelAnimationFrame: clearImmediate,
  });
  const xr = { isPresenting: true, getSession: () => session, getReferenceSpace: () => reference };
  const rig = new Object3D();
  rig.position.set(10, 0, -3);
  rig.rotation.y = Math.PI;
  applyHeightOffset(rig, 0.5);
  createTracking(registry, xr, rig);
  const call = dispatch(registry);
  const { result } = await call('player.getPose');
  assert.ok(new Vector3().fromArray(result.headset.position).distanceTo(new Vector3(9, 2.5, -6)) < 1e-12);
  assert.ok(Math.abs(result.headset.orientation[1] - 1) < 1e-12);
  assert.deepEqual(result.leftController, result.headset);
  assert.deepEqual(result.rightController, { available: false, position: null, orientation: null });
  xr.isPresenting = false;
  assert.equal((await call('player.getPose')).result.headset.available, false);
});


test('smooth turning preserves the room-scale headset pivot and walking follows the turned heading', () => {
  const rig = new Object3D();
  const move = createLocomotion(rig);
  applyHeightOffset(rig, 0.5);
  const head = { position: { x: 1, y: 1.6, z: 2 }, orientation: { x: 0, y: 0, z: 0, w: 1 } };
  const position = () => new Vector3().copy(head.position).applyMatrix4(rig.matrixWorld);
  const initial = position();
  move(head, 0, 0, 1, 1);
  assert.ok(position().distanceTo(initial) < 1e-12);
  move(head, 0, -1, 0, 1);
  assert.ok(position().sub(initial).distanceTo(new Vector3(5, 0, 0)) < 1e-12);
  const stopped = position();
  move(head, 0.05, -0.05, 0.1, 1);
  assert.deepEqual(position(), stopped);
});


test('settings placement is upright and fixed at the opening heading in rig-local space', () => {
  const anchor = new Object3D();
  const head = {
    position: new Vector3(0, 1.2, 0),
    orientation: new Quaternion().setFromEuler(new Euler(0.3, Math.PI / 2, 0.4, 'YXZ')),
  };
  placeSettings(anchor, head);
  assert.ok(anchor.position.distanceTo(new Vector3(-1.55, 1.2, 0)) < 1e-12);
  assert.deepEqual(new Vector3(0, 1, 0).applyQuaternion(anchor.quaternion).toArray(), [0, 1, 0]);
  head.position.set(1, 1.7, 2);
  head.orientation.identity();
  assert.ok(anchor.position.distanceTo(new Vector3(-1.55, 1.2, 0)) < 1e-12);
});

test('hand markers follow individual grips through locomotion and disappear when tracking ends', () => {
  const rig = new Object3D();
  rig.position.set(3, 0, -2);
  const update = createHandMarkers(rig);
  const [left, right] = rig.children;
  assert.equal(left.visible, false);
  assert.equal(right.visible, false);
  const leftGrip = {};
  const rightGrip = {};
  const reference = {};
  let trackingLeft = true;
  const frame = {
    session: { inputSources: [{ handedness: 'right', gripSpace: rightGrip }, { handedness: 'left', gripSpace: leftGrip }] },
    getPose(grip, space) {
      assert.equal(space, reference);
      if (grip === leftGrip && !trackingLeft) return null;
      return { transform: {
        position: { x: grip === leftGrip ? -0.3 : 0.3, y: 1, z: -0.5 },
        orientation: { x: 0, y: 1, z: 0, w: 0 },
      } };
    },
  };
  update(frame, reference);
  assert.equal(left.visible, true);
  assert.equal(right.visible, true);
  assert.deepEqual(left.getWorldPosition(new Vector3()).toArray(), [2.7, 1, -2.5]);
  assert.deepEqual(right.getWorldPosition(new Vector3()).toArray(), [3.3, 1, -2.5]);
  assert.deepEqual(right.quaternion.toArray(), [0, 1, 0, 0]);
  trackingLeft = false;
  update(frame, reference);
  assert.equal(left.visible, false);
  assert.equal(right.visible, true);
  update();
  assert.equal(right.visible, false);
});

test('transcript polling stops at viewer teardown and discards a late response', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise(resolve => {
    requests.push({ url, signal, resolve });
  }));
  const updates = [];
  const update = messages => updates.push(messages);
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const respond = (request, messages) => request.resolve({
    ok: true, text: async () => JSON.stringify({ messages }),
  });

  const close = pollTranscript('test', update);
  assert.equal(requests[0].url, '/transcript');
  t.mock.timers.tick(1000);
  assert.equal(requests.length, 1);
  respond(requests[0], [{ role: 'user', text: 'First' }]);
  await settle();
  t.mock.timers.tick(1000);
  assert.equal(requests.length, 2);
  close();
  assert.equal(requests[1].signal.aborted, true);
  respond(requests[1], [{ role: 'user', text: 'Late' }]);
  await settle();
  t.mock.timers.tick(1000);
  assert.equal(requests.length, 2);
  assert.deepEqual(updates, [[{ role: 'user', text: 'First' }]]);

  const closeReopened = pollTranscript('test', update);
  assert.equal(requests.length, 3);
  respond(requests[2], []);
  await settle();
  closeReopened();
  t.mock.timers.tick(1000);
  assert.equal(requests.length, 3);
});

test('relative tracks compose with authored edits and pivot changes in the renderer', async () => {
  const { call, scene } = setup();
  async function run(operation, params) {
    const result = await call(operation, params);
    assert.equal(result.success, true, JSON.stringify(result.error));
    return result.result;
  }

  const { id } = await run('scene.create', { type: 'box', position: [0, 0, 0] });
  const mesh = scene.children[1];
  const { id: spin } = await run('animation.create', {
    targetId: id, property: 'rotation', axis: [0, 0, 1], loop: 'repeat',
    keyframes: [{ time: 0, value: 0 }, { time: 5, value: Math.PI * 2 }],
  });
  const { id: move } = await run('animation.create', {
    targetId: id, property: 'position', loop: 'ping-pong',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [0, 2, 0] },
      { time: 4, destination: [0, 0, 0] }],
  });
  await run('animation.create', {
    targetId: id, property: 'scale', keyframes: [
      { time: 0, value: [1, 1, 1] }, { time: 1, value: [2, 1, 1] },
    ],
  });
  assert.equal((await call('animation.create', {
    targetId: id, property: 'position', keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [0, 0, 0] }],
  })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('animation.seek', { all: true, time: 2 })).error.code, 'INVALID_PARAMETERS');

  await run('animation.seek', { targetId: id, time: 1 });
  await run('animation.seek', { id: spin, time: 1.25 });
  assert.deepEqual(mesh.scale.toArray(), [2, 1, 1]);
  assert.deepEqual(mesh.position.toArray(), [0, 1, 0]);
  assert.ok(Math.abs(mesh.quaternion.z - Math.SQRT1_2) < 1e-12);

  await run('scene.update', { id, pivot: [-0.5, 0, 0] });
  assert.ok(mesh.position.distanceTo(new Vector3(0, 1, 0)) < 1e-12);
  const transform = await run('scene.getTransform', { id });
  assert.ok(Math.abs(transform.authored.position[1] + 1) < 1e-12);
  assert.ok(Math.abs(transform.evaluated.position[1]) < 1e-12);

  await run('scene.update', { id, position: [4, 0, 0] });
  assert.deepEqual((await run('scene.getTransform', { id })).evaluated.position, [4, 1, 0]);
  await run('animation.delete', { id: move });
  assert.deepEqual((await run('scene.getTransform', { id })).evaluated.position, [4, 0, 0]);
  await run('scene.delete', { id });
  assert.deepEqual(await run('animation.list', {}), []);
});

test('playback samples signed turns and ping-pong direction from anchored time', async () => {
  const { playbackAt } = await import('../client/animation.js');
  const playback = { status: 'playing', phase: 0, anchor: 100, speed: 2 };
  assert.deepEqual(playbackAt({ duration: 1, loop: 'ping-pong', playback }, 850),
    { time: 0.5, phase: 1.5, direction: -1, status: 'playing' });
  assert.deepEqual(playbackAt({ duration: 1, loop: 'once', playback }, 850),
    { time: 1, phase: 1, direction: 1, status: 'completed' });
  assert.deepEqual(playbackAt({ duration: 1, loop: 'repeat', playback }, 600),
    { time: 0, phase: 0, direction: 1, status: 'playing' });
});

test('grouping preserves evaluated pivots, uniform group scale, and playback', async () => {
  const { call, scene } = setup();
  async function run(operation, params) {
    const reply = await call(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const near = (a, b) => assert.ok(new Vector3().fromArray(a).distanceTo(new Vector3().fromArray(b)) < 1e-10);
  const box = await run('scene.create', {
    type: 'box', position: [6, 0, 0], pivot: [0.1, 0, 0],
    rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 4).toArray(),
  });
  const mesh = scene.children.at(-1);
  const track = await run('animation.create', { targetId: box.id, property: 'position',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [0, 2, 0] }] });
  await run('animation.seek', { id: track.id, time: 1 });
  const outer = await run('group.create', { label: 'Outer', position: [5, 0, 0] });
  const inner = await run('group.create', { label: 'Inner', scale: 3 });
  const getPivot = async () => (await run('scene.getTransform', { id: box.id })).world.evaluated.position;
  await run('parent.add', { parent: { kind: 'group', id: 'Inner' }, children: [box.id] });
  await run('parent.add', { parent: { kind: 'group', id: 'Outer' }, children: ['Inner'] });
  near(await getPivot(), [6, 1, 0]);
  assert.equal(mesh.parent.name, 'Inner');
  assert.equal(mesh.parent.parent.name, 'Outer');
  assert.equal((await call('parent.add', { parent: { kind: 'group', id: 'Inner' }, children: [outer.id] })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('group.create', { label: 'Outer' })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await run('group.get', { group: 'Inner' })).group.scale, 3);
  assert.equal((await call('group.create', { label: 'Invalid', scale: [1, 1, 1] })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('scene.update', { id: 'Outer', scale: [2, 1, 1] })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('scene.update', { id: box.id, scale: 2 })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await run('scene.update', { id: 'Outer', scale: 2 })).scale, 2);
  const before = await run('scene.getTransform', { id: box.id });
  const matrix = before.world.evaluated.matrix;
  assert.ok(Math.abs(matrix[0] * matrix[4] + matrix[1] * matrix[5]) < 1e-10);
  await run('group.ungroup', { group: 'Inner' });
  const after = await run('scene.getTransform', { id: box.id });
  near(after.world.evaluated.position, before.world.evaluated.position);
  near(mesh.localToWorld(new Vector3().fromArray(box.pivot)).toArray(), after.world.evaluated.position);
  assert.equal(mesh.parent, scene);
  assert.ok(Math.abs(after.evaluated.position[1] - 2) < 1e-10);
  assert.equal((await run('animation.get', { id: track.id })).playback.time, 1);
  await run('parent.add', { parent: { kind: 'group', id: 'Outer' }, children: [box.id] });
  await run('scene.update', { id: box.id, position: [11, 4, 0] });
  near((await run('scene.getTransform', { id: box.id })).world.evaluated.position, [11, 6, 0]);
  await run('scene.update', { id: box.id, position: [2, 1, 0], positionSpace: 'local' });
  near(await getPivot(), [9, 4, 0]);
  await run('scene.update', { id: 'Outer', label: 'Renamed' });
  assert.deepEqual((await run('group.get', { group: 'Renamed' })).children, [box.id]);
  assert.equal((await run('group.get', { group: outer.id })).group.label, 'Renamed');
  assert.equal((await run('scene.get', { id: box.id })).parent.id, outer.id);
  await run('animation.create', { targetId: 'Renamed', property: 'position',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [0, 0, 4] }] });
  await run('animation.seek', { targetId: 'Renamed', time: 1 });
  near(await getPivot(), [9, 4, 2]);
  await run('animation.seek', { targetId: box.id, time: 2 });
  near(await getPivot(), [9, 6, 2]);
  await run('group.delete', { group: 'Renamed' });
  assert.deepEqual(await run('scene.list', {}), []);
  assert.deepEqual(await run('animation.list', {}), []);
});

test('paths preserve time and world placement through scaled group changes', async () => {
  const { call, scene } = setup();
  async function run(operation, params) {
    const reply = await call(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const near = (a, b) => assert.ok(new Vector3().fromArray(a).distanceTo(new Vector3().fromArray(b)) < 1e-8,
    JSON.stringify({ a, b }));
  const group = await run('group.create', { label: 'Train Assembly', scale: 2, position: [5, 0, 0],
    rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] });
  const box = await run('scene.create', { type: 'box', pivot: [0.1, 0, 0] });
  const mesh = scene.children.at(-1);
  const definition = {
    targetId: box.id, property: 'position', space: 'parent',
    path: { points: [[0, 0, 0], [10, 0, 0]], interpolation: 'linear', closed: false },
    motion: { mode: 'constant-speed', speed: 2 }, orientation: { mode: 'tangent' },
  };
  const { id, duration } = await run('animation.create', definition);
  assert.equal(duration, 5);
  const spin = { targetId: box.id, property: 'rotation', axis: [1, 0, 0],
    keyframes: [{ time: 0, value: 0 }, { time: 1, value: 1 }] };
  assert.equal((await call('animation.create', spin)).error.code, 'INVALID_PARAMETERS');
  await run('animation.seek', { id, time: 2 });
  async function check(point, forward = [1, 0, 0]) {
    const pose = await run('scene.getTransform', { id: box.id });
    near(pose.world.evaluated.position, point);
    near(mesh.localToWorld(new Vector3().fromArray(box.pivot)).toArray(), point);
    near(new Vector3(0, 0, -1).applyQuaternion(mesh.getWorldQuaternion(new Quaternion())).toArray(), forward);
  }
  await check([4, 0, 0]);
  await run('parent.add', { parent: { kind: 'group', id: group.id }, children: [box.id] });
  await check([4, 0, 0]);
  const attached = await run('animation.get', { id });
  assert.ok(Math.abs(attached.duration - 5) < 1e-8);
  assert.ok(Math.abs(attached.motion.speed - 1) < 1e-8);
  assert.equal(attached.playback.time, 2);
  await run('scene.update', { id: group.id, scale: 4 });
  await check([3, 0, 0]);
  await run('parent.remove', { parent: { kind: 'group', id: group.id }, children: [box.id] });
  await check([3, 0, 0]);
  await run('animation.update', { id, space: 'world', path: definition.path });
  await run('animation.seek', { id, time: 1 });
  await run('parent.add', { parent: { kind: 'group', id: group.id }, children: [box.id] });
  await run('scene.update', { id: group.id, scale: 8, position: [0, 2, 0] });
  await check([4, 0, 0]);
  const parentTrack = await run('animation.create', { targetId: group.id, property: 'position',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 2, value: [0, 5, 0] }] });
  await run('animation.seek', { id: parentTrack.id, time: 1 });
  await check([4, 0, 0]);
  await run('animation.update', { id, orientation: { mode: 'independent' } });
  await run('animation.create', spin);
  assert.equal((await call('animation.update', { id, orientation: { mode: 'tangent' } })).error.code, 'INVALID_PARAMETERS');
});

test('tracked parenting composes all inheritance modes, holds yaw and freezes lost grips', async () => {
  const scene = new Scene();
  const rig = new Object3D();
  const camera = new Object3D();
  camera.position.y = 1.55;
  const registry = createRegistry();
  const tracking = createParentTracking(registry, rig, camera, () => render.parentFrameSnapshot());
  const render = createSceneRenderer(scene, tracking.frames);
  let rendered;
  const state = createSceneState(limits, {
    initial: { objects: [], nextId: 0 },
    save: async () => {},
    publish(change) { rendered = render(change); },
    queryViewer: dispatch(registry),
  });
  async function run(operation, params) {
    const reply = await state.execute(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    await rendered;
    render.tick();
    return reply.result;
  }

  const link = (reference, orientationInheritance = 'full') => ({ kind: 'reference', reference, orientationInheritance });
  const leftGrip = {};
  const rightGrip = {};
  let rotation = new Quaternion().setFromEuler(new Euler(0.4, Math.PI / 2, 0, 'YXZ'));
  let gripsAvailable = true;
  const inputSources = [{ handedness: 'left', gripSpace: leftGrip }, { handedness: 'right', gripSpace: rightGrip }];
  const frame = {
    session: { inputSources },
    getPose(space) {
      if (gripsAvailable) return { transform: { position: new Vector3(space === leftGrip ? -1 : 1, 1, 0), orientation: rotation } };
      return null;
    },
  };
  const update = (viewer = { transform: { position: new Vector3(0, 1.6, 0), orientation: rotation } }) => {
    rig.updateMatrixWorld(true);
    tracking.update(frame, {}, viewer);
    render.tick();
  };
  const near = (actual, expected) => assert.ok(new Vector3().fromArray(actual)
    .distanceTo(new Vector3().fromArray(expected)) < 1e-9, JSON.stringify({ actual, expected }));

  const group = await run('group.create', { label: 'player', parent: link('leftController', 'yaw'), scale: 2 });
  const box = await run('scene.create', {
    type: 'box', name: 'Nested', parent: { kind: 'group', id: 'player', orientationInheritance: 'none' }, position: [0, 0, -1],
  });
  const right = await run('scene.create', {
    type: 'box', name: 'Right', parent: link('rightController', 'full'), position: [0, 0, -1],
  });
  const world = id => run('scene.getTransform', { id });
  const mesh = scene.getObjectByName('Nested');
  const rightMesh = scene.getObjectByName('Right');
  assert.equal(mesh.parent.visible, false);
  assert.equal((await world(right.id)).tracking.status, 'unavailable');
  assert.equal((await state.execute('parent.remove', {
    parent: link('rightController'), children: [right.id],
  })).error.code, 'TRACKING_UNAVAILABLE');

  update();
  assert.equal(mesh.parent.visible, true);
  near((await world(box.id)).world.evaluated.position, [-1, 1, -2]);
  near(mesh.getWorldPosition(new Vector3()).toArray(), [-1, 1, -2]);
  near(rightMesh.getWorldPosition(new Vector3()).toArray(),
    new Vector3(0, 0, -1).applyQuaternion(rotation).add(new Vector3(1, 1, 0)).toArray());
  applyHeightOffset(rig, 0.75);
  update();
  const { result: frames } = await dispatch(registry)('player.getParentFrames');
  near(frames.player.position, [0, 0.75, 0]);
  near(frames.headset.position, [0, 2.35, 0]);
  near(frames.leftController.position, [-1, 1.75, 0]);
  near(frames.rightController.position, [1, 1.75, 0]);
  near((await world(box.id)).world.evaluated.position, [-1, 1.75, -2]);
  applyHeightOffset(rig, 0);
  update();
  await run('parent.update', { id: box.id, orientationInheritance: 'full' });
  near((await world(box.id)).world.evaluated.position, [-3, 1, 0]);

  rotation = new Quaternion().setFromEuler(new Euler(Math.PI / 2, 0, 0, 'YXZ'));
  update();
  near((await world(box.id)).world.evaluated.position, [-3, 1, 0]);
  gripsAvailable = false;
  rig.position.x = 10;
  update(null);
  const held = await world(box.id);
  assert.equal(held.tracking.status, 'lastKnown');
  near(held.world.evaluated.position, [-3, 1, 0]);
  assert.equal(mesh.visible, true);
  assert.equal(mesh.parent.parent.visible, true);
  await run('animation.create', { targetId: box.id, property: 'position',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 1, 0] }] });
  await run('animation.seek', { targetId: box.id, time: 1 });
  near((await world(box.id)).world.evaluated.position, [-3, 3, 0]);
  near(mesh.getWorldPosition(new Vector3()).toArray(), [-3, 3, 0]);

  gripsAvailable = true;
  rotation.identity();
  update();
  near((await world(box.id)).world.evaluated.position, [9, 3, -2]);
  await run('parent.remove', { parent: link('leftController'), children: [group.id] });
  near((await world(box.id)).world.evaluated.position, [9, 3, -2]);

  const headset = await run('scene.create', { type: 'box', parent: link('headset'), position: [0, 0, -1] });
  const player = await run('scene.create', { type: 'box', parent: link('player', 'none'), position: [0, 10, 0] });
  near((await world(headset.id)).world.evaluated.position, [10, 1.6, -1]);
  near((await world(player.id)).world.evaluated.position, [10, 10, 0]);
  tracking.update();
  render.tick();
  near((await world(headset.id)).world.evaluated.position, [0, 1.55, -1]);
  assert.equal((await world(right.id)).tracking.status, 'lastKnown');

  await run('parent.add', { parent: link('headset'), children: [group.id] });
  near((await world(box.id)).world.evaluated.position, [9, 3, -2]);
  const route = await run('animation.create', {
    targetId: headset.id, property: 'position', space: 'world',
    path: { interpolation: 'linear', closed: false, points: [[0, 0, 0], [0, 0, 5]] },
    motion: { mode: 'constant-speed', speed: 1 },
  });
  await run('animation.seek', { id: route.id, time: 2 });
  update();
  near((await world(headset.id)).world.evaluated.position, [0, 0, 2]);
  await run('scene.delete', { id: player.id });
  const placed = await run('scene.create', { type: 'sphere',
    position: { relativeTo: 'entity', id: headset.id, offset: [0, 1, 0] } });
  near(placed.position, [0, 1, 2]);
});

test('selective inheritance preserves an animated group pivot and uniform scale', async () => {
  const { call, scene } = setup();
  async function run(operation, params) {
    const reply = await call(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const group = await run('group.create', { label: 'Pivot', position: [2, 0, 0], pivot: [0, 1, 0], scale: 2 });
  const detached = await run('scene.create', { type: 'box', name: 'Upright', scale: [1, 2, 3] });
  await run('parent.add', { parent: { kind: 'group', id: group.id, orientationInheritance: 'none' },
    children: [detached.id], localTransform: { position: [0, 2, 0] } });
  const track = await run('animation.create', { targetId: group.id, property: 'rotation', axis: [1, 0, 0],
    keyframes: [{ time: 0, value: 0 }, { time: 1, value: Math.PI / 2 }] });
  await run('animation.seek', { id: track.id, time: 1 });
  const { world } = await run('scene.getTransform', { id: detached.id });
  assert.deepEqual(world.evaluated.position, [2, 2, 0]);
  assert.equal(world.evaluated.matrix[5], 4);
  assert.equal(world.evaluated.matrix[10], 6);
  assert.deepEqual(scene.getObjectByName('Upright').position.toArray(), [0, 2, 0]);
});

test('walking and turning can be disabled independently and use authored speeds', () => {
  const rig = new Object3D();
  const move = createLocomotion(rig);
  const head = { orientation: new Quaternion(), position: new Vector3() };
  move(head, 0, -1, -1, 1, {
    walking: { enabled: false, speed: 5 }, turning: { enabled: true, speed: 45 },
  });
  assert.deepEqual(rig.position.toArray(), [0, 0, 0]);
  const rotation = rig.quaternion.clone();
  assert.ok(Math.abs(rotation.angleTo(new Quaternion()) - Math.PI / 4) < 1e-12);
  move(head, 0, -1, -1, 0.5, {
    walking: { enabled: true, speed: 2 }, turning: { enabled: false, speed: 90 },
  });
  assert.ok(Math.abs(rig.position.length() - 1) < 1e-12);
  assert.ok(rotation.equals(rig.quaternion));
});

test('directional tracks preserve world offsets and fire saved completion triggers in the viewer', async () => {
  const scene = new Scene();
  const render = createSceneRenderer(scene);
  let saved;
  let playing;
  const state = createSceneState(limits, {
    initial: { objects: [], nextId: 0 },
    save: async definition => { saved = JSON.parse(JSON.stringify(definition)); },
    async publish(message) {
      if (message.type === 'scene.playback') playing = message.tracks[0].playback;
      await render(message);
    },
  });
  async function run(operation, params) {
    const reply = await state.execute(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const { id: box } = await run('scene.create', { type: 'box', position: [0, 0, 0] });
  const mesh = scene.children.at(-1);
  const { id: group } = await run('group.create', { label: 'Carrier', scale: 2,
    rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] });
  const params = { targetId: box, property: 'position', duration: 3,
    translation: { direction: [0, 0, -4], speed: 2 } };
  const bad = await state.execute('animation.create', { ...params, translation: { ...params.translation, direction: [0, 0, 0] } });
  assert.equal(bad.error.code, 'INVALID_PARAMETERS');
  const { id, translation } = await run('animation.create', params);
  assert.deepEqual(translation.direction, [0, 0, -1]);
  await run('animation.seek', { id, time: 1 });
  await run('parent.add', { parent: { kind: 'group', id: group }, children: [box] });
  const { world } = await run('scene.getTransform', { id: box });
  assert.ok(new Vector3(...world.evaluated.position).distanceTo(new Vector3(0, 0, -2)) < 1e-8);
  await run('animation.seek', { id, time: 0 });
  await run('trigger.create', { source: { type: 'animation', event: 'complete', animation: id },
    actions: [{ type: 'entity.setVisible', target: box, value: false }] });
  await run('animation.play', { id });
  const start = playing.anchor;
  render.tick(start);
  render.tick(start + 2999);
  assert.equal(mesh.visible, true);
  render.tick(start + 3001);
  assert.equal(mesh.visible, false);
  assert.ok(mesh.getWorldPosition(new Vector3()).distanceTo(new Vector3(0, 0, -6)) < 1e-8);

  await run('animation.update', { id, duration: null });
  await run('animation.seek', { id, time: 9 });
  assert.equal((await run('animation.get', { id })).playback.time >= 9, true);
  const restored = createSceneState(limits, { initial: saved });
  const { result: reloaded } = await restored.execute('animation.get', { id });
  assert.equal(reloaded.duration, null);
  assert.deepEqual(reloaded.playback, { time: 0, direction: 1, status: 'paused' });
  assert.equal((await restored.execute('trigger.list', {})).result.length, 1);
  await run('animation.delete', { id });
  assert.deepEqual(await run('trigger.list', {}), []);
});

test('collection spatial triggers save ordered targets and prune deleted entries', async () => {
  let saved;
  const state = createSceneState(limits, { initial: { objects: [], nextId: 0 },
    save: async definition => { saved = JSON.parse(JSON.stringify(definition)); }, publish() {} });
  async function run(operation, params) {
    const reply = await state.execute(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const createBox = () => run('scene.create', { type: 'box' });
  const target = id => ({ anchor: { kind: 'entity', id } });
  const center = target((await createBox()).id);
  const first = target((await createBox()).id);
  const second = target((await createBox()).id);
  const { id: volume } = await run('volume.create', { anchor: center.anchor, shape: { type: 'sphere', radius: 1 } });
  const actions = [{ type: 'entity.setVisible', target: { ref: 'matchedTarget' }, value: false }];
  const source = { type: 'spatial', event: 'enter', volume, targets: [second, first] };
  const mixed = await state.execute('trigger.create', { actions, source: {
    ...source, targets: [first, { anchor: { kind: 'reference', reference: 'headset' } }],
  } });
  assert.equal(mixed.error.code, 'INVALID_PARAMETERS');
  const unknown = await state.execute('trigger.create', { actions, source: { ...source, targets: [target('missing')] } });
  assert.equal(unknown.error.code, 'OBJECT_NOT_FOUND');
  const { id } = await run('trigger.create', { actions, source });
  const reloaded = createSceneState(limits, { initial: saved });
  assert.deepEqual((await reloaded.execute('trigger.get', { id })).result.definition.source.targets, [second, first]);
  await run('scene.delete', { id: second.anchor.id });
  assert.deepEqual((await run('trigger.get', { id })).definition.source.targets, [first]);
  await run('scene.delete', { id: first.anchor.id });
  assert.deepEqual(await run('trigger.list', {}), []);
});
