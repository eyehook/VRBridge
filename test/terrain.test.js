import assert from 'node:assert/strict';
import test from 'node:test';
import { Raycaster, Scene, Vector3 } from 'three';
import { createHeightfield, terrainTravelFraction } from '../client/heightfield.js';
import { createTerrain } from '../client/terrain.js';

function heightfield(columns, rows, height, origin = [10, 2, 20]) {
  const bytes = new ArrayBuffer(columns * rows * 2);
  const view = new DataView(bytes);
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < columns; x++) view.setUint16((z * columns + x) * 2, height(x, z), true);
  }
  return createHeightfield({
    columns, rows, spacingMeters: 1, elevationOffsetMeters: 3, elevationScaleMeters: 0.5,
  }, origin, bytes);
}

test('terrain uses its rendered triangles for height and ray queries and stops at map bounds', () => {
  const field = heightfield(2, 2, (x, z) => x === z ? 0 : 8);
  assert.equal(field.height(10.5, 20.5), 9);
  assert.equal(field.height(10.75, 20.75), 7);
  assert.equal(field.height(9, 20), null);
  const origin = new Vector3(10.75, 15, 20.75);
  const hit = new Vector3();
  assert.ok(field.intersect(origin, new Vector3(0, -1, 0), hit));
  assert.deepEqual(hit.toArray(), [10.75, 7, 20.75]);
  const direction = new Vector3(1, -1, 0).normalize();
  assert.ok(field.intersect(new Vector3(9, 10, 20.5), direction, hit));
  assert.ok(Math.abs(hit.y - field.height(hit.x, hit.z)) < 1e-12);
  assert.equal(terrainTravelFraction(field.bounds, 10.5, 20.5, 2, -0.5), 0.25);
});

test('browser terrain keeps the active mesh while loading and stitches unequal LODs', async () => {
  const field = heightfield(131, 8, (x, z) => (x + z) % 5);
  const scene = new Scene();
  const first = { terrainId: 'first', origin: [10, 2, 20], spawn: [10, 20] };
  let loaded;
  let changes = 0;
  const terrain = createTerrain(scene, () => changes++, asset => asset.id === first.terrainId
    ? Promise.resolve(field)
    : new Promise((resolve, reject) => { loaded = { resolve, reject }; }));
  await terrain.set(first, { id: first.terrainId });
  assert.equal(changes, 1);
  const [group] = scene.children;
  const [near, far] = group.children;
  function border(mesh, x) {
    const positions = mesh.geometry.getAttribute('position');
    return Array.from({ length: positions.count }, (_, i) => i)
      .filter(i => positions.getX(i) + mesh.position.x === x)
      .map(i => [positions.getZ(i) + mesh.position.z, positions.getY(i)])
      .sort(([a], [b]) => a - b);
  }
  assert.deepEqual(border(near, 138), border(far, 138));
  scene.updateMatrixWorld(true);
  const ray = new Raycaster(new Vector3(10.25, 20, 20.75), new Vector3(0, -1, 0));
  const [hit] = ray.intersectObjects(group.children);
  assert.equal(hit.point.y, field.height(10.25, 20.75));
  const change = terrain.set({ ...first, terrainId: 'second' }, { id: 'second' });
  assert.equal(terrain.height(10, 20), 5);
  assert.equal(scene.children[0], group);
  loaded.reject(new Error('download failed'));
  await assert.rejects(change, /download failed/);
  assert.equal(changes, 1);
  assert.equal(scene.children[0], group);
  assert.equal(terrain.height(10, 20), 5);
  await terrain.set(null, null);
  assert.equal(scene.children.length, 0);
  assert.equal(terrain.height(10, 20), null);
});

test('walking grade uses both axes of each terrain triangle without changing height queries', () => {
  const field = heightfield(2, 2, (x, z) => x && z ? 2 : 0);
  assert.equal(field.height(10.2, 20.2, 1), 5);
  assert.equal(field.height(10.75, 20.75, 1), null);
  assert.equal(field.height(10.75, 20.75), 5.5);
});
