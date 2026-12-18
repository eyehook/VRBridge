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
  const doc = await readFile(new URL('../API.md', import.meta.url), 'utf8');
  const batch = JSON.parse(doc.split('## Rigid-body physics')[1].split('```json')[1].split('```')[0]);
  const { run } = await fixture();
  assert.equal((await run('scene.validateBatch', batch.params)).valid, true);
  await run(batch.operation, batch.params);
  assert.equal((await run('scene.summary')).physics.length, 2);
});
