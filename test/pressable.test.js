import { openSceneStorage } from '../server/scene-storage.js';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { Scene, Vector3 } from 'three';
import { createRegistry } from '../client/operations.js';
import { createPlayerMotion } from '../client/player-motion.js';
import { createSceneRenderer } from '../client/scene.js';
import { createParentTracking } from '../client/tracking.js';
import { createSceneState } from '../server/scene.js';

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} ≠ ${expected}`);
const close = (actual, expected) => actual.forEach((value, index) => near(value, expected[index]));

async function fixture(initial = { objects: [], nextId: 0 }) {
  const scene = new Scene();
  const registry = createRegistry();
  const rig = new Scene();
  const tracking = createParentTracking(registry, rig, new Scene(), () => render.parentFrameSnapshot());
  const delta = new Vector3();
  const playerMotion = createPlayerMotion(position => {
    delta.subVectors(position, rig.position);
    rig.position.copy(position);
    rig.updateMatrixWorld(true);
    tracking.translate(delta, true);
  });
  let handReads = 0;
  const references = {
    get(reference) {
      if (reference.endsWith('Controller')) handReads++;
      return tracking.frames.get(reference);
    },
  };
  const render = createSceneRenderer(scene, references, { playerMotion });
  render.registerBehaviors(registry);
  render.registerDiagnostics(registry);
  tracking.update();
  let rendered;
  let saved;
  let time = performance.now();
  const state = createSceneState({ maxObjects: 32, maxDimension: 1000, maxScale: 1000 }, {
    initial, save: async value => { saved = structuredClone(value); },
    publish: change => { rendered = render(change); },
    queryViewer: (operation, params) => registry.dispatch({ operation, params }),
  });
  for (const message of state.snapshot()) await render(...message);
  async function call(operation, params = {}) {
    const result = await state.execute(operation, params);
    await rendered;
    return result;
  }
  async function run(operation, params) {
    const reply = await call(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  function hand(side, position) {
    const frame = tracking.frames.get(side + 'Controller');
    frame.status = position ? 'current' : 'lastKnown';
    if (position) frame.matrix.identity().setPosition(...position);
  }
  return {
    scene, call, run, hand, rig, playerMotion,
    tick(seconds = 0.016, suspension, thumbsticks) {
      handReads = 0;
      render.tick(time += seconds * 1000, [], suspension, thumbsticks);
      return handReads;
    },
    saved: () => saved,
  };
}

const makeDefinition = target => ({
  target, axis: [0, 0, 3], shape: { type: 'box', dimensions: [0.2, 0.2, 0.1] },
  travel: 0.02, threshold: 0.015, returnSpeed: 0.1, debug: true,
});

test('pressables follow the capsule surface, reject side and rear entrances and cancel interrupted contact', async () => {
  const { run, hand, tick, scene } = await fixture();
  const cap = await run('scene.create', { type: 'box', name: 'cap', position: [0, 0, 0] });
  const { id, definition } = await run('pressable.create', makeDefinition(cap.id));
  const events = new Map();
  for (const event of ['contact', 'press', 'release', 'cancel']) {
    const light = await run('scene.create', { type: 'box', name: event, visible: false });
    await run('trigger.create', { source: { type: 'pressable', pressable: id, event },
      actions: [{ type: 'entity.setVisible', target: light.id, value: true }] });
    events.set(event, scene.getObjectByName(event));
  }
  const inspect = () => run('pressable.inspect', { id });
  const seen = () => [...events].filter(([, mesh]) => mesh.visible).map(([event]) => event);
  const clear = () => { for (const mesh of events.values()) mesh.visible = false; };
  const left = (z, x = 0) => { hand('left', [x, 0, z]); tick(); };
  const capMesh = scene.getObjectByName('cap');

  // Already inside on first sample, rear entry, and a lateral entry.
  left(-0.085);
  left(0.2);
  left(-0.085);
  left(-0.085, 0.3);
  left(-0.085);
  assert.deepEqual(seen(), []);
  near(capMesh.position.z, 0);

  // Capsule reaches the front plane at grip Z = -0.11.
  left(-0.13);
  left(-0.11);
  left(-0.103);
  assert.deepEqual(seen(), ['contact']);
  near((await inspect()).depression, 0.007);
  near(capMesh.position.z, 0.007);
  near((await run('scene.inspectTransform', { id: cap.id })).world.position[2], 0.007);
  near((await run('scene.getTransform', { id: cap.id })).world.evaluated.position[2], 0.007);
  assert.deepEqual((await run('scene.get', { id: cap.id })).position, [0, 0, 0]);
  const outline = scene.children.find(child => child.isLineSegments);
  near(new Vector3().setFromMatrixPosition(outline.matrix).z, 0);
  left(-0.14);
  assert.deepEqual(seen(), ['contact', 'release']);
  tick(0.1);
  near(capMesh.position.z, 0);

  clear();
  left(-0.07);
  assert.deepEqual(seen(), ['contact', 'press']);
  near(capMesh.position.z, 0.02);
  clear();
  left(-0.098);
  left(-0.07);
  assert.deepEqual(seen(), []);
  hand('right', [0, 0, -0.13]);
  tick();
  hand('right', [0, 0, -0.09]);
  tick();
  hand('left', null);
  tick();
  assert.equal((await inspect()).contact, true);
  assert.deepEqual(seen(), []);
  hand('right', null);
  tick();
  assert.deepEqual(seen(), ['cancel']);
  assert.equal((await inspect()).lastCancellation, 'trackingLost');

  clear();
  left(-0.07);
  assert.deepEqual(seen(), []);
  left(-0.13);
  left(-0.07);
  tick(0.25, 'admin');
  assert.deepEqual(seen(), ['contact', 'press', 'cancel']);
  near(capMesh.position.z, 0);
  assert.equal((await inspect()).lastCancellation, 'admin');
  clear();
  tick();
  assert.deepEqual(seen(), []);
  left(-0.13);
  left(-0.07);
  clear();
  await run('pressable.replace', { id, definition: { ...definition, enabled: false } });
  tick(0.25);
  assert.deepEqual(seen(), ['cancel']);
  assert.equal((await inspect()).lastCancellation, 'disabled');
  near(capMesh.position.z, 0);
  await run('pressable.replace', { id, definition });
  clear();
  left(-0.07);
  assert.deepEqual(seen(), []);
  await run('pressable.delete', { id });
  assert.deepEqual(await run('trigger.list'), []);
  assert.equal(outline.parent, null);
});

test('an animated mount and a pressable group compose with descendants and restore at rest', async () => {
  const { run, call, hand, tick, scene, saved } = await fixture();
  const cap = await run('scene.create', { type: 'box', name: 'cap', position: [0, 0, 0] });
  const mover = await run('group.create', { label: 'Cap assembly', children: [cap.id] });
  const rotation = [0, Math.SQRT1_2, 0, Math.SQRT1_2];
  const mount = await run('group.create', {
    label: 'Animated mount', children: [mover.id], position: [1, 2, 3], rotation, scale: 2,
  });
  const definition = makeDefinition(mover.id);
  for (const invalid of [{ axis: [0, 0, 0] }, { threshold: 0.03 }]) {
    assert.equal((await call('pressable.create', { ...definition, ...invalid })).error.code, 'INVALID_PARAMETERS');
  }
  const pressable = await run('pressable.create', definition);
  assert.deepEqual(pressable.definition.axis, [0, 0, 1]);
  assert.equal((await call('pressable.create', definition)).error.code, 'INVALID_PARAMETERS');
  const track = await run('animation.create', {
    targetId: mount.id, property: 'position',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 1, 0] }],
  });
  await run('animation.seek', { id: track.id, time: 1 });
  const capTravel = await run('animation.create', {
    targetId: mover.id, property: 'position',
    keyframes: [{ time: 0, value: [0, 0, 0] }, { time: 1, value: [0, 0.05, 0] }],
  });
  await run('animation.seek', { id: capTravel.id, time: 1 });
  const binding = await run('trigger.create', { source: { type: 'pressable', pressable: pressable.id, event: 'press' },
    actions: [{ type: 'entity.setVisible', target: cap.id, value: false }] });
  const mesh = scene.getObjectByName('cap');
  const axis = new Vector3(0, 0, 1).transformDirection(mesh.parent.matrixWorld);
  const rest = mesh.getWorldPosition(new Vector3());
  hand('left', rest.clone().addScaledVector(axis, -0.2).toArray());
  tick();
  hand('left', rest.clone().addScaledVector(axis, -0.08).toArray());
  tick();
  near((await run('pressable.inspect', { id: pressable.id })).depression, 0.02);
  const depressed = rest.clone().addScaledVector(axis, 0.02).toArray();
  close(mesh.getWorldPosition(new Vector3()).toArray(), depressed);
  close((await run('scene.inspectTransform', { id: cap.id })).world.position, depressed);
  close((await run('scene.getTransform', { id: cap.id })).world.evaluated.position, depressed);
  assert.equal(mesh.visible, false);

  const persisted = saved();
  assert.deepEqual(persisted.behaviors.pressable, [pressable]);
  assert.deepEqual(persisted.behaviors.trigger, [binding]);
  const restart = await fixture(persisted);
  assert.deepEqual(await restart.run('pressable.list'), [pressable]);
  near((await restart.run('pressable.inspect', { id: pressable.id })).depression, 0);
  assert.equal(restart.scene.getObjectByName('cap').visible, true);
  await restart.run('group.ungroup', { id: mover.id });
  assert.deepEqual(await restart.run('pressable.list'), []);
  assert.deepEqual(await restart.run('trigger.list'), []);
});

test('the three-button panel example validates without editing the current scene', async () => {
  const { run } = await fixture();
  const { operation, params } = JSON.parse(await readFile(new URL('../examples/pressable-panel.json', import.meta.url)));
  const reply = await run(operation, params);
  assert.equal(reply.valid, true, JSON.stringify(reply.results.filter(result => !result.success)));
  assert.deepEqual(await run('scene.list'), []);
  assert.deepEqual(await run('pressable.list'), []);
});

test('only enabled pressables sample hands amid unrelated geometry', async () => {
  const { run, tick } = await fixture();
  for (let index = 0; index < 24; index++) await run('scene.create', { type: 'box' });
  const cap = await run('scene.create', { type: 'box' });
  const active = await run('pressable.create', makeDefinition(cap.id));
  const spare = await run('scene.create', { type: 'box' });
  await run('pressable.create', { ...makeDefinition(spare.id), enabled: false });
  assert.equal(tick(), 2);
  await run('pressable.replace', { id: active.id, definition: { ...active.definition, enabled: false } });
  assert.equal(tick(), 0);
});

test('bounded controls share a reversible playhead, cancel opposing holds and report response timing', async () => {
  const { run, call, tick, hand, scene, saved } = await fixture();
  const inputs = [], tracks = [];
  for (const x of [0,1]) {
    const cap = await run('scene.create', { type: 'box', position: [x,0,0] });
    const button = await run('pressable.create', makeDefinition(cap.id));
    inputs.push({ pressable: button.id, rate: x ? -10 : 10 });
    const lamp = await run('scene.create', { type: 'box', name: 'meter'+x, position: [0,0,0] });
    const track = await run('animation.create', { targetId: lamp.id, property: 'position',
      keyframes: [{time:0,value:[0,0,0]},{time:2+x,value:[10,0,0]}] });
    tracks.push(track.id);
  }
  const definition = { min: 0, max: 10, initial: 3, inputs, tracks };
  for (const patch of [{min:10},{initial:-1},{inputs:[inputs[0],inputs[0]]},{tracks:['missing']}]) {
    assert.equal((await call('control.create', {...definition,...patch})).success,false);
  }
  const {id} = await run('control.create',definition);
  assert.equal((await call('control.create',definition)).success,false);
  const inspect = () => run('control.inspect',{id});
  const check = async value => {
    near((await inspect()).value,value);
    for (const x of [0,1]) {
      near(scene.getObjectByName('meter'+x).position.x,value);
      const { targetId } = await run('animation.get', { id: tracks[x] });
      near((await run('scene.inspectTransform', { id: targetId })).world.position[0], value);
    }
  };
  hand('left',[0,0,-.13]); hand('right',[1,0,-.13]); tick();
  await check(3);
  hand('left',[0,0,-.085]); tick(.05);
  await check(3.5);
  const {timing} = await inspect();
  assert.ok(timing.contactMs <= timing.activationMs && timing.activationMs <= timing.actionMs &&
    timing.actionMs <= timing.firstChangedFrameMs);
  hand('right',[1,0,-.085]); tick(.05);
  await check(3.5);
  hand('left',[0,0,-.13]); tick(.025);
  await check(3.25);
  tick(.05,'admin');
  await check(3.25);
  await run('control.setValue',{id,value:12}); tick();
  await check(10);
  await run('control.setValue',{id,value:-2}); tick();
  await check(0);
  const restart = await fixture(saved());
  near((await restart.run('control.inspect',{id})).value,3);
  await restart.run('animation.delete',{id:tracks[0]});
  assert.deepEqual(await restart.run('control.list'),[]);
  await run('pressable.delete',{id:inputs[0].pressable});
  assert.deepEqual(await run('control.list'),[]);
});

test('a saved player binding moves the rig and cabin with the reversible control', async () => {
  const { run, call, hand, tick, rig, scene, saved, playerMotion } = await fixture();
  const cabin = await run('group.create', { label: 'Cabin', parent: { kind: 'reference', reference: 'player' } });
  const inputs = [];
  for (const [x, rate] of [[0, 10], [1, -10]]) {
    const cap = await run('scene.create', { type: 'box' });
    await run('parent.set', {
      parent: { kind: 'group', id: cabin.id }, children: [cap.id], localTransform: { position: [x, 0, 0] },
    });
    const button = await run('pressable.create', makeDefinition(cap.id));
    inputs.push({ pressable: button.id, rate });
  }

  const definition = { min: 0, max: 10, initial: 3, inputs, tracks: [] };
  assert.equal((await call('control.create', definition)).error.code, 'INVALID_PARAMETERS');
  definition.playerPosition = { atMin: [0, 0, 0], atMax: [0, -10, 0] };
  const { id } = await run('control.create', definition);
  assert.equal((await call('control.create', definition)).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('action.execute', { actions: [{ type: 'player.teleport', position: [1, 2, 3] }] })).result.error.code, 'PLAYER_CONTROLLED');
  const inspect = () => run('control.inspect', { id });
  const check = async value => {
    near((await inspect()).value, value);
    close(rig.position.toArray(), [0, -value, 0]);
    close(scene.getObjectByName('Cabin').getWorldPosition(new Vector3()).toArray(), [0, -value, 0]);
  };
  await check(3);
  hand('left', [0, -3, -.13]); hand('right', [1, -3, -.13]); tick();
  hand('left', [0, -3, -.085]); tick(.05);
  await check(3.5);
  assert.ok((await inspect()).timing.firstChangedFrameMs !== null);
  tick(.05);
  await check(4);
  hand('right', [1, -4, -.085]); tick(.05);
  await check(4);
  hand('left', [0, -4, -.13]); tick(.05);
  await check(3.5);
  tick(.05, 'admin');
  await check(3.5);
  await run('control.setValue', { id, value: 12 });
  tick();
  await check(10);
  playerMotion.reset();
  rig.position.set(0, 0, 0);
  tick();
  await check(10);
  const restart = await fixture(saved());
  close(restart.rig.position.toArray(), [0, -3, 0]);
  await run('control.delete', { id });
  close(rig.position.toArray(), [0, -10, 0]);
  await run('action.execute', { actions: [{ type: 'player.teleport', position: [1, 2, 3] }] });
  close(rig.position.toArray(), [1, 2, 3]);
});

test('temporary action batches update indexed playback in order and stop at failure', async () => {
  const {run, scene, tick} = await fixture();
  const lamp = await run('scene.create',{type:'box',name:'lamp',position:[0,0,0]});
  const {id} = await run('animation.create',{targetId:lamp.id,property:'position',
    keyframes:[{time:0,value:[0,0,0]},{time:1,value:[1,0,0]}]});
  const seek = time => ({type:'animation.seek',target:id,time});
  const result = await run('action.execute',{actions:[seek(.2),seek(.7),seek(2),seek(0)]});
  assert.equal(result.completed,2);
  assert.equal(result.error.index,2);
  tick();
  near(scene.getObjectByName('lamp').position.x,.7);
});

test('timing waits for a changed sample across a flat segment and tracking loss holds the value', async () => {
  const {run, hand, tick} = await fixture();
  const cap = await run('scene.create',{type:'box',position:[0,0,0]});
  const button = await run('pressable.create',makeDefinition(cap.id));
  const lamp = await run('scene.create',{type:'box'});
  const track = await run('animation.create',{targetId:lamp.id,property:'color',
    keyframes:[{time:0,value:'#000000'},{time:.15,value:'#000000'},{time:1,value:'#ffffff'}]});
  const {id} = await run('control.create',{min:0,max:1,initial:0,
    inputs:[{pressable:button.id,rate:1}],tracks:[track.id]});
  const inspect = () => run('control.inspect',{id});
  hand('left',[0,0,-.13]); tick();
  hand('left',[0,0,-.085]); tick(.1);
  assert.equal((await inspect()).timing.firstChangedFrameMs,null);
  tick(.1);
  assert.ok((await inspect()).timing.firstChangedFrameMs > 0);
  hand('left',null); tick(.1);
  near((await inspect()).value,.2);
  assert.equal((await inspect()).rate,0);
});

test('thumbstick axes mix with pressables, validate and survive a reload', async () => {
  const { run, call, tick, hand, saved } = await fixture();
  const cap = await run('scene.create', { type: 'box', position: [0,0,0] });
  const button = await run('pressable.create', makeDefinition(cap.id));
  const x = { thumbstick: { hand: 'left', axis: 'x' }, rate: 2, deadZone: 0.2 };
  const y = { thumbstick: { hand: 'right', axis: 'y' }, rate: -1 };
  const definition = { min: -1, max: 1, initial: 0, tracks: [],
    playerPosition: { atMin: [-1,0,0], atMax: [1,0,0] },
    inputs: [x, y, { pressable: button.id, rate: 1 }] };
  for (const patch of [{ deadZone: 1 }, { deadZone: -0.1 }, { pressable: button.id },
    { thumbstick: { hand: 'left', axis: 'z' } }, { thumbstick: { hand: 'other', axis: 'x' } }]) {
    assert.equal((await call('control.create', { ...definition, inputs: [{ ...x, ...patch }] })).success, false);
  }
  assert.equal((await call('control.create', { ...definition, inputs: [x, { ...x, rate: -2 }] })).success, false);
  const { id } = await run('control.create', definition);
  const summary = (await run('scene.summary')).controls[0];
  assert.deepEqual(summary.thumbsticks, [x.thumbstick, y.thumbstick]);
  assert.deepEqual(summary.pressables, [button.id]);
  hand('left', [0,0,-.13]);
  tick();
  hand('left', [0,0,-.085]);
  tick(.05, null, { left: { available: true, x: .6 }, right: { available: true, y: 1 } });
  near((await run('control.inspect', { id })).rate, 1);
  const restart = await fixture(saved());
  assert.deepEqual((await restart.run('control.get', { id })).definition.inputs, definition.inputs);
  await restart.run('pressable.delete', { id: button.id });
  assert.deepEqual(await restart.run('control.list'), []);
});

test('Prism paddle follows analog deflection, holds on release and clamps at the rails', async () => {
  const initial = (await openSceneStorage(fileURLToPath(new URL('../examples/prism/scene-data/', import.meta.url)))).initial;
  const { run, scene, tick } = await fixture(initial);
  const [{ id }] = await run('control.list');
  const paddle = scene.getObjectByName('Slider');
  const sample = async (x, expected, suspension, available = true) => {
    tick(.05, suspension, { left: { available, x, y: 1 } });
    near((await run('control.inspect', { id })).value, expected);
    near(paddle.position.x, expected);
  };
  tick();
  await sample(.15, 0);
  await sample(.575, .05);
  await sample(1, .15);
  await sample(0, .15);
  await sample(-1, .15, 'admin');
  await sample(-1, .15, 'trackingLost');
  await sample(-1, .15, null, false);
  await sample(-1, .05);
  for (const sign of [-1, 1]) {
    await run('control.setValue', { id, value: sign * .8 });
    await sample(sign, sign * .805);
  }
});

test('runtime inspection reports unavailable and held tracking for static descendants', async () => {
  const { run, hand, tick } = await fixture();
  const group = await run('group.create', { label: 'Wrist', parent: { kind: 'reference', reference: 'leftController' } });
  const { id } = await run('scene.create', { type: 'box', position: [0,0,0], parent: { kind: 'group', id: group.id } });
  const inspect = () => run('scene.inspectTransform', { id });
  const missing = await inspect();
  assert.equal(missing.available, false);
  assert.equal(missing.world, null);
  hand('left', [1,2,3]);
  tick();
  const current = await inspect();
  assert.equal(current.tracking, 'current');
  close(current.world.position, [1,2,3]);
  hand('left', null);
  tick();
  const held = await inspect();
  assert.equal(held.tracking, 'lastKnown');
  assert.deepEqual(held.world, current.world);
  assert.ok(held.sampledAt > current.sampledAt);
});
