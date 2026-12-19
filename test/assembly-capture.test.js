import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Scene } from 'three';
import { createBehaviorRuntime } from '../client/behavior.js';
import { createRegistry, invalid, OperationError } from '../client/operations.js';
import { createSceneState } from '../server/scene.js';
import { openSceneStorage } from '../server/scene-storage.js';
import gallery from '../examples/shooting-gallery.json' with { type: 'json' };
import example from '../examples/assembly-capture.json' with { type: 'json' };

const limits = { maxObjects: 128, maxDimension: 10, maxScale: 20 };
const owner = id => ({ ref: 'entity', id });
const hp = id => ({ owner: owner(id), key: 'hp' });

function fixture(options = {}) {
  const scene = createSceneState(limits, { initial: { objects: [], nextId: 0 }, publish() {}, async save() {}, ...options });
  const call = (op, params) => scene.execute(op, params);
  async function run(op, params = {}) {
    const reply = await call(op, params);
    assert.ok(reply.success, JSON.stringify(reply.error));
    assert.equal(invalid(reply.result, scene.operations.find(d => d.name === op).response), null);
    return reply.result;
  }
  return { run, call, scene };
}

test('damaged gallery target captures startup values and produces independent saved bindings', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vrbridge-capture-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { run } = fixture(await openSceneStorage(dir));
  const { aliases } = await run(gallery.operation, gallery.params);
  const timer = await run('timer.create', { delay: 3 });
  await run('trigger.create', { source: { type: 'timer', timer: timer.id },
    actions: [{ type: 'state.reset', ...hp(aliases.left) }] });
  const registry = createRegistry();
  const runtime = createBehaviorRuntime(new Scene(), () => null, () => {});
  runtime.register(registry);
  const sync = async () => runtime.sync((await openSceneStorage(dir)).initial.behaviors);
  await sync();
  async function live(operation, params) {
    const reply = await registry.dispatch({ requestId: 'capture', operation, params });
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    assert.equal(reply.result.error, undefined);
    return reply.result;
  }
  const health = async id => (await live('state.inspect', hp(id))).value;
  await live('action.execute', { actions: [{ type: 'state.subtract', ...hp(aliases.left), operand: { literal: 2 } }] });
  assert.equal(await health(aliases.left), 3);
  const template = await run('assembly.capture', { group: aliases.left, name: 'Target' });
  const id = template.id;
  assert.deepEqual(await run('assembly.dependencies', { id }), [{ kind: 'state', id: 'score' }]);
  const [summary] = await run('assembly.list');
  assert.deepEqual(summary.fields, [{ owner: template.self, key: 'hp', type: 'number' }]);
  assert.equal(summary.behaviorCounts.trigger, 2);
  const a = await run('assembly.instantiate', { id, label: 'A', position: [2, 0, -4], scale: 2 });
  const b = await run('assembly.instantiate', { id, label: 'B' });
  await sync();
  assert.deepEqual(await Promise.all([aliases.left, a.id, b.id].map(health)), [3, 5, 5]);
  await live('action.execute', { actions: [{ type: 'timer.start', target: a.ids.timer1 }] });
  assert.equal((await live('timer.inspect', { id: a.ids.timer1 })).running, true);
  assert.equal((await live('timer.inspect', { id: b.ids.timer1 })).running, false);
  const trigger = (await run('trigger.get', { id: a.ids.trigger1 })).definition;
  assert.equal(trigger.source.owner.id, a.id);
  assert.equal(trigger.actions[0].target, a.ids.volume1);
  assert.equal(trigger.actions[3].target, a.ids.animation1);
  assert.equal((await run('volume.get', { id: b.ids.volume1 })).definition.anchor.id, b.nodes.node2);
  await run('animation.play', { id: a.ids.animation1 });
  const playback = async id => (await run('animation.get', { id })).playback;
  assert.notDeepEqual(await playback(a.ids.animation1), await playback(b.ids.animation1));
  await run('state.update', { ...hp(a.id), initial: 7 });
  const reopened = fixture(await openSceneStorage(dir));
  assert.deepEqual(await reopened.run('assembly.get', { id }), template);
  assert.equal((await reopened.run('state.get', hp(a.id))).initial, 7);
  assert.equal((await reopened.run('state.get', hp(b.id))).initial, 5);
  await reopened.run('assembly.instantiate', { id, label: 'After reload' });
});

test('capture and replacement validate in drafts and roll back on failed persistence', async () => {
  let fail = false, writes = 0;
  const { call, run } = fixture({ async save() {
    if (fail) throw new OperationError('EXECUTION_FAILED', 'Injected failure');
    writes++;
  } });
  assert.equal((await run('scene.validateBatch', example.params)).valid, true);
  assert.equal(writes, 0);
  const { aliases: { preset: id, target } } = await run(example.operation, example.params);
  assert.equal(writes, 1);
  const before = await run('assembly.get', { id });
  const replace = { operation: 'assembly.replace', params: { id, group: target } };
  const batch = { operations: [replace] };
  assert.equal((await run('scene.validateBatch', batch)).valid, true);
  fail = true;
  assert.equal((await call('scene.applyBatch', batch)).success, false);
  fail = false;
  for (const patch of [{ group: 'missing' }, { group: target, triggers: ['missing'] }, { nodes: [{ key: 'bad', type: 'box' }] }]) {
    assert.equal((await call('assembly.replace', { id, ...patch })).success, false);
  }
  assert.deepEqual(await run('assembly.get', { id }), before);
  await run('state.update', { ...hp(target), initial: 8 });
  await run('scene.applyBatch', batch);
  const after = await run('assembly.get', { id });
  assert.equal(after.revision, 2);
  assert.equal(after.behaviors.state[0].definition.initial, 8);
  assert.equal((await run('state.get', hp((await run('scene.get', { id: 'Practice left' })).id))).initial, 5);
});

test('copies share uploaded assets and clip data, protect dependencies and reject corrupt captures', async () => {
  const meshId = 'a'.repeat(64), textureId = 'b'.repeat(64), soundId = 'sound-00000000-0000-0000-0000-000000000000';
  let saved, available = true;
  const options = { sounds: new Map([[soundId, {}]]), meshMetadata: () => available && { hasUvs: true },
    textureMetadata: () => ({}), async save(data) { saved = data; } };
  const { run, call } = fixture(options);
  const parent = await run('group.create', { label: 'Outer', position: [1, 0, 0] });
  const root = await run('group.create', { label: 'Rig', parent: { kind: 'group', id: parent.id },
    position: [2, 0, 0], pivot: [0, 1, 0] });
  const mesh = await run('scene.create', { type: 'mesh', meshId, castShadow: true, receiveShadow: true, material: { textureId }, parent: { kind: 'group', id: root.id } });
  const clip = await run('clip.create', { name: 'Slide', clip: { times: [0, 1],
    channels: [{ targetId: 'part', property: 'position', values: [[0, 0, 0], [1, 0, 0]] }] } });
  await run('clip.bind', { id: clip.id, group: root.id, bindings: [{ key: 'part', targetId: mesh.id }] });
  const trigger = await run('trigger.create', { source: { type: 'manual' },
    actions: [{ type: 'sound.play', soundId, anchor: owner(mesh.id) }] });
  const { id } = await run('assembly.capture', { group: root.id, name: 'Sliding rig' });
  assert.deepEqual((await run('assembly.dependencies', { id })).map(row => row.id), [meshId, textureId, clip.id, soundId]);
  const copy = await run('assembly.instantiate', { id, label: 'Second rig' });
  assert.deepEqual((await run('scene.get', { id: copy.id })).position, [3, 0, 0]);
  assert.deepEqual((await run('scene.get', { id: copy.id })).pivot, [0, 1, 0]);
  const copied = await run('scene.get', { id: copy.nodes.node2 });
  assert.equal(copied.meshId, meshId);
  assert.ok(copied.castShadow && copied.receiveShadow);
  assert.equal((await run('animation.get', { id: copy.ids.animation1 })).assetId, clip.id);
  for (const key of [trigger.id, copy.ids.trigger1]) await run('trigger.delete', { id: key });
  assert.equal((await call('sound.delete', { soundId })).error.code, 'SOUND_IN_USE');
  assert.equal((await call('clip.delete', { id: clip.id })).success, false);
  available = false;
  assert.equal((await call('assembly.instantiate', { id, label: 'Unavailable' })).error.code, 'MESH_NOT_FOUND');
  assert.throws(() => fixture({ ...options, initial: { ...saved, clipAssets: [] } }), /requires clip/);
  assert.throws(() => fixture({ ...options, initial: saved, sounds: new Map() }), /requires sound/);
});

test('external state stays shared and unsupported components cannot replace a saved revision', async () => {
  const { run, call } = fixture();
  const root = await run('group.create', { label: 'Root' });
  await run('state.create', { key: 'shared', initial: 1 });
  const trigger = await run('trigger.create', { source: { type: 'manual' }, actions: [
    { type: 'state.add', key: 'shared', operand: { literal: 1 } },
  ] });
  const template = await run('assembly.capture', { group: root.id, name: 'Shared', triggers: [trigger.id] });
  const id = template.id;
  await run('trigger.delete', { id: trigger.id });
  assert.match((await call('state.delete', { key: 'shared' })).error.message, /requires state shared/);
  await run('scene.create', { type: 'light', light: { kind: 'hemisphere', skyColor: '#ffffff', groundColor: '#ffffff', intensity: 1 }, parent: { kind: 'group', id: root.id } });
  assert.match((await call('assembly.replace', { id, group: root.id })).error.message, /unsupported light/);
  assert.deepEqual(await run('assembly.get', { id }), template);
  const plain = await run('assembly.replace', { id, nodes: [{ key: 'rig', type: 'group' }] });
  assert.equal(plain.revision, 2);
  await run('state.delete', { key: 'shared' });
});
