import { Box3, Vector3 } from 'three';
import { permitsRise } from './navigation-geometry.js';
import { checkLimit } from './navigation-format.js';

const eps = 1e-6;
const lerp = (a, b, t) => a + (b - a) * t;
const up = new Vector3(0, 1, 0);

// In the moving foot frame a triangle sweeps a triangular prism. Clip its
// nine edges to the vertical body interval. The convex hull of their XZ
// projections is exactly the set to test against the stationary disk.
export function penetrates(triangle, a, b, radius, low, high) {
  if (high <= low) return false;
  const vertices = [];
  for (const origin of [a, b]) for (const p of [triangle.a, triangle.b, triangle.c]) {
    vertices.push(new Vector3().subVectors(p, origin));
  }
  const points = vertices.filter(p => p.y >= low && p.y <= high);
  for (const [i, j] of [[0,1],[1,2],[2,0],[3,4],[4,5],[5,3],[0,3],[1,4],[2,5]]) {
    const p = vertices[i], q = vertices[j];
    for (const y of [low, high]) {
      if ((p.y < y) !== (q.y < y)) points.push(p.clone().lerp(q, (y - p.y) / (q.y - p.y)));
    }
  }
  if (!points.length) return false;
  const r2 = radius * radius;
  if (points.some(p => p.x ** 2 + p.z ** 2 < r2)) return true;
  const cross = (p, q, r) => (q.x - p.x) * (r.z - p.z) - (q.z - p.z) * (r.x - p.x);
  points.sort((p, q) => p.x - q.x || p.z - q.z);
  function chain(list) {
    const hull = [];
    for (const p of list) {
      while (hull.length >= 2 && cross(hull.at(-2), hull.at(-1), p) <= 0) hull.pop();
      hull.push(p);
    }
    hull.pop();
    return hull;
  }
  const hull = chain(points).concat(chain(points.reverse()));
  let inside = hull.length >= 3;
  for (let i = 0; i < hull.length; i++) {
    const p = hull[i], q = hull[(i + 1) % hull.length];
    const x = q.x - p.x, z = q.z - p.z;
    if (x * p.z - z * p.x > 0) inside = false;
    const t = -(x * p.x + z * p.z) / (x * x + z * z);
    if (t > 0 && t < 1 && (p.x + t * x) ** 2 + (p.z + t * z) ** 2 < r2) return true;
  }
  return inside;
}

export function crossings(geometry, { profile, bounds }) {
  const { radius, height, maxSlopeDegrees, maxStep, maxDrop } = profile;
  const grade = Math.tan(maxSlopeDegrees * Math.PI / 180);
  const rise = Math.max(maxStep, maxDrop);
  const footprint = Array.from({ length: 16 }, (_, i) => {
    const angle = i * Math.PI / 8;
    return [radius * Math.cos(angle), radius * Math.sin(angle)];
  });
  const solids = geometry.rows.filter(row => row.object.collidable);
  const floors = geometry.rows.filter(row => row.object.walkable);
  const groundOnly = !geometry.field && !geometry.rows.length;
  const heights = (x, z) => geometry.heights(x, z, maxSlopeDegrees);
  const tolerance = Math.max(grade * radius, rise) + eps;
  function footContact(x, y, z) {
    const terrain = geometry.field?.height(x, z);
    if (terrain != null && terrain > y + tolerance) return false;
    return heights(x, z).some(h => Math.abs(h - y) <= tolerance);
  }
  function supported(p) {
    if (groundOnly) return true;
    for (const [dx, dz] of footprint) {
      if (!footContact(p.x + dx, p.y, p.z + dz)) return false;
    }
    return true;
  }

  function clear(a, b) {
    if (!solids.length) return true;
    const region = new Box3().setFromPoints([a, b]).expandByVector(new Vector3(radius, 0, radius));
    region.max.y += height;
    for (const row of solids) {
      if (!row.bounds.intersectsBox(region)) continue;
      if (row.contains(a.clone().addScaledVector(up, height / 2))) return false;
      for (const { t, bounds: box, normal } of row.query(region)) {
        if (box.max.y <= region.min.y + eps || box.min.y >= region.max.y - eps || !box.intersectsBox(region)) continue;
        let low = eps;
        if (row.object.walkable && normal.y >= -eps) {
          // Feet can straddle a legal riser or the uphill side of a ramp.
          // Do not lift the body through the underside of an overhead deck.
          const slope = normal.y > eps ? Math.hypot(normal.x, normal.z) / normal.y : Infinity;
          const allowance = Math.max(rise, slope <= grade + eps ? radius * slope : 0);
          if (box.max.y <= Math.min(a.y, b.y) + allowance + eps ||
              (slope <= grade + eps && normal.dot(a.clone().sub(t.a)) >= -eps &&
               normal.dot(b.clone().sub(t.a)) >= -eps)) low += allowance;
        }
        if (penetrates(t, a, b, radius, low, height - eps)) return false;
      }
    }
    return true;
  }

  function valid(p) {
    if (p.y < bounds.min[1] - eps || p.y > bounds.max[1] + eps) return false;
    // Reject buried ground layers even when the top is a legal step.
    const ground = geometry.field ? geometry.field.height(p.x, p.z) : 0;
    if (ground !== null && ground > p.y + eps) return false;
    if (solids.length && geometry.horizontalBlocker(p.toArray(), p.toArray(), { height, radius: eps })) return false;
    return supported(p) && clear(p, p);
  }

  // Partition at projected triangle edges and terrain grid diagonals. On
  // each open interval the height of a given support face is linear.
  function cuts(a, b) {
    const values = [0, 1], dx = b.x - a.x, dz = b.z - a.z;
    const add = t => { if (t > 0 && t < 1) values.push(t); };
    const region = new Box3().setFromPoints([a, b]);
    region.min.y = -Infinity;
    region.max.y = Infinity;
    for (const row of floors) {
      if (!row.bounds.intersectsBox(region)) continue;
      for (const { t, bounds: box, normal } of row.query(region)) {
        if (normal.y <= 0 || !box.intersectsBox(region)) continue;
        for (const [p, q] of [[t.a,t.b],[t.b,t.c],[t.c,t.a]]) {
          const x = q.x - p.x, z = q.z - p.z, det = dx * z - dz * x;
          if (!det) continue;
          const u = ((p.x - a.x) * dz - (p.z - a.z) * dx) / det;
          if (u >= -eps && u <= 1 + eps) add(((p.x - a.x) * z - (p.z - a.z) * x) / det);
        }
      }
    }
    if (geometry.field) {
      const { step, bounds: { minX, minZ } } = geometry.field;
      for (const [start, delta] of [[a.x - minX, dx], [a.z - minZ, dz], [a.x + a.z - minX - minZ, dx + dz]]) {
        if (!delta) continue;
        const lo = Math.ceil(Math.min(start, start + delta) / step), hi = Math.floor(Math.max(start, start + delta) / step);
        checkLimit('columns', hi - lo + 1);
        for (let i = 0; i <= hi - lo; i++) add(((lo + i) * step - start) / delta);
      }
    }
    values.sort((x, y) => x - y);
    return values.filter((t, i) => !i || t - values[i - 1] > 1e-10);
  }

  // A narrow gap at the rim can lie between two valid center samples.
  // Follow each footprint probe over its own sequence of support faces.
  function rimSupported(start, end) {
    if (!floors.length && !geometry.field) return true;
    for (const [dx, dz] of footprint) {
      const a = new Vector3(start.x + dx, start.y, start.z + dz);
      const b = new Vector3(end.x + dx, end.y, end.z + dz);
      const times = cuts(a, b);
      for (let i = 1; i < times.length; i++) {
        const t = (times[i - 1] + times[i]) / 2;
        if (!footContact(lerp(a.x, b.x, t), lerp(a.y, b.y, t), lerp(a.z, b.z, t))) return false;
      }
    }
    return true;
  }

  function path(a, b) {
    if (groundOnly) return [];
    const times = cuts(a, b), bends = [];
    let previous = a;
    const at = t => a.clone().lerp(b, t);
    function move(point, jump) {
      const delta = point.y - previous.y;
      if (jump && !permitsRise(delta, profile)) return false;
      if (!clear(previous, point)) return false;
      if (jump && Math.abs(delta) > eps) bends.push(previous.toArray(), point.toArray());
      previous = point;
      return true;
    }
    for (let i = 1; i < times.length; i++) {
      const lo = times[i - 1], hi = times[i];
      const mid = at((lo + hi) / 2);
      const candidates = heights(mid.x, mid.z).sort((y, z) => Math.abs(y - mid.y) - Math.abs(z - mid.y));
      const y = candidates.find(value => valid(new Vector3(mid.x, value, mid.z)));
      if (y === undefined) return null;
      mid.y = y;
      const probe = at(lerp(lo, hi, 0.75));
      const next = heights(probe.x, probe.z).sort((v, w) => Math.abs(v - y) - Math.abs(w - y))[0];
      if (next === undefined || Math.abs(next - y) > grade * Math.hypot(probe.x - mid.x, probe.z - mid.z) + eps) return null;
      const start = at(lo), end = at(hi);
      start.y = y - 2 * (next - y);
      end.y = y + 2 * (next - y);
      if (Math.min(start.y, end.y) < bounds.min[1] - eps || Math.max(start.y, end.y) > bounds.max[1] + eps) return null;
      if (!move(start, true) || !move(end, false) || !rimSupported(start, end)) return null;
      if (hi < 1 && Math.abs(end.y - lerp(a.y, b.y, hi)) > eps) bends.push(end.toArray());
    }
    if (!move(b, true)) return null;
    return bends.filter((p, i) => !i || p.some((v, j) => Math.abs(v - bends[i - 1][j]) > eps));
  }
  return { heights, valid, path, clear };
}
