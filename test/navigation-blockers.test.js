import test from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, Mesh, Vector3 } from 'three';
import { sampleBlockers } from '../client/navigation-blockers.js';

test('box interval and triangle sweeps agree across both axes, rounded corners and nonuniform scale', () => {
  const mesh = new Mesh(new BoxGeometry(1, 2, 1));
  mesh.scale.set(2, 1, 0.5);
  mesh.position.set(1, 1, -1);
  const entry = { mesh, data: { id: 'door', type: 'box', geometry: { width: 1, height: 2, depth: 1 } },
    visible: true, trackingStatus: 'current' };
  const sweep = sampleBlockers(['door'], new Map([['door', entry]]), new Map(), () => {});
  const profile = { radius: 0.5, height: 1.2 };
  for (const [from, to, expected] of [
    [[-1,0,-1],[3,0,-1],0.125],
    [[3,0,-1],[-1,0,-1],0.125],
    [[-1,0,-0.45],[3,0,-0.45],0.15],
    [[1,0,-3],[1,0,1],0.3125],
    [[1,0,1],[1,0,-3],0.3125],
    [[1,0,-1],[1,0,-1],0],
    [[-1,0,-0.25],[3,0,-0.25],1],
    [[-1,2,-1],[3,2,-1],1],
    [[-0.5,0,-1],[-1,0,-1],1],
    [[-0.5,0,-1],[0,0,-1],0],
  ]) {
    for (const type of ['box', 'mesh']) {
      entry.data.type = type;
      const hit = sweep('agent', profile, new Vector3(...from), new Vector3(...to));
      assert.ok(Math.abs((hit?.fraction ?? 1) - expected) < 1e-6, JSON.stringify({ type, from, to, hit }));
    }
  }
});
