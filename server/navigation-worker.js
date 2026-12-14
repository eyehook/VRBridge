import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parentPort, workerData } from 'node:worker_threads';
import { Matrix4 } from 'three';
import { decodeMesh } from '../client/mesh-format.js';
import { createNavigationGeometry } from '../client/navigation-geometry.js';
import { meshDirectory } from './scene-paths.js';
import { checkTerrainAsset, readTerrainGrid } from './terrain.js';
import { checkLimit, digest } from './navigation.js';
import { bakeGraph } from './navigation-graph.js';

try {
  const { rows, inputs, terrain, settings, fingerprint } = workerData;
  const meshes = new Map(), source = { rows, meshes: [] };
  let encoded = 0;
  for (const id of inputs.meshes) {
    const bytes = await readFile(join(meshDirectory, id, 'mesh.bin'));
    if (digest(bytes) !== id) throw new Error('Navigation mesh checksum failed for ' + id);
    checkLimit('bytes', encoded += 4 * Math.ceil(bytes.length / 3));
    source.meshes.push([id, bytes.toString('base64')]);
    meshes.set(id, decodeMesh(bytes));
  }
  const terrainAsset = terrain && await checkTerrainAsset(terrain.terrainId);
  const terrainBytes = terrain && await readTerrainGrid(terrainAsset, true);
  // Retain only the grid cells needed for endpoint footprints. Keep one
  // extra cell on each side for interpolation at exact grid boundaries.
  if (terrain) {
    const { manifest } = terrainAsset;
    const { columns, rows: depth, spacingMeters: step } = manifest;
    const { bounds, profile: { radius } } = settings;
    const span = (axis, count) => {
      const sample = v => Math.max(0, Math.min(count - 1, (v - terrain.origin[axis]) / step));
      const start = Math.max(0, Math.floor(sample(bounds.min[axis] - radius)) - 1);
      const end = Math.min(count - 1, Math.ceil(sample(bounds.max[axis] + radius)) + 1);
      return [start, end - start + 1];
    };
    const [x, width] = span(0, columns), [z, height] = span(2, depth);
    checkLimit('bytes', encoded + 4 * Math.ceil(width * height * 2 / 3));
    const grid = Buffer.alloc(width * height * 2);
    for (let i = 0; i < height; i++) {
      const offset = ((z + i) * columns + x) * 2;
      terrainBytes.copy(grid, i * width * 2, offset, offset + width * 2);
    }
    source.field = { manifest: { ...manifest, columns: width, rows: height },
      origin: [terrain.origin[0] + x * step, terrain.origin[1], terrain.origin[2] + z * step],
      bytes: grid.toString('base64') };
  }
  const surfaces = rows.map(({ matrix, ...object }) => ({ object, matrix: new Matrix4().fromArray(matrix) }));
  let triangles = 0;
  const geometry = createNavigationGeometry({ terrain, terrainAsset }, {
    reserve(count) { checkLimit('triangles', triangles += count); },
    prepared: { surfaces, blockers: inputs.blockers }, terrainBytes, meshes,
  });
  const { bytes, counts } = bakeGraph(geometry, settings, fingerprint, source);
  parentPort.postMessage({ bytes, counts, checksum: digest(bytes) }, [bytes.buffer]);
} catch (error) {
  parentPort.postMessage({ error: error.message, code: error.code === 'NAVIGATION_LIMIT'
    ? error.code : 'NAVIGATION_UNAVAILABLE' });
}
