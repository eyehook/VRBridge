import assert from 'node:assert/strict';
import { cpus } from 'node:os';
import { createBehaviorRuntime } from '../client/behavior.js';
import { createRegistry } from '../client/operations.js';

const operand = { ref: 'deltaTime' };
const add = { type: 'state.add', key: 'seconds', operand };
const condition = { op: 'gt', left: operand, right: { literal: 0 } };
const branch = action => ({ type: 'flow.if', condition, then: [action] });
console.log(cpus()[0].model, process.version);
for (const [name, count, enabled, action] of [
  ['disabled', 64, false, add], ['single', 1, true, add], ['active', 64, true, add],
  ['nested', 64, true, branch(branch(branch(branch(add))))], ['full', 256, true, add],
]) {
  let time = 0;
  const runtime = createBehaviorRuntime(null, () => null, () => {}, () => time);
  runtime.sync({
    state: [{ id: 'seconds', generation: 'seconds', definition: { initial: 0 } }],
    trigger: Array.from({ length: count }, (_, i) => ({ id: String(i),
      definition: { enabled, source: { type: 'update' }, actions: [action] } })),
  }, true);
  const samples = [];
  for (let i = 0; i < 11000; i++) {
    time = i / 90;
    const start = performance.now();
    runtime.evaluate([], true);
    if (i >= 1000) samples.push(performance.now() - start);
  }
  const registry = createRegistry();
  runtime.register(registry);
  const { result } = await registry.dispatch({ requestId: 'bench', operation: 'state.inspect', params: { key: 'seconds' } });
  assert.ok(Math.abs(result.value - (enabled ? time * count : 0)) < 0.00001);
  samples.sort((a, b) => a - b);
  console.log(name, 'median / p95 ms', samples[5000].toFixed(4), samples[9500].toFixed(4));
}
