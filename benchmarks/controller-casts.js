// CPU cost of one controller event with five filters sharing nine query members.
import assert from 'node:assert/strict';
import { Matrix4, Scene } from 'three';
import { createBehaviorRuntime } from '../client/behavior.js';

const anchor = id => ({ kind: 'entity', id });
const frames = new Map([['start', new Matrix4()], ['end', new Matrix4().makeTranslation(10, 0, 0)]]);
let hits = 0;
let samples = 0;
const runtime = createBehaviorRuntime(new Scene(), ({ id }) => {
  if (id === 'start') samples++;
  return frames.get(id);
}, () => hits++);
const volume = Array.from({ length: 9 }, (_, i) => {
  const id = 'panel-' + i;
  frames.set(id, new Matrix4().makeTranslation(i + 1, 0, 0));
  return { id, definition: { anchor: anchor(id), shape: { type: 'sphere', radius: 0.25 }, querySets: ['panels'] } };
});
runtime.sync({
  volume,
  trigger: volume.slice(0, 5).map(({ id }) => ({ id: 'filter-' + id, definition: {
    source: { type: 'controller', event: 'release', hand: 'right', button: 'primary',
      cast: { from: anchor('start'), to: anchor('end'), set: 'panels', volume: id } },
    actions: [{ type: 'entity.setVisible', target: id, value: false }],
  } })),
});
const events = [{ hand: 'right', event: 'release', button: 4 }];
const times = [];
for (let i = 0; i < 1300; i++) {
  for (let j = 0; j < 5; j++) frames.get(volume[j].id).elements[13] = (i % 2) * 0.1;
  const start = performance.now();
  runtime.evaluate(events, false);
  if (i >= 300) times.push(performance.now() - start);
}
assert.equal(samples, 1300);
assert.equal(hits, 1300);
times.sort((a, b) => a - b);
console.log('Controller release CPU (ms)', { median: times[500], p95: times[950] });
