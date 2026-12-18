import { openSceneStorage } from '../server/scene-storage.js';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { Scene, Vector3 } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneRenderer } from '../client/scene.js';
import { sweepSphere } from '../client/motion.js';
import { createSceneState } from '../server/scene.js';

const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, `${a} ≠ ${b}`);
const box = (id, dimensions = [.02, 4, 4]) => ({ anchor: { ref: 'entity', id }, dimensions });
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
  return { run, tick, make, scene, saved: () => saved };
}

test('rounded corner sweep rejects expanded-box false positives and returns a unit normal', () => {
  const h = new Vector3(1,1,1), n = new Vector3(), v = new Vector3(5,0,0);
  assert.equal(sweepSphere(new Vector3(-3,1.4,1.4),v,h,.5,1,n), undefined);
  near(sweepSphere(new Vector3(-3,1.3,0),v,h,.5,1,n), .32);
  near(n.x,-.8);
  near(n.y,.6);
  near(n.length(),1);
});

test('sweeps in TOI order, reflect twice in one frame, cap work and restore saved motion', async () => {
  const { run, tick, make, saved } = await fixture();
  const target = await make(0), left = await make(-1.11), right = await make(1.11);
  const { id } = await run('motion.create', { target, velocity: [100,0,0], radius: .1 });
  const source = { type: 'collision', motion: id, targets: [box(left),box(right)] };
  const actions = [{ type: 'motion.reflect', target: id }];
  const trigger = await run('trigger.create', { source, actions });
  await assert.rejects(run('trigger.invoke', { id: trigger.id }));
  await assert.rejects(run('trigger.create', { source: { type: 'manual' }, actions }));
  await assert.rejects(run('motion.create', { target, radius: .5 }));
  await assert.rejects(run('motion.create', { target: left, radius: -1 }));
  await assert.rejects(run('trigger.create', { source: { ...source, motion: 'missing' }, actions }));
  tick(0);
  tick(.035);
  const info = await run('motion.inspect', { id });
  near(info.offset[0], -.5);
  near(info.velocity[0], 100);
  near(info.last.timeOfImpact,.03);
  near(info.last.position[0],-1.1);
  assert.equal(info.last.index,0);
  assert.deepEqual(info.last.relativeVelocity,[-100,0,0]);
  tick(1);
  assert.equal((await run('motion.inspect', { id })).limitedSteps,1);
  const restart = await fixture(saved());
  assert.deepEqual((await restart.run('motion.inspect', { id })).offset,[0,0,0]);
  await run('scene.delete', { id: left });
  assert.equal((await run('trigger.get',{ id: trigger.id })).definition.source.targets.length,1);
  await run('scene.delete', { id: target });
  assert.deepEqual(await run('motion.list'),[]);
  assert.deepEqual(await run('trigger.list'),[]);
});

test('moving sphere reports relative velocity, matched target and ordered actions', async () => {
  const { run, tick, make } = await fixture();
  const target = await make(0), obstacle = await make(2);
  const { id } = await run('motion.create',{target,radius:.1});
  const source = { type:'collision', motion:id, targets:[{ anchor:box(obstacle).anchor,radius:.4 }] };
  const { id: trigger } = await run('trigger.create',{source,actions:[
    {type:'motion.setVelocity',target:id,velocity:{ref:'relativeVelocity'}},
    {type:'motion.scaleVelocity',target:id,factor:-.5},
    {type:'entity.setVisible',target:{ref:'matchedTarget'},value:false},
  ]});
  tick(0);
  await run('scene.update',{id:obstacle,position:[-2,0,0]});
  tick(.1);
  const {last} = await run('trigger.inspect',{id:trigger});
  assert.equal(last.completed,3);
  near(last.match.timeOfImpact,.0375);
  near(last.match.relativeVelocity[0],40);
  near(last.match.normalizedContact[0], -1);
  near((await run('motion.inspect',{id})).velocity[0],-20);
});

test('slide removes normal velocity, stop holds, reset restores the authored pose', async () => {
  const {run,make,tick} = await fixture();
  const target = await make(0), wall = await make(1.11);
  const {id} = await run('motion.create',{target,radius:.1});
  const action = type => ({type:'motion.'+type,target:id});
  await run('trigger.create',{source:{type:'collision',motion:id,targets:[box(wall)]},actions:[action('slide')]});
  await run('action.execute',{ actions: [{...action('setVelocity'),velocity:[10,1,0]}] });
  tick(0);
  tick(.2);
  await run('action.execute',{ actions: [action('stop')] });
  tick(.3);
  const info = await run('motion.inspect',{id});
  near(info.offset[0],1);
  near(info.offset[1],.2);
  await run('action.execute',{ actions: [action('reset')] });
  assert.deepEqual((await run('motion.inspect',{id})).offset,[0,0,0]);
});

test('Prism serves, breaks a brick, misses and restores the serve without an external loop', async () => {
  const {run,tick,scene} = await fixture((await openSceneStorage(fileURLToPath(new URL('../examples/prism/scene-data/', import.meta.url)))).initial);
  const serve = (await run('trigger.list')).find(t=>t.definition.name==='Serve');
  tick(0);
  await run('trigger.invoke',{id:serve.id});
  for(let i=0;i<200;i++) tick(1/90);
  assert.equal((await run('state.inspect',{key:'score'})).value,1);
  assert.equal((await run('state.inspect',{key:'lives'})).value,2);
  assert.equal((await run('trigger.inspect',{id:serve.id})).enabled,true);
  near(scene.getObjectByName('Pearl').position.y,.87);
});

test('a rotated box stops a parented mover in world meters and wins a tie by creation order', async () => {
  const { run, tick, make, scene } = await fixture();
  const mover = await run('scene.create',{type:'sphere',name:'Probe',position:[0,0,0]});
  const group = await run('group.create',{label:'Mount',children:[mover.id]});
  const rotation = [0,0,Math.SQRT1_2,Math.SQRT1_2];
  await run('scene.update',{id:group.id,scale:2,rotation});
  const wall = await make(1.11);
  await run('scene.update',{id:wall,rotation});
  const { id } = await run('motion.create',{target:mover.id,radius:.1,velocity:[10,0,0]});
  const source = { type:'collision', motion:id, targets:[box(wall,[4,.02,4])] };
  for (const type of ['motion.stop','motion.reflect']) {
    await run('trigger.create',{source,actions:[{type,target:id}]});
  }
  tick(0);
  tick(.2);
  const state = await run('motion.inspect',{id});
  near(state.last.normal[0],-1);
  near(state.velocity[0],0);
  near(scene.getObjectByName('Probe').getWorldPosition(new Vector3()).x,1);
  await run('motion.delete',{id});
  tick(.1);
  near(scene.getObjectByName('Probe').getWorldPosition(new Vector3()).x,0);
});

test('a pass-through collision fires once across frames inside a thick box', async () => {
  const { run, tick, make } = await fixture();
  const target = await make(0), wall = await make(1);
  const { id } = await run('motion.create',{target,radius:.2,velocity:[1,0,0]});
  await run('state.create',{key:'hits',initial:0});
  await run('trigger.create',{source:{type:'collision',motion:id,targets:[box(wall,[1,1,1])]},
    actions:[{type:'state.add',key:'hits',operand:{literal:1}}]});
  tick(0);
  for (let i=0; i<100; i++) tick(.02);
  assert.equal((await run('state.inspect',{key:'hits'})).value,1);
});

test('Prism can clear all bricks with ordinary analog input and no bridge updates', async () => {
  const initial = (await openSceneStorage(fileURLToPath(new URL('../examples/prism/scene-data/', import.meta.url)))).initial;
  const { run, tick, scene } = await fixture(initial);
  const serve = (await run('trigger.list')).find(t => t.definition.name === 'Serve');
  const paddle = scene.getObjectByName('Slider');
  const ball = scene.getObjectByName('Pearl');
  tick(0);
  await run('trigger.invoke', { id: serve.id });
  for (let i = 0; ball.visible && i < 30000; i++) {
    const x = Math.max(-1, Math.min(1, (ball.position.x - paddle.position.x) * 14));
    tick(1 / 90, { left: { available: true, x, y: 0 } });
  }
  assert.equal((await run('state.inspect', { key: 'score' })).value, 24);
  assert.equal((await run('state.inspect', { key: 'lives' })).value, 3);
  const motion = await run('motion.inspect', { id: initial.behaviors.motion[0].id });
  assert.deepEqual(motion.velocity, [0,0,0]);
  assert.equal(motion.limitedSteps, 0);
  assert.equal(paddle.visible, false);
});

test('Prism aims continuously from vertical to ±60 degrees without changing speed', async () => {
  const initial = (await openSceneStorage(fileURLToPath(new URL('../examples/prism/scene-data/', import.meta.url)))).initial;
  const { run, tick } = await fixture(initial);
  const [{ id }] = await run('motion.list');
  const [paddle] = await run('control.list');
  const [response] = (await run('trigger.list')).filter(t => t.definition.name === 'Return');
  await assert.rejects(run('trigger.invoke', { id: response.id }));
  for (const x of [-1, -.5, -.17, 0, .17, .5, 1]) {
    await run('action.execute', { actions: [{ type: 'motion.reset', target: id }] });
    await run('control.setValue', { id: paddle.id, value: -.395 * x });
    tick(.01);
    await run('action.execute', { actions: [{ type: 'motion.setVelocity', target: id, velocity: [0,-2,0] }] });
    tick(.04);
    const { last, velocity } = await run('motion.inspect', { id });
    near(last.normalizedContact[0], x);
    near(last.normalizedContact[1], 1);
    near(Math.hypot(...velocity), 2);
    near(Math.atan2(velocity[0], velocity[1]) * 180 / Math.PI, 60 * x);
    near(velocity[2], 0);
  }
});

test('mapping uses the moving box at impact, including rotation, scale and offset', async () => {
  const { run, tick, make } = await fixture();
  const target = await make(0);
  const wall = await run('scene.create', { type: 'box', position: [1.2,-2,0],
    rotation: [0,0,Math.SQRT1_2,Math.SQRT1_2], scale: [2,1,1] });
  const { id } = await run('motion.create', { target, radius: .1, velocity: [10,0,0] });
  const source = { type: 'collision', motion: id, targets: [{ ...box(wall.id,[2,.2,2]), offset: [.25,0,0] }] };
  const operand = { ref: 'normalizedContact', axis: 'x', range: [0,8] };
  await run('state.create', { key: 'reading', initial: 0 });
  await run('trigger.create', { source, actions: [
    { type: 'state.set', key: 'reading', operand },
    { type: 'state.add', key: 'reading', operand },
    { type: 'motion.scaleVelocity', target: id, factor: { ...operand, range: [2,0] } },
  ] });
  tick(0);
  await run('scene.update', { id: wall.id, position: [1.2,-1,0] });
  tick(.2);
  const { last, velocity } = await run('motion.inspect', { id });
  near(last.timeOfImpact, .1);
  near(last.normalizedContact[0], .5);
  near(last.normalizedContact[1], 1);
  near((await run('state.inspect', { key: 'reading' })).value, 12);
  near(velocity[0], 5);
});

test('invalid mappings are rejected before saving', async () => {
  const { run, make } = await fixture();
  const target = await make(0);
  const { id } = await run('motion.create', { target, radius: .1 });
  const source = { type: 'collision', motion: id, targets: [box(await make(2))] };
  const angleDegrees = { ref: 'normalizedContact', axis: 'x', range: [-60,60] };
  const action = { type: 'motion.setDirection', target: id, direction: [0,1,0], axis: [0,0,-1], angleDegrees };
  for (const patch of [{ direction: [0,0,0] }, { axis: [0,0,0] }, { angleDegrees: { ...angleDegrees, axis: 'w' } },
    { angleDegrees: { ...angleDegrees, range: [0,361] } }]) {
    await assert.rejects(run('trigger.create', { source, actions: [{ ...action, ...patch }] }));
  }
  await assert.rejects(run('trigger.create', { source: { type: 'manual' }, actions: [action] }));
  await run('state.create', { key: 'flag', initial: false });
  await assert.rejects(run('trigger.create', { source, actions: [{ type: 'state.set', key: 'flag', operand: angleDegrees }] }));
  assert.deepEqual(await run('trigger.list'), []);
});

test('runtime sample includes a moving parent, local playback and a scaled off-center pivot', async () => {
  const { run, tick, scene, saved } = await fixture();
  const parent = await run('group.create', { label: 'Rail', position: [2,0,0], scale: 2 });
  const child = await run('scene.create', { type: 'box', name: 'Indicator',
    parent: { kind: 'group', id: parent.id }, position: [1,0,0], pivot: [0.1,0,0] });
  await run('motion.create', { target: parent.id, velocity: [2,0,0], radius: 0.1 });
  const track = await run('animation.create', { targetId: child.id, property: 'position',
    keyframes: [{ time: 0, value: [0,0,0] }, { time: 1, value: [0,2,0] }] });
  await run('action.execute', { actions: [{ type: 'animation.seek', target: track.id, time: 0.5 }] });
  tick(0);
  tick(0.05);
  const before = structuredClone(saved());
  const sample = await run('scene.inspectTransform', { id: child.id });
  assert.equal(sample.source, 'runtime');
  assert.equal(sample.tracking, 'current');
  assert.ok(sample.sampledAt > 1e12);
  near(sample.world.position[0], 4.1);
  near(sample.world.position[1], 2);
  near(sample.world.matrix[12], 3.9);
  assert.deepEqual(sample.world.matrix, scene.getObjectByName('Indicator').matrixWorld.toArray());
  assert.deepEqual(await run('scene.inspectTransform', { id: child.id }), sample);
  near((await run('scene.inspectTransform', { id: 'Rail' })).world.position[0], 2.1);
  assert.deepEqual((await run('scene.getTransform', { id: child.id })).world.evaluated.position, [4,0,0]);
  assert.deepEqual(saved(), before);
});

test('collision bursts use the original contact after reset and reject manual invocation', async () => {
  const { run, tick, make, scene } = await fixture();
  const ball = await make(0), wall = await make(1.11);
  const { id: motion } = await run('motion.create', { target: ball, velocity: [100, 0, 0], radius: .1 });
  const { id: target } = await run('scene.create', { type: 'particleEmitter',
    particles: { simulationSpace: 'world', enabled: false, spawnShape: { type: 'point' } } });
  const burst = { type: 'particles.burst', target, count: 2, position: { ref: 'contactPosition' }, direction: { ref: 'contactNormal' } };
  const source = { type: 'collision', motion, targets: [box(wall)] };
  const { id } = await run('trigger.create', { source, actions: [{ type: 'motion.reset', target: motion }, burst] });
  const only = await run('trigger.create', { source, actions: [burst], enabled: false });
  await assert.rejects(run('trigger.invoke', { id: only.id }), /match/);
  tick(0);
  tick(.02);
  const { last } = await run('trigger.inspect', { id });
  assert.equal(last.completed, 2);
  near(last.match.position[0], 1.1);
  assert.deepEqual(last.bursts[0].position, last.match.position);
  assert.deepEqual(last.bursts[0].direction, last.match.normal);
  const points = scene.getObjectByProperty('isPoints', true);
  near(points.geometry.attributes.position.getX(0), 1.1);
});

test('burst preview, ordered saturation, paused failure, saved validation and cleanup', async () => {
  const { run, tick, saved } = await fixture();
  const { id: target } = await run('scene.create', { type: 'particleEmitter',
    particles: { simulationSpace: 'world', enabled: false, capacity: 3 } });
  const source = { type: 'manual' };
  const position = [1, 2, 3];
  const burst = { type: 'particles.burst', target, count: 2, position };
  const contact = { ...burst, position: { ref: 'contactPosition' } };
  for (const count of [0, 1.5, 4, 257]) {
    await assert.rejects(run('trigger.create', { source, actions: [{ ...burst, count }] }));
    const result = run('action.execute', { actions: [{ ...burst, count }] });
    if (count === 4) assert.equal((await result).error.code, 'INVALID_PARAMETERS');
    else await assert.rejects(result);
  }
  await assert.rejects(run('trigger.create', { source, actions: [contact] }), /contactPosition/);
  const directional = { ...burst, direction: { ref: 'contactNormal' } };
  await assert.rejects(run('trigger.create', { source, actions: [directional] }), /contactNormal/);
  await assert.rejects(run('action.execute', { actions: [directional] }));
  await assert.rejects(run('action.execute', { actions: [contact] }));
  await assert.rejects(run('action.execute', { actions: [burst, contact] }));
  const local = await run('scene.create', { type: 'particleEmitter' });
  await assert.rejects(run('trigger.create', { source, actions: [{ ...burst, target: local.id }] }), /world/);
  assert.match((await run('action.execute', { actions: [{ ...burst, target: local.id }] })).error.message, /world/);
  const { id } = await run('trigger.create', { source, actions: [burst] });
  const preview = await run('action.execute', { actions: [burst] });
  assert.deepEqual(preview.bursts[0], { index: 0, target, requested: 2, spawned: 2, skipped: 0, position });
  const batch = await run('action.execute', { actions: [burst, burst] });
  assert.deepEqual(batch.bursts.map(b => [b.index, b.spawned, b.skipped]), [[0, 1, 1], [1, 0, 2]]);
  tick(0);
  await run('action.execute', { actions: [{ type: 'particles.pause', target }] });
  await run('trigger.invoke', { id });
  assert.equal((await run('trigger.inspect', { id })).last.error.code, 'EMITTER_PAUSED');
  assert.match((await run('action.execute', { actions: [burst] })).error.message, /Resume/);
  for (const particles of [{ capacity: 1 }, { simulationSpace: 'local' }]) {
    await assert.rejects(run('scene.update', { id: target, particles }));
    const bad = structuredClone(saved());
    Object.assign(bad.objects.find(o => o.id === target).particles, particles);
    await assert.rejects(fixture(bad), /Invalid saved trigger/);
  }
  const restart = await fixture(saved());
  const fresh = await restart.run('action.execute', { actions: [burst] });
  assert.equal(fresh.bursts[0].spawned, 2);
  assert.equal((await run('scene.summary')).triggers[0].actions[0].target, target);
  assert.equal((await run('scene.dependencies', { id: target })).inbound[0].from.id, id);
  await run('scene.delete', { id: target });
  assert.deepEqual(await run('trigger.list'), []);
});
