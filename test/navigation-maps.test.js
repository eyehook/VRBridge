import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSceneState } from '../server/scene.js';
import { openSceneStorage } from '../server/scene-storage.js';
import { createNavigationGeometry } from '../client/navigation-geometry.js';
import { bakeGraph } from '../server/navigation-graph.js';
import { Scene } from 'three';
import { createSceneRenderer } from '../client/scene.js';
import { createRegistry, invalid } from '../client/operations.js';
import { objects } from './navigation-fixtures.js';

const profile = { height: 1.2, radius: 0.1, maxSlopeDegrees: 35, maxStep: 0.2, maxDrop: 0.35 };
const settings = { name: 'Court', bounds: { min: [-1,-1,-1], max: [1,4,1] }, resolution: 0.5, profile };
const limits = { maxDimension: 20, maxObjects: 128, maxScale: 20 };
const wall = { type: 'box', geometry: { width: 0.02, height: 2, depth: 4 }, position: [0.25,1,0], collidable: true };

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'nav-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return join(root, 'scene-data');
}

async function open(directory) {
  const { initial, save, readMap } = await openSceneStorage(directory);
  const changes = [];
  const state = createSceneState(limits, { initial, save, readMap, publish: msg => changes.push(msg) });
  async function call(operation, params = {}) {
    const result = await state.execute(operation, params);
    assert.ok(result.success, JSON.stringify(result.error));
    const definition = state.operations.find(o => o.name === operation);
    assert.equal(invalid(result.result, definition.response), null);
    return result.result;
  }
  return { call, state, changes };
}

test('portable generations, dependency links, stale batches, corruption and explicit replacement', async t => {
  const directory = await fixture(t);
  const { call, state } = await open(directory);
  const { id } = await call('scene.create', wall);
  const map = await call('navigation.bake', settings);
  const key = { mapId: map.mapId };
  assert.equal(map.columnCount, 25);
  assert.equal(map.layerCount, 25);
  assert.equal(map.regionCount, 2);
  assert.equal(map.fresh, true);
  assert.deepEqual((await call('scene.summary')).navigationMaps, [map]);
  assert.deepEqual(state.snapshot().next().value[0].navigationMaps, [map]);
  assert.equal((await call('scene.dependencies', { id })).inbound[0].from.id, map.mapId);
  assert.equal((await call('scene.dependencies', { kind: 'navigationMap', id: map.mapId })).outbound[0].to.id, id);
  await call('scene.update', { id, material: { color: '#eeffff' } });
  await call('environment.update', { floorVisible: false });
  const copy = directory + '-copy';
  await cp(directory, copy, { recursive: true });
  const restored = await open(copy);
  assert.deepEqual(await restored.call('navigation.getMap', key), map);
  const batch = { operations: [{ operation: 'scene.update', params: { id, position: [4,1,0] } }] };
  assert.equal((await restored.call('scene.validateBatch', batch)).valid, true);
  assert.deepEqual(await restored.call('navigation.listMaps'), [map]);
  await restored.call('scene.applyBatch', batch);
  assert.equal((await restored.call('navigation.getMap', key)).staleReason, 'inputsChanged');
  assert.equal(restored.changes.at(-1).changes.at(-1).type, 'scene.navigationMaps');
  const rebaked = await restored.call('navigation.bake', { ...settings, ...key });
  assert.equal(rebaked.generation, 2);
  assert.equal(rebaked.regionCount, 1);
  const files = await readdir(join(copy, 'navigation'));
  assert.equal(files.length, 1);
  await writeFile(join(copy, 'navigation', files[0]), 'corrupt');
  const corrupt = await open(copy);
  assert.equal((await corrupt.call('navigation.getMap', key)).staleReason, 'invalidPayload');
  assert.equal((await corrupt.call('navigation.bake', { ...key, ...settings })).generation, 3);
  await corrupt.call('navigation.deleteMap', key);
  assert.deepEqual(await readdir(join(copy, 'navigation')), []);
  assert.deepEqual(await (await open(copy)).call('navigation.listMaps'), []);
});

test('worker rejects conflicting edits and preserves prior generation on failed publication', async t => {
  const directory = await fixture(t);
  const { state, call } = await open(directory);
  const { id } = await call('scene.create', { ...wall, position: [8,1,0] });
  const map = await call('navigation.bake', settings);
  const key = { mapId: map.mapId };
  const replacement = { ...settings, ...key };
  const pending = state.execute('navigation.bake', replacement);
  await call('scene.update', { id, position: wall.position });
  assert.equal((await pending).error.code, 'NAVIGATION_CONFLICT');
  assert.equal((await call('navigation.getMap', key)).fresh, false);
  const next = await call('navigation.bake', replacement);
  const before = await readFile(join(directory, 'scene.json'));
  const files = await readdir(join(directory, 'navigation'));
  const storage = await openSceneStorage(directory, async (path, data, options) => {
    assert.equal((await readdir(join(directory, 'navigation'))).length, 2);
    await writeFile(path, data.slice(0, 60), options);
    throw new Error('Injected partial manifest write');
  });
  const broken = createSceneState(limits, { ...storage, publish() { assert.fail(); } });
  const failed = await broken.execute('navigation.bake', replacement);
  assert.equal(failed.success, false);
  assert.match(failed.error.message, /Injected partial manifest write/);
  assert.ok(!(await readdir(directory)).some(file => file.endsWith('.tmp')));
  assert.deepEqual((await broken.execute('navigation.getMap', key)).result, next);
  assert.deepEqual(await readFile(join(directory, 'scene.json')), before);
  assert.deepEqual(await readdir(join(directory, 'navigation')), files);
  assert.deepEqual(await (await open(directory)).call('navigation.getMap', key), next);
});

test('validation, live blocker motion, new support and visibility ownership', async t => {
  const { call, state } = await open(await fixture(t));
  for (const patch of [{ resolution: 0 }, { resolution: Infinity }, { bounds: { min: [0,0,0], max: [1,0,1] } },
    ...[{ maxSlopeDegrees: 90 }, { maxDrop: -1 }, { radius: 0 }].map(p => ({ profile: { ...profile, ...p } }))]) {
    assert.equal((await state.execute('navigation.bake', { ...settings, ...patch })).error.code, 'INVALID_PARAMETERS');
  }
  assert.equal((await state.execute('navigation.bake', { ...settings, resolution: 0.0001 })).error.code, 'NAVIGATION_LIMIT');
  const preview = await call('scene.validateBatch', { operations: [{ operation: 'navigation.bake', params: settings }] });
  assert.equal(preview.valid, false);
  const { id } = await call('scene.create', wall);
  await call('motion.create', { target: id, radius: 0.2 });
  const map = await call('navigation.bake', settings);
  await call('scene.update', { id, position: [0,1,0] });
  assert.deepEqual(await call('navigation.listMaps'), [map]);
  const floor = await call('scene.create', { type: 'box', walkable: true, position: [0,2,0] });
  assert.equal((await call('navigation.listMaps'))[0].fresh, false);
  await call('navigation.bake', { ...settings, mapId: map.mapId });
  const visibility = { type: 'entity.setVisible', target: floor.id, value: false };
  assert.equal((await state.execute('action.execute', { actions: [visibility] })).error.code, 'NAVIGATION_CONFLICT');
  await call('trigger.create', { source: { type: 'manual' }, actions: [visibility] });
  assert.equal((await call('navigation.listMaps'))[0].fresh, false);
  assert.match((await state.execute('navigation.bake', settings)).error.message, new RegExp(floor.id));
  await call('scene.clear');
  assert.deepEqual(await call('navigation.listMaps'), []);
});

function graph(rows, min, max, resolution, agent = profile) {
  const geometry = createNavigationGeometry({ objects: rows });
  const result = bakeGraph(geometry, { ...settings, bounds: { min, max }, resolution, profile: agent }, 'test');
  return { ...result.counts, ...JSON.parse(new TextDecoder().decode(result.bytes)) };
}

test('directed steps, ramps, overlapping layers, unsupported gaps and corners', () => {
  const ledge = objects.find(o => o.id === 'ledge');
  const drop = graph([ledge], [25,-1,0.5], [25.1,2,1.5], 1);
  assert.equal(drop.regionCount, 2);
  assert.equal(drop.edgeCount, 1);
  assert.equal(drop.layers[0][3][0][0], 1);
  assert.equal(drop.layers[0][3][0].length, 3);
  const decks = graph(objects.slice(0,5), [-0.5,-1,-9], [0.5,4,-8], 0.5);
  assert.equal(decks.layerCount, 18);
  assert.equal(decks.regionCount, 2);
  const ramp = graph(objects.slice(0,5), [0,0.5,-5], [0.1,4,-3], 1);
  assert.equal(ramp.edgeCount, 4);
  const pad = (x, width) => ({ ...ledge, id: String(x), position: [x,1.85,0],
    geometry: { width, height: 0.3, depth: 2 } });
  assert.equal(graph([pad(-0.51, 1), pad(0.51, 1)], [-1,1,0], [1,3,0.1], 2).edgeCount, 0);
  const corner = { ...ledge, position: [1,1,0], geometry: { width: 0.3, depth: 0.3, height: 2 }, walkable: false };
  assert.equal(graph([corner], [0,-1,0], [1,1,1], 1).edgeCount, 4);
});

test('the whole stair and ramp climb connects to the deck, with independent space below', () => {
  const { layers } = graph(objects.slice(0,5), [0,-1,-9], [0.1,4,0], 0.25);
  const [under, deck] = layers;
  assert.notEqual(under[2], deck[2]);
  assert.equal(deck[2], layers.at(-1)[2]);
});

test('continuous cylinder clearance rejects off-center walls, beams, and enclosed bodies', () => {
  const thin = objects.find(o => o.id === 'wall');
  const bounds = [[20,-1,-0.5], [20.1,2,0.5], 1];
  const offset = { ...thin, position: [20.55,1,0.037], geometry: { width: 1, height: 2, depth: 0.002 } };
  assert.equal(graph([offset], ...bounds).edgeCount, 0);
  assert.equal(graph([offset], ...bounds, { ...profile, radius: 0.04 }).edgeCount, 2);
  const beam = { ...thin, position: [20,1.1,0.037], geometry: { width: 1, height: 0.1, depth: 0.002 } };
  assert.equal(graph([beam], ...bounds).edgeCount, 0);
  const sphere = { ...thin, position: [20,0,0], type: 'sphere', geometry: { radius: 3 } };
  assert.equal(graph([sphere], ...bounds).layerCount, 0);
});

test('viewer restores authored visibility on bake and protects support until invalidated', async t => {
  const { call, state, changes } = await open(await fixture(t));
  const { id } = await call('scene.create', { type: 'box', position: [0,1,0], walkable: true });
  const scene = new Scene(), render = createSceneRenderer(scene), registry = createRegistry();
  render.registerBehaviors(registry);
  const hide = () => registry.dispatch({ requestId: 'test', operation: 'action.execute',
    params: { actions: [{ type: 'entity.setVisible', target: id, value: false } ] }});
  await render(state.snapshot().next().value[0]);
  const mesh = scene.getObjectByProperty('isMesh', true);
  assert.equal((await hide()).success, true);
  assert.equal(mesh.visible, false);
  await call('navigation.bake', settings);
  await render(changes.at(-1));
  assert.equal(mesh.visible, true);
  assert.equal((await hide()).result.error.code, 'NAVIGATION_CONFLICT');
  await call('scene.update', { id, position: [0,1.5,0] });
  await render(changes.at(-1));
  assert.equal((await hide()).success, true);
});
