import { cpus } from 'node:os';
import { createBehaviorRuntime } from '../client/behavior.js';

const source = { type: 'controller', hand: 'right', button: 'trigger', event: 'press' };
const events = [{ ...source, button: 0 }];
const condition = { op: 'gte', left: { state: 'score' }, right: { literal: 0 } };
const add = { type: 'state.add', key: 'score', operand: { literal: 1 } };
const choice = (test, action) => ({ type: 'flow.if', condition: test, then: [action] });
let deep = condition;
for (let i = 0; i < 6; i++) deep = { op: 'not', condition: deep };
const wide = { op: 'all', conditions: [deep, ...Array(53).fill(condition)] };
const nested = choice(wide, choice(condition, choice(condition, choice(condition, add))));
console.log(cpus()[0].model, process.version);
for (const [name, action] of [['plain', add], ['single', choice(condition, add)], ['nested', nested]]) {
  const runtime = createBehaviorRuntime(null, () => null, () => {});
  runtime.sync({
    state: [{ id: 'score', generation: 'score', definition: { initial: 0 } }],
    trigger: Array.from({ length: 32 }, (_, i) => ({ id: String(i), definition: { source, actions: [action] } })),
  }, true);
  const samples = [];
  for (let i = -1000; i < 10000; i++) {
    const start = performance.now();
    if (!runtime.evaluate(events, false)) throw new Error('No trigger fired.');
    if (i >= 0) samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(name, 'median / p95 ms', samples[5000].toFixed(4), samples[9500].toFixed(4));
}
