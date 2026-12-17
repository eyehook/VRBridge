import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Scene } from 'three';
import { createSceneRenderer } from '../client/scene.js';
import { createRegistry, invalid } from '../client/operations.js';
import { createSceneState } from '../server/scene.js';
import { digest } from '../server/navigation.js';
import { openSceneStorage } from '../server/scene-storage.js';
import { fixtures, settings } from '../benchmarks/navigation-cases.js';

async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'navigation-routes-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const viewer = createRegistry(), scene = new Scene(), render = createSceneRenderer(scene);
  render.registerDiagnostics(viewer);
  const changes = [];
  const open = async () => createSceneState({ maxObjects: 64, maxDimension: 20, maxScale: 20 }, {
    ...await openSceneStorage(directory), publish: change => changes.push(change),
    queryViewer: (operation, params) => viewer.dispatch({ operation, params, requestId: 'test' }),
  });
  let bridge = await open();
  async function call(operation, params = {}) {
    const reply = await bridge.execute(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    const definition = bridge.operations.find(d => d.name === operation);
    assert.equal(invalid(reply.result, definition.response), null);
    return reply.result;
  }
  const fail = async (operation, params) => (await bridge.execute(operation, params)).error.code;
  const reload = async () => { bridge = await open(); };
  const connect = async () => {
    await render(bridge.snapshot().next().value[0]);
    t.mock.method(globalThis, 'fetch', async url => new Response(await bridge.navigationAsset(url.split('/').pop())));
  };
  return { call, fail, directory, reload, scene, render, viewer, connect, changes };
}

test('ordered detours, directed ledges, overlapping decks and connectors repeat after restart and offline', async t => {
  const { call, reload, scene, viewer, connect, render, changes } = await setup(t);
  const cases = await fixtures(call);
  const routes = () => Promise.all(cases.map(params => call('navigation.findPath', params)));
  const expected = await routes();
  assert.deepEqual(expected.map(r => r.reason ?? r.found), [true,true,'noRoute','noRoute',true,'noRoute','insufficientClearance',true]);
  assert.ok(expected[0].waypoints.some(p => p[2] < 0));
  assert.ok(expected[1].waypoints.some((p, i, list) => i && p[0] === list[i - 1][0] && p[1] !== list[i - 1][1]));
  assert.equal(expected[3].resolvedDestination[1].toFixed(3), '2.000');
  assert.deepEqual(expected[7].resolvedStart, [-1.5,0,-1.5]);
  assert.deepEqual(expected[7].waypoints[0], cases[7].start);
  assert.deepEqual(expected[7].waypoints.at(-1), cases[7].destination);
  for (const { found, waypoints, length } of expected) if (found) {
    assert.equal(length, waypoints.slice(1).reduce((s, p, i) => s + Math.hypot(...p.map((v, j) => v - waypoints[i][j])), 0));
  }
  await reload();
  assert.deepEqual(await routes(), expected);
  await connect();
  const { mapId } = cases[0];
  await call('navigation.debug', { enabled: true, mapId });
  globalThis.fetch.mock.mockImplementation(() => { throw new Error('offline'); });
  for (const [i, params] of cases.entries()) {
    const reply = await viewer.dispatch({ operation: 'navigation.debug', params: { ...params, enabled: true } });
    assert.deepEqual(reply.result?.route, expected[i]);
  }
  const group = scene.getObjectByName('Navigation debug');
  assert.ok(group.children.length);
  const disposed = [];
  for (const line of group.children) for (const asset of [line.geometry, line.material]) {
    asset.addEventListener('dispose', () => disposed.push(asset));
  }
  await call('navigation.debug', { enabled: false });
  assert.equal(disposed.length, group.children.length * 2);
  assert.equal(group.parent, null);
  globalThis.fetch.mock.restore();
  await connect();
  await call('navigation.debug', { enabled: true, mapId });
  await call('scene.create', { type: 'box', collidable: true, position: [0,0,0] });
  await render(changes.at(-1));
  assert.equal(scene.getObjectByName('Navigation debug'), undefined);
});

test('route smoothing shortcuts clear ground and keeps obstacle detours and vertical steps', async t => {
  const { call } = await setup(t);
  const [aroundWall, downLedge] = await fixtures(call);
  const find = (query, smoothPath) => call('navigation.findPath', { ...query, smoothPath });
  const clear = { ...aroundWall, start: [-1.5, 0, -1.5], destination: [2, 0, -1] };
  const direct = await find(clear, true);
  assert.deepEqual(direct.waypoints, [clear.start, clear.destination]);
  assert.ok(direct.length < (await find(clear, false)).length);
  const detour = await find(aroundWall, true);
  assert.ok(detour.waypoints.length > 2);
  assert.ok(detour.waypoints.length < (await find(aroundWall, false)).waypoints.length);
  assert.deepEqual(detour.waypoints.at(-1), aroundWall.destination);
  const ledge = await find(downLedge, true);
  assert.ok(ledge.waypoints.some(([x, y, z], i, path) =>
    i > 0 && x === path[i - 1][0] && y !== path[i - 1][1] && z === path[i - 1][2]));
});

test('path smoothing keeps a shortcut for the finish when early candidates are blocked', async t => {
  const { call } = await setup(t);
  await call('scene.create', { type: 'box', collidable: true, position: [0, 1, -1],
    geometry: { width: 0.25, height: 2, depth: 8 } });
  const { mapId } = await call('navigation.bake', { ...settings, resolution: 0.25,
    bounds: { min: [-2, -1, -6], max: [25, 3, 2] } });
  const destination = [24, 0, 0];
  const route = await call('navigation.findPath', { mapId, start: [-1, 0, 0], destination, smoothPath: true });
  assert.equal(route.found, true);
  assert.deepEqual(route.waypoints.at(-1), destination);
  const [x, , z] = route.waypoints.at(-2);
  assert.ok(Math.hypot(x - destination[0], z - destination[2]) > 2, JSON.stringify(route.waypoints.slice(-3)));
});

test('fallback finds the nearest reachable node inside and outside the map', async t => {
  const { call } = await setup(t);
  const [query] = await fixtures(call);
  const find = params => call('navigation.findPath', { ...query, destinationFallback: 'nearestReachable', ...params });
  for (const [start, destination, expected] of [
    [[5, 0, 1], [-4, 0, -1.5], [-2, 0, -1.5]],
    [[10, 0, 0], [20, 0, 0], [11, 0, 0]],
    [[-1, 0, 0], [0.04, 0, 0], [0.5, 0, 0]],
    [[10, 0, 0], [12, 0, 0], [11, 0, 0]],
  ]) {
    const route = await find({ start, destination });
    assert.equal(route.found, true);
    assert.deepEqual(route.destination, destination);
    assert.deepEqual(route.fallbackDestination, expected);
    assert.deepEqual(route.waypoints.at(-1), expected);
  }
  assert.equal((await find({})).fallbackDestination, undefined);
});

test('bounded connectivity, failure reasons, stale data and corrupt payloads', async t => {
  const { call, fail, directory } = await setup(t);
  const [query] = await fixtures(call);
  const find = params => call('navigation.findPath', { ...query, ...params });
  const { diagnostics } = await find({ diagnostics: settings.bounds });
  assert.ok(diagnostics.blocked.length);
  assert.ok(diagnostics.crossings.some(c => !c.allowed));
  assert.ok(diagnostics.layers.some(p => p.reachable));
  assert.ok(diagnostics.layers.some(p => !p.reachable));
  assert.equal((await find({ start: [-3,0,0] })).reason, 'outsideBounds');
  assert.equal((await find({ destination: [1,3,0] })).reason, 'noSupport');
  assert.equal((await find({ destination: [0,0,0] })).reason, 'insufficientClearance');
  assert.equal((await find({ start: [-1.1,0,0], snapDistance: 0 })).reason, 'noSupport');
  assert.equal(await fail('navigation.findPath', { ...query, snapDistance: -1 }), 'INVALID_PARAMETERS');
  assert.equal(await fail('navigation.findPath', { ...query, mapId: 'missing' }), 'OBJECT_NOT_FOUND');
  const [file] = await readdir(join(directory, 'navigation'));
  await writeFile(join(directory, 'navigation', file), 'corrupt');
  assert.equal(await fail('navigation.findPath', query), 'NAVIGATION_UNAVAILABLE');
  await call('scene.create', { type: 'box', position: [1,0,1], collidable: true });
  assert.equal(await fail('navigation.findPath', query), 'NAVIGATION_STALE');
});

test('exhaustion is an operation error, separate from geometric failure', async t => {
  const { call, fail } = await setup(t);
  const bounds = { min: [0,-1,0], max: [50,1,50] };
  const { mapId } = await call('navigation.bake', { ...settings, bounds });
  const query = { mapId, start: [0,0,0], destination: [50,0,50] };
  for (const patch of [{ diagnostics: bounds }, { snapDistance: 100 }]) {
    assert.equal(await fail('navigation.findPath', { ...query, ...patch }), 'NAVIGATION_BUDGET');
  }
  assert.equal((await call('navigation.findPath', query)).waypoints.length, 101);
});

test('zero travel stays put and a connector cannot cross a sub-grid gap', async t => {
  const { call } = await setup(t);
  for (const [x, width] of [[-0.5, 1.2], [0.65, 0.9]]) {
    await call('scene.create', { type: 'box', walkable: true, collidable: true,
      position: [x,1.9,0], geometry: { width, height: 0.2, depth: 2 } });
  }
  const { mapId } = await call('navigation.bake', { ...settings, resolution: 1 });
  const start = [-1,2,0], destination = [0.31,2,0];
  const gap = await call('navigation.findPath', { mapId, start, destination, snapDistance: 0.4 });
  assert.equal(gap.reason, 'insufficientClearance');
  const still = await call('navigation.findPath', { mapId, start: destination, destination });
  assert.equal(still.length, 0);
  assert.equal(still.waypoints.length, 1);
});

test('search and output limits remain distinct from an unreachable result', async t => {
  const { call, fail } = await setup(t);
  const { mapId } = await call('navigation.bake', { ...settings, resolution: 0.001,
    bounds: { min: [0,-1,0], max: [66,1,0.0005] } });
  for (const x of [5, 66]) {
    assert.equal(await fail('navigation.findPath', { mapId, start: [0,0,0], destination: [x,0,0] }), 'NAVIGATION_BUDGET');
  }
});

test('legacy map summaries survive until an explicit rebake supplies connector data', async t => {
  const { directory, call, reload, fail } = await setup(t);
  const { mapId } = await call('navigation.bake', settings);
  const scenePath = join(directory, 'scene.json');
  const saved = JSON.parse(await readFile(scenePath));
  const row = saved.navigationMaps[0], path = join(directory, 'navigation', row.file);
  const graph = JSON.parse(await readFile(path));
  graph.format = 1;
  delete graph.source;
  const data = JSON.stringify(graph);
  row.summary.byteLength = Buffer.byteLength(data);
  row.checksum = digest(data);
  await writeFile(path, data);
  await writeFile(scenePath, JSON.stringify(saved));
  await reload();
  const query = { mapId, start: [0,0,0], destination: [1,0,0] };
  assert.equal((await call('navigation.getMap', { mapId })).staleReason, 'rebakeRequired');
  assert.equal(await fail('navigation.findPath', query), 'NAVIGATION_STALE');
  assert.equal((await call('navigation.bake', { ...settings, mapId })).generation, 2);
  assert.equal((await call('navigation.findPath', query)).found, true);
});

test('automatic tiles join fine obstacles and open ground across reload and offline', async t => {
  const { call, reload, viewer, connect } = await setup(t);
  await call('scene.create', { type: 'box', position: [48,1,24], collidable: true,
    geometry: { width: 0.05, height: 2, depth: 6 } });
  const map = await call('navigation.bake', { ...settings, resolution: 0.25,
    bounds: { min: [0,-1,0], max: [192,4,48] } });
  assert.ok(map.columnCount < 131072);
  const query = { mapId: map.mapId, start: [1,0,25], destination: [191,0,25] };
  const route = await call('navigation.findPath', query);
  assert.ok(route.found);
  assert.ok(route.waypoints.some(([x,,z]) => Math.abs(x - 48) < 1 && Math.abs(z - 24) > 3));
  assert.equal((await call('navigation.findPath', { ...query, snapDistance: 0.25 })).found, false);
  await reload();
  assert.deepEqual(await call('navigation.findPath', query), route);
  await connect();
  const bounds = { min: [34,-1,23], max: [38,3,26] };
  await call('navigation.debug', { enabled: true, mapId: map.mapId, bounds });
  globalThis.fetch.mock.mockImplementation(() => { throw new Error('offline'); });
  const reply = await viewer.dispatch({ operation: 'navigation.debug', params: { ...query, enabled: true, bounds } });
  assert.deepEqual(reply.result?.route, route);
});

test('a tiled route can descend a ledge but cannot climb back onto it', async t => {
  const { call } = await setup(t);
  await call('scene.create', { type: 'box', position: [12,0.15,12], walkable: true,
    collidable: true, geometry: { width: 2, height: 0.3, depth: 2 } });
  const { mapId } = await call('navigation.bake', { ...settings, resolution: 0.25,
    bounds: { min: [0,-1,0], max: [240,4,36] } });
  const start = [12,0.3,12], destination = [81,0,13];
  assert.ok((await call('navigation.findPath', { mapId, start, destination })).found);
  assert.equal((await call('navigation.findPath', { mapId, start: destination, destination: start })).reason, 'noRoute');
});
