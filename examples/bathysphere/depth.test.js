import test from 'node:test';
import assert from 'node:assert/strict';
import { bindDepth, depthScale, driftBandHeight, habitatPosition, habitats, initialDepth, maxDepth,
  moteChunks, playerPosition, secondsToBottom, timeline, waterColumn } from './depth.js';

test('the bidirectional dial drives rig position and two instrument and water tracks', async () => {
  const buttons = ['ASCEND', 'DESCEND'].map(name => ({ id: name, definition: { name } }));
  const control = await bindDepth((operation, params) => {
    assert.equal(operation, 'control.create');
    return params;
  }, ['needle', 'water'], buttons);
  assert.deepEqual(control.inputs.map(input => input.rate * secondsToBottom), [-maxDepth, maxDepth]);
  assert.deepEqual(timeline([[100, 1], [200, 2]]).map(frame => frame.value), [1, 1, 2, 2]);
  assert.deepEqual(control.playerPosition.atMax, [0, -300, 0]);
  assert.equal(control.initial, initialDepth);
  assert.deepEqual(control.tracks, ['needle', 'water']);
});

test('stationary water and mote tiles cover the entire rig path', () => {
  const tileHeight = driftBandHeight * 3;
  const y = moteChunks().flat().map(({ position }) => position[1]);
  assert.ok(y.every((height, index) => height === -tileHeight * (index + 1)));
  assert.ok(y.at(-1) + 1.2 - tileHeight / 2 < playerPosition.atMax[1]);
  assert.ok(waterColumn.position[1] - 22 * waterColumn.scale[1] < playerPosition.atMax[1]);
  assert.ok(waterColumn.position[1] + 22 * waterColumn.scale[1] > playerPosition.atMin[1]);
  habitats.forEach(({ depths }, zone) =>
    depths.forEach((depth, index) => assert.deepEqual(habitatPosition(zone, index), [0, 1.2 - depth * depthScale, 0])));
});
