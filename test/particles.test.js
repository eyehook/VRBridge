import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Matrix4, Scene } from 'three';
import { createParticleRenderer } from '../client/particle-renderer.js';
import { particleDefaults } from '../client/particle-schema.js';
import { createSceneRenderer } from '../client/scene.js';
import { createRegistry } from '../client/operations.js';

test('particle scheduling respects capacity, pause, enablement, reset, and frame gaps', () => {
  const anchor = new Group();
  const renderer = createParticleRenderer(anchor);
  const options = { ...particleDefaults, capacity: 3, emissionRate: 100, lifetime: 1 };
  renderer.configure(options);
  const points = anchor.children[0];
  renderer.tick(0, true, true);
  renderer.tick(100, true, true);
  assert.equal(renderer.stats().submittedSlots, 3);
  assert.equal(renderer.stats().skippedBirths, 7);
  const records = points.geometry.attributes.birth.data.array;
  const first = records[6];
  renderer.playback({ paused: true, revision: 0 });
  renderer.tick(10000, true, true);
  assert.equal(points.material.uniforms.clock.value, .1);
  assert.equal(points.visible, true);

  renderer.configure({ ...options, enabled: false });
  renderer.playback({ paused: false, revision: 0 });
  renderer.tick(10000, true, true);
  renderer.tick(11000, true, true);
  assert.equal(points.visible, false);
  assert.equal(records[6], first);

  renderer.configure(options);
  renderer.tick(11010, true, true);
  renderer.tick(11110, true, true);
  assert.ok(records[6] > first);
  assert.equal(renderer.stats().submittedSlots, 3);
  renderer.tick(21000, true, true);
  assert.equal(points.visible, false);
  renderer.playback({ paused: true, revision: 1 });
  assert.equal(points.geometry.drawRange.count, 0);
  assert.equal(renderer.stats().paused, true);
  const geometry = points.geometry;
  let disposed = false;
  geometry.addEventListener('dispose', () => { disposed = true; });
  renderer.configure({ ...options, capacity: 4 });
  assert.equal(disposed, true);
  assert.equal(renderer.stats().attributeBytes, 4 * 14 * 4);
  renderer.dispose();
  assert.equal(anchor.children.length, 0);
});

test('world births inherit spawn-point motion and suppress velocity on tracking reacquisition', async () => {
  const scene = new Scene();
  const frame = { status: 'unavailable', matrix: new Matrix4() };
  const render = createSceneRenderer(scene, new Map([['rightController', frame]]));
  await render({ type: 'scene.upsert', object: {
    id: 'spray', type: 'particleEmitter', visible: true,
    position: [1, 0, 0], rotation: [0, 0, 0, 1], scale: [1, 1, 1],
    parent: { kind: 'reference', reference: 'rightController', orientationInheritance: 'full' },
    particles: { ...particleDefaults, simulationSpace: 'world', emissionRate: 10, lifetime: 3,
      velocityInheritance: 1, speed: 0, spawnShape: { type: 'box', width: 1, height: 1, depth: 1 } },
  } });
  render.tick(0);
  render.tick(100);
  assert.equal(render.particleStats('spray').submittedSlots, 0);
  frame.status = 'current';
  render.tick(200);
  frame.matrix.makeRotationY(.1);
  render.tick(300);
  const points = scene.getObjectByProperty('isPoints', true);
  const { position, velocity } = points.geometry.attributes;
  const x = position.getX(0), z = position.getZ(0);
  const previousX = Math.cos(.1) * x - Math.sin(.1) * z;
  const previousZ = Math.sin(.1) * x + Math.cos(.1) * z;
  assert.ok(Math.abs(velocity.getX(0) - (x - previousX) * 10) < 1e-6);
  assert.ok(Math.abs(velocity.getZ(0) - (z - previousZ) * 10) < 1e-6);
  frame.status = 'lastKnown';
  render.tick(400);
  assert.equal(velocity.getZ(1), 0);
  frame.status = 'current';
  frame.matrix.makeTranslation(1, 0, 0);
  render.tick(500);
  assert.equal(velocity.getX(2), 0);
  assert.equal(position.getX(0), x);
  await render({ type: 'scene.delete', id: 'spray' });
  assert.equal(scene.getObjectByProperty('isPoints', true), undefined);
});

test('bursts fill expired holes beyond the continuous probe window and preserve live slots', () => {
  const anchor = new Group();
  anchor.scale.setScalar(4);
  anchor.rotation.z = Math.PI;
  anchor.position.set(8, 8, 8);
  const renderer = createParticleRenderer(anchor);
  const config = { ...particleDefaults, capacity: 19, simulationSpace: 'world', enabled: false,
    lifetime: 2, speed: 1, spread: 0, size: 0.1, spawnShape: { type: 'point' } };
  renderer.configure(config);
  renderer.tick(0, true, true);
  renderer.burst(12, [1, 2, 3]);
  renderer.configure({ ...config, lifetime: 0.1 });
  renderer.burst(1, [4, 5, 6]);
  renderer.configure(config);
  renderer.burst(6, [7, 8, 9]);
  renderer.tick(0, true, true);
  const { position, velocity, birth } = anchor.children[0].geometry.attributes;
  assert.equal(velocity.getY(0), 1);
  assert.equal(birth.getZ(0), Math.fround(0.1));
  const before = birth.data.array.slice();
  assert.equal(renderer.burst(12, [0, 0, 0]).skipped, 12);
  assert.deepEqual(birth.data.array, before);
  const point = [-1, -2, -3];
  assert.deepEqual(renderer.burst(2, point, 600), { requested: 2, spawned: 1, skipped: 1, position: point });
  renderer.tick(600, true, true);
  assert.equal(position.getX(12), -1);
  assert.equal(birth.getX(12), Math.fround(0.6));
  assert.equal(renderer.stats().skippedBirths, 13);
  assert.deepEqual(birth.data.array.slice(0, 12 * 14), before.slice(0, 12 * 14));
  assert.deepEqual(birth.data.array.slice(13 * 14), before.slice(13 * 14));
  renderer.control('reset');
  assert.equal(renderer.stats().lastBurst, undefined);
  assert.equal(renderer.burst(19, point).spawned, 19);
});

test('bursts share seeded sampling without disturbing continuous scheduling or inheriting scale', () => {
  const anchor = new Group();
  anchor.scale.setScalar(3);
  const renderer = createParticleRenderer(anchor);
  renderer.configure({ ...particleDefaults, simulationSpace: 'world', capacity: 10, seed: 77, prewarm: false,
    size: 1, lifetime: 3, emissionRate: 10, spawnShape: { type: 'disk', radius: 0.5 } });
  function sample() {
    renderer.tick(0, true, true);
    renderer.tick(150, true, true);
    renderer.burst(2, [1, 0, 1], 200);
    renderer.tick(200, true, true);
    const { birth, position } = anchor.children[0].geometry.attributes;
    assert.equal(renderer.stats().submittedSlots, 4);
    assert.deepEqual([0, 1, 2, 3].map(i => birth.getZ(i)), [3, 1, 1, 3]);
    for (const i of [1, 2]) assert.ok(Math.hypot(position.getX(i) - 1, position.getZ(i) - 1) <= 0.5);
    return birth.data.array.slice();
  }
  const first = sample();
  renderer.control('reset');
  assert.deepEqual(sample(), first);
});

test('simultaneous casts at opposite edges share a burst pool in saved trigger order', async () => {
  const scene = new Scene();
  const render = createSceneRenderer(scene);
  const anchor = id => ({ ref: 'entity', id });
  const object = (id, position) => ({ id, position, type: 'group', scale: 1, visible: true, rotation: [0, 0, 0, 1] });
  const panel = object('panel', [0, 0, -2]);
  const objects = [panel, { ...object('pool', [5, 6, 7]), scale: [2, 2, 2], type: 'particleEmitter',
    particles: { ...particleDefaults, enabled: false, simulationSpace: 'world', capacity: 3, spread: 0 } }];
  const trigger = ['left', 'right'].map((hand, i) => {
    const x = i ? 0.99 : -0.99;
    objects.push(object(hand, [x, 0, 0]), object(hand + 'End', [x, 0, -4]));
    return { id: hand, definition: {
      source: { type: 'controller', hand, button: 'primary', event: 'press',
        cast: { from: anchor(hand), to: anchor(hand + 'End'), set: 'panels', volume: 'v' } },
      actions: [{ type: 'particles.burst', target: 'pool', count: 2, position: { ref: 'contactPosition' }, direction: { ref: 'contactNormal' } }],
    } };
  });
  await render({ type: 'scene.snapshot', objects, behaviors: { trigger, volume: [{ id: 'v', definition: {
    anchor: anchor('panel'), shape: { type: 'box', dimensions: [2, 1, 0.2] }, querySets: ['panels'],
  } }] } });
  render.tick(0);
  await render({ type: 'scene.upsert', object: { ...panel, position: [0, 0, -3] } });
  render.tick(500, ['right', 'left'].map(hand => ({ hand, button: 4, event: 'press' })));
  const { position, velocity } = scene.getObjectByProperty('isPoints', true).geometry.attributes;
  assert.deepEqual([0, 1, 2].map(i => position.getX(i)), [-0.99, -0.99, 0.99].map(Math.fround));
  assert.equal(position.getZ(2), Math.fround(-2.9));
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(velocity.getZ(i) - 1) < 1e-6);
    assert.ok(Math.abs(velocity.getY(i)) < 1e-6);
  }
  const last = render.particleStats('pool').lastBurst;
  assert.equal(last.requested, 2);
  assert.equal(last.spawned, 1);
  assert.equal(last.skipped, 1);
  assert.deepEqual(last.direction, [0, 0, 1]);

  const registry = createRegistry();
  render.registerBehaviors(registry);
  await render({ type: 'scene.upsert', object: { ...panel, position: [0, 0, 0] } });
  render.tick(1000, [{ hand: 'left', button: 4, event: 'press' }]);
  const report = await registry.dispatch({ operation: 'trigger.inspect', params: { id: 'left' } });
  assert.equal(report.result.last.error.code, 'CONTACT_NORMAL_UNAVAILABLE');
  assert.equal(report.result.last.match.distance, 0);
  assert.equal(report.result.last.match.normal, undefined);
});
