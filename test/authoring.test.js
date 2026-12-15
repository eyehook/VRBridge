import assert from 'node:assert/strict';
import test from 'node:test';
import { cp, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir, cpus } from 'node:os';
import { join, resolve } from 'node:path';
import { Scene } from 'three';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';
import { invalid, OperationError } from '../client/operations.js';

const limits = { maxDimension: 10, maxObjects: 128, maxScale: 20 };
function fixture(options = {}) {
  const changes = [], saves = [];
  const scene = createSceneState(limits, { initial: { objects: [], nextId: 0 },
    async save(data) { saves.push(data); }, publish(...args) { changes.push(args); }, ...options });
  const call = (op, params = {}) => scene.execute(op, params);
  async function run(op, params) {
    const reply = await call(op, params);
    assert.ok(reply.success, JSON.stringify(reply.error));
    assert.equal(invalid(reply.result, scene.operations.find(d => d.name === op).response), null);
    return reply.result;
  }
  return { call, run, changes, saves, scene };
}

const operations = Array.from({ length: 94 }, (_, i) => ({
  operation: 'scene.create', as: 'box' + i, params: { type: 'box', name: 'Panel ' + i,
    geometry: { width: 2, height: 0.2, depth: 3 }, position: [i % 10, Math.floor(i / 32) * 3.4, -Math.floor(i / 10)],
    walkable: true, material: { color: '#999999' } },
}));
for (let j = 0; j < 7; j++) operations.push({ operation: 'group.create', params: {
  label: 'Section ' + j, children: operations.slice(j * 14, Math.min(94, j * 14 + 14)).map(o => ({ $ref: o.as })),
} });

test('101 edits save and publish once, replay in viewer and reopen from disk', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'authoring-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const name of ['server', 'client', 'package.json']) await cp(name, join(dir, name), { recursive: true });
  await symlink(resolve('node_modules'), join(dir, 'node_modules'), 'dir');
  const { openSceneStorage } = await import(join(dir, 'server/scene-storage.js'));
  const storage = await openSceneStorage();
  let count = 0;
  const { run, changes } = fixture({ async save(...args) { count++; await storage.save(...args); } });
  const started = performance.now();
  const { aliases } = await run('scene.applyBatch', { operations });
  t.diagnostic([cpus()[0].model, process.version, performance.now() - started, 'ms', count, 'save'].join(' '));
  assert.equal(count, 1);
  assert.equal(changes.length, 1);
  assert.equal(aliases.box0, 'object-1');
  const viewer = new Scene();
  await createSceneRenderer(viewer)(changes[0][0]);
  assert.equal(viewer.getObjectByName('Section 0').children.length, 14);
  assert.equal((await openSceneStorage()).initial.objects.length, 101);
  const example = JSON.parse(await readFile('examples/floors.json', 'utf8'));
  const { aliases: ids } = await run(example.operation, example.params);
  const stored = JSON.parse(await readFile(join(dir, 'scene-data/scene.json'), 'utf8'));
  assert.equal(stored.objects.find(o => o.id === ids.slab).material, undefined);
  const reopened = fixture({ initial: (await openSceneStorage()).initial });
  const { items } = await reopened.run('scene.list', { subtree: 'Building', filter: { materialId: ids.concrete },
    space: 'world', fields: ['position', 'material'] });
  assert.deepEqual(items.map(o => o.position), [[0, -0.1, -4], [0, 3.3, -4]]);
  assert.ok(items.every(o => o.material.color === '#919190'));
});

test('failed drafts and persistence roll back while queued mutations serialize', async () => {
  let fail = true;
  const { run, call, changes } = fixture({ async save() { if (fail) throw new OperationError('EXECUTION_FAILED', 'Injected persistence failure.'); } });
  const first = operations.slice(0, 1);
  assert.match((await call('scene.applyBatch', { operations: [...first, ...first] })).error.message, /operations\[1\]/);
  assert.equal((await call('scene.applyBatch', { operations: first })).success, false);
  assert.equal(changes.length, 0);
  assert.deepEqual(await run('scene.list'), []);
  fail = false;
  const [batch, single] = await Promise.all([run('scene.applyBatch', { operations: first }), run('scene.create', { type: 'box' })]);
  assert.equal(batch.aliases.box0, 'object-1');
  assert.equal(single.id, 'object-2');
});

test('shared material library persists overrides, checks textures and detaches without changing appearance', async () => {
  const { run, call, saves } = fixture({ textureMetadata: async id => id[0] === 'a' });
  const textureId = 'a'.repeat(64);
  const { aliases } = await run('scene.applyBatch', { operations: [
    { operation: 'material.create', as: 'finish', params: { material: { color: '#AAAAAA', textureId } } },
    { operation: 'scene.create', as: 'first', params: { type: 'box', materialId: { $ref: 'finish' } } },
    { operation: 'scene.create', as: 'second', params: { type: 'box', materialId: { $ref: 'finish' }, material: { opacity: 0.4 } } },
    { operation: 'scene.create', as: 'plain', params: { type: 'sphere' } },
  ] });
  const id = aliases.finish;
  assert.equal((await call('material.update', { id, material: { textureId: 'b'.repeat(64) } })).success, false);
  await run('material.update', { id, material: { color: '#123456', opacity: 0.8 } });
  const reopened = fixture({ initial: saves.at(-1) });
  const rows = await reopened.run('scene.list');
  assert.deepEqual(rows.map(o => o.material.color), ['#123456', '#123456', '#ffffff']);
  assert.deepEqual(rows.map(o => o.material.opacity), [0.8, 0.4, 1]);
  const links = await run('scene.dependencies', { kind: 'material', id });
  assert.equal(links.inbound.length, 2);
  assert.equal(links.outbound[0].to.id, textureId);
  assert.equal((await call('material.delete', { id })).success, false);
  await run('material.delete', { id, inline: true });
  const second = await run('scene.get', { id: aliases.second });
  assert.equal(second.materialId, undefined);
  assert.deepEqual(second.material, rows[1].material);
});

test('reparent, page, clone and preview cascading changes to an animated floor', async () => {
  const { run, call, saves } = fixture();
  const first = await run('group.create', { label: 'Building', position: [1, 0, 0], scale: 2 });
  const floor = await run('group.create', { label: 'Floor', position: [1, 0, 0], parent: { kind: 'group', id: first.id } });
  const panel = await run('scene.create', { type: 'box', position: [4, 0, 0], walkable: true, name: 'Panel', pivot: [0.2, 0, 0] });
  const lamp = await run('scene.create', { type: 'light', light: { kind: 'point', range: 2, intensity: 1, color: '#ffffff' } });
  await run('parent.set', { parent: { kind: 'group', id: first.id }, children: [panel.id, lamp.id] });
  await run('parent.set', { parent: { kind: 'group', id: floor.id }, children: [panel.id, lamp.id] });
  const before = saves.length;
  assert.equal((await call('parent.set', { parent: null, children: [lamp.id, floor.id], localTransform: { scale: [1, 1, 1] } })).success, false);
  assert.equal(saves.length, before);
  const query = { subtree: 'Building', filter: { walkable: true }, fields: ['id', 'name', 'position'], space: 'world', limit: 1 };
  assert.deepEqual((await run('scene.list', query)).items, [{ id: panel.id, name: 'Panel', position: [4, 0, 0] }]);
  const track = await run('animation.create', { targetId: panel.id, property: 'color',
    keyframes: [{ time: 0, value: '#ffffff' }, { time: 1, value: '#000000' }] });
  const manual = await run('trigger.create', { source: { type: 'manual' }, actions: [
    { type: 'animation.play', target: track.id }, { type: 'entity.setVisible', target: first.id, value: false },
  ] });
  const params = { id: 'Floor', offset: [0, 3.4, 0], animations: true, behaviors: 'internal' };
  assert.equal((await call('scene.clone', { ...params, externalReferences: 'reject' })).success, false);
  const { id, ids, external } = await run('scene.clone', params);
  assert.deepEqual(external, ['entity:' + first.id]);
  const copy = await run('trigger.get', { id: ids[manual.id] });
  assert.equal(copy.definition.actions[0].target, ids[track.id]);
  const page = await run('scene.list', query);
  const next = await run('scene.list', { ...query, cursor: page.next });
  assert.deepEqual(next.items[0].position, [4, 3.4, 0]);
  await run('scene.update', { id: ids[panel.id], name: 'Copy' });
  assert.equal((await call('scene.list', { ...query, cursor: page.next })).success, false);
  assert.equal((await run('scene.get', { id: panel.id })).name, 'Panel');
  const preview = await run('scene.delete', { id, preview: true });
  assert.deepEqual(preview.report.rewritten[0].removedActions, [0]);
  assert.equal(preview.report.removed.length, 4);
  await run('scene.delete', { id, revision: preview.revision, cascade: true });
  assert.deepEqual((await run('trigger.get', { id: copy.id })).definition.actions, copy.definition.actions.slice(1));
  assert.equal((await run('scene.list', { filter: { behavior: 'animation' } })).items.length, 1);
  assert.equal((await run('scene.list', { filter: { type: 'light' } })).items.length, 1);
});

test('collection replacement, clone capacity and independent environment resets', async () => {
  const { run, call, changes } = fixture({ meshMetadata: async () => ({ hasUvs: true }) });
  const recipe = { seed: 1, area: [2, 2], density: 1 };
  const { id } = await run('instances.create', { meshId: 'a'.repeat(64), recipe });
  await run('scene.applyBatch', { operations: [2, 3, 1].map(density =>
    ({ operation: 'instances.replace', params: { id, recipe: { ...recipe, density } } })) });
  assert.equal(changes.at(-1)[1].length, 4 * 44);
  const copy = await run('scene.clone', { id });
  assert.equal(changes.at(-1)[1].length, 4 * 44);
  await run('instances.replace', { id, instances: [{}] });
  assert.equal((await run('instances.get', { id: copy.id })).collection.instanceCount, 4);
  await run('instances.replace', { id, recipe });
  assert.deepEqual((await run('instances.get', { id, limit: 4 })).instances,
    (await run('instances.get', { id: copy.id, limit: 4 })).instances);
  const floor = { color: '#101010' };
  await run('environment.update', { floor, floorVisible: false });
  await run('scene.clear');
  assert.deepEqual(await run('environment.get'), { floor, floorVisible: false, terrain: null, sky: null });
  assert.equal((await run('environment.reset', { sections: ['floorVisible'] })).floor.color, floor.color);
  assert.equal((await run('environment.reset')).floor, null);
  await run('scene.applyBatch', { operations });
  const building = await run('group.create', { label: 'Building', children: Array.from({ length: 7 }, (_, i) => 'Section ' + i) });
  assert.equal((await call('scene.clone', { id: building.id })).error.code, 'OBJECT_LIMIT');
  assert.equal((await run('scene.list')).length, 102);
});

test('light capacity, invalid patches and invalid multi-section changes preserve saved settings', async () => {
  const { call, run, changes } = fixture({ textureMetadata: async () => null });
  const params = { type: 'light', light: { kind: 'point', range: 2, intensity: 1, color: '#ffffff' } };
  const make = { operation: 'scene.create', params };
  assert.equal((await call('scene.applyBatch', { operations: Array(9).fill(make) })).error.code, 'OBJECT_LIMIT');
  assert.equal(changes.length, 0);
  await run('scene.applyBatch', { operations: Array(8).fill(make) });
  assert.equal((await run('scene.list', { filter: { type: 'light' } })).items.length, 8);
  const box = await run('scene.create', { type: 'box' });
  assert.equal((await call('scene.update', { id: box.id, light: { intensity: 1 } })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('environment.update', { floorVisible: false, sky: { textureId: 'a'.repeat(64) } })).success, false);
  assert.equal((await run('environment.get')).floorVisible, true);
});

test('pressable panel links and cascades remain independent after copy and offline replay', async () => {
  const { run, changes, call } = fixture();
  const { params } = JSON.parse(await readFile('examples/pressable-panel.json', 'utf8'));
  const { aliases } = await run('scene.applyBatch', params);
  const clone = await run('scene.clone', { id: aliases.panel, behaviors: 'internal', externalReferences: 'reject' });
  const pressable = clone.ids[aliases.leftPressable];
  const edges = await run('scene.dependencies', { kind: 'pressable', id: pressable });
  assert.equal(edges.inbound.length, 3);
  assert.equal(edges.outbound[0].to.id, clone.ids[aliases.left]);
  assert.equal((await run('scene.list', { subtree: clone.id, recursive: false,
    filter: { name: 'Tilted button mount copy 1' } })).items.length, 1);
  const preview = await run('scene.delete', { id: clone.id, preview: true });
  await run('scene.update', { id: clone.id, visible: false });
  assert.equal((await call('scene.delete', { id: clone.id, cascade: true, revision: preview.revision })).success, false);
  await run('scene.delete', { cascade: true, id: clone.id });
  assert.equal((await run('pressable.list')).length, 3);
  assert.equal((await run('trigger.list')).length, 9);
  const viewer = new Scene();
  const render = createSceneRenderer(viewer);
  for (const [message] of changes) await render(structuredClone(message));
  assert.ok(viewer.getObjectByName('Physical pressable demo panel'));
  assert.equal(viewer.getObjectByName('Physical pressable demo panel copy 1'), undefined);
  render.tick();
});

test('viewer keeps the old scene while a batch texture loads', async () => {
  const { run, changes } = fixture({ textureMetadata: async () => ({}) });
  const pending = Promise.withResolvers();
  const viewer = new Scene();
  const render = createSceneRenderer(viewer, new Map(), { textures: {
    acquire() { return { ready: pending.promise, release() {} }; },
  } });
  await run('scene.applyBatch', { operations: [
    { operation: 'scene.create', params: { type: 'box', name: 'first' } },
    { operation: 'scene.create', params: { type: 'box', name: 'second', material: { textureId: 'a'.repeat(64) } } },
  ] });
  const applying = render(changes[0][0]);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(viewer.children.length, 0);
  pending.resolve(null);
  await applying;
  assert.ok(viewer.getObjectByName('first'));
  assert.ok(viewer.getObjectByName('second'));
});

test('shared ride example validates and publishes the ride geometry with its trigger', async () => {
  const { run, changes } = fixture();
  const { operation, params } = JSON.parse(await readFile(new URL('../examples/shared-ride.json', import.meta.url)));
  assert.equal((await run('scene.validateBatch', params)).valid, true);
  const { aliases } = await run(operation, params);
  assert.equal(changes.length, 1);
  const update = changes[0][0].changes.find(change => change.type === 'scene.path');
  assert.equal(update.added.id, aliases.route);
  assert.equal((await run('trigger.get', { id: aliases.depart })).definition.actions[1].pathId, aliases.route);
});

test('sight dependencies follow endpoint deletion and exclusion removal', async () => {
  const { run } = fixture();
  const create = async () => ({ ref: 'entity', id: (await run('scene.create', { type: 'box' })).id });
  const from = await create(), to = await create();
  const { id: excluded } = await run('volume.create', { anchor: from, shape: { type: 'sphere', radius: 1 }, querySets: ['wall'] });
  const { id } = await run('trigger.create', {
    source: { type: 'lineOfSight', from, to, event: 'blocked', set: 'wall', exclude: [excluded] },
    actions: [{ type: 'entity.setVisible', target: to.id, value: false }],
  });
  assert.equal((await run('scene.summary')).triggers[0].source.from.id, from.id);
  assert.equal((await run('scene.dependencies', { kind: 'volume', id: excluded })).inbound[0].from.id, id);
  await run('volume.delete', { id: excluded });
  assert.deepEqual((await run('trigger.get', { id })).definition.source.exclude, []);
  await run('scene.delete', { id: from.id });
  assert.deepEqual(await run('trigger.list'), []);
});

test('conditions and both branches participate in authoring, cloning and deletion', async () => {
  const { run, call } = fixture();
  const box = await run('scene.create', operations[0].params);
  await run('state.create', { key: 'ready', initial: false });
  const condition = { op: 'eq', left: { state: 'ready' }, right: { literal: true } };
  const source = { type: 'manual' };
  const flow = { type: 'flow.if', condition, then: [{ type: 'state.resetAll' }],
    else: [{ type: 'entity.setVisible', target: box.id, value: true }] };
  const create = action => call('trigger.create', { source, actions: [action] });
  assert.equal((await create({ ...flow, else: [{ ...flow.else[0], target: 'missing' }] })).success, false);
  assert.equal((await create({ ...flow, else: [{ ...flow.else[0], target: { ref: 'matchedTarget' } }] })).success, false);
  const { id } = await run('trigger.create', { source, condition, actions: [flow] });
  assert.deepEqual((await run('scene.summary')).triggers[0].conditionKeys, ['ready']);
  assert.equal((await call('state.delete', { key: 'ready' })).error.code, 'INVALID_PARAMETERS');
  assert.deepEqual((await run('scene.summary')).triggers[0].actions[0],
    { type: 'flow.if', conditionalCount: 1, stateKeys: ['ready'] });
  assert.equal((await run('scene.dependencies', { kind: 'entity', id: box.id })).inbound[0].field, 'actions[0].else[0].target');
  const copy = await run('scene.clone', { id: box.id, behaviors: 'internal' });
  const cloned = await run('trigger.get', { id: copy.ids[id] });
  assert.equal(cloned.definition.actions[0].else[0].target, copy.id);
  await run('scene.delete', { id: box.id });
  assert.equal((await call('trigger.get', { id })).success, false);
  assert.deepEqual(await run('trigger.get', { id: copy.ids[id] }), cloned);
});

test('update and timer deltas validate in context including unselected branches and saved definitions', async () => {
  const { run, call, saves } = fixture();
  await run('state.create', { key: 'seconds', initial: 0 });
  await run('state.create', { key: 'flag', initial: false });
  const source = { type: 'update' };
  const operand = { ref: 'deltaTime' };
  const condition = { op: 'gt', left: operand, right: { literal: 0 } };
  const add = { type: 'state.add', key: 'seconds', operand };
  const flow = { type: 'flow.if', condition, then: [add] };
  const saved = await run('trigger.create', { source, condition, actions: [flow] });
  const timer = await run('timer.create', { delay: 0.5, interval: 0.5 });
  await run('trigger.create', { source: { type: 'timer', timer: timer.id }, actions: [add] });
  const restored = fixture({ initial: saves.at(-1) });
  assert.deepEqual(await restored.run('trigger.get', { id: saved.id }), saved);
  assert.deepEqual((await restored.run('scene.summary')).triggers[0].source, source);
  for (const params of [
    { source: { type: 'manual' }, actions: [add] },
    { source: { type: 'manual' }, condition, actions: [{ type: 'state.resetAll' }] },
    { source: { type: 'manual' }, actions: [{ ...flow, condition: { ...condition, left: { literal: -1 } } }] },
    { source, actions: [{ ...add, type: 'state.set', key: 'flag' }] },
    { source: { ...source, interval: 0.1 }, actions: [add] },
  ]) assert.equal((await call('trigger.create', params)).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('action.execute', { actions: [flow] })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('action.execute', { actions: [add] })).error.code, 'INVALID_PARAMETERS');
});
