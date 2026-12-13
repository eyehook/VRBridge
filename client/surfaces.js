import { Box3, Matrix4, Ray, Triangle, Vector3 } from 'three';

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
  let visualY;
  const result = { x: 0, z: 0, y: 0 };

  function set({ id, walkable, collidable }, mesh) {
    if (!walkable && !collidable) return entries.delete(id);
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    entries.set(id, { mesh, walkable, collidable, bounds: new Box3(), matrix: new Matrix4() });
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
      if (region.intersectsBox(bounds)) nearby.push(entry);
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

  function support(x, z, y) {
    const low = y - limits.down - epsilon, high = y + limits.up + epsilon;
    const ground = terrain.active ? terrain.height(x, z, maxGrade) : 0;
    let best = ground !== null && ground >= low && ground <= high ? ground : -Infinity;
    ray.origin.set(x, high, z);
    for (const { walkable, bounds, mesh, matrix } of nearby) {
      if (!walkable || x < bounds.min.x || x > bounds.max.x || z < bounds.min.z || z > bounds.max.z ||
          bounds.max.y < low || bounds.min.y > high) continue;
      const g = mesh.geometry;
      const count = (g.index ?? g.attributes.position).count;
      for (let i = 0; i < count; i += 3) {
        readTriangle(g, matrix, i);
        if (ray.intersectTriangle(triangle.a, triangle.b, triangle.c, true, hit) &&
            hit.y >= low && hit.y > best && triangle.getNormal(normal).y >= minNormal) best = hit.y;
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
    for (const { collidable, bounds, mesh, matrix } of nearby) {
      if (!collidable || bounds.max.y <= foot + epsilon || bounds.min.y > top ||
          bounds.min.x > Math.max(x, x+dx) || bounds.max.x < Math.min(x, x+dx) ||
          bounds.min.z > Math.max(z, z+dz) || bounds.max.z < Math.min(z, z+dz)) continue;
      const g = mesh.geometry;
      const count = (g.index ?? g.attributes.position).count;
      for (let i = 0; i < count; i += 3) {
        readTriangle(g, matrix, i);
        for (let j = 0; j < 3; j++) {
          const v = j === 0 ? triangle.a : j === 1 ? triangle.b : triangle.c;
          const u = v.x - x, w = v.z - z;
          v.set(u*cos + w*sin, v.y, w*cos - u*sin);
        }
        if (sweep.intersectsTriangle(triangle)) return true;
      }
    }
    return false;
  }

  function advance(dx, dz, height) {
    const x = result.x + dx, z = result.z + dz;
    const y = support(x, z, result.y);
    if (!Number.isFinite(y) || blocked(dx, dz, Math.max(y, result.y), height)) return false;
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

  return { set, remove: id => entries.delete(id), walk, get size() { return entries.size; } };
}

export function smoothElevation(current, target, dt) {
  return Math.abs(current - target) < epsilon ? target :
    target + (current - target) * Math.exp(-dt / limits.smoothingSeconds);
}
