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
    execute: definition => run('action.execute', definition),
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
    assert.equal((await call('action.execute', definition)).error.code, code);
    assert.equal(await read('score'), 100);
  }
  const batch = await run('action.executeBatch', { actions: [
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
  await run('action.executeBatch', { actions: [action('set', 'score', literal(-1)), action('reset', 'score')] });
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
