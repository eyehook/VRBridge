import { parentPort, workerData } from 'node:worker_threads';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import * as T from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import * as R from '../vendor/recast-0.44.0/core.mjs';
import { check, grid, cells, vertical, initialize, openSurface } from '../client/nav-surface.js';
import { createTransformEvaluator } from '../client/animation.js';
import { createHeightfield } from '../client/heightfield.js';
import { primitive } from '../client/primitive.js';
import { decodeMesh } from '../client/mesh-format.js';
import { worldMatrix } from './hierarchy.js';
import { meshDirectory } from './scene-paths.js';
import { readTerrainGrid } from './terrain.js';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const vector = (a = []) => new T.Vector3(...a);
const quat = (a = []) => new T.Quaternion(...a);
const unit = new T.Vector3(1, 1, 1);

function collider(c) {
  switch (c.shape) {
    case 'box':
      return new T.BoxGeometry(...c.size);
    case 'sphere':
      return new T.SphereGeometry(c.radius, 24, 16);
    case 'capsule':
      return new T.CapsuleGeometry(c.radius, c.height, 8, 24);
    case 'cylinder':
      return new T.CylinderGeometry(c.radius, c.radius, c.height, 24);
    case 'convex':
      return new ConvexGeometry(c.vertices.map(vector));
    case 'trimesh':
      return new T.BufferGeometry().setFromPoints(c.vertices.map(vector)).setIndex(c.triangles.flat());
  }
}

async function sources({ objects, settings: s, terrain, terrainAsset, behaviors, driven }) {
  const evaluator = createTransformEvaluator();
  const matrix = o => worldMatrix(o, objects, evaluator, () => [], 0);
  const rows = [];
  let total = 0;
  function add(geom, transform, walkable) {
    geom.applyMatrix4(transform);
    geom.computeBoundingBox();
    const vertices = geom.attributes.position.array;
    const indices = Int32Array.from(geom.index?.array ?? Array.from({ length: vertices.length / 3 }, (_, i) => i));
    total += indices.length / 3;
    check(total <= 300000, 'Reduce bake geometry to 300000 triangles.');
    if (transform.determinant() < 0)
      for (let i = 0; i < indices.length; i += 3) [indices[i], indices[i + 1]] = [indices[i + 1], indices[i]];
    const key = digest(
      Buffer.concat([Buffer.from(vertices.buffer), Buffer.from(indices.buffer), Buffer.from([+walkable])]),
    );
    rows.push({ vertices, indices, key, walkable, box: geom.boundingBox });
  }
  if (s.ground !== false) {
    if (terrain) {
      const f = createHeightfield(
        terrainAsset.manifest,
        terrain.origin,
        await readTerrainGrid(terrainAsset, true),
      );
      const { minX, minZ } = f.bounds,
        points = [],
        indices = [];
      const pad = Math.max(...s.profiles.map(p => p.radius)) + 4 * s.resolution;
      const low = (axis, min) => Math.max(0, Math.floor((s.bounds.min[axis] - pad - min) / f.step));
      const high = (axis, min, n) => Math.min(n - 1, Math.ceil((s.bounds.max[axis] + pad - min) / f.step));
      const x0 = low(0, minX),
        x1 = high(0, minX, f.columns),
        z0 = low(2, minZ),
        z1 = high(2, minZ, f.rows);
      check(x1 > x0 && z1 > z0 && (x1 - x0) * (z1 - z0) <= 150000, 'Check terrain overlap and triangle budget.');
      for (let z = z0; z <= z1; z++)
        for (let x = x0; x <= x1; x++) {
          const i = points.length,
            j = i + x1 - x0 + 1;
          points.push(new T.Vector3(minX + x * f.step, f.sample(x, z), minZ + z * f.step));
          if (x < x1 && z < z1) indices.push(i, j, i + 1, i + 1, j, j + 1);
        }
      add(new T.BufferGeometry().setFromPoints(points).setIndex(indices), new T.Matrix4(), true);
    } else {
      const { min: a, max: b } = s.bounds;
      add(
        new T.PlaneGeometry(b[0] - a[0], b[2] - a[2])
          .rotateX(-Math.PI / 2)
          .translate((a[0] + b[0]) / 2, 0, (a[2] + b[2]) / 2),
        new T.Matrix4(),
        true,
      );
    }
  }
  const skip = new Set(driven);
  for (const ref of s.colliders ?? []) {
    const body = behaviors.physics.get(ref.physics)?.definition;
    check(body?.body === 'fixed', 'Bake colliders require a fixed physics body.');
    skip.add(body.target);
    const t = matrix(objects.get(body.target)),
      origin = new T.Vector3(),
      rotation = new T.Quaternion();
    t.decompose(origin, rotation, new T.Vector3());
    t.compose(origin, rotation, unit);
    for (const c of body.colliders)
      if (!c.sensor)
        add(
          collider(c),
          t.clone().multiply(new T.Matrix4().compose(vector(c.offset), quat(c.rotation), unit)),
          ref.walkable,
        );
  }
  if (s.surfaces !== false)
    for (const o of objects.values()) {
      if (!o.walkable && !o.collidable) continue;
      let omit = false;
      for (let n = o; n; n = objects.get(n.parent?.id))
        if (n.visible === false || skip.has(n.id) || n.parent?.kind === 'reference') omit = true;
      if (omit) continue;
      let geom;
      if (o.type === 'mesh') {
        const bytes = await readFile(join(meshDirectory, o.meshId, 'mesh.bin'));
        check(digest(bytes) === o.meshId, 'Invalid mesh hash.');
        const { positions, indices } = decodeMesh(bytes);
        geom = new T.BufferGeometry()
          .setAttribute('position', new T.BufferAttribute(positions, 3))
          .setIndex(new T.BufferAttribute(indices, 1));
      } else geom = primitive[o.type]?.(o.geometry);
      check(geom, 'Unsupported bake input ' + o.id);
      add(geom, matrix(o), !!o.walkable);
    }
  return rows;
}

function raster(rows, g, profile, areas, min, max) {
  if (!rows.length) return [];
  const ctx = new R.RecastBuildContext(),
    hf = R.allocHeightfield(),
    compact = R.allocCompactHeightfield();
  const set = R.allocHeightfieldLayerSet(),
    border = g.radius + 3,
    size = cells + 2 * border;
  const requireStep = ok => check(ok, 'Recast failed to construct a layer.');
  requireStep(R.createHeightfield(ctx, hf, size, size, min, max, g.cs, vertical));
  for (const row of rows) {
    const vertices = new R.VerticesArray(),
      indices = new R.TrianglesArray(),
      flags = new R.TriangleAreasArray();
    vertices.copy(row.vertices);
    indices.copy(row.indices);
    const nv = vertices.size / 3,
      nt = indices.size / 3;
    flags.copy(new Uint8Array(nt));
    if (row.walkable) R.markWalkableTriangles(ctx, Math.max(profile.slope, 0.1), vertices, nv, indices, nt, flags);
    requireStep(R.rasterizeTriangles(ctx, vertices, nv, indices, flags, nt, hf, g.climb));
    for (const a of [vertices, indices, flags]) a.destroy();
  }
  R.filterLedgeSpans(ctx, g.height, g.climb, hf);
  R.filterWalkableLowHeightSpans(ctx, g.height, hf);
  requireStep(R.buildCompactHeightfield(ctx, g.height, g.climb, hf, compact));
  R.freeHeightfield(hf);
  requireStep(R.erodeWalkableArea(ctx, g.radius, compact));
  // A final partial tile may overlap static meshes beyond the requested box.
  if (max[0] > g.max[0]) R.markBoxArea(ctx, [g.max[0], min[1], min[2]], max, 0, compact);
  if (max[2] > g.max[2]) R.markBoxArea(ctx, [min[0], min[1], g.max[2]], max, 0, compact);
  areas.forEach(({ bounds }, i) => R.markBoxArea(ctx, bounds.min, bounds.max, i + 1, compact));
  requireStep(R.buildHeightfieldLayers(ctx, compact, border, g.height, set));
  R.freeCompactHeightfield(compact);
  check(set.nlayers() <= 4, 'Limit overlapping floors to four per tile.');
  const layers = [];
  for (let i = 0; i < set.nlayers(); i++) {
    const l = set.layers(i);
    const arrays = [R.getHeightfieldLayerHeights(l), R.getHeightfieldLayerAreas(l), R.getHeightfieldLayerCons(l)];
    // The binding returns borrowed pointers with size zero. Copy exactly one
    // byte per cell from each plane before freeing the layer set.
    check(l.width() === cells && l.height() === cells, 'Unexpected layer dimensions.');
    const data = Buffer.concat(
      arrays.map(a => Buffer.from(R.Raw.Module.HEAPU8.buffer, a.raw.getDataPointer(), cells * cells)),
    ).toString('base64');
    layers.push({ low: l.hmin(), high: l.hmax(), data });
    arrays.forEach(a => a.destroy());
  }
  R.freeHeightfieldLayerSet(set);
  ctx.destroy();
  return layers;
}

async function bake(input) {
  const begin = performance.now();
  await initialize();
  const { settings, previous } = input,
    rows = await sources(input);
  let rebuilt = 0,
    tiles = 0,
    work = 0;
  const profiles = settings.profiles.map((p, k) => {
    const g = grid(settings, p),
      pad = (g.radius + 3) * g.cs,
      result = [];
    for (let z = 0; z < g.depth; z++)
      for (let x = 0; x < g.width; x++) {
        const min = [g.min[0] + x * g.size - pad, g.min[1], g.min[2] + z * g.size - pad];
        const max = [min[0] + g.size + 2 * pad, g.max[1], min[2] + g.size + 2 * pad];
        const box = new T.Box3(vector(min), vector(max));
        const local = rows.filter(r => box.intersectsBox(r.box));
        const key = digest(JSON.stringify([min, max, p, g.cs, settings.areas, local.map(r => r.key)]));
        const old = previous?.[k]?.[result.length];
        if (key === old?.key) result.push(old);
        else {
          for (const r of local) work += r.indices.length / 3;
          check(work <= 12000000, 'Reduce overlapping geometry or bake extent.');
          result.push({ key, layers: raster(local, g, p, settings.areas ?? [], min, max) });
          rebuilt++;
        }
        tiles++;
      }
    check(
      result.some(t => t.layers.length),
      'No walkable surface for ' + p.id,
    );
    openSurface(settings, p, result).destroy();
    return result;
  });
  const json = JSON.stringify({ version: 1, profiles });
  check(json.length <= 32 * 1024 * 1024, 'Surface exceeds 32 MiB.');
  const bytes = gzipSync(json);
  return { bytes, hash: digest(bytes), rebuilt, tiles, bakeMs: performance.now() - begin };
}
if (parentPort)
  bake(workerData)
    .then(result => parentPort.postMessage(result))
    .catch(e => parentPort.postMessage({ error: e.message, stack: e.stack }));
