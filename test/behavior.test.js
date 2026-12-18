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
  const execute = (type, target, fields) => run('action.execute', { actions: [action(type, target, fields)] });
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
  assert.equal((await call('action.execute', { actions: [action('timer.create', 'pulse', { delay: 0 })] })).result.error.code, 'INVALID_PARAMETERS');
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
  assert.equal((await call('action.execute', { actions: [action('timer.delete', 'saved')] })).result.error.code, 'OBJECT_NOT_FOUND');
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
        type: 'spatial', event: 'enter', volume: 'v', targets: [{ anchor: { id: 'target' } }],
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
    return { anchor: { ref: 'entity', id }, dimensions: [0.4, 0.4, 0.4],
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

test('random expressions keep independent saved streams and restart for manual actions', async () => {
  const registry = createRegistry();
  const runtime = createBehaviorRuntime(new Scene(), () => null, () => {});
  runtime.register(registry);
  const key = 'roll';
  const state = [{ id: key, generation: 'roll-generation', definition: { initial: 0 } }];
  const sample = { type: 'state.set', key, operand: { ref: 'random', seed: 0 } };
  const trigger = (id, actions) => ({ id, definition: { source: { type: 'manual' }, actions } });
  const definitions = { state, trigger: [
    trigger('a', [sample, { type: 'timer.create', target: 'random-timer', delay: { ref: 'random' } }]),
    trigger('b', [sample]),
  ] };
  runtime.sync(definitions);
  const call = (operation, params) => registry.dispatch({ requestId: 'random', operation, params });
  async function run(operation, params) {
    const response = await call(operation, params);
    assert.equal(response.success, true, JSON.stringify(response.error));
    return response.result;
  }
  const invoke = id => run('trigger.invoke', { id });
  const inspect = id => run('trigger.inspect', { id });
  const read = async () => (await run('state.inspect', { key })).value;
  const first = 0.26642920868471265;
  const second = 0.0003297457005828619;
  const unsampled = (await inspect('a')).random;
  assert.deepEqual(unsampled[0], { index: 0, path: '/operand', seed: 0, draws: 0, last: null });
  assert.ok(Number.isInteger(unsampled[1].seed));
  await invoke('a');
  assert.equal(await read(), first);
  runtime.sync(structuredClone(definitions));
  await invoke('a');
  assert.equal(await read(), second);
  assert.equal((await inspect('a')).random[1].seed, unsampled[1].seed);
  assert.equal((await inspect('a')).random[1].draws, 2);
  await invoke('b');
  assert.equal(await read(), first);
  await run('trigger.rearm', { id: 'a' });
  assert.equal((await inspect('a')).random[0].draws, 2);

  const invalid = { ...sample, operand: { ref: 'random', range: [10, 2] } };
  const rejected = await call('action.execute', { actions: [
    { ...sample, operand: { literal: 9 } }, invalid,
  ] });
  assert.equal(rejected.error.code, 'INVALID_PARAMETERS');
  assert.equal(await read(), first);

  for (let i = 0; i < 2; i++) {
    const result = await run('action.execute', { actions: [sample] });
    assert.equal(result.random[0].last, first);
  }
  runtime.sync(definitions, true);
  await invoke('a');
  assert.equal(await read(), first);
});

test('spatial queries test actual shapes and report unavailable anchors', async () => {
  const registry = createRegistry();
  const wall = new Matrix4().makeRotationZ(Math.PI / 4);
  const runtime = createBehaviorRuntime(new Scene(), ({ id }) => id === 'wall' ? wall : null, () => {});
  runtime.register(registry);
  const wallAnchor = { ref: 'entity', id: 'wall' };
  const headset = { ref: 'headset' };
  runtime.sync({ volume: [
    { id: 'wall-volume', definition: {
      anchor: wallAnchor, shape: { type: 'box', dimensions: [4, 0.2, 1] }, querySets: ['solid'],
    } },
    { id: 'tracked-volume', definition: {
      anchor: headset, shape: { type: 'sphere', radius: 1 }, querySets: ['solid'],
    } },
  ] });
  async function query(position) {
    const reply = await registry.dispatch({ requestId: 'shapes', operation: 'spatial.query',
      params: { set: 'solid', position, shape: { type: 'sphere', radius: 0.2 } } });
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const miss = await query([1, -1, 0]);
  assert.equal(miss.tested, 1);
  assert.deepEqual(miss.matches, []);
  assert.deepEqual(miss.unavailable, [{ id: 'tracked-volume', anchor: headset }]);
  assert.deepEqual((await query([1, 1, 0])).matches, [{ id: 'wall-volume', anchor: wallAnchor }]);
});

test('saved and temporary timers with identical names remain independent across sync and reload', async () => {
  const runtime = createBehaviorRuntime(new Scene(), () => null, () => {}, () => 5);
  const registry = createRegistry();
  runtime.register(registry);
  const rows = { timer: [{ id: 'shared', definition: { delay: 10, autoStart: true } }] };
  runtime.sync(rows);
  const call = (operation, params) => registry.dispatch({ requestId: 'timer', operation, params });
  const act = (type, scope, fields) => call('action.execute', { actions: [{ type, target: 'shared', scope, ...fields }] });
  const inspect = scope => call('timer.inspect', { id: 'shared', scope });
  assert.equal((await act('timer.create', 'temporary', { delay: 2 })).success, true);
  await act('timer.stop', 'saved');
  runtime.sync(rows);
  assert.equal((await inspect('temporary')).result.remaining, 2);
  assert.equal((await inspect('saved')).result.running, false);
  await act('timer.stop', 'temporary');
  await act('timer.start', 'saved');
  assert.equal((await inspect('saved')).result.remaining, 10);
  assert.equal((await inspect('temporary')).result.running, false);
  assert.equal((await act('timer.delete', 'saved')).error.code, 'INVALID_PARAMETERS');
  await act('timer.delete', 'temporary');
  assert.equal((await inspect('temporary')).error.code, 'OBJECT_NOT_FOUND');
  await act('timer.create', 'temporary', { delay: 2 });
  runtime.sync(rows, true);
  assert.equal((await inspect('temporary')).error.code, 'OBJECT_NOT_FOUND');
  assert.equal((await inspect('saved')).result.remaining, 10);
});

test('segment casts share bounds, respect exclusions and handle missing and scaled anchors', async () => {
  const frames = new Map([['a', new Matrix4().makeScale(2, 1, 1)], ['b', new Matrix4()], ['self', new Matrix4().makeTranslation(-4,0,0)]]);
  const runtime = createBehaviorRuntime(new Scene(), anchor => frames.get(anchor.id), () => {});
  const registry = createRegistry();
  runtime.register(registry);
  const volume = (id, shape) => ({ id, definition: { anchor: { ref: 'entity', id }, shape, querySets: ['walls'] } });
  const sphere = { type: 'sphere', radius: 1 };
  runtime.sync({ volume: [volume('a', sphere), volume('b', { type: 'box', dimensions: [4,1,1] }),
    volume('self', sphere), volume('missing', sphere)] });
  async function cast(exclude, to = [4,0,0]) {
    const reply = await registry.dispatch({ operation: 'spatial.cast', params: { set: 'walls', from: [-4,0,0], to, exclude } });
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const interior = (await cast([])).hit;
  assert.equal(interior.distance, 0);
  assert.equal(interior.normal, undefined);
  const result = await cast(['self']);
  assert.equal(result.hit.id, 'a');
  assert.equal(result.hit.distance, 2);
  assert.deepEqual(result.hit.normal, [-1, 0, 0]);
  assert.deepEqual(result.unavailable.map(r => r.id), ['missing']);
  assert.equal((await cast(['self','a'], [-2,0,0])).hit.id, 'b');
  assert.equal((await cast(['self'], [-3,0,0])).hit, null);
  assert.equal((await cast(['self'])).boundsUpdated, 0);
  frames.get('a').setPosition(8,0,0);
  assert.equal((await cast(['self'])).hit.id, 'b');
});

test('casts sample outward box and ellipsoid normals in world space', async () => {
  const frame = new Matrix4().makeRotationZ(Math.PI / 2).scale({ x: 2, y: 1, z: 1 });
  const runtime = createBehaviorRuntime(new Scene(), () => frame, () => {});
  const registry = createRegistry();
  runtime.register(registry);
  const cast = async (shape, from, to) => {
    runtime.sync({ volume: [{ id: 'surface', definition: { anchor: { ref: 'entity', id: 'surface' }, shape, querySets: ['test'] } }] });
    const result = await registry.dispatch({ operation: 'spatial.cast', params: { set: 'test', from, to } });
    assert.equal(result.success, true, JSON.stringify(result.error));
    return result.result.hit.normal;
  };
  const close = (actual, expected) => actual.forEach((value, i) => assert.ok(Math.abs(value - expected[i]) < 1e-10));
  close(await cast({ type: 'box', dimensions: [2, 2, 2] }, [0, 3, 0], [0, 0, 0]), [0, 1, 0]);
  const diagonal = Math.SQRT1_2;
  const normalLength = Math.hypot(diagonal, diagonal / 2);
  close(await cast({ type: 'sphere', radius: 1 }, [-2 * diagonal, 4 * diagonal, 0], [0, 0, 0]),
    [-diagonal / normalLength, diagonal / 2 / normalLength, 0]);
});

test('sight ignores endpoint volumes and rebaselines after tracking loss', () => {
  const anchor = id => ({ ref: 'entity', id });
  const frames = new Map([['eye', new Matrix4()], ['goal', new Matrix4().makeTranslation(5,0,0)]]);
  const events = [];
  const runtime = createBehaviorRuntime(new Scene(), a => frames.get(a.id), a => events.push(a.target));
  runtime.sync({
    volume: ['eye', 'goal', 'door'].map(id => ({ id, definition: {
      anchor: anchor(id), shape: { type: 'sphere', radius: 1 }, querySets: ['walls'],
    } })),
    trigger: ['clear', 'blocked'].map(event => ({ id: event, definition: {
      source: { type: 'lineOfSight', from: anchor('eye'), to: anchor('goal'), set: 'walls', event },
      actions: [{ type: 'entity.setVisible', target: event, value: true }],
    } })),
  });
  const tick = () => runtime.evaluate([], true);
  tick();
  frames.set('door', new Matrix4().makeTranslation(2,0,0));
  tick();
  frames.get('door').setPosition(2,3,0);
  tick();
  frames.delete('door');
  tick();
  frames.set('door', new Matrix4().makeTranslation(2,0,0));
  tick();
  assert.deepEqual(events, ['clear']);
  frames.get('door').setPosition(2,3,0);
  tick();
  frames.get('door').setPosition(2,0,0);
  tick();
  assert.deepEqual(events, ['clear','clear','blocked']);
});

test('Admin and session reset evaluate release casts once using available endpoints', async () => {
  const registry = createRegistry();
  const anchor = id => ({ ref: 'entity', id });
  const frames = new Map([['start', new Matrix4()], ['end', new Matrix4().makeTranslation(4, 0, 0)],
    ['panel', new Matrix4().makeTranslation(2, 0, 0)]]);
  const actions = [];
  const runtime = createBehaviorRuntime(new Scene(), a => frames.get(a.id), a => actions.push(a.target));
  runtime.register(registry);
  const controller = createControllerInput(registry, () => {}, events => runtime.evaluate(events, false));
  runtime.sync({
    volume: [{ id: 'v', definition: { anchor: anchor('panel'), shape: { type: 'sphere', radius: 0.5 }, querySets: ['panels'] } }],
    trigger: [{ id: 'release', definition: {
      source: { type: 'controller', event: 'release', hand: 'right', button: 'primary',
        cast: { from: anchor('start'), to: anchor('end'), set: 'panels', volume: 'v' } },
      actions: [{ type: 'entity.setVisible', target: 'lamp', value: false }],
    } }],
  });
  const buttons = Array.from({ length: 6 }, () => ({ pressed: false }));
  const right = { handedness: 'right', gamepad: { mapping: 'xr-standard', buttons } };
  const hold = () => {
    for (const pressed of [false, true]) {
      buttons[4].pressed = pressed;
      runtime.evaluate(controller.sample([right]).events, true);
    }
  };
  const inspect = async () => (await registry.dispatch({ operation: 'trigger.inspect', params: { id: 'release' } })).result;
  hold();
  await registry.dispatch({ operation: 'input.setMode', params: { mode: 'admin' } });
  assert.deepEqual(actions, ['lamp']);
  assert.equal((await inspect()).last.match.id, 'v');
  controller.reset();
  hold();
  controller.reset();
  controller.reset();
  assert.deepEqual(actions, ['lamp', 'lamp']);
  hold();
  frames.delete('end');
  controller.reset();
  assert.equal((await inspect()).lastCast, null);
  assert.deepEqual(actions, ['lamp', 'lamp']);
});

test('volume enablement gates overlap, casts, queries and sight with a fresh overlap baseline', async () => {
  const registry = createRegistry();
  const frame = x => new Matrix4().makeTranslation(x, 0, 0);
  const anchor = id => ({ ref: 'entity', id });
  const frames = new Map([['body', frame(0)], ['point', frame(0)], ['from', frame(-2)], ['to', frame(2)]]);
  const events = [];
  const runtime = createBehaviorRuntime(new Scene(), ({ id }) => frames.get(id), ({ target }) => events.push(target));
  runtime.register(registry);
  const shape = { type: 'sphere', radius: 0.5 };
  const segment = { set: 'bodies', from: anchor('from'), to: anchor('to') };
  const actions = target => [{ type: 'entity.setVisible', target, value: true }];
  runtime.sync({
    volume: [{ id: 'body-volume', definition: { anchor: anchor('body'), shape, querySets: ['bodies'], enabled: false } }],
    trigger: [
      { id: 'exit', definition: { source: { type: 'spatial', event: 'exit', volume: 'body-volume',
        targets: [{ anchor: anchor('point') }] }, actions: actions('exit') } },
      { id: 'blocked', definition: { source: { ...segment, type: 'lineOfSight', event: 'blocked' }, actions: actions('blocked') } },
      { id: 'clear', definition: { source: { ...segment, type: 'lineOfSight', event: 'clear' }, actions: actions('clear') } },
    ],
  });
  const live = async (operation, params) => {
    const reply = await registry.dispatch({ requestId: 'volume', operation, params });
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  };
  const enable = value => live('action.execute', { actions: [{ type: 'volume.' + value, target: 'body-volume' }] });
  const query = () => live('spatial.query', { shape, position: [0, 0, 0], set: 'bodies' });
  const cast = () => live('spatial.cast', segment);
  const tick = () => runtime.evaluate([], true);
  tick();
  assert.equal((await query()).members, 0);
  assert.equal((await cast()).hit, null);
  await enable('enable');
  tick();
  assert.deepEqual(events, ['blocked']);
  assert.equal((await query()).matches[0].id, 'body-volume');
  assert.equal((await cast()).hit.id, 'body-volume');
  assert.equal((await live('trigger.inspect', { id: 'exit' })).overlap, true);

  await enable('disable');
  const body = frames.get('body');
  frames.delete('body');
  tick();
  assert.deepEqual(events, ['blocked', 'clear']);
  assert.deepEqual((await cast()).unavailable, []);
  assert.equal((await live('trigger.inspect', { id: 'exit' })).overlap, null);
  frames.set('point', frame(2));
  frames.set('body', body);
  await enable('enable');
  tick();
  assert.deepEqual(events, ['blocked', 'clear', 'blocked']);
  frames.set('point', frame(0));
  tick();
  frames.set('point', frame(2));
  tick();
  assert.deepEqual(events, ['blocked', 'clear', 'blocked', 'exit']);
});
