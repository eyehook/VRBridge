import { readFile, stat, writeFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { invalid, object } from '../client/operations.js';
import { navigationSummary } from '../client/navigation-schema.js';
import { checkLimit, dimensions, digest, format, refreshMaps, settingsOf, stale } from './navigation.js';
import { checkTerrainAsset, readTerrainGrid } from './terrain.js';
import { meshDirectory } from './scene-paths.js';

const hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const strings = { type: 'array', items: { type: 'string' } };
const fields = {
  summary: navigationSummary, fingerprint: hash, checksum: hash,
  file: { type: 'string', pattern: '^map-[a-f0-9-]{36}\\.json$' },
  inputs: object({ entities: strings, support: strings, blockers: strings, meshes: { type: 'array', items: hash },
    terrainId: { oneOf: [hash, { type: 'null' }] } }, ['entities', 'support', 'blockers', 'meshes', 'terrainId']),
};
const schema = object(fields, Object.keys(fields));

export function verifyPayload(row, bytes) {
  const { summary, checksum, fingerprint } = row;
  const { width, depth } = dimensions(settingsOf(summary));
  if (bytes.length !== summary.byteLength || digest(bytes) !== checksum) throw new Error('Checksum mismatch');
  const graph = JSON.parse(bytes.toString('utf8'));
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
      if (!index(id, layers.length) || id === i || points.some(p => !Array.isArray(p) || p.length !== 3 ||
          !p.every(Number.isFinite))) throw new Error('Invalid graph edge');
    }
  }
  if (count !== summary.edgeCount || regions.size !== summary.regionCount) throw new Error('Invalid graph counts');
}

export async function loadMaps(directory, rows, snapshot) {
  if (!Array.isArray(rows)) throw new Error('Invalid navigation map table.');
  checkLimit('maps', rows.length);
  const ids = new Set(), files = new Set(), maps = [];
  for (const row of rows) {
    if (invalid(row, schema) || ids.has(row.summary.mapId) || files.has(row.file)) throw new Error('Invalid navigation map metadata.');
    ids.add(row.summary.mapId);
    files.add(row.file);
    try {
      const path = join(directory, row.file);
      checkLimit('bytes', (await stat(path)).size);
      verifyPayload(row, await readFile(path));
    } catch {
      maps.push(stale(row, 'invalidPayload'));
      continue;
    }
    try {
      if (row.summary.fresh) {
        for (const id of row.inputs.meshes) {
          if (digest(await readFile(join(meshDirectory, id, 'mesh.bin'))) !== id) throw new Error('Invalid mesh');
        }
        if (row.inputs.terrainId) await readTerrainGrid(await checkTerrainAsset(row.inputs.terrainId), true);
      }
      maps.push(row);
    } catch {
      maps.push(stale(row, 'assetUnavailable'));
    }
  }
  return refreshMaps(maps, snapshot);
}

export async function stageMaps(directory, rows, previous, staged, signal) {
  const records = [];
  for (const { bytes, ...record } of rows) {
    if (!previous.has(record.file)) {
      if (!bytes || digest(bytes) !== record.checksum) throw new Error('Missing or invalid new navigation payload.');
      await mkdir(directory, { recursive: true });
      const path = join(directory, record.file);
      staged.push(path);
      await writeFile(path, bytes, { flag: 'wx', signal });
    }
    records.push(record);
  }
  return records;
}
