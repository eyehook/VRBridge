import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { Scene } from 'three';
import { createSceneRenderer } from '../client/scene.js';
import { createTransformEvaluator, sampleClipChannel } from '../client/animation.js';
import { createRegistry, invalid } from '../client/operations.js';
import { createSceneState } from '../server/scene.js';
import { openSceneStorage } from '../server/scene-storage.js';

const limits = { maxObjects: 128, maxDimension: 10, maxScale: 20 };
const route = {
  targetId: 'rig',
  path: { points: [[0, 0, 0], [0, 0, -2]], interpolation: 'linear', closed: false },
  motion: { mode: 'distance-time', units: 'normalized', keyframes: [
    { time: 0, distance: 0, easing: 'ease-in' }, { time: 2, distance: 1 }, { time: 4, distance: 1 },
  ] },
};
const clip = {
  name: 'Walk and turn', times: [0, 1, 2, 3], route,
  channels: [
    { targetId: 'rig', property: 'rotation', axis: [0, 1, 0], values: [0, 0, 0, Math.PI],
      phases: [{ mode: 'distance', from: 0, to: 1 }, { mode: 'time', from: 2, to: 3 }] },
    { targetId: 'arm', property: 'position', values: [[0, 0, 0], [0, 1, 0], [0, 0, 0], [0, 2, 0]],
      phases: [{ mode: 'distance', from: 0, to: 1, cycles: 2 }, { mode: 'time', from: 2, to: 3 }] },
  ],
};
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} vs ${expected}`);

test('assembly presets bind isolated clips and retime route motion and dwell atomically across reload', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vrbridge-clips-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { initial, save } = await openSceneStorage(dir);
  let writes = 0;
  const publications = [];
  const state = createSceneState(limits, { initial, publish: (...message) => publications.push(message),
    async save(...args) { writes++; await save(...args); } });
  async function run(operation, params = {}, scene = state) {
    const reply = await scene.execute(operation, params);
    assert.ok(reply.success, JSON.stringify(reply.error));
    assert.equal(invalid(reply.result, scene.operations.find(row => row.name === operation).response), null);
    return reply.result;
  }

  const template = await run('assembly.create', {
    name: 'Test rig', clips: [{ key: 'walk', clip }],
    nodes: [{ key: 'rig', type: 'group' }, { key: 'arm', parent: 'rig', type: 'box' }],
  });
  const first = await run('assembly.instantiate', {
    id: template.id, label: 'Test A', clip: 'walk', paint: [{ key: 'arm', material: { color: '#ff0000' } }],
  });
  const second = await run('assembly.instantiate', { id: template.id, label: 'Test B', position: [1, 0, 0] });
  assert.equal(writes, 3);
  assert.equal(publications.length, 3);
  assert.equal(publications[0][0].type, 'scene.assemblies');
  assert.equal(first.id, first.nodes.rig);
  assert.equal((await run('scene.get', { id: first.nodes.arm })).material.color, '#ff0000');
  assert.notEqual(first.nodes.arm, second.nodes.arm);
  assert.equal((await run('assembly.list'))[0].nodeCount, 2);

  const seek = time => run('animation.seek', { id: first.clipId, time });
  const transform = id => run('scene.getTransform', { id });
  await seek(1);
  close((await transform(first.id)).evaluated.position[2], -.5);
  close((await transform(first.nodes.arm)).evaluated.position[1], .5);
  await seek(3);
  close((await transform(first.nodes.arm)).evaluated.position[1], 1);
  close((await transform(first.id)).evaluated.rotation[1], Math.SQRT1_2);
  close((await transform(second.nodes.arm)).evaluated.position[1], 0);

  const scene = new Scene();
  const renderer = createSceneRenderer(scene);
  await seek(0);
  await run('animation.play', { id: first.clipId });
  const [[snapshot]] = [...state.snapshot()];
  await renderer(structuredClone(snapshot));
  const clock = snapshot.animations.find(track => track.id === first.clipId).playback.anchor;
  const arm = scene.getObjectByName('Test A / arm');
  renderer.tick(clock + 1000);
  close(arm.position.y, .5);
  renderer.tick(clock + 3000);
  close(arm.position.y, 1);
  await run('animation.pause', { id: first.clipId });

  const bad = await state.execute('animation.update', {
    id: first.clipId, motion: { mode: 'constant-speed', speed: 1 },
  });
  assert.equal(bad.success, false);
  assert.equal(writes, 3);
  const updated = await run('animation.update', {
    id: first.clipId, motion: { ...route.motion, keyframes: route.motion.keyframes.map(frame => ({ ...frame, time: frame.time * 2 })) },
  });
  assert.ok(updated.tracks.every(track => track.duration === 8 && track.playback.time === 0));
  await seek(2);
  close((await transform(first.nodes.arm)).evaluated.position[1], .5);
  await seek(6);
  close((await transform(first.nodes.arm)).evaluated.position[1], 1);

  const restored = createSceneState(limits, { ...(await openSceneStorage(dir)), publish() {} });
  const [summary] = await run('animation.list', {}, restored);
  assert.equal(summary.id, first.clipId);
  assert.equal(summary.playback.status, 'paused');
  assert.equal(summary.duration, 8);
  assert.equal((await run('assembly.list', {}, restored))[0].id, template.id);
  await run('assembly.delete', { id: template.id }, restored);
  assert.equal((await run('scene.get', { id: first.id }, restored)).id, first.id);
  await run('animation.delete', { id: first.clipId }, restored);
  assert.deepEqual(await run('animation.list', {}, restored), []);
});

test('saved clip assets bind to existing groups and masked crossfades evaluate in the viewer', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'vrbridge-clip-assets-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const storage = await openSceneStorage(directory);
  const world = new Scene();
  const renderer = createSceneRenderer(world);
  const registry = createRegistry();
  renderer.registerBehaviors(registry);
  const viewer = (operation, params) => registry.dispatch({ requestId: 'test', operation, params });
  const state = createSceneState(limits, { ...storage, publish() {}, queryViewer: viewer });
  async function run(operation, params = {}, scene = state) {
    const result = await scene.execute(operation, params);
    assert.ok(result.success, JSON.stringify(result.error));
    assert.equal(invalid(result.result, scene.operations.find(row => row.name === operation).response), null);
    return result.result;
  }
  const root = await run('group.create', { label: 'Existing rig' });
  const otherRoot = await run('group.create', { label: 'Another rig' });
  async function makeJoint(name, root) {
    return run('group.create', { label: name, parent: { kind: 'group', id: root.id } });
  }
  const left = await makeJoint('Left joint', root);
  const right = await makeJoint('Right joint', root);
  const otherLeft = await makeJoint('Other left', otherRoot);
  const otherRight = await makeJoint('Other right', otherRoot);
  const channels = (x, y) => [
    { targetId: 'left', property: 'position', values: [[x, 0, 0], [x, 0, 0]] },
    { targetId: 'right', property: 'position', values: [[0, y, 0], [0, y, 0]] },
  ];
  const resting = await run('clip.create', { name: 'Idle', clip: { times: [0, 1], channels: channels(0, 0) } });
  const gesture = await run('clip.create', { name: 'Gesture', clip: { times: [0, 1], loop: 'once', channels: channels(2, 2) } });
  const binds = (a, b) => [{ key: 'left', targetId: a.id }, { key: 'right', targetId: b.id }];
  const idle = await run('clip.bind', { id: resting.id, group: root.id, bindings: binds(left, right) });
  const wave = await run('clip.bind', {
    id: gesture.id, group: root.id, bindings: binds(left, right), weight: 0,
  });
  const other = await run('clip.bind', { id: gesture.id, group: otherRoot.id, bindings: binds(otherLeft, otherRight) });
  assert.notEqual(wave.id, other.id);
  assert.equal((await run('clip.list')).length, 2);
  assert.deepEqual((await run('clip.list'))[1].keys, ['left', 'right']);
  assert.equal((await state.execute('clip.bind', {
    id: gesture.id, group: root.id, bindings: binds(left, otherRight),
  })).success, false);
  const transition = {
    type: 'animation.crossfade', from: idle.tracks[0].id, target: wave.tracks[0].id, targets: [left.id], duration: 1,
  };
  const trigger = await run('trigger.create', { source: { type: 'manual' }, actions: [transition] });
  const reopened = createSceneState(limits, { ...(await openSceneStorage(directory)), publish() {}, queryViewer: viewer });
  assert.equal((await run('clip.get', { id: gesture.id }, reopened)).name, 'Gesture');
  assert.equal((await run('animation.list', {}, reopened)).length, 3);
  const [[snapshot]] = [...reopened.snapshot()];
  await renderer(structuredClone(snapshot));
  const invoke = await run('trigger.invoke', { id: trigger.id }, reopened);
  assert.equal(invoke.error ?? null, null);
  const afterInvoke = performance.now();
  renderer.tick(afterInvoke + 500);
  const leftMesh = world.getObjectByName('Left joint');
  const rightMesh = world.getObjectByName('Right joint');
  assert.ok(Math.abs(leftMesh.position.x - 1) < .05, leftMesh.position.x);
  close(rightMesh.position.y, 0);
  const live = await run('animation.inspect', { id: wave.id }, reopened);
  assert.equal(live.source, 'runtime');
  assert.ok(live.channels[0].blend);
  assert.equal(live.channels[1].weight, 0);
  renderer.tick(afterInvoke + 1001);
  close(leftMesh.position.x, 2);
  assert.equal((await run('animation.inspect', { id: idle.id }, reopened)).channels[0].weight, 0);
  const lift = await run('action.execute', { actions: [
    { type: 'animation.setWeight', target: wave.tracks[0].id, targets: [right.id], weight: 1 },
  ] }, reopened);
  assert.equal(lift.error ?? null, null);
  renderer.tick(afterInvoke + 1100);
  close(rightMesh.position.y, 1); // Two full-weight contributions average 0 and 2.
  await run('clip.delete', { id: gesture.id }, reopened);
  assert.equal((await run('animation.list', {}, reopened)).length, 3);
});

test('meter cadence handles moving phases, complete cycles, and a blend to a stop pose', () => {
  const drive = {
    path: { points: [[0, 0, 0], [0, 0, -3]], interpolation: 'linear', closed: false },
    motion: { mode: 'distance-time', units: 'normalized', keyframes: [
      { time: 0, distance: 0 }, { time: 3, distance: 1 }, { time: 5, distance: 1 },
    ] }, easing: 'linear',
  };
  const phase = { mode: 'distance', from: 0, to: 1, metersPerCycle: .8 };
  const track = { drive, phases: [phase, { mode: 'time', from: 2, to: 2 }] };
  const cache = new WeakMap();
  const sample = time => sampleClipChannel(track, { time, direction: 1 }, cache, {});
  close(sample(1.2).phase, 1.5);
  close(sample(1.2).time, .5);
  phase.stop = { mode: 'finish' };
  close(sample(1.5).phase, 1.875);
  close(sample(2.7).phase, 3.5);
  phase.stop = { mode: 'blend', distance: .5, pose: 2 };
  close(sample(2.75).stopWeight, .5);
  close(sample(2.75).stopTime, 2);
  assert.equal(sample(4).stationary, true);
  close(sample(4).time, 2);
  const evaluator = createTransformEvaluator();
  evaluator.evaluate({ position: [0, 0, 0], rotation: [0, 0, 0, 1], scale: 1 }, [{
    ...track, property: 'position', easing: 'linear', loop: 'once', duration: 5,
    playback: { phase: 2.75, status: 'paused' },
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [1, 0, 0] },
      { time: 2, value: [0, 0, 0] }],
  }], 0);
  close(evaluator.position.x, .21875);
});

test('normal and additive contributions use the authored pose on every independent sample', () => {
  const evaluator = createTransformEvaluator();
  const object = { position: [3,0,0], rotation: [0,0,0,1], scale: 1 };
  const track = (x, weight, blend = 'normal') => ({
    property: 'position', duration: 1, loop: 'once', weight, blend,
    playback: { phase: 0, status: 'paused' },
    keyframes: [0,1].map(time => ({ time, value: [x,0,0] })),
  });
  const a = track(10, 1), b = track(20, .5), extra = track(8, .25, 'additive');
  for (const [tracks, expected] of [
    [[a,b], 3 + 20/1.5], [[extra],5], [[b,extra],15], [[extra,b],15],
    [[a,b,extra], 5 + 20/1.5], [[],3], [[a],13],
  ]) {
    evaluator.evaluate(object, tracks, 0);
    close(evaluator.position.x, expected);
  }
});

test('one player owns startup, playback, edits and deletion across its channels', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vrbridge-player-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { initial, save } = await openSceneStorage(dir);
  const state = createSceneState(limits, { initial, save, publish() {} });
  async function run(operation, params = {}) {
    const reply = await state.execute(operation, params);
    assert.ok(reply.success, JSON.stringify(reply.error));
    assert.equal(invalid(reply.result, state.operations.find(row => row.name === operation).response), null);
    return reply.result;
  }
  const { id: targetId } = await run('scene.create', { type: 'box' });
  const { id, tracks } = await run('animation.create', { times: [0, 1], loop: 'repeat', channels: [
    { targetId, property: 'position', values: [[0, 0, 0], [1, 0, 0]] },
    { targetId, property: 'rotation', axis: [0, 1, 0], values: [0, 4 * Math.PI] },
  ] });
  const [player] = await run('animation.list');
  assert.equal(player.startup, 'paused');
  assert.deepEqual(player.tracks, tracks.map(track => track.id));
  await run('animation.seek', { id, time: 0.5 });
  const edited = await run('animation.update', { id, speed: 2, startup: 'playing' });
  for (const track of edited.tracks) {
    assert.equal(track.speed, 2);
    assert.equal(track.playback.status, 'paused');
    assert.equal(track.playback.time, 0.5);
  }
  assert.equal((await run('animation.list'))[0].startup, 'playing');
  await run('animation.delete', { id: tracks[1].id });
  assert.deepEqual(await run('animation.list'), []);
});
