import { createNavigationGeometry, permitsRise } from '../client/navigation-geometry.js';

const entity = (id, position, fields) => ({
  id, position, visible: true, scale: [1, 1, 1], rotation: [0, 0, 0, 1], ...fields,
});
const box = (id, position, width, height, depth, walkable = false) =>
  entity(id, position, { type: 'box', geometry: { width, height, depth }, walkable, collidable: true });
const parent = { kind: 'group', id: 'assembly', orientationInheritance: 'full' };

// API.md stairs, ramp and overlapping decks, followed by independent probes.
export const objects = [
  box('floor', [0, -0.1, -5], 8, 0.2, 12, true),
  box('first', [0, 0.09, -1.15], 2, 0.18, 0.3, true),
  box('second', [0, 0.18, -1.45], 2, 0.36, 0.3, true),
  entity('ramp', [0, 1.86, -4.198076], {
    type: 'plane', rotation: [-0.5, 0, 0, Math.sqrt(0.75)], geometry: { width: 2, height: 6 },
    walkable: true, collidable: true,
  }),
  box('bridge', [0, 3.26, -8.796152], 4, 0.2, 4, true),
  box('left', [9.2, 1, 0], 1, 2, 0.1),
  box('right', [10.8, 1, 0], 1, 2, 0.1),
  box('beam', [15, 1.15, 0], 2, 0.1, 0.1),
  box('wall', [20, 1, 0.037], 2, 2, 0.002),
  box('ledge', [25, 0.15, 0], 2, 0.3, 2, true),
  entity('assembly', [30, 1, 0], { type: 'group', label: 'Assembly', scale: 2, pivot: [1, 0, 0] }),
  entity('tilt', [1, 0, 0], {
    parent, type: 'mesh', meshId: 'triangle', walkable: true,
    rotation: [-0.5, 0, 0, Math.sqrt(0.75)],
  }),
];
const meshes = new Map([['triangle', {
  positions: new Float32Array([-1, 0, 0, 1, 0, 0, 0, 2, 0]), indices: new Uint32Array([0, 1, 2]),
}]]);
const small = { radius: 0.2, height: 1.2, maxStep: 0.2, maxDrop: 0.35 };
const wide = { ...small, radius: 0.35 };
export const sample = snapshot => createNavigationGeometry(snapshot, { meshes });

export function verify(snapshot) {
  const geometry = sample(snapshot);
  const { heights, horizontalBlocker } = geometry;
  function check(name, actual, expected) {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      throw new Error(name + ': ' + JSON.stringify(actual) + ' expected ' + JSON.stringify(expected));
    }
  }
  const rounded = values => values.map(y => Math.round(y * 1e5) / 1e5);
  check('hidden floor', heights(40, 0), [0]);
  check('decks', rounded(heights(0, -8)), [0, 3.36]);
  check('stairs', rounded([-1.15, -1.45, -4.198076].map(z => heights(0, z).at(-1))), [0.18, 0.36, 1.86]);
  check('slope', heights(0, -4.198076, 29), [0]);
  check('tilted mesh', rounded(heights(30, -Math.sqrt(0.75))), [0, 1.5]);
  const hidden = Array.from(snapshot.objects.values(), o => o.id === 'assembly' ? { ...o, visible: false } : o);
  check('ancestor', sample({ objects: hidden }).heights(30, -Math.sqrt(0.75)), [0]);
  const crossing = (x, profile) => horizontalBlocker([x, 0, -0.5], [x, 0, 0.5], profile);
  check('doorway', [crossing(10, small), crossing(10, wide)], [null, 'left']);
  check('beam', [crossing(15, small), crossing(15, { ...small, height: 1 })], ['beam', null]);
  check('wall', crossing(20, small), 'wall');
  check('below deck', horizontalBlocker([0, 0, -8], [0, 0, -9], small), null);
  const rise = heights(25, 0).at(-1) - heights(25, 2).at(-1);
  check('ledge', [permitsRise(rise, small), permitsRise(-rise, small)], [false, true]);
  const terrainAsset = { id: 'seam', manifest: {
    columns: 3, rows: 2, spacingMeters: 1, elevationScaleMeters: 0.5, elevationOffsetMeters: 1,
  } };
  const field = createNavigationGeometry({
    objects: [], terrainAsset, terrain: { terrainId: 'seam', origin: [1, 2, 3] },
  }, { terrainBytes: new Uint16Array([0, 2, 0, 4, 10, 6]) });
  check('terrain triangles and seam', [0.25, 0.75, 1, 1.25].map(x =>
    field.heights(1 + x, 3.5)), [[4.25], [5.25], [6], [5.75]]);
  check('outside terrain', field.heights(0, 0), []);
}
