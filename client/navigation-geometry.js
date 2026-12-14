import { Box3, Matrix4, Ray, Triangle, Vector3 } from 'three';
import { createTransformEvaluator, entityMatrix } from './animation.js';
import { spatialTargets, usesMatchedTarget } from './behavior-schema.js';
import { leaves } from './conditions.js';
import { createHeightfield } from './heightfield.js';
import { createParentFrame } from './parenting.js';
import { primitive } from './primitive.js';

const epsilon = 1e-6;

// Accept either authoredGeometry() or the viewer's scene.snapshot message.
export function navigationInputs({ objects, animations = [], behaviors = {} }, excludeGroupId) {
  const entities = new Map(Array.from(objects.values(), o => [o.id, o]));
  const driven = new Set(animations.filter(t => t.property !== 'color').map(t => t.targetId));
  for (const kind of ['motion', 'pressable', 'navigation']) {
    for (const { definition } of behaviors[kind] ?? []) driven.add(definition.target ?? definition.groupId);
  }
  const mutable = new Set();
  for (const { definition: { actions, source } } of behaviors.trigger ?? []) {
    for (const action of leaves(actions)) {
      if (action.type !== 'entity.setVisible') continue;
      if (usesMatchedTarget(action)) {
        for (const { anchor } of spatialTargets(source)) mutable.add(anchor.id);
      } else mutable.add(action.target);
    }
  }

  const evaluator = createTransformEvaluator(), frame = createParentFrame();
  const cache = new Map();
  function resolve(o) {
    if (cache.has(o.id)) return cache.get(o.id);
    const parent = o.parent?.kind === 'group' ? entities.get(o.parent.id) : null;
    if (o.parent?.kind === 'group' && !parent) throw new Error('Missing navigation parent for ' + o.id);
    const ancestor = parent && resolve(parent);
    const hidden = ancestor?.hidden || o.id === excludeGroupId || (o.visible === false && !mutable.has(o.id));
    const driver = ancestor?.driver ?? (driven.has(o.id) || mutable.has(o.id) || o.parent?.kind === 'reference' ? o.id : null);
    let matrix;
    if (!hidden && !driver) {
      const base = parent ? frame(ancestor.matrix, o.parent.orientationInheritance ?? 'full', {}, new Matrix4(), parent.pivot) : new Matrix4();
      matrix = base.multiply(entityMatrix(o, evaluator, [], 0, base));
    }
    const result = { hidden, driver, matrix };
    cache.set(o.id, result);
    return result;
  }

  const surfaces = [], blockers = [], unsupported = [];
  for (const o of entities.values()) {
    if (!o.walkable && !o.collidable) continue;
    const { hidden, driver, matrix } = resolve(o);
    if (hidden) continue;
    if (driver && o.walkable) unsupported.push(o.id + ' driven by ' + driver);
    else if (driver) blockers.push(o.id);
    else surfaces.push({ object: o, matrix });
  }
  if (unsupported.length) throw new Error('Navigation requires static support: ' + unsupported.join(', '));
  return { surfaces, blockers };
}

function worldTriangles({ object, matrix }, meshes) {
  const geometry = object.meshId ? null : primitive[object.type](object.geometry);
  const data = geometry ? { positions: geometry.attributes.position.array, indices: geometry.index?.array }
    : meshes.get(object.meshId);
  if (!data) throw new Error('Missing navigation mesh ' + object.meshId + ' for ' + object.id);
  const { positions, indices } = data;
  const triangles = [], bounds = new Box3();
  const vertex = i => new Vector3().fromArray(positions, 3 * (indices ? indices[i] : i)).applyMatrix4(matrix);
  for (let i = 0; i < (indices?.length ?? positions.length / 3); i += 3) {
    const t = new Triangle(vertex(i), vertex(i + 1), vertex(i + 2));
    bounds.expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c);
    triangles.push(t);
  }
  // A cylinder fully inside a thick box never intersects its boundary.
  const inverse = object.type === 'box' ? matrix.clone().invert() : null;
  return { object, bounds, triangles, inverse };
}

// Clip to the open body slab before projecting. A floor touching the feet
// or a ceiling touching the head does not penetrate the cylinder.
function clip(points, height, above) {
  const result = [];
  let a = points.at(-1);
  for (const b of points) {
    const inside = (b.y >= height) === above;
    if (inside !== ((a.y >= height) === above)) result.push(a.clone().lerp(b, (height - a.y) / (b.y - a.y)));
    if (inside) result.push(b);
    a = b;
  }
  return result;
}

// In travel coordinates the swept disk is a rectangle with round ends.
// Test each polygon edge against the center segment, including vertical
// walls whose entire horizontal projection is a single line.
function intersectsBody(t, from, to, radius, height) {
  const bottom = from.y + epsilon, top = from.y + height - epsilon;
  const points = clip(clip([t.a, t.b, t.c], bottom, true), top, false);
  if (!points.length) return false;
  const dx = to.x - from.x, dz = to.z - from.z, length = Math.hypot(dx, dz);
  const u = length ? dx / length : 1, v = length ? dz / length : 0;
  const polygon = points.map(p => ({
    x: (p.x - from.x) * u + (p.z - from.z) * v,
    z: (p.z - from.z) * u - (p.x - from.x) * v,
  }));
  let a = polygon.at(-1), inside = false;
  for (const b of polygon) {
    if ((a.z > 0) !== (b.z > 0)) {
      const x = a.x - a.z * (b.x - a.x) / (b.z - a.z);
      if (x >= 0 && x <= length) return true;
      if (x > 0) inside = !inside;
    }
    if (Math.hypot(Math.max(0, b.x - length, -b.x), b.z) < radius) return true;
    const ex = b.x - a.x, ez = b.z - a.z, squared = ex * ex + ez * ez;
    if (squared) for (const end of [0, length]) {
      const s = ((end - a.x) * ex - a.z * ez) / squared;
      if (s > 0 && s < 1 && Math.hypot(a.x + s * ex - end, a.z + s * ez) < radius) return true;
    }
    a = b;
  }
  return inside;
}

export function permitsRise(delta, { maxStep, maxDrop }) {
  return delta <= maxStep + epsilon && delta >= -maxDrop - epsilon;
}

// meshes holds decoded mesh-format data. Terrain bytes are the uncompressed
// little-endian grid belonging to the selected asset.
export function createNavigationGeometry(snapshot, { meshes = new Map(), terrainBytes, excludeGroupId } = {}) {
  const { surfaces, blockers } = navigationInputs(snapshot, excludeGroupId);
  const { terrain, terrainAsset } = snapshot;
  if (terrain && (!terrainBytes || terrainAsset?.id !== terrain.terrainId)) {
    throw new Error('Missing navigation terrain ' + terrain.terrainId);
  }
  const field = terrain && createHeightfield(terrainAsset.manifest, terrain.origin, terrainBytes);
  const rows = surfaces.map(row => worldTriangles(row, meshes));
  const ray = new Ray(new Vector3(), new Vector3(0, -1, 0)), hit = new Vector3(), normal = new Vector3();
  return {
    blockers,
    heights(x, z, maxSlopeDegrees = 90) {
      const values = [];
      const ground = field ? field.height(x, z, Math.tan(maxSlopeDegrees * Math.PI / 180) + epsilon) : 0;
      if (ground !== null) values.push(ground);
      const minimum = Math.cos(maxSlopeDegrees * Math.PI / 180) - epsilon;
      for (const { object, bounds, triangles } of rows) {
        if (!object.walkable || x < bounds.min.x || x > bounds.max.x || z < bounds.min.z || z > bounds.max.z) continue;
        ray.origin.set(x, bounds.max.y + 1, z);
        for (const t of triangles) {
          if (ray.intersectTriangle(t.a, t.b, t.c, true, hit) && t.getNormal(normal).y >= minimum) values.push(hit.y);
        }
      }
      values.sort((a, b) => a - b);
      return values.filter((y, i) => !i || y - values[i - 1] > epsilon);
    },
    // Static solid clearance only. Support continuity and step/ramp
    // trajectories belong to the directed edge builder.
    horizontalBlocker(start, end, { radius, height }) {
      const from = new Vector3().fromArray(start), to = new Vector3().fromArray(end);
      if (from.y !== to.y) throw new Error('Horizontal clearance requires equal foot heights.');
      const region = new Box3().setFromPoints([from, to]).expandByVector(new Vector3(radius, 0, radius));
      region.max.y += height;
      for (const { object, bounds, triangles, inverse } of rows) {
        if (!object.collidable || !bounds.intersectsBox(region)) continue;
        if (inverse) {
          const center = from.clone();
          center.y += height / 2;
          center.applyMatrix4(inverse);
          const g = object.geometry;
          if (Math.abs(center.x) < g.width / 2 && Math.abs(center.y) < g.height / 2 &&
              Math.abs(center.z) < g.depth / 2) return object.id;
        }
        if (triangles.some(t => intersectsBody(t, from, to, radius, height))) return object.id;
      }
      return null;
    },
  };
}
