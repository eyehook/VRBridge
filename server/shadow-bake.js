import { parentPort, workerData } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { primitive } from '../client/primitive.js';
import { decodeMesh } from '../client/mesh-format.js';
import { createHeightfield } from '../client/heightfield.js';
import { shadowMatrix, headerBytes } from '../client/shadow-format.js';
import { meshDirectory } from './scene-paths.js';
import { readTerrainGrid } from './terrain.js';

// Orthographic projection makes depth affine in pixel space. Clip depth per sample.
export async function rasterize({ projection, casters, terrain, terrainAsset }, bounds) {
  const { resolution: n, center, direction, maxDistance } = projection;
  const bytes = Buffer.alloc(headerBytes + (bounds ? 0 : 2 * n * n), 255);
  bytes.write('VRSM');
  bytes.writeUInt16LE(1, 4);
  bytes[6] = bytes[7] = 1;
  bytes.writeUInt16LE(n, 8);
  bytes.writeUInt16LE(n, 10);
  bytes.writeUInt32LE(1, 12);
  [...center, ...direction, maxDistance].forEach((v, i) => bytes.writeDoubleLE(v, 16 + 8 * i));
  const pixels = new Matrix4().makeScale(n, n, 1).multiply(shadowMatrix(projection));
  let triangles = 0,
    samples = 0;
  let source;
  function triangle(a, b, c, both) {
    if (++triangles > 2000000) throw Error('Reduce bake to two million triangles.');
    if (bounds) {
      // The measuring pass uses a two-pixel unit projection. Recenter all three axes.
      const extent = Math.max(
        Math.abs(a.x - 1),
        Math.abs(a.y - 1),
        Math.abs(2 * a.z - 1),
        Math.abs(b.x - 1),
        Math.abs(b.y - 1),
        Math.abs(2 * b.z - 1),
        Math.abs(c.x - 1),
        Math.abs(c.y - 1),
        Math.abs(2 * c.z - 1),
      );
      bounds.set(source, Math.max(bounds.get(source) ?? 0, extent));
      return;
    }
    const ux = b.x - a.x,
      uy = b.y - a.y,
      vx = c.x - a.x,
      vy = c.y - a.y;
    const area = ux * vy - uy * vx;
    // Match the dynamic depth pass, which draws back faces for single-sided surfaces.
    if (!area || (!both && area > 0)) return;
    const left = Math.max(0, Math.ceil(Math.min(a.x, b.x, c.x) - 0.5));
    const right = Math.min(n - 1, Math.floor(Math.max(a.x, b.x, c.x) - 0.5));
    const bottom = Math.max(0, Math.ceil(Math.min(a.y, b.y, c.y) - 0.5));
    const top = Math.min(n - 1, Math.floor(Math.max(a.y, b.y, c.y) - 0.5));
    if (left > right || bottom > top) return;
    samples += (right - left + 1) * (top - bottom + 1);
    if (samples > 250000000) throw Error('Reduce shadow resolution or overlapping geometry.');
    for (let y = bottom; y <= top; y++)
      for (let x = left; x <= right; x++) {
        const dx = x + 0.5 - a.x,
          dy = y + 0.5 - a.y;
        const u = (dx * vy - dy * vx) / area,
          v = (dy * ux - dx * uy) / area;
        if (u < 0 || v < 0 || u + v > 1) continue;
        const z = a.z + u * (b.z - a.z) + v * (c.z - a.z);
        if (z < 0 || z > 1) continue;
        const offset = headerBytes + 2 * (y * n + x),
          depth = Math.round(z * 65535);
        if (depth < bytes.readUInt16LE(offset)) bytes.writeUInt16LE(depth, offset);
      }
  }
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();
  for (const item of casters) {
    source = item.id;
    let positions, indices;
    if (item.meshId) {
      const raw = await readFile(join(meshDirectory, item.meshId, 'mesh.bin'));
      if (createHash('sha256').update(raw).digest('hex') !== item.meshId)
        throw Error('Mesh content changed.');
      ({ positions, indices } = decodeMesh(raw));
    } else {
      const geom = primitive[item.type](item.geometry);
      positions = geom.attributes.position.array;
      indices = geom.index?.array;
    }
    const base = pixels.clone().multiply(new Matrix4().fromArray(item.matrix));
    for (const row of item.rows?.values() ?? [null]) {
      const m = row
        ? base
            .clone()
            .multiply(
              new Matrix4().compose(
                new Vector3(...row.position),
                new Quaternion(...row.rotation),
                new Vector3(...row.scale),
              ),
            )
        : base;
      const vertex = (p, i) => p.fromArray(positions, 3 * (indices?.[i] ?? i)).applyMatrix4(m);
      const count = indices?.length ?? positions.length / 3;
      for (let i = 0; i < count; i += 3)
        triangle(vertex(a, i), vertex(b, i + 1), vertex(c, i + 2), item.doubleSided);
    }
  }
  if (terrain) {
    source = 'terrain';
    const f = createHeightfield(
      terrainAsset.manifest,
      terrain.origin,
      await readTerrainGrid(terrainAsset, true),
    );
    const point = (x, z) =>
      new Vector3(f.bounds.minX + x * f.step, f.sample(x, z), f.bounds.minZ + z * f.step).applyMatrix4(
        pixels,
      );
    for (let z = 0; z < f.rows - 1; z++)
      for (let x = 0; x < f.columns - 1; x++) {
        const p = point(x, z),
          q = point(x + 1, z),
          r = point(x, z + 1),
          s = point(x + 1, z + 1);
        triangle(p, r, q, true);
        triangle(q, r, s, true);
      }
  }
  return bytes;
}

async function prepare(job) {
  const { projection, coverage, preview } = job;
  const bounds = new Map();
  await rasterize({ ...job, projection: { ...projection, resolution: 2, maxDistance: 1 } }, bounds);
  if (!bounds.size) throw Error('No casting triangles selected.');
  if (coverage) {
    projection.maxDistance = Math.max(0.1, Math.max(...bounds.values()) + (coverage.padding ?? 0.25));
    if (projection.maxDistance > 1000)
      throw Error('Fitted coverage exceeds 1000 m. Select fewer casters or move the light.');
  }
  const clipped = [...bounds]
    .filter(([, extent]) => extent > projection.maxDistance + 1e-7)
    .map(([id]) => id);
  const bytes = await rasterize(job);
  const result = { projection, clipped };
  if (preview) result.digest = createHash('sha256').update(bytes).digest('hex');
  else result.bytes = bytes;
  parentPort.postMessage(result, preview ? [] : [bytes.buffer]);
}

if (parentPort && workerData?.shadowJob) prepare(workerData.shadowJob);
