import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSceneStorage } from "../server/scene-storage.js";
import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';

async function fixture(initial = { objects: [], nextId: 0 }) {
  const scene = new Scene();
  const registry = createRegistry();
  const render = createSceneRenderer(scene, new Map());
  render.registerBehaviors(registry);
  render.registerDiagnostics(registry);
  let saved, pending, time = performance.now();
  const state = createSceneState({ maxObjects: 128, maxDimension: 1000, maxScale: 1000 }, {
    initial, save: async data => { saved = structuredClone(data); },
    publish: change => { pending = render(change); },
    queryViewer: (operation, params) => registry.dispatch({ operation, params }),
  });
  for (const message of state.snapshot()) await render(...message);
  async function run(operation, params = {}) {
    const result = await state.execute(operation, params);
    await pending;
    if (!result.success) throw Error(result.error.message);
    return result.result;
  }
  const tick = (dt, sticks) => render.tick(time += dt * 1000, [], null, sticks);
  const make = async x => (await run('scene.create', { type: 'box', position: [x,0,0] })).id;
  return { run, tick, make, scene, reconnect: async () => { for (const message of state.snapshot()) await render(...message); }, saved: () => saved };
}

test('physics startup, local events and retirement', async () => {
  const {run, tick, make, saved} = await fixture();
  const floor = await make(0);
  const target = (await run('scene.create', {type:'box',position:[0,2,0]})).id;
  await run('physics.setSettings', {gravity:[0,-10,0]});
  await run('physics.create',{target:floor,body:'fixed',colliders:[{shape:'box',size:[10,1,10]}]});
  const {id} = await run('physics.create',{target,body:'dynamic',colliders:[{shape:'sphere',radius:.5}]});
  await run('trigger.create',{source:{type:'physics',physics:id,event:'start'},actions:[{type:'physics.teleport',target:id,position:[0,5,0]}]});
  tick(0);
  for(let i=0;i<36;i++) tick(1/60);
  assert.ok((await run('physics.inspect',{id})).position[1]>4);
  const fresh = await fixture(saved());
  assert.equal((await fresh.run('physics.inspect',{id})).position[1],2);
  await run('physics.delete',{id});
  assert.equal((await run('physics.stats')).bodies,1);
});

test('compound bodies, ownership, actions, capture and retirement', async () => {
  const { run, tick, make } = await fixture();
  const target = await make(0);
  const { id: group } = await run('group.create', { label: 'Ship', children: [target] });
  const definition = { target, body: 'dynamic', mass: 2, ccd: true, colliders: [
    { shape: 'capsule', height: 1, radius: .2 },
    { shape: 'cylinder', height: .5, radius: .2, offset: [0,1,0], sensor: true },
    { shape: 'convex', vertices: [[0,0,0],[1,0,0],[0,1,0],[0,0,1]] },
  ] };
  const { id } = await run('physics.create', definition);
  await assert.rejects(run('motion.create', { target, radius: 1 }), /transform driver/);
  await assert.rejects(run('physics.create', definition), /one body/);
  const act = async action => {
    const result = await run('action.execute', { actions: [action] });
    assert.equal(result.error, undefined);
    return result;
  };
  await act({ type: 'physics.applyImpulse', target: id, vector: [4,0,0] });
  assert.ok(Math.abs((await run('physics.inspect', { id })).velocity[0] - 2) < .001);
  const { id: template } = await run('assembly.capture', { group, name: 'Copy' });
  tick(0);
  const { spawns: [copy] } = await act({ type: 'assembly.spawn', target: template, position: [5,0,0] });
  tick(1);
  assert.equal((await run('physics.stats')).colliders, 6);
  assert.equal((await run('physics.stats')).steps, 5);
  await act({ type: 'spawn.despawn', target: { ref: 'spawn', id: copy.id } });
  assert.equal((await run('physics.stats')).colliders, 3);
  await run('scene.clear');
  assert.equal((await run('physics.stats')).bodies, 0);
});

test('atomic aliases, reconnect, disk reload and independent clones', async t => {
  const { run, tick, saved, reconnect } = await fixture();
  const dir = await mkdtemp(join(tmpdir(), 'vr-physics-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const operations = [
    { operation: 'physics.setSettings', params: { gravity: [0,-2,0] } },
    { operation: 'scene.create', as: 'box', params: { type: 'box', position: [0,3,0] } },
    { operation: 'physics.create', as: 'body', params: { target: { $ref: 'box' }, body: 'dynamic',
      colliders: [{ shape: 'box', size: [1,1,1] }] } },
  ];
  const { aliases } = await run('scene.applyBatch', { operations });
  const inspect = () => run('physics.inspect', { id: aliases.body });
  tick(0);
  tick(.05);
  const pose = await inspect();
  assert.ok(pose.position[1] < 3);
  await reconnect();
  assert.deepEqual(await inspect(), pose);
  await (await openSceneStorage(dir)).save(saved());
  const fresh = await fixture((await openSceneStorage(dir)).initial);
  assert.deepEqual(await fresh.run('physics.getSettings'), { gravity: [0,-2,0] });
  assert.equal((await fresh.run('physics.inspect', { id: aliases.body })).position[1], 3);
  await run('scene.clone', { id: aliases.box, offset: [2,0,0], behaviors: 'internal' });
  assert.equal((await run('physics.list')).length, 2);
  await run('scene.delete', { id: aliases.box });
  assert.equal((await run('physics.stats')).bodies, 1);
});

test('kinematic support, filtered sensors, sleeping and action units', async () => {
  const { run, tick, make } = await fixture();
  await run('physics.setSettings', { gravity: [0,0,0] });
  const target = await make(0);
  const { id } = await run('physics.create', { target, body: 'dynamic', sleeping: true,
    colliders: [{ shape: 'sphere', radius: .2, membership: 1, filter: 2 }] });
  const inspect = () => run('physics.inspect', { id });
  const act = async (type, params = {}) => {
    const out = await run('action.execute', { actions: [{ type: 'physics.' + type, target: id, ...params }] });
    assert.equal(out.error, undefined);
  };
  assert.equal((await inspect()).sleeping, true);
  await act('wake');
  await act('applyForce', { vector: [60,0,0] });
  tick(0);
  tick(.02);
  tick(.02);
  assert.ok(Math.abs((await inspect()).velocity[0] - 1) < .001);
  await act('setAngularVelocity', { vector: [0,1,0] });
  tick(.02);
  assert.ok((await inspect()).rotation[1] > 0);
  const display = await run('scene.inspectTransform', { id: target });
  assert.ok(display.world.position[0] > 0);
  assert.ok(Math.abs(display.world.matrix[2]) > 0);
  await act('reset');
  await act('setVelocity', { vector: [1,0,0] });
  const platform = await make(2);
  const { id: sensor } = await run('physics.create', { target: platform, body: 'kinematic',
    colliders: [{ shape: 'box', size: [1,1,1], membership: 2, filter: 1, sensor: true }] });
  await run('trigger.create', { source: { type: 'physics', physics: sensor, event: 'start' },
    actions: [{ type: 'physics.sleep', target: id }] });
  await run('action.execute', { actions: [{ type: 'entity.setPosition', target: platform, position: [0,0,0] }] });
  tick(.02);
  tick(.02);
  assert.equal((await inspect()).sleeping, true);
  await assert.rejects(run('physics.replace', { id, definition: { target, body: 'fixed',
    colliders: [{ shape: 'sphere', radius: .2 }] } }), /dynamic physics/);
});

test('published physics example validates and applies', async () => {
  const doc = await readFile(new URL('../api/physics.md', import.meta.url), 'utf8');
  const batch = JSON.parse(doc.split('## Rigid-body physics')[1].split('```json')[1].split('```')[0]);
  const { run } = await fixture();
  assert.equal((await run('scene.validateBatch', batch.params)).valid, true);
  await run(batch.operation, batch.params);
  assert.equal((await run('scene.summary')).physics.length, 2);
});

test('live ray and sweep filters, compound hits, limits and initial overlap', async () => {
  const { run, make } = await fixture();
  const target = await make(2);
  const { id } = await run('physics.create', {
    target,
    body: 'fixed',
    colliders: [
      { shape: 'box', size: [1, 1, 1], membership: 1 },
      { shape: 'sphere', radius: 0.5, sensor: true, membership: 2, offset: [-1, 0, 0] },
    ],
  });
  const segment = { from: [0, 0, 0], to: [5, 0, 0] };
  const { hit } = await run('physics.raycast', segment);
  assert.equal(hit.distance, 1.5);
  assert.equal(hit.physics, id);
  assert.equal(hit.normal[0], -1);
  assert.equal((await run('physics.raycast', { ...segment, exclude: [id] })).hit, null);
  assert.equal((await run('physics.raycast', { ...segment, mask: 2 })).hit, null);
  assert.equal((await run('physics.raycast', { ...segment, from: [2, 0, 0] })).hit.distance, 0);
  const all = await run('physics.raycastAll', { ...segment, sensors: true });
  assert.deepEqual(
    all.hits.map(h => h.collider),
    [1, 0],
  );
  assert.equal((await run('physics.raycastAll', { ...segment, sensors: true, maxHits: 1 })).truncated, true);
  for (const shape of [
    { type: 'sphere', radius: 0.25 },
    { type: 'capsule', radius: 0.25, height: 1 },
    { type: 'box', dimensions: [0.5, 1, 1] },
  ]) {
    const { hit } = await run('physics.shapeCast', { ...segment, shape });
    assert.ok(Math.abs(hit.distance - 1.25) < 0.001 && hit.normal[0] < -0.99);
  }
  await assert.rejects(run('physics.raycast', { ...segment, to: segment.from }), /distinct/);
  await assert.rejects(run('physics.raycast', { ...segment, exclude: ['unknown'] }), /excluded/);
  const { id: second } = await run('physics.create', {
    target: await make(2),
    body: 'fixed',
    colliders: [{ shape: 'box', size: [1, 1, 1] }],
  });
  const tied = await run('physics.raycastAll', segment);
  assert.deepEqual(
    tied.hits.map(h => h.physics),
    [id, second].sort(),
  );
  assert.deepEqual((await run('physics.raycast', segment)).hit, tied.hits[0]);
});

test('collider visibility survives reload and fires on a clear to blocked transition', async () => {
  const { run, make, tick, reconnect } = await fixture();
  const box = { shape: 'box', size: [1, 1, 1] };
  const create = async x =>
    (await run('physics.create', { target: await make(x), body: 'dynamic', gravityScale: 0, colliders: [box] }))
      .id;
  const obstacle = await create(8),
    other = await create(2);
  const source = {
    type: 'lineOfSight',
    geometry: 'physics',
    from: [0, 0, 0],
    to: [5, 0, 0],
    exclude: [other],
    event: 'blocked',
  };
  const teleport = (target, x) => ({ type: 'physics.teleport', target, position: [x, 0, 0] });
  const actions = [teleport(other, -5)];
  await assert.rejects(run('trigger.create', { source: { ...source, set: 'walls' }, actions }));
  await assert.rejects(
    run('trigger.create', { source: { ...source, exclude: ['unknown'] }, actions }),
    /excluded/,
  );
  await run('trigger.create', { source, actions });
  assert.equal((await run('scene.summary')).triggers[0].source.geometry, 'physics');
  const links = await run('scene.dependencies', { kind: 'physics', id: other });
  assert.ok(JSON.stringify(links.inbound).includes('source.exclude[0]'));
  await reconnect();
  tick(0);
  tick(1 / 60);
  assert.equal((await run('physics.inspect', { id: other })).position[0], 2);
  await run('action.execute', { actions: [teleport(obstacle, 4)] });
  assert.equal(
    (await run('physics.raycast', { from: source.from, to: source.to, exclude: [other] })).hit.physics,
    obstacle,
  );
  tick(1 / 60);
  assert.equal((await run('physics.inspect', { id: other })).position[0], -5);
});

test('rotated collider and sweep return world normal and center at contact', async () => {
  const { run, make } = await fixture();
  const rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  await run('physics.create', {
    target: await make(3),
    body: 'fixed',
    colliders: [{ shape: 'box', size: [1, 2, 2], rotation }],
  });
  const params = { from: [0, 0, 0], to: [5, 0, 0], rotation, shape: { type: 'box', dimensions: [0.2, 0.2, 1] } };
  const { hit } = await run('physics.shapeCast', params);
  assert.ok(Math.abs(hit.position[0] - 1.5) < 0.001 && hit.normal[0] < -0.99, JSON.stringify(hit));
  await assert.rejects(run('physics.shapeCast', { ...params, rotation: [0, 0, 0, 0] }), /unit quaternion/);
});

test('entity teleport resolves the saved provider and places a dynamic pivot at rest', async () => {
  const { run, tick, make, saved } = await fixture();
  const target = await make(0);
  const capability = async id => (await run('entity.capabilities', { id })).capabilities.teleportable;
  const teleport = { type: 'entity.teleport', target, position: [4,2,1] };
  assert.deepEqual(await capability(target), { supported: true, provider: 'entity' });
  await run('scene.update', { id: target, pivot: [0.5,0,0] });
  const { id: parent } = await run('group.create', { label: 'Parent', children: [target] });
  const { id } = await run('physics.create', { target, body: 'dynamic', velocity: [2,0,0],
    angularVelocity: [0,1,0], gravityScale: 0, colliders: [{ shape: 'sphere', radius: 0.1 }] });
  assert.equal((await capability(target)).provider, 'physics');
  assert.equal((await capability('Parent')).supported, false);
  await assert.rejects(run('action.execute', { actions: [{ ...teleport, target: parent }] }), /descendant/);
  const before = saved();
  const result = await run('action.execute', { actions: [teleport] });
  assert.equal(result.completed, 1, JSON.stringify(result));
  tick(0);
  tick(1/30);
  const body = await run('physics.inspect', { id });
  assert.deepEqual(body.velocity, [0,0,0]);
  assert.deepEqual(body.angularVelocity, [0,0,0]);
  assert.deepEqual((await run('scene.inspectTransform', { id: target })).world.position, teleport.position);
  assert.equal(saved(), before);
});

test('teleport actions use world points in order and block incompatible saved edits', async () => {
  const { run, make } = await fixture();
  const target = await make(0), other = await make(1);
  const { id } = await run('group.create', { label: 'Mover', children: [target] });
  await run('scene.update', { id, scale: 2, position: [1,0,0] });
  const actions = [
    { type: 'entity.teleport', target, position: [3,4,5] },
    { type: 'entity.teleport', target: other, position: { ref: 'entity', id: target } },
  ];
  assert.equal((await run('action.execute', { actions })).completed, 2);
  assert.deepEqual((await run('scene.inspectTransform', { id: other })).world.position, [3,4,5]);
  await run('trigger.create', { source: { type: 'manual' }, actions });
  await assert.rejects(run('physics.create', { target, body: 'fixed', colliders: [{ shape: 'sphere', radius: 1 }] }), /fixed body/);
  assert.equal((await run('entity.capabilities', { id: target })).capabilities.teleportable.provider, 'entity');
});

test('releasable parts transfer their evaluated pose, fall offline and restore repeatedly', async () => {
  const { run, tick, reconnect, saved } = await fixture();
  const floor = (await run('scene.create', { type: 'box', position: [0,-.5,0] })).id;
  await run('physics.create', { target: floor, body: 'fixed', colliders: [{ shape: 'box', size: [20,1,20] }] });
  const { id: group } = await run('group.create', { label: 'Moving assembly', position: [0,2,0] });
  const parts = [];
  for (const x of [-.6,.6]) {
    const { id: target } = await run('scene.create', { type: 'box', parent: { kind: 'group', id: group }, position: [x,0,0],
      rotation: [0,Math.sin(.25),0,Math.cos(.25)] });
    const { id } = await run('physics.create', { target, body: 'releasable', colliders: [{ shape: 'box', size: [.3,.3,.3] }] });
    parts.push({ target, id });
  }
  const ids = parts.map(p => p.id);
  const pose = id => run('physics.inspect', { id });
  const actions = async (...actions) => {
    const result = await run('action.execute', { actions });
    assert.equal(result.error, undefined);
  };
  const release = { type: 'physics.release', targets: ids };
  const restore = { type: 'physics.restore', targets: ids };
  const trigger = await run('trigger.create', { source: { type: 'manual' }, actions: [release] });
  assert.deepEqual((await run('scene.summary')).triggers[0].actions[0].targets, ids);
  assert.ok((await run('scene.dependencies', { kind: 'physics', id: ids[0] })).inbound.some(edge => edge.from.id === trigger.id));
  await assert.rejects(run('action.execute', { actions: [{ ...release, targets: [ids[0], 'missing'] }] }), /distinct releasable/);
  await assert.rejects(run('action.execute', { actions: [{ ...release, targets: [ids[0], ids[0]] }] }), /distinct releasable/);
  await actions({ type: 'entity.teleport', target: group, position: [1,3,0] });
  tick(0);
  const start = await pose(ids[0]);
  assert.equal(start.mode, 'attached');
  assert.ok(Math.abs(start.position[0] - .4) < 1e-5);
  const ray = { from: [start.position[0],4,0], to: [start.position[0],2,0] };
  assert.equal((await run('physics.raycast', ray)).hit, null);
  assert.equal((await run('trigger.invoke', { id: trigger.id })).error, undefined);
  const released = await pose(ids[0]);
  assert.equal(released.mode, 'released');
  assert.ok(Math.abs(released.position[1] - 3) < 1e-5);
  assert.ok(released.rotation.every((value, index) => Math.abs(value - start.rotation[index]) < 1e-5));
  assert.equal((await run('physics.raycast', ray)).hit.physics, ids[0]);
  await actions(release, { type: 'entity.teleport', target: group, position: [4,3,0] });
  for (let i = 0; i < 120; i++) tick(1/60);
  const fallen = await pose(ids[0]);
  assert.ok(fallen.position[1] > .12 && fallen.position[1] < .25);
  assert.ok(Math.abs(fallen.position[0] - start.position[0]) < .03);
  await reconnect();
  assert.deepEqual(await pose(ids[0]), fallen);
  const fresh = await fixture(saved());
  assert.equal((await fresh.run('physics.inspect', { id: ids[0] })).mode, 'attached');
  for (let i = 0; i < 3; i++) {
    await actions(restore, restore);
    tick(0);
    const attached = await pose(ids[0]);
    assert.equal(attached.mode, 'attached');
    assert.equal((await run('physics.stats')).active, 0);
    assert.equal((await run('physics.stats')).bodies, 3);
    assert.ok(Math.abs(attached.position[1] - 3) < 1e-5);
    assert.ok(Math.abs(attached.position[0] - 3.4) < 1e-5);
    await actions(release);
    tick(.1);
    assert.ok((await pose(ids[0])).position[1] < 3);
  }
  await run('physics.delete', { id: ids[0] });
  assert.equal((await run('trigger.list')).length, 0);
});
