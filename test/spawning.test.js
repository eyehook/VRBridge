import { enduranceRequest } from '../benchmarks/spawn-endurance.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Matrix4, Scene } from 'three';
import { createRegistry, OperationError } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';
import { openSceneStorage } from '../server/scene-storage.js';
import gallery from '../examples/shooting-gallery.json' with { type: 'json' };
import waves from '../examples/spawn-waves.json' with { type: 'json' };

function fixture(t, options = {}) {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const scene = new Scene(), registry = createRegistry();
  const frames = new Map();
  const render = createSceneRenderer(scene, frames);
  render.registerBehaviors(registry);
  const queryViewer = (operation, params) => registry.dispatch({ requestId: 'test', operation, params });
  const server = createSceneState({ maxObjects: 128, maxDimension: 10, maxScale: 20 }, {
    initial: { objects: [], nextId: 0 }, publish() {}, async save() {}, queryViewer, ...options,
  });
  async function run(operation, params = {}) {
    const reply = await server.execute(operation, params);
    assert.ok(reply.success, operation + ' ' + JSON.stringify(reply.error));
    return reply.result;
  }
  function tick(ms = 16, events = []) {
    now += ms;
    render.tick(now, events);
  }
  const snapshot = () => structuredClone(server.snapshot().next().value[0]);
  return { server, run, tick, render, frames, scene, snapshot, live: queryViewer,
    act: (...actions) => run('action.execute', { actions }) };
}
const spawn = (target, x = 0) => ({ type: 'assembly.spawn', target, position: [x, 0, -5] });
const retire = id => ({ type: 'spawn.despawn', target: { ref: 'spawn', id } });
const self = { type: 'spawn.despawn', target: { ref: 'self' } };

test('saved wave example runs offline, restores budgets and releases the hierarchy between waves', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vrbridge-waves-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { run, server, tick, scene, live, render } = fixture(t, await openSceneStorage(dir));
  assert.equal((await run('scene.validateBatch', waves.params)).valid, true);
  assert.equal((await run('spawn.getLimits')).perAssembly, 16);
  const { aliases } = await run(waves.operation, waves.params);
  assert.equal(server.snapshot().next().value[0].assemblies[0].id, aliases.box);
  assert.equal((await run('scene.dependencies', { kind: 'assembly', id: aliases.box })).inbound.length, 2);
  assert.equal((await server.execute('assembly.delete', { id: aliases.box })).success, false);
  const storage = await openSceneStorage(dir);
  assert.equal(storage.initial.spawnLimits.perAssembly, 8);
  const restored = createSceneState({ maxObjects: 128, maxDimension: 10, maxScale: 20 }, { ...storage, publish() {} });
  await render(restored.snapshot().next().value[0]);
  const baseline = scene.children.length;
  for (let i = 0; i < 20; i++) {
    tick(i ? 1000 : 0);
    assert.equal(scene.children.length, baseline + 2);
    assert.equal((await live('spawn.list', {})).result.items.length, 2);
    tick(3000);
    assert.equal(scene.children.length, baseline);
  }
});

test('capacity, rollback, pagination, stale IDs and ordered action failures', async t => {
  const { run, act, render, tick, snapshot, scene, server } = fixture(t);
  const { id } = await run('assembly.create', { name: 'box', nodes: [
    { key: 'root', type: 'group' }, { key: 'body', type: 'box', parent: 'root' }] });
  await run('spawn.setLimits', { live: 3, perAssembly: 2, perFrame: 3 });
  for (const patch of [{ scale: 21 }, { rotation: [1, 1, 1, 1] }, { target: 'unknown' }]) {
    assert.equal((await server.execute('action.execute', { actions: [{ ...spawn(id), ...patch }] })).success, false);
  }
  const bad = snapshot();
  bad.assemblies[0].nodes[1].type = 'broken';
  await render(bad);
  assert.equal((await act(spawn(id))).error.code, 'SPAWN_INITIALIZATION_FAILED');
  assert.equal(scene.children.length, 0);
  await render(snapshot());
  const result = await act(spawn(id), spawn(id), spawn(id), spawn(id));
  assert.equal(result.error.code, 'SPAWN_CAPACITY');
  assert.equal(result.completed, 2);
  assert.equal(result.remaining, 1);
  const [a, b] = result.spawns;
  const first = await run('spawn.list', { limit: 1, assemblyId: id });
  assert.equal(first.next, a.id);
  assert.equal((await run('spawn.list', { after: first.next })).items[0].id, b.id);
  const replacement = await act(retire(a.id), spawn(id), retire(a.id));
  assert.equal(replacement.error.code, 'SPAWN_NOT_FOUND');
  assert.notEqual(replacement.spawns[0].id, a.id);
  assert.equal((await act(retire(b.id), spawn(id))).error.code, 'SPAWN_CAPACITY');
  tick();
  assert.equal((await act(spawn(id))).completed, 1);
  assert.equal((await server.execute('spawn.inspect', { id: a.id })).error.code, 'SPAWN_NOT_FOUND');
  assert.equal(snapshot().objects.length, 0);
});

test('gallery copies take independent hits and finite completion beats simultaneous cleanup and stale events', async t => {
  const { run, act, render, tick, snapshot, frames } = fixture(t);
  const { aliases } = await run(gallery.operation, gallery.params);
  const timer = await run('timer.create', { delay: 0.632, autoStart: true });
  const completed = { type: 'animation', animation: aliases.leftDefeat, event: 'complete' };
  const increment = { type: 'state.add', key: 'score', operand: { literal: 10 } };
  const cleanups = [];
  for (const source of [completed, completed, { type: 'timer', timer: timer.id }]) {
    cleanups.push((await run('trigger.create', { source, actions: [source === completed ? increment : { ...increment, operand: { literal: 100 } }, self, increment] })).id);
  }
  const summary = await run('scene.summary');
  assert.deepEqual(summary.triggers.find(row => row.id === cleanups[0]).actions[1].target, self.target);
  const template = await run('assembly.capture', { group: aliases.left, name: 'Copy', timers: [timer.id] });
  for (const id of cleanups) await run('trigger.delete', { id });
  await run('timer.delete', { id: timer.id });
  await render(snapshot());
  const [a, b] = (await act(spawn(template.id, -3), spawn(template.id, 3))).spawns;
  const inspect = id => run('spawn.inspect', { id, components: true });
  const hp = async id => (await inspect(id)).state[0].value;
  const shot = hand => ({ hand, button: 0, event: 'press' });
  frames.set('leftController', { status: 'current', matrix: new Matrix4().makeTranslation(-3, 1.65, 0) });
  frames.set('rightController', { status: 'current', matrix: new Matrix4().makeTranslation(3, 1.16, 0) });
  tick(32, [shot('left'), shot('right')]);
  assert.equal(await hp(a.id), 0);
  assert.equal(await hp(b.id), 3);
  const volume = (await inspect(a.id)).components.volume1;
  assert.equal((await run('volume.inspect', { id: volume })).enabled, false);
  const stats = await run('spawn.stats');
  assert.equal(stats.hits, 2);
  assert.equal(stats.crossings, 1);
  assert.equal((await inspect(a.id)).metrics.hits, 1);
  tick(300);
  await render(snapshot());
  assert.equal(await hp(b.id), 3);
  tick(300);
  assert.equal((await run('state.inspect', { key: 'score' })).value, 111);
  assert.deepEqual((await run('spawn.list')).items, []);
  const settled = await run('spawn.stats');
  assert.ok(settled.discarded >= 1);
  assert.equal(settled.history.filter(event => event.reason === 'self').length, 2);
  const [c] = (await act(spawn(template.id, -3))).spawns;
  tick();
  assert.equal(await hp(c.id), 5);
});

test('recursive startup timers wait for advancing frames, including when a copy retires itself', async t => {
  const { run, render, tick, snapshot, act } = fixture(t);
  const { id } = await run('assembly.create', { name: 'Recursive', nodes: [{ key: 'root', type: 'group' }] });
  const { id: group } = await run('group.create', { label: 'Source' });
  const timer = await run('timer.create', { delay: 0, autoStart: true });
  const trigger = await run('trigger.create', { source: { type: 'timer', timer: timer.id }, actions: [spawn(id), spawn(id), self] });
  await run('assembly.replace', { id, group, timers: [timer.id] });
  await run('trigger.delete', { id: trigger.id });
  await run('timer.delete', { id: timer.id });
  await render(snapshot());
  await act(spawn(id));
  const count = async () => (await run('spawn.list')).items.length;
  tick();
  assert.equal(await count(), 2);
  tick(0);
  assert.equal(await count(), 2);
  tick();
  assert.equal(await count(), 4);
  tick();
  assert.equal(await count(), 6);
});

test('invalid input and failed persistence never publish new limits', async t => {
  const { run, server } = fixture(t, { async save() { throw new OperationError('EXECUTION_FAILED', 'failed save'); } });
  const before = await run('spawn.getLimits');
  for (const [perFrame, code] of [[5, 'INVALID_PARAMETERS'], [2, 'EXECUTION_FAILED']]) {
    const result = await server.execute('spawn.setLimits', { ...before, perFrame });
    assert.equal(result.error.code, code);
    assert.deepEqual(await run('spawn.getLimits'), before);
  }
  assert.equal((await server.execute('action.execute', { actions: [self] })).success, false);
  assert.equal((await server.execute('trigger.create', { source: { type: 'manual' }, actions: [retire('spawn-1')] })).success, false);
});

test('default limits bound live copies and reset only on advancing frames', async t => {
  const { run, tick, render, snapshot, act, frames } = fixture(t);
  const ids = [];
  for (const name of ['A', 'B', 'C']) {
    ids.push((await run('assembly.create', { name, nodes: [{ key: 'root', type: 'group' }] })).id);
  }
  await render(snapshot());
  frames.set('leftController', { status: 'current', matrix: new Matrix4().makeTranslation(2, 3, 4) });
  const action = { ...spawn(ids[0]), position: { ref: 'leftController', offset: [0, 0, -1] }, scale: 2 };
  for (let i = 0; i < 8; i++) {
    tick();
    if (i === 4) assert.equal((await act(action)).error.code, 'SPAWN_CAPACITY');
    const batch = await act(...Array(5).fill(i < 4 ? action : spawn(ids[1])));
    assert.equal(batch.completed, 4);
    assert.equal(batch.error.code, 'SPAWN_CAPACITY');
    tick(0);
    assert.equal((await act(spawn(ids[2]))).error.code, 'SPAWN_CAPACITY');
  }
  tick();
  assert.equal((await act(spawn(ids[2]))).error.code, 'SPAWN_CAPACITY');
  const { items } = await run('spawn.list', { limit: 32 });
  assert.equal(items.length, 32);
  assert.deepEqual(items[0].position, [2, 3, 3]);
  assert.equal(items[0].scale, 2);
  assert.equal((await act(retire(items[0].id), spawn(ids[2]))).completed, 2);
});

const nodes = [{ key: 'root', type: 'group' }];
test('offline replacement preserves deadlines and identity, lowered budgets only gate new copies', async t => {
  const { run, render, tick, snapshot, act } = fixture(t);
  const { aliases: { box } } = await run(waves.operation, waves.params);
  await render(snapshot());
  tick(0);
  await run('assembly.replace', { id: box, nodes });
  tick(3000);
  tick(1000);
  tick(1000);
  await run('spawn.setLimits', { live: 1, perFrame: 1, perAssembly: 1 });
  await render(snapshot());
  const page = await run('spawn.list');
  assert.deepEqual(page.items.map(row => [row.id, row.revision]), [['spawn-3', 1], ['spawn-4', 1]]);
  assert.equal((await act(spawn(box))).error.code, 'SPAWN_CAPACITY');
  tick(2000);
  assert.equal((await run('spawn.stats')).active, 0);
  tick(1000);
  assert.deepEqual((await run('spawn.list')).items.map(row => row.revision), [2]);
  await render(snapshot());
  tick(1);
  assert.equal((await run('spawn.stats')).created, 5);
  await run('scene.clear');
  await render(snapshot());
  assert.equal((await run('spawn.stats')).created, 0);
  assert.equal((await run('spawn.stats')).active, 0);
});

test('removed template blocks new copies, external redeclaration retires only dependent survivors', async t => {
  const { run, render, snapshot, act, live } = fixture(t);
  const { aliases } = await run(gallery.operation, gallery.params);
  const { id } = await run('assembly.capture', { group: aliases.left, name: 'Copy' });
  await render(snapshot());
  await act(spawn(id));
  await run('assembly.replace', { id, nodes });
  await render(snapshot());
  const [other] = (await act(spawn(id))).spawns;
  await run('assembly.delete', { id });
  await render(snapshot());
  assert.equal((await run('spawn.stats')).active, 2);
  assert.equal((await live('action.execute', { actions: [spawn(id)] })).result.error.code, 'ASSEMBLY_NOT_FOUND');
  for (const trigger of [aliases.leftThreshold, aliases.rightThreshold]) await run('trigger.delete', { id: trigger });
  await run('state.delete', { key: 'score' });
  await run('state.create', { key: 'score', initial: 10 });
  await render(snapshot());
  const stats = await run('spawn.stats');
  assert.equal(stats.active, 1);
  assert.equal(stats.history.at(-1).reason, 'dependencyChanged');
  assert.equal(stats.history.at(-1).dependency, 'state score');
  assert.equal((await run('spawn.inspect', { id: other.id })).revision, 2);
  await render({ ...snapshot(), particleSession: 'new' });
  assert.equal((await run('spawn.stats')).active, 0);
  assert.equal((await run('state.inspect', { key: 'score' })).value, 10);
});

test('revision turnover bounds history and restores registrations without diagnostic polling', async t => {
  const { run, render, tick, snapshot, act, server } = fixture(t);
  const { aliases } = await run(gallery.operation, gallery.params);
  const group = aliases.left;
  const { id } = await run('assembly.capture', { group, name: 'Copy' });
  await render(snapshot());
  const baseline = (await run('spawn.stats')).registrations;
  for (let i = 0; i < 70; i++) {
    tick();
    const [copy] = (await act(spawn(id))).spawns;
    await run('assembly.replace', { id, group });
    await render(snapshot());
    await act(retire(copy.id));
  }
  const stats = await run('spawn.stats');
  assert.deepEqual(stats.registrations, baseline);
  assert.equal(stats.history.length, 64);
  assert.equal(stats.createMs.length, 64);
  assert.equal(stats.retireMs.length, 64);
  assert.equal(stats.history[0].revision, 7);
  assert.equal(stats.retired, 70);
  assert.equal(stats.peak, 1);
  assert.equal((await server.execute('spawn.stats', { id })).error.code, 'INVALID_PARAMETERS');
  const offline = createSceneState({}, { initial: { objects: [], nextId: 0 } });
  assert.equal((await offline.execute('spawn.stats', {})).error.code, 'DISCONNECTED');
});

test('Quest workload reaches 32 copies offline and returns to baseline between cycles', async t => {
  const { run, render, tick, snapshot } = fixture(t);
  const { operation, params } = enduranceRequest();
  assert.equal((await run('scene.validateBatch', params)).valid, true);
  await run(operation, params);
  await render(snapshot());
  const baseline = (await run('spawn.stats')).registrations;
  for (let wave = 0; wave < 3; wave++) {
    for (let i = 0; i < 8; i++) tick(i ? 500 : wave ? 2500 : 0);
    const peak = await run('spawn.stats');
    assert.equal(peak.active, 32);
    assert.equal(peak.failed, 0);
    assert.equal(peak.registrations.timers, baseline.timers + 32);
    for (let i = 0; i < 8; i++) tick(i ? 500 : 8500);
    assert.deepEqual((await run('spawn.stats')).registrations, baseline);
  }
});

test('autonomous capacity errors are attributed to the spawning copy', async t => {
  const { run, render, tick, snapshot, act } = fixture(t);
  const { id } = await run('assembly.create', { name: 'Recursive', nodes });
  const { id: group } = await run('group.create', { label: 'Source' });
  const { id: timer } = await run('timer.create', { delay: 0, autoStart: true });
  const trigger = await run('trigger.create', { source: { type: 'timer', timer }, actions: [spawn(id)] });
  await run('assembly.replace', { id, group, timers: [timer] });
  await run('trigger.delete', { id: trigger.id });
  await run('timer.delete', { id: timer });
  await run('spawn.setLimits', { live: 1, perAssembly: 1, perFrame: 1 });
  await render(snapshot());
  const [copy] = (await act(spawn(id))).spawns;
  tick();
  const { metrics } = await run('spawn.inspect', { id: copy.id });
  assert.equal(metrics.lastError.code, 'SPAWN_CAPACITY');
  assert.equal(metrics.errors, 1);
  const stats = await run('spawn.stats');
  assert.equal(stats.failed, 1);
  assert.equal(stats.history.at(-1).id, copy.id);
});
