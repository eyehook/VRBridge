import { geometryDefaults, geometryIssue, meshIdSchema, primitiveGeometrySchema, tuple } from './api-schema.js';
import { terrainOperations } from './terrain-schema.js';
import { navigationOperations } from './navigation-schema.js';
import { invalid, OperationError } from './operations.js';

export const format = 2;
export const limits = { columns: 131072, layers: 262144, edges: 1600000, bytes: 32 * 1024 * 1024, maps: 32, triangles: 300000 };

export const queryLimits = {
  expansions: 65536, edges: 524288, segments: 1048576, waypoints: 4096,
  candidates: 8192, connectors: 256, columns: 1024, layers: 2048, crossings: 8192,
};

export const frameLimits = {
  planningSlices: 8, expansions: 64, edgeVisits: 512, bendVisits: 512,
  endpointScans: 512, connectors: 4, maxDeltaSeconds: 0.1,
};

export function checkLimit(key, value) {
  if (value > limits[key]) throw new OperationError('NAVIGATION_LIMIT',
    'Navigation ' + key + ' limit ' + limits[key] + ' exceeded. ' +
    (key === 'maps' ? 'Delete an unused map.' : 'Use a coarser resolution, smaller region or simpler geometry.'));
}

const coarseStride = resolution => Math.min(8, Math.max(1, Math.floor(2 / resolution)));

export function dimensions(settings) {
  const error = invalid(settings, navigationOperations.bake.parameters);
  if (error) throw new OperationError('INVALID_PARAMETERS', error);
  const { bounds: { min, max }, resolution, profile, name } = settings;
  if (!name.trim() || min.some((v, i) => v >= max[i]) || profile.maxSlopeDegrees >= 90) {
    throw new OperationError('INVALID_PARAMETERS', 'Supply a nonblank name, increasing XYZ bounds and slope below 90 degrees.');
  }
  const samples = i => Math.floor((max[i] - min[i]) / resolution + 1e-10) + 1;
  const width = samples(0), depth = samples(2);
  const tiled = width * depth > limits.columns;
  if (tiled) {
    const stride = coarseStride(resolution);
    checkLimit('columns', Math.ceil(width / stride) * Math.ceil(depth / stride));
  }
  if ([0, 2].some(i => min[i] + resolution === min[i])) {
    throw new OperationError('INVALID_PARAMETERS', 'Resolution is below coordinate precision.');
  }
  return { width, depth, tiled };
}

function validateSource(source) {
  if (!source || !Array.isArray(source.rows) || !Array.isArray(source.meshes) || source.rows.length > 1024) {
    throw new Error('Invalid connector geometry.');
  }
  const meshes = new Set();
  for (const [id, data] of source.meshes) {
    if (invalid(id, meshIdSchema) || meshes.has(id) || typeof data !== 'string') throw new Error('Invalid connector mesh.');
    meshes.add(id);
  }
  for (const { type, geometry, matrix, meshId, walkable, collidable } of source.rows) {
    if (invalid(matrix, tuple(16)) || typeof walkable !== 'boolean' || typeof collidable !== 'boolean') {
      throw new Error('Invalid connector transform or flags.');
    }
    if (type === 'mesh') {
      if (!meshes.has(meshId)) throw new Error('Missing connector mesh.');
    } else if (!Object.hasOwn(geometryDefaults, type) || meshId !== undefined ||
        invalid(geometry, primitiveGeometrySchema(type, { maxDimension: 1000 }, true)) || geometryIssue(type, geometry)) {
      throw new Error('Invalid connector primitive.');
    }
  }
  const field = source.field;
  if (field && (invalid(field.manifest, terrainOperations.list.response.items.properties.manifest) ||
      invalid(field.origin, tuple(3)) || typeof field.bytes !== 'string' ||
      field.bytes.length !== 4 * Math.ceil(field.manifest.columns * field.manifest.rows * 2 / 3))) {
    throw new Error('Invalid connector terrain.');
  }
}

export function validateGraph(graph, summary, fingerprint) {
  if (graph.format === 1) throw new Error('Legacy graph');
  validateSource(graph.source);
  const { width, depth, tiled } = dimensions({ name: summary.name, bounds: summary.bounds, profile: summary.profile, resolution: summary.resolution });
  const { layers } = graph;
  const grid = tiled && tileGrid(width, depth, summary.resolution, graph.fine);
  if (!tiled && graph.fine !== undefined) throw new Error('Unexpected navigation tiles');
  if (graph.format !== format || graph.fingerprint !== fingerprint || graph.width !== width || graph.depth !== depth ||
      summary.columnCount !== (grid ? grid.columns.size : width * depth) || !Array.isArray(layers) || layers.length !== summary.layerCount) {
    throw new Error('Invalid graph header');
  }
  checkLimit('layers', layers.length);
  let count = 0;
  const regions = new Set();
  const index = (i, size) => Number.isInteger(i) && i >= 0 && i < size;
  for (const [i, [column, y, region, edges]] of layers.entries()) {
    if (!index(column, width * depth) || (grid && !grid.columns.has(column)) || !Number.isFinite(y) || y < summary.bounds.min[1] - 1e-6 ||
        y > summary.bounds.max[1] + 1e-6 || !index(region, summary.regionCount) || !Array.isArray(edges)) {
      throw new Error('Invalid graph layer');
    }
    regions.add(region);
    const adjacent = grid && grid.neighbors(column);
    for (const [id, ...points] of edges) {
      checkLimit('edges', ++count);
      if (!index(id, layers.length) || id === i || layers[id][0] === column ||
          (grid ? !adjacent.has(layers[id][0]) : Math.abs(layers[id][0] % width - column % width) > 1 ||
          Math.abs(Math.floor(layers[id][0] / width) - Math.floor(column / width)) > 1) ||
          points.some(p => !Array.isArray(p) || p.length !== 3 ||
          !p.every(Number.isFinite))) throw new Error('Invalid graph edge');
    }
  }
  if (count !== summary.edgeCount || regions.size !== summary.regionCount) throw new Error('Invalid graph counts');
}

// Column IDs stay on the requested lattice. Adjacent tiles share the exact
// same column (and all of its heights) at common boundary samples.
export function tileGrid(width, depth, resolution, fine) {
  const stride = coarseStride(resolution);
  const span = stride * 6;
  const nx = Math.max(1, Math.ceil((width - 1) / span));
  const nz = Math.max(1, Math.ceil((depth - 1) / span));
  const tile = (x, z) => Math.min(nx - 1, Math.floor(x / span)) +
    nx * Math.min(nz - 1, Math.floor(z / span));
  const box = i => {
    const x = i % nx * span, z = Math.floor(i / nx) * span;
    return [x, z, Math.min(width - 1, x + span), Math.min(depth - 1, z + span)];
  };
  const count = nx * nz;
  if (typeof fine === 'function') fine = Array.from({ length: count }, (_, i) => Number(fine(...box(i))));
  if (!Array.isArray(fine) || fine.length !== count || fine.some(v => v !== 0 && v !== 1)) {
    throw new Error('Invalid navigation tile layout');
  }
  const step = i => fine[i] ? 1 : stride;
  const columns = new Set();
  for (let i = 0; i < count; i++) {
    const [left, top, right, bottom] = box(i), s = step(i);
    for (let z = top; ; z = Math.min(bottom, z + s)) {
      for (let x = left; ; x = Math.min(right, x + s)) {
        columns.add(z * width + x);
        checkLimit('columns', columns.size);
        if (x === right) break;
      }
      if (z === bottom) break;
    }
  }

  function neighbors(column) {
    const x = column % width, z = Math.floor(column / width);
    const result = new Set();
    // Include both grids on seams. A clipped final interval can be shorter.
    for (let j = Math.max(0, Math.floor((z - 1) / span)); j <= Math.min(nz - 1, Math.floor(z / span)); j++) {
      for (let i = Math.max(0, Math.floor((x - 1) / span)); i <= Math.min(nx - 1, Math.floor(x / span)); i++) {
        const k = j * nx + i, s = step(k), [left, top, right, bottom] = box(k);
        if ((x % s && x !== right) || (z % s && z !== bottom)) continue;
        const xs = [x], zs = [z];
        if (x > left) xs.push(x - (x % s || s));
        if (x < right) xs.push(Math.min(right, x + s));
        if (z > top) zs.push(z - (z % s || s));
        if (z < bottom) zs.push(Math.min(bottom, z + s));
        for (const a of xs) for (const b of zs) if (a !== x || b !== z) result.add(b * width + a);
      }
    }
    return result;
  }
  const distance = (a, b) => Math.hypot(a % nx - b % nx, Math.floor(a / nx) - Math.floor(b / nx));
  return { fine, columns, neighbors, tile, step, distance };
}
