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

export function dimensions(settings) {
  const error = invalid(settings, navigationOperations.bake.parameters);
  if (error) throw new OperationError('INVALID_PARAMETERS', error);
  const { bounds: { min, max }, resolution, profile, name } = settings;
  if (!name.trim() || min.some((v, i) => v >= max[i]) || profile.maxSlopeDegrees >= 90) {
    throw new OperationError('INVALID_PARAMETERS', 'Supply a nonblank name, increasing XYZ bounds and slope below 90 degrees.');
  }
  const samples = i => Math.floor((max[i] - min[i]) / resolution + 1e-10) + 1;
  const width = samples(0), depth = samples(2);
  checkLimit('columns', width * depth);
  if ([0, 2].some(i => min[i] + resolution === min[i])) {
    throw new OperationError('INVALID_PARAMETERS', 'Resolution is below coordinate precision.');
  }
  return { width, depth };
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
  const { width, depth } = dimensions({ name: summary.name, bounds: summary.bounds, profile: summary.profile, resolution: summary.resolution });
  const { layers } = graph;
  if (graph.format !== format || graph.fingerprint !== fingerprint || graph.width !== width || graph.depth !== depth ||
      summary.columnCount !== width * depth || !Array.isArray(layers) || layers.length !== summary.layerCount) {
    throw new Error('Invalid graph header');
  }
  checkLimit('layers', layers.length);
  let count = 0;
  const regions = new Set();
  const index = (i, size) => Number.isInteger(i) && i >= 0 && i < size;
  for (const [i, [column, y, region, edges]] of layers.entries()) {
    if (!index(column, summary.columnCount) || !Number.isFinite(y) || y < summary.bounds.min[1] - 1e-6 ||
        y > summary.bounds.max[1] + 1e-6 || !index(region, summary.regionCount) || !Array.isArray(edges)) {
      throw new Error('Invalid graph layer');
    }
    regions.add(region);
    for (const [id, ...points] of edges) {
      checkLimit('edges', ++count);
      if (!index(id, layers.length) || id === i || layers[id][0] === column ||
          Math.abs(layers[id][0] % width - column % width) > 1 ||
          Math.abs(Math.floor(layers[id][0] / width) - Math.floor(column / width)) > 1 ||
          points.some(p => !Array.isArray(p) || p.length !== 3 ||
          !p.every(Number.isFinite))) throw new Error('Invalid graph edge');
    }
  }
  if (count !== summary.edgeCount || regions.size !== summary.regionCount) throw new Error('Invalid graph counts');
}
