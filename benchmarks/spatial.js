// Run with node benchmarks/spatial.js. Measures CPU resolver work only.
import { BoxGeometry, Matrix4, Mesh, PlaneGeometry } from 'three';
import { createSpatialTest } from '../client/detection.js';
import { createSpatialQueries } from '../client/spatial-query.js';
import { createSurfaces } from '../client/surfaces.js';
import { createHeightfield } from '../client/heightfield.js';

function measure(name, run) {
  for (let i = 0; i < 300; i++) run(i);
  const samples = [];
  let last;
  for (let i = 0; i < 1000; i++) {
    const start = performance.now();
    last = run(i);
    samples.push(performance.now() - start);
  }
  samples.sort((a, b) => a - b);
  console.log(name, samples[500].toFixed(4), samples[950].toFixed(4), last.tested ?? last.candidates ?? last.y);
}

console.log('workload median_ms p95_ms tested/candidates/footY');
const field = createHeightfield({ columns: 64, rows: 64, spacingMeters: 1,
  elevationOffsetMeters: 0, elevationScaleMeters: 1 }, [0, 0, 0], new ArrayBuffer(8192));
for (const workload of ['terrain', 'row', 'dense', 'building']) {
  const surfaces = createSurfaces({ active: true, ...field });
  const count = workload === 'terrain' ? 0 : workload === 'dense' ? 1 : 94;
  for (let i = 0; i < count; i++) {
    const building = workload === 'building';
    const geometry = workload === 'dense' ? new PlaneGeometry(4, 4, 64, 64)
      : building ? new BoxGeometry(2, 0.2, 3) : new BoxGeometry(2, 2, 0.1);
    const mesh = new Mesh(geometry);
    if (building) mesh.position.set(i % 10, Math.floor(i / 32) * 3.4, -Math.floor(i / 10));
    else {
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(i * 3, 0.1, 0);
    }
    surfaces.set({ id: String(i), walkable: true, collidable: !building }, mesh);
  }
  measure(workload, () => surfaces.walk(0, 0, 0, 0.02, 0, 1.7));
  const y = surfaces.walk(0, 0, 0, 0.02, 0, 1.7).y;
  measure(workload + '-inspect', () => surfaces.inspect(0.02, y, 0, y));
}

const shape = { type: 'sphere', radius: 0.5 };
for (const size of [256, 1024]) {
  const queries = createSpatialQueries(anchor => anchor.frame, createSpatialTest());
  const rows = Array.from({ length: size }, (_, i) => [i, { definition: {
    anchor: { frame: new Matrix4().makeTranslation(i, 0, 0) }, shape, querySets: ['all'],
  } }]);
  queries.sync(rows);
  for (const moving of [false, true]) measure('query-' + size + (moving ? '-moving' : '-static'), i => {
    if (moving) for (const [, row] of rows) row.definition.anchor.frame.elements[13] = i % 2 * 0.1;
    return queries.query({ set: 'all', position: [0, 0, 0], shape });
  });
  measure('cast-' + size, () => queries.cast({ set: 'all', from: [-1, 0, 0], to: [8, 0, 0] }));
}
