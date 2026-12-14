import { Box3, Matrix4, Triangle, Vector3 } from 'three';
import { penetrates } from './navigation-crossing.js';
import { worldTriangles } from './navigation-geometry.js';

// Index the rendered geometry in local space once, even for animated meshes.
const indices = new WeakMap();
function localIndex(entry) {
  const geometry = entry.mesh.geometry;
  if (!indices.has(geometry)) {
    indices.set(geometry, worldTriangles({ object: entry.data, matrix: new Matrix4(), geometry }));
  }
  return indices.get(geometry);
}

// For level, axis-parallel travel past an axis-aligned box, the swept
// disk meets a single interval. Its ends round off beyond either corner.
// Return 1 for a clear segment and undefined for the general triangle path.
function boxFraction(matrix, { min, max }, a, b, radius, height) {
  const m = matrix.elements;
  if (m[1] || m[2] || m[4] || m[6] || m[8] || m[9] || a.y !== b.y ||
      (a.x !== b.x && a.z !== b.z)) return;
  if (a.y + height - 1e-6 < min.y || a.y + 1e-6 > max.y) return 1;
  const axis = a.x === b.x ? 'z' : 'x';
  const side = axis === 'x' ? 'z' : 'x';
  const gap = Math.max(0, min[side] - a[side], a[side] - max[side]);
  if (gap >= radius) return 1;
  const reach = Math.sqrt(radius * radius - gap * gap);
  const low = min[axis] - reach, high = max[axis] + reach;
  const start = a[axis], end = b[axis];
  if (start > low && start < high) return 0;
  if (start <= low && end > low) return (low - start) / (end - start);
  if (start >= high && end < high) return (high - start) / (end - start);
  return 1;
}

export function sampleBlockers(ids, managed, missing, evaluate) {
  const samples = [];
  for (const id of ids) {
    evaluate(id);
    const entry = managed.get(id);
    const ancestors = [];
    let hidden = false;
    for (let data = missing.get(id) ?? entry?.data; data; ) {
      if ((managed.get(data.id)?.mesh.visible ?? data.visible) === false) hidden = true;
      if (data.parent?.kind !== 'group') break;
      ancestors.push(data.parent.id);
      data = managed.get(data.parent.id)?.data;
    }
    if (hidden) continue;
    const sample = { id, ancestors };
    samples.push(sample);
    if (missing.has(id) || !entry?.mesh.geometry || entry.trackingStatus !== 'current' || !entry.visible) continue;
    const { mesh } = entry;
    mesh.updateWorldMatrix(true, false);
    const matrix = mesh.matrixWorld.clone();
    if (!matrix.determinant() || !matrix.elements.every(Number.isFinite)) continue;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    if (mesh.geometry.boundingBox.isEmpty()) continue;
    sample.bounds = mesh.geometry.boundingBox.clone().applyMatrix4(matrix);
    sample.matrix = matrix;
    sample.entry = entry;
  }
  if (!samples.length) return;

  return (group, { radius, height }, start, end) => {
    const region = new Box3().setFromPoints([start, end]).expandByVector(new Vector3(radius, 0, radius));
    region.max.y += height;
    let hit;
    for (const { id, ancestors, bounds, matrix, entry } of samples) {
      if (ancestors.includes(group)) continue;
      if (!bounds) return { id, fraction: 0, reason: 'blockerUnavailable' };
      if (!bounds.intersectsBox(region)) continue;
      if (entry.data.type === 'box') {
        const fraction = boxFraction(matrix, bounds, start, end, radius, height);
        if (fraction !== undefined) {
          if (fraction < (hit?.fraction ?? 1)) hit = { id, fraction, reason: 'obstruction' };
          continue;
        }
      }
      const index = localIndex(entry), inverse = matrix.clone().invert();
      const center = start.clone();
      center.y += height / 2;
      if (index.contains(center.applyMatrix4(inverse))) return { id, fraction: 0, reason: 'obstruction' };
      const triangles = index.query(region.clone().applyMatrix4(inverse)).map(({ t }) =>
        new Triangle(...[t.a, t.b, t.c].map(p => p.clone().applyMatrix4(matrix))));
      const blocked = to => triangles.some(t => penetrates(t, start, to, radius, 1e-6, height - 1e-6));
      // A swept prefix stays obstructed after first contact, even through a thin wall.
      let low = 0, high = hit?.fraction ?? 1;
      const point = new Vector3();
      if (!blocked(point.lerpVectors(start, end, high))) continue;
      for (let i = 0; i < 24; i++) {
        const mid = (low + high) / 2;
        if (blocked(point.lerpVectors(start, end, mid))) high = mid;
        else low = mid;
      }
      hit = { id, fraction: low, reason: 'obstruction' };
      if (!low) break;
    }
    return hit;
  };
}
