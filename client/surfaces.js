import { Box3, Matrix4, Ray, Triangle, Vector3 } from 'three';
import { buildIndex } from './detection.js';

// Local chunks stay valid across animation and reparenting. Geometry replacement
// selects a new index and the old one can be collected with the geometry.
const indexes = new WeakMap();
const chunkSize = 16 * 3; // 16 triangles per leaf
function triangleIndex(g) {
  if (indexes.has(g)) return indexes.get(g);
  const count = (g.index ?? g.attributes.position).count;
  if (count < 16 * chunkSize) return null;
  const rows = [], point = new Vector3();
  for (let start = 0; start < count; start += chunkSize) {
    const bounds = new Box3(), end = Math.min(start + chunkSize, count);
    for (let i = start; i < end; i++) {
      bounds.expandByPoint(point.fromBufferAttribute(g.attributes.position, g.index ? g.index.getX(i) : i));
    }
    rows.push({ bounds, start, end });
  }
  const index = buildIndex(rows);
  indexes.set(g, index);
  return index;
}

function selectTriangles(node, region, indices) {
  if (!region.intersectsBox(node.bounds)) return;
  if (node.left) {
    selectTriangles(node.left, region, indices);
    selectTriangles(node.right, region, indices);
  } else for (let i = node.start; i < node.end; i += 3) indices.push(i);
}

const limits = { up: 0.25, down: 0.25, slopeDegrees: 45, stride: 0.025, smoothingSeconds: 0.065 };
const epsilon = 1e-6;
const angle = limits.slopeDegrees * Math.PI / 180;
const minNormal = Math.cos(angle) - epsilon;
const maxGrade = Math.tan(angle) + epsilon;

function visible(node) {
  for (; node; node = node.parent) if (!node.visible) return false;
  return true;
}

export function createSurfaces(terrain) {
  const entries = new Map();
  const nearby = [];
  const region = new Box3();
  const ray = new Ray(new Vector3(), new Vector3(0, -1, 0));
  const hit = new Vector3(), normal = new Vector3();
  const triangle = new Triangle();
  const sweep = new Box3();
  const inverse = new Matrix4(), local = new Box3();
  let visualY, lastBlocked = null, supportId, supportNormal, failure;
  const result = { x: 0, z: 0, y: 0 };

  function set({ id, walkable, collidable }, mesh) {
    if (!walkable && !collidable) return entries.delete(id);
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    entries.set(id, { id, indices: [], index: triangleIndex(mesh.geometry), mesh, walkable, collidable, bounds: new Box3(), matrix: new Matrix4() });
  }

  // Filter once per input sample. Include both axis slides and every reachable riser.
  function collect(x, y, z, dx, dz, steps, height) {
    nearby.length = 0;
    region.min.set(x + Math.min(0, dx), y - steps * limits.down, z + Math.min(0, dz));
    region.max.set(x + Math.max(0, dx), Math.max(visualY, y + steps * limits.up) + height, z + Math.max(0, dz));
    region.expandByScalar(epsilon);
    for (const entry of entries.values()) {
      const { mesh, matrix, bounds } = entry;
      if (!visible(mesh)) continue;
      mesh.updateWorldMatrix(true, false);
      if (bounds.isEmpty() || !matrix.equals(mesh.matrixWorld)) {
        matrix.copy(mesh.matrixWorld);
        bounds.copy(mesh.geometry.boundingBox).applyMatrix4(matrix);
      }
      if (!region.intersectsBox(bounds)) continue;
      if (entry.index) {
        entry.indices.length = 0;
        local.copy(region).applyMatrix4(inverse.copy(matrix).invert());
        selectTriangles(entry.index, local, entry.indices);
        if (!entry.indices.length) continue;
      }
      nearby.push(entry);
    }
  }

  // Work with actual triangle winding, independent of shading normals and material culling.
  function readTriangle(geometry, matrix, i) {
    const index = geometry.index;
    const p = geometry.attributes.position;
    triangle.a.fromBufferAttribute(p, index ? index.getX(i) : i).applyMatrix4(matrix);
    triangle.b.fromBufferAttribute(p, index ? index.getX(i+1) : i+1).applyMatrix4(matrix);
    triangle.c.fromBufferAttribute(p, index ? index.getX(i+2) : i+2).applyMatrix4(matrix);
  }

  function support(x, z, y, exact = false) {
    supportId = undefined;
    failure = 'edge';
    const low = y - (exact ? 0 : limits.down) - epsilon, high = y + (exact ? 0 : limits.up) + epsilon;
    const ground = terrain.active ? terrain.height(x, z, maxGrade) : 0;
    let best = ground !== null && ground >= low && ground <= high ? ground : -Infinity;
    if (ground === null && terrain.active && terrain.height(x, z) != null) failure = 'steep';
    else if (ground !== null && ground > high) failure = 'step';
    ray.origin.set(x, high, z);
    for (const { id, walkable, bounds, mesh, matrix, index, indices } of nearby) {
      if (!walkable || x < bounds.min.x || x > bounds.max.x || z < bounds.min.z || z > bounds.max.z ||
          bounds.max.y < low || bounds.min.y > high) continue;
      const g = mesh.geometry;
      const count = index ? indices.length : (g.index ?? g.attributes.position).count / 3;
      for (let i = 0; i < count; i++) {
        readTriangle(g, matrix, index ? indices[i] : i * 3);
        if (ray.intersectTriangle(triangle.a, triangle.b, triangle.c, true, hit) &&
            hit.y >= low && hit.y > best) {
          if (triangle.getNormal(normal).y < minNormal) {
            failure = 'steep';
            continue;
          }
          best = hit.y;
          supportId = id;
          supportNormal = normal.y;
        }
      }
    }
    return best;
  }

  // Sweep a vertical line in travel-aligned coordinates. Leave room below the
  // higher foot for the riser, but test overhead up to the higher head position.
  function blocked(dx, dz, foot, height) {
    const { x, z } = result;
    const length = Math.hypot(dx, dz);
    const cos = dx / length, sin = dz / length;
    const top = Math.max(foot, visualY) + height;
    sweep.min.set(0, foot + epsilon, -epsilon);
    sweep.max.set(length, top, epsilon);
    for (const { collidable, walkable, bounds, mesh, matrix, index, indices } of nearby) {
      if (!collidable || bounds.max.y <= foot + epsilon || bounds.min.y > top ||
          bounds.min.x > Math.max(x, x+dx) || bounds.max.x < Math.min(x, x+dx) ||
          bounds.min.z > Math.max(z, z+dz) || bounds.max.z < Math.min(z, z+dz)) continue;
      const g = mesh.geometry;
      const count = index ? indices.length : (g.index ?? g.attributes.position).count / 3;
      for (let i = 0; i < count; i++) {
        readTriangle(g, matrix, index ? indices[i] : i * 3);
        for (let j = 0; j < 3; j++) {
          const v = j === 0 ? triangle.a : j === 1 ? triangle.b : triangle.c;
          const u = v.x - x, w = v.z - z;
          v.set(u*cos + w*sin, v.y, w*cos - u*sin);
        }
        if (sweep.intersectsTriangle(triangle)) {
          lastBlocked = failure === 'steep' ? 'steep' : bounds.min.y > foot + epsilon ? 'ceiling'
            : walkable && bounds.max.y > result.y + limits.up ? 'step' : 'wall';
          return true;
        }
      }
    }
    return false;
  }

  function advance(dx, dz, height) {
    const x = result.x + dx, z = result.z + dz;
    const y = support(x, z, result.y);
    if (!Number.isFinite(y)) {
      lastBlocked = failure;
      return false;
    }
    if (blocked(dx, dz, Math.max(y, result.y), height)) return false;
    result.x = x;
    result.z = z;
    result.y = y;
    return true;
  }

  // The returned scratch record is valid until the next walk.
  function walk(x, y, z, dx, dz, height, displayedY = y) {
    visualY = displayedY;
    const steps = Math.ceil(Math.hypot(dx, dz) / limits.stride);
    result.x = x;
    result.z = z;
    result.y = y;
    if (!steps) return result;
    collect(x, y, z, dx, dz, steps, height);
    dx /= steps;
    dz /= steps;
    for (let i = 0; i < steps; i++) {
      if (advance(dx, dz, height)) continue;
      if (!dx || !dz || (!advance(dx, 0, height) && !advance(0, dz, height))) break;
    }
    return result;
  }

  function inspect(x, y, z, displayY, placed = false) {
    visualY = displayY;
    const state = { source: 'runtime', available: true, footY: y, displayY, lastBlocked,
      candidates: 0, support: placed ? 'placed' : 'unsupported', slopeDegrees: null };
    if (placed) return state;
    collect(x, y, z, 0, 0, 0, 0);
    state.candidates = nearby.length;
    if (!Number.isFinite(support(x, z, y, true))) return state;
    if (supportId !== undefined) {
      state.support = 'entity';
      state.entityId = supportId;
      state.slopeDegrees = Math.acos(Math.min(1, supportNormal)) * 180 / Math.PI;
    } else {
      state.support = terrain.active ? 'terrain' : 'floor';
      state.slopeDegrees = terrain.active ? terrain.slopeDegrees(x, z) : 0;
    }
    return state;
  }

  function inspectPlayer(head, footY, displayY, placed) {
    if (head?.status !== 'current') return { source: 'runtime', available: false, reason: 'trackingUnavailable' };
    const position = head.matrix.elements;
    return inspect(position[12], footY, position[14], displayY, placed);
  }

  return { set, inspect, inspectPlayer, reset: () => { lastBlocked = null; }, remove: id => entries.delete(id), walk, get size() { return entries.size; } };
}

export function smoothElevation(current, target, dt) {
  return Math.abs(current - target) < epsilon ? target :
    target + (current - target) * Math.exp(-dt / limits.smoothingSeconds);
}
