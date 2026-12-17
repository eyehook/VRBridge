import assert from 'node:assert/strict';
import test from 'node:test';
import { Scene } from 'three';
import { createBehaviorRuntime } from '../client/behavior.js';
import { createRegistry } from '../client/operations.js';

const literal = value => ({ literal: value });
const ref = state => ({ state });
const action = (operation, key, operand) => ({
  type: `state.${operation}`,
  ...(key === undefined ? {} : { key }),
  ...(operand === undefined ? {} : { operand }),
});

function viewer() {
  const registry = createRegistry();
  let time = 0;
  const runtime = createBehaviorRuntime(new Scene(), () => null, () => assert.fail('Unexpected entity action'), () => time);
  runtime.register(registry);
  const call = (operation, params = {}) => registry.dispatch({ requestId: 'state', operation, params });
  async function run(operation, params) {
    const reply = await call(operation, params);
    assert.equal(reply.success, true, JSON.stringify(reply.error));
    return reply.result;
  }
  const definitions = {
    state: Object.entries({ score: 100, bonus: 50, active: false, status: 'Ready', ['__proto__']: 4 })
      .map(([id, initial]) => ({ id, generation: id, definition: { initial } })),
    timer: [{ id: 'startup', definition: { autoStart: true, delay: 0, interval: 1 } }],
    trigger: [{ id: 'count', definition: { source: { type: 'timer', timer: 'startup' },
      actions: [action('add', 'score', ref('bonus')), action('multiply', 'score', literal(2))] } }],
  };
  runtime.sync(definitions, true);
  return {
    runtime, definitions, run, call,
    execute: definition => run('action.execute', { actions: [definition] }),
    read: async key => (await run('state.inspect', { key })).value,
    tick: next => { time = next; runtime.evaluate([], true); },
  };
}

test('state actions run in order on a local viewer, with typed values and live operands', async () => {
  const { run, execute, read, tick, definitions } = viewer();
  assert.deepEqual((await run('state.inspectAll')).entries.map(({ value }) => value), [100, 50, false, 'Ready', 4]);
  tick(0);
  assert.equal(await read('score'), 300);
  await execute(action('set', 'bonus', literal(10)));
  tick(1);
  assert.equal(await read('score'), 620);
  for (const [name, operand, expected] of [
    ['subtract', 20, 600], ['divide', 8, 75], ['modulo', 20, 15], ['min', 12.5, 12.5], ['max', 14, 14],
  ]) {
    await execute(action(name, 'score', literal(operand)));
    assert.equal(await read('score'), expected);
  }
  await execute({ ...action('clamp', 'score'), min: ref('__proto__'), max: literal(12) });
  assert.equal(await read('score'), 12);
  await execute(action('set', 'score', ref('__proto__')));
  await execute({ ...action('clamp', 'score'), min: literal(5), max: ref('bonus') });
  assert.equal(await read('score'), 5);
  await execute(action('toggle', 'active'));
  assert.equal(await read('active'), true);
  await execute(action('and', 'active', literal(false)));
  assert.equal(await read('active'), false);
  await execute(action('or', 'active', literal(true)));
  assert.equal(await read('active'), true);
  await execute(action('append', 'status', literal(' to play')));
  assert.equal(await read('status'), 'Ready to play');
  await execute(action('reset', 'status'));
  assert.equal(await read('status'), 'Ready');
  assert.equal(await read('score'), 5);
  await execute(action('resetAll'));
  assert.equal(await read('score'), 100);
  assert.equal(await read('active'), false);
  assert.equal((await run('timer.inspect', { id: 'startup' })).expirations, 2);
  assert.equal(definitions.state[0].definition.initial, 100);
});

test('invalid state actions preserve values and report the first failing batch action', async () => {
  const { call, run, read, execute, tick } = viewer();
  for (const [definition, code] of [
    [action('set', 'missing', literal(1)), 'OBJECT_NOT_FOUND'],
    [action('set', 'score', ref('missing')), 'OBJECT_NOT_FOUND'],
    [action('set', 'active', literal('true')), 'INVALID_PARAMETERS'],
    [action('add', 'score', ref('status')), 'INVALID_PARAMETERS'],
    [action('toggle', 'score'), 'INVALID_PARAMETERS'],
    [action('divide', 'score', literal(-0)), 'INVALID_PARAMETERS'],
    [action('modulo', 'score', literal(0)), 'INVALID_PARAMETERS'],
    [action('set', 'score', literal(Infinity)), 'INVALID_PARAMETERS'],
    [action('multiply', 'score', literal(Number.MAX_VALUE)), 'INVALID_PARAMETERS'],
    [{ ...action('clamp', 'score'), min: ref('bonus'), max: literal(10) }, 'INVALID_PARAMETERS'],
  ]) {
    const reply = await call('action.execute', { actions: [definition] });
    assert.equal((reply.error ?? reply.result.error).code, code);
    assert.equal(await read('score'), 100);
  }
  const batch = await run('action.execute', { actions: [
    action('add', 'score', literal(1)), action('divide', 'score', literal(0)), action('resetAll'),
  ] });
  assert.equal(batch.completed, 1);
  assert.equal(batch.error.index, 1);
  assert.equal(batch.error.code, 'INVALID_PARAMETERS');
  assert.equal(batch.remaining, 1);
  assert.match(batch.error.message, /divisor must be nonzero/);
  assert.equal(await read('score'), 101);

  await execute(action('set', 'score', literal(Number.MAX_VALUE)));
  tick(0);
  const trigger = await run('trigger.inspect', { id: 'count' });
  assert.equal(trigger.last.error.index, 1);
  assert.match(trigger.last.error.message, /result must be finite/);
  assert.equal(await read('score'), Number.MAX_VALUE);
});

test('reconnection keeps existing live entries, updates reset values, and reload reinitializes', async () => {
  const { runtime, definitions, run, read, execute } = viewer();
  await execute(action('set', 'score', literal(9)));
  const updated = structuredClone(definitions);
  updated.state[0].definition.initial = 5;
  runtime.sync(updated);
  assert.equal(await read('score'), 9);
  await execute(action('reset', 'score'));
  assert.equal(await read('score'), 5);
  await execute(action('set', 'score', literal(9)));
  updated.state[0] = { ...updated.state[0], generation: 'recreated' };
  runtime.sync(updated);
  assert.equal(await read('score'), 5);
  await execute(action('set', 'score', literal(9)));
  runtime.sync(updated, true);
  assert.equal(await read('score'), 5);
  runtime.sync({}, true);
  assert.deepEqual(await run('state.inspectAll'), { source: 'runtime', entries: [] });
});

test('thresholds sample final state values, preserve trigger order, and defer cascades', async () => {
  const { runtime, definitions, run, execute, read, tick } = viewer();
  const threshold = (id, key, value, direction, actions, options = {}) => ({
    id, definition: { source: { type: 'stateThreshold', key, threshold: value, direction }, actions, ...options },
  });
  runtime.sync({ state: definitions.state, trigger: [
    threshold('win', 'score', 0, 'falling', [action('append', 'status', literal(' A')),
      action('set', 'bonus', literal(60))], { once: true }),
    threshold('both', 'score', 0, 'either', [action('append', 'status', literal(' B'))]),
    threshold('cascade', 'bonus', 60, 'rising', [action('append', 'status', literal(' C'))]),
  ] }, true);
  tick(0);
  assert.equal(await read('status'), 'Ready');
  await run('action.execute', { actions: [action('set', 'score', literal(-1)), action('reset', 'score')] });
  tick(1);
  assert.equal(await read('status'), 'Ready');

  await execute(action('set', 'score', literal(0)));
  tick(2);
  assert.equal(await read('status'), 'Ready A B');
  assert.deepEqual((await run('trigger.inspect', { id: 'win' })).last.match,
    { key: 'score', threshold: 0, direction: 'falling', previous: 100, value: 0 });
  tick(3);
  assert.equal(await read('status'), 'Ready A B C');
  await execute(action('set', 'score', literal(-1)));
  tick(4);
  await execute(action('reset', 'score'));
  tick(5);
  assert.equal(await read('status'), 'Ready A B C B');
  assert.equal((await run('trigger.inspect', { id: 'both' })).last.match.direction, 'rising');
  await execute(action('set', 'score', literal(-1)));
  await run('trigger.rearm', { id: 'both' });
  tick(6);
  assert.equal(await read('status'), 'Ready A B C B');
});

const compare = (op, left, right) => ({ op, left, right });
const guard = compare('eq', ref('active'), literal(true));
const branch = (condition, ...steps) => ({ type: 'flow.if', condition, then: steps });

test('guard rejection preserves once and cooldown, and offline branches use live state and independent draws', async () => {
  const { definitions, runtime, run, read, execute, tick } = viewer();
  const random = action('set', 'bonus', { ref: 'random', seed: 0 });
  const choice = branch({ op: 'all', conditions: [guard, { op: 'not', condition: compare('lt', ref('score'), ref('bonus')) }] },
    action('toggle', 'active'), { ...branch(guard, random), else: [action('add', 'score', literal(1))] });
  definitions.trigger[0].definition = { ...definitions.trigger[0].definition, condition: guard, once: true, cooldown: 10, actions: [choice] };
  runtime.sync(definitions, true);
  const inspect = () => run('trigger.inspect', { id: 'count' });
  tick(0);
  const skipped = await inspect();
  assert.equal(skipped.lastCondition.result, false);
  assert.equal(skipped.last, null);
  assert.equal(skipped.consumed, false);
  assert.equal(skipped.cooldownRemaining, 0);
  await execute(action('toggle', 'active'));
  tick(1);
  const fired = await inspect();
  assert.equal(fired.consumed, true);
  assert.equal(fired.lastCondition.result, true);
  assert.deepEqual(fired.last.branches.map(b => b.selected), ['then', 'else']);
  assert.equal(fired.random[0].draws, 0);
  assert.equal(fired.random[0].path, '/then/1/then/0/operand');
  assert.equal(await read('score'), 101);
});

test('conditional batches stop on nested failure and report the full path', async () => {
  const { run, read, execute } = viewer();
  const toggle = action('toggle', 'active');
  assert.equal((await execute(branch(guard, toggle))).branches[0].selected, 'none');
  const check = { op: 'any', conditions: [guard, compare('ne', ref('status'), literal('Ready'))] };
  const result = await run('action.execute', { actions: [toggle, branch(check,
    action('set', 'bonus', literal(0)), branch(guard, action('divide', 'score', ref('bonus'))), toggle), toggle] });
  assert.equal(result.error.path, '/actions/1/then/1/then/0');
  assert.equal(result.completed, 1);
  assert.equal(result.remaining, 1);
  assert.equal(await read('bonus'), 0);
  assert.equal(await read('active'), true);
});

test('flow limits and types apply before any effects, even in skipped branches', async () => {
  const { call, read } = viewer();
  const toggle = action('toggle', 'active');
  let nested = toggle, deep = guard;
  for (let i = 0; i < 5; i++) nested = branch(guard, nested);
  for (let i = 0; i < 8; i++) deep = { op: 'not', condition: deep };
  for (const invalid of [nested, branch(deep, toggle), branch(guard, ...Array(31).fill(toggle)),
    branch({ op: 'any', conditions: Array(64).fill(guard) }, toggle),
    branch(compare('gt', ref('active'), literal(false)), toggle),
    branch(compare('eq', ref('score'), literal('100')), toggle),
    branch(guard, { type: 'unknown' }), branch(guard, branch({ op: 'not', condition: {} }, toggle))]) {
    const reply = await call('action.execute', { actions: [toggle, invalid] });
    assert.equal(reply.error.code, 'INVALID_PARAMETERS');
    assert.equal(await read('active'), false);
  }
});

const dt = { ref: 'deltaTime' };
const update = (id, actions, options = {}) => ({ id, definition: { source: { type: 'update' }, actions, ...options } });

test('updates run once per full frame after timers, in saved order, before threshold sampling', async () => {
  const { runtime, definitions, run, read, tick, call } = viewer();
  const positive = compare('gt', dt, literal(0));
  const scene = { state: definitions.state, timer: [{ id: 'start', definition: { delay: 0.0625, autoStart: true } }],
    trigger: [
      update('first', [branch(positive, action('set', 'bonus', dt))], { condition: guard }),
      update('second', [action('add', 'score', ref('bonus'))], { condition: positive }),
      { id: 'start', definition: { source: { type: 'timer', timer: 'start' }, actions: [action('toggle', 'active')] } },
      { id: 'cross', definition: { source: { type: 'stateThreshold', key: 'score', threshold: 100.05, direction: 'rising' },
        actions: [action('append', 'status', literal('!'))] } },
    ] };
  runtime.sync(scene, true);
  const inspect = () => run('trigger.inspect', { id: 'first' });
  tick(0);
  tick(0);
  assert.equal((await inspect()).update.lastDeltaTime, null);
  runtime.evaluate([], false, undefined, undefined, 0.03);
  tick(0.0625);
  assert.equal(await read('score'), 100.0625);
  assert.equal(await read('status'), 'Ready!');
  assert.equal((await inspect()).last.deltaTime, 0.0625);
  runtime.sync(structuredClone(scene));
  tick(5);
  assert.deepEqual((await inspect()).update, { evaluations: 2, executions: 2, clampedUpdates: 1, lastDeltaTime: 0.1 });
  assert.equal(await read('bonus'), 0.1);
  assert.equal((await call('trigger.invoke', { id: 'first' })).error.code, 'INVALID_PARAMETERS');
  runtime.sync(scene, true);
  tick(10);
  assert.equal(await read('score'), 100);
  assert.equal((await inspect()).update.executions, 0);
});

test('skipped updates discard time and re-enabling establishes a fresh baseline', async () => {
  const { runtime, definitions, run, read, execute, tick } = viewer();
  runtime.sync({ state: definitions.state, trigger: [
    update('u', [{ ...action('clamp', 'score'), min: literal(0), max: dt }], { condition: guard, once: true }),
  ] }, true);
  tick(0);
  tick(1);
  await execute(action('toggle', 'active'));
  tick(1.03125);
  assert.equal(await read('score'), 0.03125);
  assert.equal((await run('trigger.inspect', { id: 'u' })).consumed, true);
  await run('trigger.rearm', { id: 'u' });
  const enable = value => execute({ type: 'trigger.setEnabled', target: 'u', value });
  await enable(false);
  tick(5);
  await enable(true);
  tick(8);
  assert.equal((await run('trigger.inspect', { id: 'u' })).consumed, false);
  tick(8.015625);
  assert.equal(await read('score'), 0.015625);
});

test('timer deltas measure actual expirations, include missed intervals once and restart from start', async () => {
  const { runtime, definitions, call, execute, read, tick } = viewer();
  runtime.sync({ state: definitions.state, timer: [{ id: 'clock', definition: { delay: 0.5, interval: 1, autoStart: true } }],
    trigger: [{ id: 't', definition: { source: { type: 'timer', timer: 'clock' },
      actions: [branch(compare('gte', dt, literal(0)), action('set', 'bonus', dt))] } }] }, true);
  tick(0.5);
  assert.equal(await read('bonus'), 0.5);
  tick(4.75);
  assert.equal(await read('bonus'), 4.25);
  tick(5.5);
  assert.equal(await read('bonus'), 0.75);
  tick(6);
  await execute({ type: 'timer.start', target: 'clock' });
  tick(6.5);
  assert.equal(await read('bonus'), 0.5);
  assert.equal((await call('trigger.invoke', { id: 't' })).error.code, 'INVALID_PARAMETERS');
  assert.equal((await call('action.execute', { actions: [action('set', 'bonus', dt)] })).error.code, 'INVALID_PARAMETERS');
});

test('group stores isolate arithmetic, guards, thresholds, resets and reconnect generations', async () => {
  const { runtime, run, execute, tick, read } = viewer();
  const a = { ref: 'entity', id: 'group-1' }, b = { ...a, id: 'group-2' };
  const hp = owner => ({ key: 'hp', owner });
  const value = async owner => (await run('state.inspect', hp(owner))).value;
  const state = [a, b, null].map((owner, i) => ({ id: 'hp', ...(owner && { owner }),
    generation: String(i), definition: { initial: owner ? 5 : 1 } }));
  const condition = { op: 'eq', left: { state: 'hp', owner: b }, right: literal(5) };
  const trigger = [{ id: 'down', definition: { condition,
    source: { type: 'stateThreshold', ...hp(a), threshold: 0, direction: 'falling' },
    actions: [{ type: 'flow.if', condition, then: [action('add', 'hp', literal(1))] }] } }];
  runtime.sync({ state, trigger }, true);
  await execute({ type: 'state.subtract', ...hp(a), operand: { state: 'hp', owner: b } });
  tick(1);
  assert.equal(await read('hp'), 2);
  assert.deepEqual((await run('trigger.inspect', { id: 'down' })).last.match.owner, a);
  await execute({ type: 'state.clamp', ...hp(a), min: ref('hp'), max: { state: 'hp', owner: b } });
  assert.equal(await value(a), 2);
  await execute({ type: 'state.resetAll', owner: b });
  assert.equal(await value(a), 2);
  assert.equal(await value(b), 5);
  state[0] = { ...state[0], definition: { initial: 8 } };
  runtime.sync(structuredClone({ state, trigger }));
  assert.equal(await value(a), 2);
  await execute({ type: 'state.resetAll', owner: a });
  assert.equal(await value(a), 8);
  assert.equal(await read('hp'), 2);
  await execute({ type: 'state.resetAll' });
  assert.equal(await value(a), 8);
  await execute({ type: 'state.subtract', ...hp(b), operand: literal(2) });
  state[0] = { ...state[0], generation: 'new', definition: { initial: 0 } };
  runtime.sync({ state, trigger });
  tick(2);
  assert.equal(await value(a), 0);
  assert.equal(await value(b), 3);
  assert.deepEqual((await run('state.inspectAll', { owner: b })).entries, [{ ...hp(b), value: 3 }]);
  runtime.sync({ state, trigger }, true);
  assert.equal(await value(b), 5);
});
