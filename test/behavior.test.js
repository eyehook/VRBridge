import assert from 'node:assert/strict';
import test from 'node:test';
import { Matrix4, Scene } from 'three';
import { createBehaviorRuntime } from '../client/behavior.js';
import { createControllerInput } from '../client/controller-input.js';
import { createSpatialTest } from '../client/detection.js';
import { createRegistry } from '../client/operations.js';

test('timers fire in order, skip missed repeats, and clean up temporary one-shots', async () => {
  const registry = createRegistry();
  let time = 0;
  const events = [];
  const runtime = createBehaviorRuntime(new Scene(), () => null, ({ target }) => events.push(target), () => time);
  runtime.register(registry);
  const action = (type, target, fields) => ({ type, target, ...fields });
  const event = target => action('entity.setVisible', target, { value: true });
  const trigger = (id, timer, actions, scope) => ({ id, definition: { source: { type: 'timer', timer, scope }, actions } });
  const definitions = {
    timer: [
      { id: 'saved', definition: { delay: 2, autoStart: true } },
      { id: 'repeat', definition: { delay: 2, interval: 1, autoStart: true } },
    ],
    trigger: [
      trigger('repeat', 'repeat', [event('repeat')]),
      trigger('first', 'saved', [event('first'), action('timer.create', 'flash', { delay: 0 })]),
      trigger('second', 'saved', [event('second')]),
      trigger('flash', 'flash', [event('flash')], 'temporary'),
      trigger('pulse', 'pulse', [event('pulse')], 'temporary'),
    ],
  };
  runtime.sync(definitions);
  const call = (operation, params) => registry.dispatch({ requestId: 'test', operation, params });
  async function run(operation, params) {
    const reply = await call(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const execute = (type, target, fields) => run('action.execute', action(type, target, fields));
  const inspect = (id, scope = 'saved') => run('timer.inspect', { id, scope });
  const tick = next => {
    time = next;
    runtime.evaluate([], true);
  };

  tick(1);
  runtime.sync(structuredClone(definitions));
  assert.equal((await inspect('saved')).remaining, 1);
  tick(2);
  assert.deepEqual(events, ['first', 'second', 'repeat']);
  assert.equal((await inspect('saved')).running, false);
  assert.equal((await inspect('flash', 'temporary')).running, true);
  tick(2);
  assert.equal(events.at(-1), 'flash');
  assert.equal((await call('timer.inspect', { id: 'flash', scope: 'temporary' })).error.code, 'OBJECT_NOT_FOUND');
  tick(8.25);
  assert.equal((await inspect('repeat')).expirations, 2);
  assert.equal((await inspect('repeat')).remaining, .75);

  await execute('timer.stop', 'repeat');
  await execute('timer.start', 'saved');
  await execute('timer.create', 'pulse', { delay: 1, interval: 1 });
  assert.equal((await call('action.execute', action('timer.create', 'pulse', { delay: 0 }))).error.code, 'INVALID_PARAMETERS');
  tick(9.25);
  assert.equal(events.at(-1), 'pulse');
  await execute('timer.stop', 'pulse', { scope: 'temporary' });
  assert.equal((await inspect('pulse', 'temporary')).remaining, null);
  await execute('timer.start', 'pulse', { scope: 'temporary' });
  tick(10.25);
  assert.deepEqual(events.slice(-3), ['first', 'second', 'pulse']);
  assert.equal((await inspect('pulse', 'temporary')).expirations, 2);
  await execute('timer.delete', 'pulse');
  assert.equal((await call('timer.inspect', { id: 'pulse', scope: 'temporary' })).error.code, 'OBJECT_NOT_FOUND');
  assert.equal((await call('action.execute', action('timer.delete', 'saved'))).error.code, 'OBJECT_NOT_FOUND');
  runtime.sync(definitions, true);
  assert.equal((await inspect('saved')).expirations, 0);
  assert.equal((await call('timer.inspect', { id: 'flash', scope: 'temporary' })).error.code, 'OBJECT_NOT_FOUND');
});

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

test('indexed spatial targets report ordered matches and exits outside the query in 3D', async () => {
  const frames = new Map([['origin', new Matrix4()]]);
  const targets = Array.from({ length: 32 }, (_, index) => {
    const id = `target-${index}`;
    // X and Z coincide with the volume. Separation is entirely along Y.
    frames.set(id, new Matrix4().makeTranslation(0, 10 + index, 0));
    return { anchor: { kind: 'entity', id }, dimensions: [0.4, 0.4, 0.4],
      ...(index === 30 ? { offset: [0.4, 0, 0] } : {}) };
  });
  const calls = [];
  const runtime = createBehaviorRuntime(new Scene(), anchor => frames.get(anchor.id),
    action => calls.push([action.target, action.value]));
  const registry = createRegistry();
  runtime.register(registry);
  runtime.sync({
    volume: [{ id: 'v', definition: { anchor: { id: 'origin' }, shape: { type: 'sphere', radius: 1 } } }],
    trigger: ['enter', 'exit'].map(event => ({ id: event, definition: {
      source: { type: 'spatial', event, volume: 'v', targets },
      actions: [{ type: 'entity.setVisible', target: { ref: 'matchedTarget' }, value: event === 'exit' }],
    } })),
  });
  const inspect = id => registry.dispatch({ requestId: 'test', operation: 'trigger.inspect', params: { id } });
  const tick = () => runtime.evaluate([], true);

  tick();
  assert.deepEqual(calls, []);
  frames.get('target-30').makeRotationZ(Math.PI / 2).scale({ x: 2, y: 1, z: 1 }).setPosition(0, -1.4, 0);
  frames.get('target-2').setPosition(0, -0.4, 0);
  tick();
  assert.deepEqual(calls.splice(0), [['target-2', false], ['target-30', false]]);
  assert.deepEqual((await inspect('enter')).result.last.match, { index: 30, anchor: targets[30].anchor, event: 'enter' });
  frames.delete('target-30');
  frames.get('target-2').setPosition(0, 20, 0);
  tick();
  assert.deepEqual(calls.splice(0), [['target-2', true]]);
  assert.equal((await inspect('exit')).result.overlap, false);
  frames.set('target-30', new Matrix4());
  tick();
  assert.deepEqual(calls, []);
  assert.equal((await inspect('enter')).result.overlap, true);
  const reply = await registry.dispatch({ requestId: 'test', operation: 'trigger.invoke', params: { id: 'enter' } });
  assert.equal(reply.error.code, 'INVALID_PARAMETERS');
});
