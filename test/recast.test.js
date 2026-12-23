import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Scene } from 'three';
import { createRegistry, invalid } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';
import { openSceneStorage } from '../server/scene-storage.js';

const walker = { id: 'walker', height: 1.7, radius: 0.3, slope: 35, step: 0.2 };
const settings = {
  name: 'Atrium',
  bounds: { min: [-10, -1, -10], max: [10, 5, 10] },
  resolution: 0.2,
  profiles: [walker],
};
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'recast-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  let state,
    registry,
    render,
    pending,
    downloads = 0,
    time = performance.now();
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = async url => {
    assert.match(url, /^\/surfaces\//);
    downloads++;
    return new Response(await state.navigationAsset(url.split('/').at(-1)));
  };
  async function load() {
    registry = createRegistry();
    render = createSceneRenderer(new Scene(), new Map());
    render.registerBehaviors(registry);
    render.registerDiagnostics(registry);
    state = createSceneState(
      { maxDimension: 100, maxObjects: 128, maxScale: 20 },
      {
        ...(await openSceneStorage(dir)),
        publish: m => {
          pending = render(m);
        },
        queryViewer: (operation, params) => registry.dispatch({ operation, params }),
      },
    );
    await reconnect();
  }
  async function reconnect() {
    for (const m of state.snapshot()) await render(...m);
  }
  await load();
  async function run(operation, params = {}) {
    const r = await state.execute(operation, params);
    await pending;
    if (!r.success) throw Error(r.error.message);
    assert.equal(invalid(r.result, state.operations.find(o => o.name === operation).response), null, operation);
    return r.result;
  }
  return {
    dir,
    run,
    load,
    reconnect,
    downloads: () => downloads,
    tick: (frames = 1, events = []) => {
      for (let i = 0; i < frames; i++) render.tick((time += 1000 / 60), i === 0 ? events : []);
    },
  };
}

test('worker bake, route, profile projection, seed, tile reuse, transfer and offline crowd arrival', async t => {
  const { run, load, reconnect, downloads, tick } = await fixture(t);
  const { id: mapId } = await run('navigation.bake', { settings });
  const sel = { mapId, profile: 'walker' };
  const start = [-4, 0, 0],
    destination = [4, 0, 0];
  const route = await run('navigation.findPath', { ...sel, start, destination });
  assert.equal(route.length, 8);
  assert.equal((await run('navigation.nearestPoint', { ...sel, position: [20, 0, 0] })).found, false);
  const random = () => run('navigation.randomReachable', { ...sel, start, radius: 4, seed: 123 });
  const first = await random();
  assert.ok(first.found);
  assert.deepEqual(first, await random());
  assert.equal((await run('navigation.rebuild', { id: mapId })).definition.rebuilt, 0);
  const { id: target } = await run('group.create', { label: 'Agent', position: start });
  const { id } = await run('navigation.create', { ...sel, target, speed: 2, destination, autoStart: true });
  await run('trigger.create', {
    source: { type: 'navigation', navigation: id, event: 'arrived' },
    actions: [{ type: 'navigation.stop', target: id }],
  });
  await assert.rejects(
    run('physics.create', { target, body: 'dynamic', colliders: [{ shape: 'sphere', radius: 0.2 }] }),
  );
  await assert.rejects(run('navigation.deleteMap', { id: mapId }));
  await load();
  const n = downloads();
  globalThis.fetch = () => {
    throw Error('offline');
  };
  tick(80);
  const inspect = () => run('navigation.inspect', { id });
  assert.equal((await inspect()).status, 'moving');
  const before = await inspect();
  await reconnect();
  assert.deepEqual(await inspect(), before);
  tick(300);
  const end = await inspect();
  assert.equal(end.status, 'idle');
  assert.ok(end.foot[0] > 3.8);
  assert.equal(downloads(), n);
  assert.ok((await run('navigation.debug', { enabled: true, ...sel })).triangles > 0);
  await run('navigation.debug', { enabled: false });
  await run('scene.clear');
  assert.equal((await run('navigation.stats')).agents, 0);
});

test('solid geometry changes only affected tiles and excluded areas block queries', async t => {
  const { run } = await fixture(t);
  const { id: mapId } = await run('navigation.bake', {
    settings: { ...settings, areas: [{ id: 'mud', bounds: { min: [-1, -1, -10], max: [1, 2, 10] } }] },
  });
  const q = { mapId, profile: 'walker', start: [-5, 0, 0], destination: [5, 0, 0] };
  assert.equal((await run('navigation.findPath', { ...q, exclude: ['mud'] })).found, false);
  const excluded = { ...q, exclude: ['mud'] };
  const hit = await run('navigation.raycast', excluded);
  assert.ok(hit.blocked && hit.distance < 5);
  assert.equal((await run('navigation.moveAlongSurface', excluded)).reached, false);
  const { destination, ...selection } = excluded;
  const wall = await run('navigation.distanceToWall', { ...selection, radius: 5 });
  assert.ok(Math.abs(wall.distance - hit.distance) < 0.01);
  assert.equal((await run('navigation.raycast', q)).blocked, false);
  const { id } = await run('scene.create', {
    type: 'box',
    position: [-4, 1, -4],
    geometry: { width: 1, height: 2, depth: 1 },
    collidable: true,
  });
  const { definition: d } = await run('navigation.rebuild', { id: mapId });
  assert.ok(d.rebuilt > 0 && d.rebuilt < d.tiles);
  await run('scene.delete', { id });
  await run('scene.clear');
});

test('fixed collider deck, directed link and profile permissions', async t => {
  const { run, tick } = await fixture(t);
  const { id: target } = await run('scene.create', { type: 'box', position: [3, 2.9, 0] });
  const { id: physics } = await run('physics.create', {
    target,
    body: 'fixed',
    colliders: [{ shape: 'box', size: [4, 0.2, 4] }],
  });
  const { id: mapId } = await run('navigation.bake', {
    settings: {
      ...settings,
      profiles: [walker, { ...walker, id: 'climber', abilities: ['ladder'] }],
      colliders: [{ physics, walkable: true }],
      links: [{ kind: 'ladder', id: 'stairs', from: [0, 0, 0], to: [2, 3, 0], radius: 0.4, bidirectional: false }],
    },
  });
  const start = [-2, 0, 0],
    destination = [3, 3, 0];
  const path = { mapId, start, destination, profile: 'climber' };
  const r = await run('navigation.findPath', path);
  assert.ok(r.found, JSON.stringify(r));
  assert.equal(r.links[0].id, 'stairs');
  assert.equal((await run('navigation.findPath', { ...path, profile: 'walker' })).found, false);
  assert.equal(
    (await run('navigation.findPath', { ...path, start: destination, destination: start })).found,
    false,
  );
  const root = await run('group.create', { label: 'Climber', position: start });
  const a = await run('navigation.create', {
    target: root.id,
    mapId,
    profile: 'climber',
    speed: 2,
    destination,
    autoStart: true,
  });
  tick(420);
  const result = await run('navigation.inspect', { id: a.id });
  assert.equal(result.status, 'arrived', JSON.stringify(result));
  await run('scene.clear');
});

test('live Rapier obstacle carves and replans while pursuit tracks a moving target', async t => {
  const { run, tick } = await fixture(t);
  const { id: door } = await run('scene.create', { type: 'box', position: [0, 1, 0] });
  const { id: physics } = await run('physics.create', {
    target: door,
    body: 'kinematic',
    colliders: [{ shape: 'box', size: [1, 2, 3] }],
  });
  const { id: mapId } = await run('navigation.bake', { settings: { ...settings, obstacles: [{ physics }] } });
  const { id: target } = await run('group.create', { label: 'Pursuer', position: [-5, 0, 0] });
  const marker = await run('scene.create', { type: 'sphere', position: [5, 0, 0] });
  const { id } = await run('navigation.create', {
    target,
    mapId,
    profile: 'walker',
    speed: 2,
    destination: { ref: 'entity', id: marker.id },
    pursue: true,
    autoStart: true,
  });
  const inspect = () => run('navigation.inspect', { id });
  tick(30);
  assert.ok((await inspect()).points.length > 2, JSON.stringify(await inspect()));
  await run('action.execute', { actions: [{ type: 'entity.setPosition', target: door, position: [0, 1, 5] }] });
  tick(60);
  assert.equal((await inspect()).points.length, 2);
  tick(360);
  assert.equal((await inspect()).status, 'holding');
  await run('action.execute', {
    actions: [{ type: 'entity.setPosition', target: marker.id, position: [4, 0, 3] }],
  });
  tick(180);
  const result = await inspect();
  assert.equal(result.status, 'holding', JSON.stringify(result));
  assert.ok(result.foot[2] > 2.8);
  assert.ok((await run('navigation.stats')).updates > 1);
  await run('scene.clear');
});

test('published pursuit batches validate, clone, reconnect and expose dependencies', async t => {
  const { run, tick, reconnect } = await fixture(t);
  const [setup, bake, copies] = JSON.parse(
    await readFile(new URL('../examples/recast-pursuit.json', import.meta.url)),
  );
  const { aliases } = await run(setup.operation, setup.params);
  bake.params.settings.obstacles[0].physics = aliases.gateBody;
  const { id } = await run(bake.operation, bake.params);
  const params = JSON.parse(
    JSON.stringify(copies.params).replaceAll('<map>', id).replaceAll('<beacon>', aliases.beacon),
  );
  const preview = await run('scene.validateBatch', params);
  assert.ok(preview.valid, JSON.stringify(preview));
  const { aliases: agents } = await run(copies.operation, params);
  assert.equal((await run('scene.summary')).navigation.length, 2);
  assert.equal((await run('scene.dependencies', { kind: 'navMap', id })).inbound.length, 2);
  tick(180);
  const a = await run('navigation.inspect', { id: agents.first });
  assert.ok(a.foot[0] > -3, JSON.stringify(a));
  await reconnect();
  assert.equal((await run('navigation.inspect', { id: agents.first })).request, a.request);
  const clone = await run('scene.clone', {
    id: agents.blueRoot,
    label: 'Third scout',
    offset: [0, 0, 2],
    behaviors: 'internal',
  });
  assert.ok(clone.ids[agents.first]);
  await run('scene.clear');
});

test('missing or corrupt assets are visible, repair and clear respect shared hashes', async t => {
  const { run, load, dir } = await fixture(t);
  const a = await run('navigation.bake', { settings });
  const b = await run('navigation.bake', { settings });
  const path = join(dir, 'surfaces');
  assert.deepEqual(await readdir(path), [a.definition.hash]);
  await run('navigation.deleteMap', { id: b.id });
  await writeFile(join(path, a.definition.hash), 'damaged');
  await load();
  assert.equal((await run('navigation.stats')).errors.length, 1);
  await assert.rejects(run('navigation.rebuild', { id: a.id }), /length mismatch/);
  await run('navigation.bake', { id: a.id, settings });
  assert.deepEqual((await run('navigation.stats')).errors, []);
  await run('scene.clear');
  assert.deepEqual(await readdir(path), []);
});

test('failed publication rolls back staged tiles and the prior manifest', async t => {
  const { run, dir } = await fixture(t);
  const a = await run('navigation.bake', { settings });
  const manifest = await readFile(join(dir, 'scene.json'));
  const store = await openSceneStorage(dir, async () => {
    throw Error('disk full');
  });
  const state = createSceneState(
    { maxDimension: 100, maxObjects: 128, maxScale: 20 },
    { ...store, publish: () => assert.fail() },
  );
  const reply = await state.execute('navigation.bake', { id: a.id, settings: { ...settings, resolution: 0.4 } });
  assert.equal(reply.success, false);
  assert.deepEqual(await readFile(join(dir, 'scene.json')), manifest);
  assert.deepEqual(await readdir(join(dir, 'surfaces')), [a.definition.hash]);
  assert.deepEqual((await state.execute('navigation.getMap', { id: a.id })).result, a);
});

test('weighted traversal changes the route and movement actions use shared positions', async t => {
  const { run, tick } = await fixture(t);
  const { id: mapId } = await run('navigation.bake', {
    settings: { ...settings, areas: [{ id: 'slow', bounds: { min: [-2, -1, -2], max: [2, 3, 2] } }] },
  });
  const q = { mapId, profile: 'walker', start: [-6, 0, 0], destination: [6, 0, 0] };
  const direct = await run('navigation.findPath', q);
  const detour = await run('navigation.findPath', { ...q, costs: [{ area: 'slow', cost: 20 }] });
  assert.ok(detour.length > direct.length);
  const { id: target } = await run('group.create', { label: 'Runner', position: q.start });
  const marker = await run('scene.create', { type: 'sphere', position: q.destination });
  const { id } = await run('navigation.create', {
    mapId,
    target,
    profile: q.profile,
    destination: q.destination,
    speed: 2,
  });
  const act = async action =>
    assert.equal((await run('action.execute', { actions: [{ ...action, target: id }] })).error, undefined);
  await act({ type: 'navigation.goTo', position: { ref: 'entity', id: marker.id } });
  tick(30);
  const get = () => run('navigation.inspect', { id });
  assert.deepEqual((await get()).destination, q.destination);
  await act({ type: 'navigation.stop' });
  const stopped = await get();
  tick(30);
  assert.deepEqual(await get(), stopped);
  await act({ type: 'navigation.wander', radius: 5, seed: 37 });
  tick(30);
  assert.ok((await get()).destination);
  await run('scene.clear');
});

test('controller reset restores the authored agent position and resumes pursuit offline', async t => {
  const { run, tick, load } = await fixture(t);
  const { id: mapId } = await run('navigation.bake', { settings });
  const start = [-6, 0, 0];
  const { id: target } = await run('group.create', { label: 'Runner', position: start });
  const { id: marker } = await run('group.create', { label: 'Goal', position: [6, 0, 0] });
  const { id } = await run('navigation.create', {
    mapId, target, profile: 'walker', destination: { ref: 'entity', id: marker },
    pursue: true, autoStart: true, speed: 2,
  });
  const { id: trigger } = await run('trigger.create', {
    source: { type: 'controller', hand: 'right', button: 'primary', event: 'press' },
    actions: [{ type: 'navigation.reset', target: id }],
  });
  await load();
  globalThis.fetch = () => { throw Error('offline'); };
  const inspect = () => run('navigation.inspect', { id });
  tick(120);
  const before = await inspect();
  assert.equal(before.status, 'moving');
  assert.ok(before.foot[0] > start[0] + 1);
  tick(1, [{ hand: 'right', button: 4, event: 'press' }]);
  const reset = await inspect();
  assert.deepEqual(reset.foot, start);
  assert.equal(reset.status, 'planning');
  assert.equal(reset.request, before.request + 1);
  assert.equal((await run('trigger.inspect', { id: trigger })).last.error, undefined);
  tick(120);
  const after = await inspect();
  assert.equal(after.status, 'moving');
  assert.ok(after.foot[0] > start[0] + 1);
});

test('the standalone brick assembly loads without agent or surface tables', async () => {
  const { initial } = await openSceneStorage('examples/brick-drop/scene-data');
  const state = createSceneState({ maxObjects: 1024, maxDimension: 10, maxScale: 20 }, { initial });
  assert.equal(state.capacity().behaviors.navigation.used, 0);
  assert.equal((await state.execute('assembly.list', {})).result.length, 1);
});

test('surface queries traverse seams and stop at boundaries', async t => {
  const { run } = await fixture(t);
  const { id: mapId } = await run('navigation.bake', { settings });
  const sel = { mapId, profile: 'walker', start: [-2, 0, 0] };
  const ray = destination => run('navigation.raycast', { ...sel, destination });
  assert.equal((await ray([3, 0, 0])).blocked, false);
  const hit = await ray([15, 0, 0]);
  assert.ok(hit.blocked && hit.normal[0] === -1 && Math.abs(hit.distance - 11.4) < 0.01);
  const wall = await run('navigation.distanceToWall', { ...sel, radius: 12 });
  assert.ok(Math.abs(wall.distance - 7.4) < 0.01);
  assert.equal((await run('navigation.distanceToWall', { ...sel, radius: 1 })).reason, 'noWall');
  const move = await run('navigation.moveAlongSurface', { ...sel, start: [6, 0, 0], destination: [12, 0, 0] });
  assert.equal(move.reached, false);
  assert.ok(Math.abs(move.position[0] - hit.xz[0]) < 0.001);
  assert.equal((await run('navigation.moveAlongSurface', { ...sel, destination: [1, 20, 0] })).reached, true);
  await assert.rejects(run('navigation.moveAlongSurface', { ...sel, destination: [16, 0, 0] }), /10 metres/);
  assert.equal(
    (await run('navigation.distanceToWall', { ...sel, start: [20, 0, 0], radius: 5 })).reason,
    'noStart',
  );
});

test('volume, live collider and profile clearance describe the same wall', async t => {
  const { run } = await fixture(t);
  const { id: target } = await run('scene.create', { type: 'box', position: [0, 1, 0] });
  const size = [1, 2, 4];
  const { id: physics } = await run('physics.create', {
    target,
    body: 'fixed',
    colliders: [{ shape: 'box', size }],
  });
  await run('volume.create', {
    anchor: { ref: 'entity', id: target },
    shape: { type: 'box', dimensions: size },
    querySets: ['walls'],
  });
  const { id: mapId } = await run('navigation.bake', {
    settings: { ...settings, colliders: [{ physics, walkable: false }] },
  });
  const segment = { from: [-4, 1, 0], to: [4, 1, 0] };
  const volume = await run('spatial.cast', { ...segment, set: 'walls' });
  const live = await run('physics.raycast', segment);
  assert.equal(live.hit.distance, volume.hit.distance);
  const nav = await run('navigation.raycast', {
    mapId,
    profile: 'walker',
    start: [-4, 0, 0],
    destination: [4, 0, 0],
  });
  assert.ok(nav.blocked && nav.distance < live.hit.distance);
});

test('teleport preserves pursuit offline, rejects invalid locations and respects stop', async t => {
  const { run, tick, load } = await fixture(t);
  const { id: mapId } = await run('navigation.bake', { settings });
  const { id: target } = await run('group.create', { label: 'Runner', position: [-6,1,0] });
  const { id: marker } = await run('group.create', { label: 'Goal', position: [6,0,0] });
  const { id } = await run('navigation.create', { mapId, target, profile: 'walker', offset: 1,
    destination: { ref: 'entity', id: marker }, pursue: true, autoStart: true, speed: 2 });
  const teleport = { type: 'entity.teleport', target, position: [-3,1,2] };
  await run('trigger.create', { source: { type: 'controller', hand: 'right', button: 'primary', event: 'press' },
    actions: [teleport] });
  await load();
  globalThis.fetch = () => { throw Error('offline'); };
  assert.equal((await run('entity.capabilities', { id: target })).capabilities.teleportable.provider, 'navigation');
  const inspect = () => run('navigation.inspect', { id });
  tick(30);
  tick(1, [{ hand: 'right', button: 4, event: 'press' }]);
  const after = await inspect();
  assert.deepEqual(after.foot, [-3,0,2]);
  assert.equal(after.status, 'planning');
  assert.deepEqual((await run('scene.inspectTransform', { id: target })).world.position, teleport.position);
  const act = (...actions) => run('action.execute', { actions });
  assert.ok((await act({ ...teleport, position: [100,1,0] })).error);
  assert.deepEqual(await inspect(), after);
  tick(60);
  assert.ok((await inspect()).foot[0] > -3);
  assert.equal((await act({ type: 'navigation.stop', target: id }, teleport)).completed, 2);
  tick(60);
  assert.equal((await inspect()).status, 'idle');
  assert.deepEqual((await inspect()).foot, [-3,0,2]);
});

test('mixed teleport batch across ten agents, a body and a plain group', async t => {
  const { run, tick } = await fixture(t);
  const { id: mapId } = await run('navigation.bake', { settings });
  const actions = [];
  for (let i = 0; i < 12; i++) {
    const { id: target } = await run('group.create', { label: 'Target ' + i, position: [-6,0,i-6] });
    if (i < 10) await run('navigation.create', { target, mapId, profile: 'walker',
      destination: [6,0,i-6], autoStart: true, speed: 2 });
    if (i === 10) await run('physics.create', { target, body: 'dynamic', gravityScale: 0,
      colliders: [{ shape: 'sphere', radius: 0.1 }] });
    actions.push({ type: 'entity.teleport', target, position: [-4,0,i-6] });
  }
  tick(30);
  const samples = [];
  for (let i = 0; i < 110; i++) {
    const start = performance.now();
    const result = await run('action.execute', { actions });
    if (i >= 10) samples.push(performance.now() - start);
    assert.equal(result.completed, actions.length, JSON.stringify(result));
    tick(4);
  }
  samples.sort((a,b) => a-b);
  t.diagnostic('12 teleports, in-process ms, median ' + samples[49].toFixed(3) + ', p95 ' + samples[94].toFixed(3));
});

test('a pursuing agent approaches along a walkable route before holding near a target across a divider', async t => {
  const {run,tick} = await fixture(t);
  await run('scene.create',{type:'box',position:[0,1,0],geometry:{width:.2,height:2,depth:3},collidable:true});
  const {id:mapId}=await run('navigation.bake',{settings});
  const {id:target}=await run('group.create',{label:'Walker',position:[-.8,0,0]});
  const {id:beacon}=await run('group.create',{label:'Beacon',position:[.8,0,0]});
  const {id}=await run('navigation.create',{target,mapId,profile:'walker',speed:1,destination:{ref:'entity',id:beacon},pursue:true,followDistance:1.8,autoStart:true});
  tick(60);
  const walking=await run('navigation.inspect',{id});
  assert.equal(walking.status,'moving');
  tick(480);
  const holding=await run('navigation.inspect',{id});
  assert.equal(holding.status,'holding');
  assert.ok(Math.abs(holding.foot[2])>1.2,'the agent follows around the divider');
});
