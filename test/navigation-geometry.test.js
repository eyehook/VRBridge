import test from 'node:test';
import assert from 'node:assert/strict';
import { createSceneState } from '../server/scene.js';
import { createNavigationGeometry, navigationInputs } from '../client/navigation-geometry.js';
import { objects, verify } from './navigation-fixtures.js';

test('authored geometry and serialized viewer snapshot agree', () => {
  const state = createSceneState({ maxObjects: 128, maxDimension: 20, maxScale: 20 },
    { initial: { objects, nextId: 20, floorVisible: false } });
  const snapshot = state.authoredGeometry();
  assert.equal(snapshot.floor, null);
  verify(snapshot);
  const [message] = state.snapshot().next().value;
  verify(JSON.parse(JSON.stringify(message)));
  assert.throws(() => createNavigationGeometry(snapshot), /triangle.*tilt/);
  assert.throws(() => createNavigationGeometry({ objects: [], terrain: { terrainId: 'missing' } }), /terrain missing/);
});

test('drivers and visibility propagate through groups and identify affected support', () => {
  const group = objects.find(o => o.id === 'assembly');
  const child = objects.find(o => o.id === 'tilt');
  const target = group.id;
  const rows = [{ definition: { target } }];
  const trigger = [{ definition: {
    source: { type: 'spatial', targets: [{ anchor: { kind: 'entity', id: target } }] },
    actions: [{ type: 'flow.if', then: [], else: [
      { type: 'entity.setVisible', target: { ref: 'matchedTarget' }, value: true },
    ] }],
  } }];
  for (const driver of [
    { animations: [{ targetId: target, property: 'rotation' }] },
    { behaviors: { motion: rows } }, { behaviors: { pressable: rows } },
    { behaviors: { navigation: [{ definition: { groupId: target } }] } },
    { behaviors: { trigger } },
    { tracked: true },
  ]) {
    const ancestor = driver.tracked ? { ...group, parent: { kind: 'reference', reference: 'player' } }
      : { ...group, visible: !driver.behaviors?.trigger };
    const snapshot = { ...driver, objects: [ancestor, child] };
    assert.throws(() => navigationInputs(snapshot), /tilt driven by assembly/);
    const solid = { ...snapshot, objects: [ancestor, { ...child, walkable: false, collidable: true }] };
    assert.deepEqual(navigationInputs(solid), { surfaces: [], blockers: ['tilt'] });
    assert.deepEqual(navigationInputs(solid, target).blockers, []);
  }
  assert.equal(navigationInputs({ objects: [group, child], animations: [
    { targetId: target, property: 'color' },
  ] }).surfaces.length, 1);
});

test('static clearance covers stationary bodies, solid interiors and diagonal sweeps', () => {
  const wall = objects.find(o => o.id === 'wall');
  const profile = { radius: 0.2, height: 1.2 };
  const { horizontalBlocker } = createNavigationGeometry({ objects: [wall] });
  assert.equal(horizontalBlocker([19, 0, -1], [21, 0, 1], profile), 'wall');
  assert.equal(horizontalBlocker([21.15, 0, 0], [21.15, 0, 0], profile), 'wall');
  assert.equal(horizontalBlocker([21.2, 0, -0.1], [21.2, 0, -0.1], profile), null);
  const thick = { ...wall, geometry: { width: 4, height: 4, depth: 4 } };
  const solid = createNavigationGeometry({ objects: [thick] });
  assert.equal(solid.horizontalBlocker([20, 0, 0], [20, 0, 0], profile), 'wall');
});
