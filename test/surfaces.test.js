import test from 'node:test';
import assert from 'node:assert/strict';
import { behaviorLiveOperations } from '../client/behavior-schema.js';
import { invalid } from '../client/operations.js';
import { createHeightfield } from '../client/heightfield.js';
import { BoxGeometry, Matrix4, Group, Mesh, PlaneGeometry, Scene } from 'three';
import { createSurfaces, smoothElevation } from '../client/surfaces.js';
import { createSceneRenderer } from '../client/scene.js';
import { createSceneState } from '../server/scene.js';

function fixture(terrain = { active: false }) {
  const surfaces = createSurfaces(terrain);
  function box(x, top, width, thickness = 0.1, walkable = true, collidable = true) {
    const mesh = new Mesh(new BoxGeometry(width, thickness, 2));
    mesh.position.set(x, top - thickness / 2, 0);
    surfaces.set({ id: mesh.id, walkable, collidable }, mesh);
    return mesh;
  }
  const travel = (x, y, dx, dz = 0) => ({ ...surfaces.walk(x, y, 0, dx, dz, 1.7) });
  return { surfaces, box, travel };
}
const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-5, `${value} vs ${expected}`);

test('heightfield to flat deck and back without a viewer or server', () => {
  const { box, travel } = fixture({ active: true, height: x => 1 + x * 0.1 });
  near(travel(-1, 0.9, 1).y, 1);
  box(0.5, 1.18, 1);
  near(travel(-1, 0.9, 1.5).y, 1.18);
  near(travel(0.5, 1.18, -1).y, 0.95);
});

test('collidable stairs in both directions at different frame rates and long frames', () => {
  const { box, travel } = fixture();
  for (let i = 0; i < 8; i++) box(0.15 + i * 0.3, (i+1)*0.18, 0.3, (i+1)*0.18);
  for (const frames of [1, 15, 36, 60]) {
    let x = -0.2, y = 0;
    for (const direction of [1, -1]) {
      for (let i = 0; i < frames; i++) ({ x, y } = travel(x, y, direction * 2.4 / frames));
      near(x, direction > 0 ? 2.2 : -0.2);
      near(y, direction > 0 ? 1.44 : 0);
    }
  }
  const half = smoothElevation(0, 0.18, 0.01);
  assert.ok(half > 0 && half < 0.18);
  near(smoothElevation(half, 0.18, 0.01), smoothElevation(0, 0.18, 0.02));
});

test('bridge over a second floor, edge sliding, valid and excessive drops', () => {
  const { box, travel } = fixture();
  box(0, 0.2, 8);
  box(0, 3, 2);
  box(1.5, 2.75, 1);
  near(travel(-2, 0.2, 4).y, 0.2);
  near(travel(-0.5, 3, 1).y, 3);
  const end = travel(0, 3, 3, 0.5);
  near(end.y, 2.75);
  near(end.z, 0.5);
  assert.ok(end.x <= 2 && end.x > 1.96);
});

test('nested scaled ramp supports actual incline up to 45 degrees and respects visibility', () => {
  const { surfaces, travel } = fixture();
  const root = new Group(), parent = new Group();
  root.add(parent);
  root.position.y = 2;
  parent.scale.setScalar(2);
  const ramp = new Mesh(new PlaneGeometry(3, 2));
  parent.add(ramp);
  ramp.rotation.x = -Math.PI/2;
  parent.rotation.z = Math.PI/4;
  surfaces.set({ id: 1, walkable: true, collidable: true }, ramp);
  near(travel(0, 2, 1).y, 3);
  near(travel(1, 3, -1).y, 2);
  near(surfaces.inspect(0, 2, 0, 2).slopeDegrees, 45);
  parent.rotation.z += 0.01;
  near(travel(0, 2, 1).x, 0);
  assert.equal(surfaces.inspect(0, 2, 0, 2).lastBlocked, 'steep');
  parent.rotation.z = 0;
  root.visible = false;
  near(travel(0, 2, 1).x, 0);
  root.visible = true;
  near(travel(0, 2, 1).x, 1);
});

test('high riser, thin wall and low ceiling block walking', () => {
  for (const obstacle of ['riser', 'wall', 'ceiling']) {
    const { surfaces, box, travel } = fixture();
    box(0.5, 0.18, 1);
    if (obstacle === 'riser') box(0.5, 0.26, 1, 0.26);
    if (obstacle === 'wall') box(0.001, 2, 0.001, 2, false);
    if (obstacle === 'ceiling') box(0.5, 1.9, 1, 0.1, false);
    assert.ok(travel(-1, 0, 2).x < 0.001, obstacle);
    assert.equal(surfaces.inspect(-1, 0, 0, 0).lastBlocked, obstacle === 'riser' ? 'step' : obstacle);
  }
});

test('API flags persist, update renderer membership and reject unsupported entities', async () => {
  const surfaces = createSurfaces({ active: false });
  const render = createSceneRenderer(new Scene(), new Map(), { surfaces });
  let saved, rendered;
  const limits = { maxObjects: 10, maxDimension: 10, maxScale: 20 };
  const state = createSceneState(limits, { initial: { objects: [], nextId: 0 },
    save: async data => { saved = structuredClone(data); }, publish: change => { rendered = render(change); } });
  async function call(op, params) {
    const response = await state.execute(op, params);
    await rendered;
    assert.ok(response.success, JSON.stringify(response.error));
    return response.result;
  }
  const box = await call('scene.create', { type: 'box', geometry: { height: 1 }, position: [0, 1.5, 0] });
  assert.equal(box.walkable, false);
  assert.equal(box.collidable, false);
  const { id } = box;
  await call('scene.update', { id, walkable: true });
  const restored = createSceneState(limits, { initial: saved });
  assert.equal((await restored.execute('scene.get', { id })).result.walkable, true);
  near(surfaces.walk(0, 2, 0, 0.1, 0, 1.7).x, 0.1);
  await call('scene.update', { id, walkable: false });
  assert.equal(surfaces.size, 0);
  await call('scene.update', { id, walkable: true, collidable: true });
  assert.equal(surfaces.size, 1);
  assert.equal((await state.execute('scene.update', { id, walkable: 1 })).success, false);
  await call('scene.delete', { id });
  assert.equal(surfaces.size, 0);
  const group = await call('group.create', { label: 'Empty' });
  assert.equal((await state.execute('scene.update', { id: group.id, walkable: true })).success, false);
});

test('a nonblocking deck supports feet but only collision blocks the head during descent', () => {
  const { surfaces, box, travel } = fixture();
  box(0, 3, 4, 0.1, true, false);
  near(travel(0, 3, 1).y, 3);
  box(0.5, 5, 1, 0.1, false, true);
  near(travel(-0.1, 3, 0.5).x, 0.4);
  assert.ok(surfaces.walk(-0.1, 3, 0, 0.5, 0, 1.7, 3.25).x < 0.01);
});

test('downward winding cannot support feet even on a double-sided plane', () => {
  const { surfaces, travel } = fixture();
  const mesh = new Mesh(new PlaneGeometry(3, 3));
  mesh.material.side = 2;
  mesh.position.y = 2;
  mesh.rotation.x = Math.PI / 2;
  surfaces.set({ id: 1, walkable: true }, mesh);
  near(travel(0, 2, 1).x, 0);
  mesh.rotation.x *= -1;
  near(travel(0, 2, 1).x, 1);
});

test('dense support follows reparenting, visibility, replacement and removal', () => {
  const { surfaces, travel } = fixture();
  const mesh = new Mesh(new PlaneGeometry(2, 2, 32, 32));
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.y = 3;
  const bind = () => surfaces.set({ id: 'deck', walkable: true }, mesh);
  bind();
  const read = (x = 0) => surfaces.inspect(x, 3, 0, 2.95);
  assert.equal(read().entityId, 'deck');
  assert.equal(read().displayY, 2.95);
  const edge = travel(0, 3, 2).x;
  assert.ok(edge >= 0.975 && edge <= 1);
  assert.equal(read().lastBlocked, 'edge');
  const group = new Group();
  group.position.x = 2;
  group.add(mesh);
  assert.equal(read().support, 'unsupported');
  assert.equal(read(2).support, 'entity');
  group.visible = false;
  assert.equal(read(2).support, 'unsupported');
  group.visible = true;
  mesh.geometry = new PlaneGeometry(6, 6, 32, 32);
  bind();
  assert.equal(read().entityId, 'deck');
  surfaces.remove('deck');
  assert.equal(read().support, 'unsupported');
});

test('locomotion reports terrain slope, stacked floors, missing tracking and unsupported feet', () => {
  const field = createHeightfield({ columns: 2, rows: 2, spacingMeters: 1, elevationOffsetMeters: 0,
    elevationScaleMeters: 0.1 }, [0,0,0], new Uint16Array([0,5,0,5]));
  const { surfaces, box } = fixture({ active: true, ...field });
  const head = { status: 'current', matrix: new Matrix4().makeTranslation(0.5, 1.7, 0.5) };
  function inspect(y, placed = false) {
    const result = surfaces.inspectPlayer(head, y, y - 0.02, placed);
    assert.equal(invalid(result, behaviorLiveOperations.inspectLocomotion.response), null);
    return result;
  }
  assert.equal(inspect(0.25).support, 'terrain');
  near(inspect(0.25).slopeDegrees, Math.atan(0.5) * 180 / Math.PI);
  for (const y of [2, 5]) {
    const mesh = box(0.5, y, 2);
    surfaces.remove(mesh.id);
    surfaces.set({ id: String(y), walkable: true }, mesh);
  }
  assert.equal(inspect(2).entityId, '2');
  assert.equal(inspect(5).entityId, '5');
  assert.equal(inspect(4).support, 'unsupported');
  assert.equal(inspect(4, true).support, 'placed');
  head.status = 'lastKnown';
  assert.equal(inspect(2).reason, 'trackingUnavailable');
});
