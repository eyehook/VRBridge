import assert from 'node:assert/strict';
import test from 'node:test';
import { Matrix4, Scene } from 'three';
import { createBehaviorRuntime } from '../client/behavior.js';
import { createControllerInput } from '../client/controller-input.js';
import { createSpatialTest } from '../client/detection.js';
import { createRegistry } from '../client/operations.js';

test('spatial tests handle oriented boxes, cones and point containment', () => {
  const intersects = createSpatialTest();
  const frame = new Matrix4();
  const target = new Matrix4().makeRotationZ(Math.PI / 4);
  const box = { dimensions: [1, 1, 1] };
  const cone = { type: 'cone', length: 2, halfAngle: 30 };
  target.setPosition(1, 0, -1);
  assert.equal(intersects(cone, frame, target, {}), false);
  assert.equal(intersects(cone, frame, target, box), true);
  target.setPosition(2, 0, -.5);
  assert.equal(intersects(cone, frame, target, box), false);
  target.setPosition(0, 0, .75);
  assert.equal(intersects(cone, frame, target, box), false);
  target.setPosition(1.5, 0, 0);
  assert.equal(intersects({ type: 'sphere', radius: 1 }, frame, target, box), true);
  target.setPosition(3, 0, 0);
  assert.equal(intersects({ type: 'sphere', radius: 1 }, frame, target, box), false);
  target.setPosition(0, 0, -.5);
  assert.equal(intersects(cone, frame, target, {}), true);
});

test('spatial baselines, one-shot rearm and Admin cleanup use browser actions', async () => {
  const registry = createRegistry();
  const frame = new Matrix4();
  const target = new Matrix4();
  let tracked = true;
  const actions = [];
  const runtime = createBehaviorRuntime(new Scene(), anchor =>
    anchor.id === 'volume-anchor' ? frame : tracked ? target : null, action => actions.push(action.value));
  runtime.register(registry);
  const controller = createControllerInput(registry, () => {}, events => runtime.evaluate(events, false));
  const action = value => ({ type: 'entity.setVisible', target: 'lamp', value });
  runtime.sync({
    volume: [{ id: 'v', definition: { anchor: { id: 'volume-anchor' }, shape: { type: 'sphere', radius: 1 } } }],
    trigger: [
      { id: 'enter', definition: { once: true, source: {
        type: 'spatial', event: 'enter', volume: 'v', target: { anchor: { id: 'target' } },
      }, actions: [action(true)] } },
      ...['press', 'release'].map(event => ({ id: event, definition: {
        source: { type: 'controller', event, hand: 'right', button: 'primary' },
        actions: [action(event === 'press')],
      } })),
    ],
  });
  const call = (operation, params) => registry.dispatch({ requestId: 'test', operation, params });
  runtime.evaluate([], true);
  assert.deepEqual(actions, []);
  tracked = false;
  runtime.evaluate([], true);
  tracked = true;
  runtime.evaluate([], true);
  assert.deepEqual(actions, []);
  target.setPosition(2, 0, 0);
  runtime.evaluate([], true);
  target.setPosition(0, 0, 0);
  runtime.evaluate([], true);
  assert.equal((await call('trigger.inspect', { id: 'enter' })).result.consumed, true);
  assert.deepEqual(actions.splice(0), [true]);
  await call('trigger.rearm', { id: 'enter' });
  assert.equal((await call('trigger.inspect', { id: 'enter' })).result.consumed, false);

  const buttons = Array.from({ length: 6 }, () => ({ pressed: false }));
  const right = { handedness: 'right', gamepad: { mapping: 'xr-standard', buttons } };
  const sample = sources => runtime.evaluate(controller.sample(sources).events, true);
  sample([right]);
  buttons[4].pressed = true;
  sample([right]);
  await call('input.setMode', { mode: 'admin' });
  buttons[4].pressed = false;
  sample([right]);
  assert.deepEqual(actions.splice(0), [true, false]);
  await call('input.setMode', { mode: 'default' });
  sample([right]);
  buttons[4].pressed = true;
  sample([right]);
  sample([]);
  assert.deepEqual(actions, [true, false]);
});
