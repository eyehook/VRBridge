// Run with node benchmarks/physics.mjs. Optional argument is a QuestLab checkout.
import { Object3D, Scene, Quaternion, Vector3 } from 'three';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { createPhysics } from '../client/physics.js';

const managed = new Map(), rows = [];
const physics = createPhysics(managed, () => {});
const positions = Array.from({ length: 100 }, (_, i) => [(i % 10) * .25, .3 + Math.floor(i / 10) * .12, 0]);
function add(position, body, size, options = {}) {
  const id = String(rows.length), mesh = new Object3D();
  mesh.position.fromArray(position);
  managed.set(id, { mesh, data: { position } });
  rows.push({ id, definition: { target: id, body, colliders: [{ shape: 'box', size, friction: .8, restitution: .1 }], ...options } });
  return mesh;
}
add([0,-.1,0], 'fixed', [40,.2,40]);
for (const pos of positions) add(pos, 'dynamic', [.2,.1,.05], { mass: 2, ccd: true });
const ignore = () => {};
function measure(name, step) {
  const heap = process.memoryUsage().heapUsed;
  const samples = [];
  for (let i = 0; i < 600; i++) {
    const start = performance.now();
    step(i);
    samples.push(performance.now() - start);
  }
  samples.sort((a,b) => a - b);
  console.log(name, { medianMs: samples[299], p95Ms: samples[569],
    heapDelta: process.memoryUsage().heapUsed - heap });
}
physics.sync(rows);
measure('VRBridge', () => physics.advance(1/60, ignore));
console.log(physics.stats());
const platform = add([0,.2,3], 'kinematic', [3,.2,1]);
add([0,1,3], 'dynamic', [.2,.2,.2]);
add([0,5,4], 'dynamic', [.05,.05,.05], { ccd: true, velocity: [0,-100,0] });
physics.sync(rows);
measure('Platform and projectile', i => {
  platform.position.y = .5 + .3 * Math.sin(i / 30);
  physics.advance(1/60, ignore);
});
console.log(physics.stats());
measure('Remove and restore three bodies', () => {
  physics.sync(rows.slice(0,-3));
  physics.sync(rows);
});
console.log(physics.stats());
physics.sync([]);
if (process.argv[2]) {
  const { createSimulation } = await import(pathToFileURL(resolve(process.argv[2], 'physics/src/simulation.js')));
  const baseline = await createSimulation(new Scene());
  for (const pos of positions) baseline.spawn(new Vector3(...pos), new Quaternion());
  measure('QuestLab', () => baseline.update(1/60));
  console.log(baseline.report());
}
