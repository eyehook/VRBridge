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
  const meshes = new Map();
  for (const id of inputs.meshes) {
    const bytes = await readFile(join(meshDirectory, id, 'mesh.bin'));
    if (digest(bytes) !== id) throw new Error('Navigation mesh checksum failed for ' + id);
    meshes.set(id, decodeMesh(bytes));
  }
  const terrainAsset = terrain && await checkTerrainAsset(terrain.terrainId);
  const terrainBytes = terrain && await readTerrainGrid(terrainAsset, true);
  const surfaces = rows.map(({ matrix, ...object }) => ({ object, matrix: new Matrix4().fromArray(matrix) }));
  let triangles = 0;
  const geometry = createNavigationGeometry({ terrain, terrainAsset }, {
    reserve(count) { checkLimit('triangles', triangles += count); },
    prepared: { surfaces, blockers: inputs.blockers }, terrainBytes, meshes,
  });
  const { bytes, counts } = bakeGraph(geometry, settings, fingerprint);
  parentPort.postMessage({ bytes, counts, checksum: digest(bytes) }, [bytes.buffer]);
} catch (error) {
  parentPort.postMessage({ error: error.message, code: error.code === 'NAVIGATION_LIMIT'
    ? error.code : 'NAVIGATION_UNAVAILABLE' });
}
