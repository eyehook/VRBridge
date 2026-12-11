import assert from 'node:assert/strict';
import test from 'node:test';
import { Group, Matrix4, Scene } from 'three';
import { createParticleRenderer } from '../client/particle-renderer.js';
import { particleDefaults } from '../client/particle-schema.js';
import { createSceneRenderer } from '../client/scene.js';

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
