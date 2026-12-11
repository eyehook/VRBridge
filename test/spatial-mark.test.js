import assert from 'node:assert/strict';
import test from 'node:test';
import { Object3D, Quaternion, Scene, Vector3 } from 'three';
import { createRegistry } from '../client/operations.js';
import { createSceneState } from '../server/scene.js';
import { createControllerInput } from '../client/controller-input.js';
import { createSpatialMark } from '../client/spatial-mark.js';

function setup() {
  const registry = createRegistry();
  const scene = new Scene();
  const rig = new Object3D();
  rig.position.set(1, 0, -1);
  rig.updateMatrixWorld();
  const mark = createSpatialMark(registry, scene, rig);
  const callViewer = (operation, params = {}) => registry.dispatch({ requestId: 'mark', operation, params });
  const state = createSceneState({ maxObjects: 5, maxDimension: 10, maxScale: 10 }, {
    initial: { objects: [], nextId: 0 },
    save: async () => {}, publish() {},
    queryViewer(operation, params) {
      assert.equal(operation, 'player.getMarkedPosition');
      return callViewer(operation, params);
    },
  });
  const call = (operation, params = {}) =>
    operation.startsWith('scene.') ? state.execute(operation, params) : callViewer(operation, params);
  const buttons = Array.from({ length: 6 }, () => ({ pressed: false }));
  const input = { handedness: 'right', gamepad: { buttons, mapping: 'xr-standard' }, targetRayMode: 'tracked-pointer', targetRaySpace: {} };
  const controllerInput = createControllerInput(registry, mark.cancel);
  const ready = callViewer('input.setMode', { mode: 'admin' }).then(() => controllerInput.sample([input]));
  const forward = new Vector3(0, 0, -1);
  function frame({ a = false, trigger = false, grip = false, tracked = true, aim = [0, -1, -1], height = 1 } = {}) {
    buttons[4].pressed = a;
    buttons[0].pressed = trigger;
    buttons[1].pressed = grip;
    const transform = {
      position: new Vector3(0.13, height, 0),
      orientation: new Quaternion().setFromUnitVectors(forward, new Vector3(...aim).normalize()),
    };
    mark.update({ getPose: space => {
      assert.equal(space, input.targetRaySpace);
      return tracked ? { transform } : null;
    } }, {}, input, controllerInput.sample([input]).admin);
  }
  return { ready, call, frame, helpers: scene.children.slice(), endSession: controllerInput.reset };
}

test('mark placement locks horizontal coordinates, snaps while held and requires distinct valid trigger edges', async () => {
  const { ready, call, frame, helpers } = setup();
  await ready;
  const [marker, ray, guide] = helpers;
  frame({ a: true, aim: [0, 1, -1] });
  assert.equal(marker.visible, false);
  assert.equal(ray.visible, true);
  frame({ trigger: true, aim: [0, 1, -1] });
  assert.equal(guide.visible, false);
  frame({ grip: true });
  frame({ grip: true, trigger: true });
  assert.deepEqual(marker.position.toArray(), [1.25, 0, -2]);
  assert.equal(guide.visible, true);
  frame({ trigger: true, height: 1.37, aim: [0, 0, -1] });
  assert.deepEqual(marker.position.toArray(), [1.25, 1.37, -2]);
  assert.equal((await call('player.getMarkedPosition')).result.available, false);
  frame({ grip: true, height: 1.37, aim: [0, 0, -1] });
  assert.equal(marker.position.y, 1.25);
  assert.deepEqual([...guide.geometry.attributes.position.array], [1.25, 0, -2, 1.25, 1.25, -2]);
  frame({ trigger: true, tracked: false });
  assert.equal(ray.visible, false);
  assert.equal(marker.position.y, 1.25);
  frame({ aim: [0, 1, 0] });
  frame({ trigger: true, aim: [0, 1, 0] });
  assert.equal(marker.position.y, 1.25);
  frame({ aim: [0, 0, 1] });
  frame({ trigger: true, aim: [0, 0, 1] });
  assert.equal(marker.position.y, 1.25);
  frame({ aim: [0, 0, -1] });
  frame({ trigger: true, height: 1.37, aim: [0, 0, -1] });
  assert.deepEqual((await call('player.getMarkedPosition')).result, { available: true, position: [1.25, 1.37, -2] });
  assert.equal(marker.material.color.getHex(), 0x008000);
  assert.equal(ray.visible, false);
  assert.equal(guide.visible, false);
});

test('only confirmed marks are discoverable and usable for independent managed object placement', async () => {
  const { ready, call, frame, helpers, endSession } = setup();
  await ready;
  const [marker] = helpers;
  const position = { relativeTo: 'markedPosition', offset: [0, 0.5, 0] };
  const { operations } = (await call('api.describe')).result;
  assert.ok(operations.some(({ name }) => name === 'player.getMarkedPosition'));
  assert.equal((await call('player.getMarkedPosition', { preview: true })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('scene.create', { type: 'box', position })).error.code, 'MARK_UNAVAILABLE');

  function lockHorizontal() {
    frame({ a: true });
    frame({ trigger: true, grip: true });
  }
  function confirm(height) {
    frame();
    frame({ trigger: true, aim: [0, 0, -1], height });
  }
  lockHorizontal();
  confirm(1);
  const { result: box } = await call('scene.create', { type: 'box', position });
  assert.deepEqual(box.position, [1.25, 1.5, -2]);

  frame({ a: true, aim: [0, 1, -1] });
  frame();
  frame({ a: true });
  assert.deepEqual(marker.position.toArray(), [1.25, 1, -2]);
  frame();
  lockHorizontal();
  assert.deepEqual((await call('player.getMarkedPosition')).result.position, [1.25, 1, -2]);
  frame({ a: true });
  assert.deepEqual(marker.position.toArray(), [1.25, 1, -2]);

  frame();
  lockHorizontal();
  confirm(2);
  assert.deepEqual((await call('scene.get', { id: box.id })).result.position, box.position);
  assert.deepEqual((await call('scene.update', { id: box.id, position })).result.position, [1.25, 2.5, -2]);
  assert.deepEqual((await call('scene.clear')).result, { removed: 1 });
  assert.deepEqual((await call('scene.list')).result, []);
  endSession();
  assert.equal(marker.visible, true);
  assert.deepEqual(marker.position.toArray(), [1.25, 2, -2]);
});
