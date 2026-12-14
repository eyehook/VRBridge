import { Ray, Vector3 } from 'three';
import { terrainBounds } from './terrain-schema.js';

export function terrainTravelFraction({ minX, minZ, maxX, maxZ }, x, z, dx, dz) {
  const limitX = dx ? ((dx > 0 ? maxX : minX) - x) / dx : Infinity;
  const limitZ = dz ? ((dz > 0 ? maxZ : minZ) - z) / dz : Infinity;
  return Math.max(0, Math.min(1, limitX, limitZ));
}

export async function fetchHeightfield(asset, origin, signal) {
  const response = await fetch('/terrain/assets/' + asset.id, { signal });
  if (!response.ok || !response.body) throw new Error('Terrain download failed.');
  const size = 2 * asset.manifest.columns * asset.manifest.rows;
  const bytes = new Uint8Array(size);
  const reader = response.body.pipeThrough(new DecompressionStream('gzip')).getReader();
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw new Error('Terrain grid exceeds the declared size.');
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  signal?.throwIfAborted();
  if (offset !== size) throw new Error('Terrain grid does not match the declared size.');
  return createHeightfield(asset.manifest, origin, bytes.buffer);
}

export function createHeightfield(manifest, origin, bytes) {
  const { columns, rows, spacingMeters: step, elevationOffsetMeters, elevationScaleMeters } = manifest;
  if (bytes.byteLength !== columns * rows * 2) throw new Error('Invalid height grid size.');
  const bounds = terrainBounds(manifest, origin);
  const { minX, minZ, maxX, maxZ } = bounds;
  const baseY = origin[1] + elevationOffsetMeters;
  const samples = ArrayBuffer.isView(bytes)
    ? new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new DataView(bytes);

  function sample(column, row) {
    return baseY + elevationScaleMeters * samples.getUint16((row * columns + column) * 2, true);
  }

  function height(x, z, maxGrade = Infinity) {
    if (x < minX || x > maxX || z < minZ || z > maxZ) return null;
    const u = Math.min(columns - 1, (x - minX) / step);
    const v = Math.min(rows - 1, (z - minZ) / step);
    const column = Math.min(columns - 2, Math.floor(u));
    const row = Math.min(rows - 2, Math.floor(v));
    const dx = u - column;
    const dz = v - row;
    const b = sample(column + 1, row);
    const c = sample(column, row + 1);
    if (maxGrade !== Infinity) {
      const corner = dx + dz <= 1 ? sample(column, row) : sample(column + 1, row + 1);
      if (Math.hypot(b - corner, c - corner) > step * maxGrade) return null;
    }
    if (dx + dz <= 1) return sample(column, row) * (1 - dx - dz) + b * dx + c * dz;
    return sample(column + 1, row + 1) * (dx + dz - 1) + b * (1 - dz) + c * (1 - dx);
  }

  function slopeDegrees(x, z) {
    if (x < minX || x > maxX || z < minZ || z > maxZ) return null;
    const u = (x - minX) / step, v = (z - minZ) / step;
    const i = Math.min(columns - 2, Math.floor(u)), j = Math.min(rows - 2, Math.floor(v));
    const corner = u + v - i - j <= 1 ? sample(i, j) : sample(i + 1, j + 1);
    return Math.atan(Math.hypot(sample(i + 1, j) - corner, sample(i, j + 1) - corner) / step) * 180 / Math.PI;
  }

  const ray = new Ray();
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), d = new Vector3();
  function intersect(start, direction, target) {
    let enter = 0;
    let exit = Infinity;
    for (const [axis, low, high] of [['x', minX, maxX], ['z', minZ, maxZ]]) {
      if (direction[axis] === 0) {
        if (start[axis] < low || start[axis] > high) return false;
      } else {
        const first = (low - start[axis]) / direction[axis];
        const last = (high - start[axis]) / direction[axis];
        enter = Math.max(enter, Math.min(first, last));
        exit = Math.min(exit, Math.max(first, last));
      }
    }
    if (enter > exit) return false;

    ray.set(start, direction);
    let column = Math.max(0, Math.min(columns - 2, Math.floor((start.x + enter * direction.x - minX) / step)));
    let row = Math.max(0, Math.min(rows - 2, Math.floor((start.z + enter * direction.z - minZ) / step)));
    const sx = Math.sign(direction.x);
    const sz = Math.sign(direction.z);
    const deltaX = step / Math.abs(direction.x);
    const deltaZ = step / Math.abs(direction.z);
    let nextX = sx ? (minX + (column + Number(sx > 0)) * step - start.x) / direction.x : Infinity;
    let nextZ = sz ? (minZ + (row + Number(sz > 0)) * step - start.z) / direction.z : Infinity;
    while (column >= 0 && column < columns - 1 && row >= 0 && row < rows - 1 && enter <= exit) {
      const x = minX + column * step;
      const z = minZ + row * step;
      a.set(x, sample(column, row), z);
      b.set(x + step, sample(column + 1, row), z);
      c.set(x, sample(column, row + 1), z + step);
      d.set(x + step, sample(column + 1, row + 1), z + step);
      if (ray.intersectTriangle(a, c, b, false, target) || ray.intersectTriangle(b, c, d, false, target)) return true;
      if (!sx && !sz) return false;
      enter = Math.min(nextX, nextZ);
      if (nextX <= enter) { column += sx; nextX += deltaX; }
      if (nextZ <= enter) { row += sz; nextZ += deltaZ; }
    }
    return false;
  }

  return { columns, rows, step, bounds, sample, height, slopeDegrees, intersect };
}
